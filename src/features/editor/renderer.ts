/**
 * WebGL2 renderer for the edit recipe. One fragment shader does everything, so the preview and the
 * export run the same code: the preview draws to the on-screen canvas at its size, the export draws
 * to an offscreen canvas at output size. The source is an sRGB texture (the GPU linearises on sample)
 * with mipmaps, so a 4K source previews at the cost of the canvas pixels, not the source pixels.
 */
import { mat3, outToSrc, outputSize } from "./geometry";
import type { Crop, Recipe } from "./recipe";

const VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uSrc;
uniform mat3 uMap;
uniform vec2 uOut;
uniform vec2 uCanvas;
uniform float uScale;
uniform float uSplit;
uniform float uExposure, uBrightness, uContrast, uHighlights, uShadows, uWhites, uBlacks;
uniform float uTemp, uTint, uSat, uVib, uSharp, uVig, uVigMid, uVigFeather, uGrain, uGrainSize;
uniform uint uSeed;
out vec4 outColor;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

vec3 toSrgb(vec3 c) {
  c = max(c, 0.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

vec4 tap(vec2 q) { return texture(uSrc, (uMap * vec3(q, 1.0)).xy); }

// Integer hash (PCG): identical on every GPU, so the export grain matches the preview.
uint pcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
float hash(ivec2 p, uint salt) {
  return float(pcg(uint(p.x) ^ pcg(uint(p.y) ^ pcg(uSeed ^ salt)))) / 4294967295.0;
}
float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  ivec2 c = ivec2(i);
  float a = hash(c, 1u), b = hash(c + ivec2(1, 0), 1u);
  float d = hash(c + ivec2(0, 1), 1u), e = hash(c + ivec2(1, 1), 1u);
  return mix(mix(a, b, f.x), mix(d, e, f.x), f.y);
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uCanvas.y - gl_FragCoord.y);
  vec2 q = p / uScale;
  vec4 s = tap(q);
  vec3 c = s.rgb;
  if (p.x >= uSplit * uCanvas.x) {
    if (uSharp > 0.0) {
      vec3 b = 2.0 * (tap(q + vec2(-1, 0)).rgb + tap(q + vec2(1, 0)).rgb
        + tap(q + vec2(0, -1)).rgb + tap(q + vec2(0, 1)).rgb)
        + tap(q + vec2(-1, -1)).rgb + tap(q + vec2(1, -1)).rgb
        + tap(q + vec2(-1, 1)).rgb + tap(q + vec2(1, 1)).rgb;
      c = max(c + uSharp * (c - b / 12.0), 0.0);
    }
    // White balance and exposure in linear light.
    vec3 wb = vec3(1.0 + 0.3 * uTemp, 1.0 - 0.25 * uTint, 1.0 - 0.3 * uTemp);
    c *= exp2(uExposure) * wb / dot(wb, LUMA);
    // Tone in display space, where the sliders feel even.
    vec3 d = toSrgb(c);
    float bp = -0.08 * uBlacks;
    float wp = 1.0 - 0.15 * uWhites;
    d = (d - bp) / (wp - bp);
    d = pow(max(d, 0.0), vec3(exp2(-0.7 * uBrightness)));
    float l = clamp(dot(d, LUMA), 0.0, 1.0);
    d += 0.25 * uShadows * (1.0 - smoothstep(0.0, 0.7, l)) + 0.25 * uHighlights * smoothstep(0.3, 1.0, l);
    if (uContrast >= 0.0) d = mix(d, smoothstep(0.0, 1.0, clamp(d, 0.0, 1.0)), uContrast);
    else d = mix(d, 0.5 + (d - 0.5) * 0.4, -uContrast);
    vec3 g = vec3(dot(d, LUMA));
    vec3 k = clamp(d, 0.0, 1.0);
    float sat = max(k.r, max(k.g, k.b)) - min(k.r, min(k.g, k.b));
    d = mix(g, d, 1.0 + uVib * (uVib > 0.0 ? 1.0 - sat : 1.0));
    d = mix(vec3(dot(d, LUMA)), d, 1.0 + uSat);
    vec2 n = (q / uOut - 0.5) * 2.0;
    float r = length(n) * 0.7071;
    float r0 = 0.9 * uVigMid;
    d *= 1.0 + 0.8 * uVig * smoothstep(r0, r0 + 0.05 + 0.95 * uVigFeather, r);
    if (uGrain > 0.0) {
      float gn = valueNoise(q / (1.0 + 4.0 * uGrainSize)) - 0.5;
      float m = clamp(dot(d, LUMA), 0.0, 1.0);
      d += gn * uGrain * 0.25 * (0.4 + 2.4 * m * (1.0 - m));
    }
    c = d;
  } else {
    c = toSrgb(c);
  }
  // Triangular dither against banding in smooth gradients.
  ivec2 f = ivec2(gl_FragCoord.xy);
  c += (hash(f, 7u) + hash(f, 11u) - 1.0) / 255.0;
  outColor = vec4(clamp(c, 0.0, 1.0), s.a);
}`;

/** Longest side the editor works at; bigger sources are scaled down (GPU memory, canvas limits). */
export const WORK_MAX = 8192;

export interface DrawOptions {
  /** Canvas size in device pixels. */
  width: number;
  height: number;
  /** 0…1 of the canvas width that shows the unadjusted image (before/after); 0 = none. */
  split?: number;
  /** Crop to draw instead of the recipe's (the crop tool shows the whole frame). */
  crop?: Crop;
}

export class Renderer {
  readonly gl: WebGL2RenderingContext;
  readonly maxTexture: number;
  private prog: WebGLProgram;
  private tex: WebGLTexture | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  width = 0;
  height = 0;

  constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
      antialias: false,
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error("webgl2");
    this.gl = gl;
    this.maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.prog = link(gl);
    gl.useProgram(this.prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const pos = gl.getAttribLocation(this.prog, "aPos");
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
  }

  setSource(img: ImageBitmap) {
    const gl = this.gl;
    if (this.tex) gl.deleteTexture(this.tex);
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.width = img.width;
    this.height = img.height;
  }

  private u(name: string) {
    if (!(name in this.loc)) this.loc[name] = this.gl.getUniformLocation(this.prog, name);
    return this.loc[name] ?? null;
  }

  draw(recipe: Recipe, o: DrawOptions) {
    const gl = this.gl;
    if (!this.tex) return;
    if (this.canvas.width !== o.width) this.canvas.width = o.width;
    if (this.canvas.height !== o.height) this.canvas.height = o.height;
    gl.viewport(0, 0, o.width, o.height);
    const g = recipe.geometry;
    const crop = o.crop ?? g.crop;
    const [ow, oh] = outputSize(this.width, this.height, { ...g, crop });
    const a = recipe.adjust;
    gl.uniformMatrix3fv(this.u("uMap"), false, mat3(outToSrc(this.width, this.height, g, crop)));
    gl.uniform2f(this.u("uOut"), ow, oh);
    gl.uniform2f(this.u("uCanvas"), o.width, o.height);
    gl.uniform1f(this.u("uScale"), o.width / ow);
    gl.uniform1f(this.u("uSplit"), o.split ?? 0);
    const set = (name: string, v: number) => gl.uniform1f(this.u(name), v);
    set("uExposure", a.exposure);
    set("uBrightness", a.brightness / 100);
    set("uContrast", a.contrast / 100);
    set("uHighlights", a.highlights / 100);
    set("uShadows", a.shadows / 100);
    set("uWhites", a.whites / 100);
    set("uBlacks", a.blacks / 100);
    set("uTemp", a.temperature / 100);
    set("uTint", a.tint / 100);
    set("uSat", a.saturation / 100);
    set("uVib", a.vibrance / 100);
    set("uSharp", (a.sharpness / 100) * 1.5);
    set("uVig", a.vignette / 100);
    set("uVigMid", a.vignetteMidpoint / 100);
    set("uVigFeather", a.vignetteFeather / 100);
    set("uGrain", a.grain / 100);
    set("uGrainSize", a.grainSize / 100);
    gl.uniform1ui(this.u("uSeed"), recipe.seed >>> 0);
    gl.uniform1i(this.u("uSrc"), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** `lose` frees the GPU context at once; only for throwaway canvases, a lost context cannot be reused. */
  dispose(lose = false) {
    if (this.tex) this.gl.deleteTexture(this.tex);
    this.tex = null;
    this.gl.deleteProgram(this.prog);
    if (lose) this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

function link(gl: WebGL2RenderingContext): WebGLProgram {
  const prog = gl.createProgram();
  for (const [type, src] of [
    [gl.VERTEX_SHADER, VERT],
    [gl.FRAGMENT_SHADER, FRAG],
  ] as const) {
    const sh = gl.createShader(type);
    if (!sh) throw new Error("shader");
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(sh) ?? "shader");
    gl.attachShader(prog, sh);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(prog) ?? "link");
  return prog;
}

/**
 * Decodes an image (URL or already fetched file) to a bitmap with EXIF orientation applied and colour
 * converted to sRGB, scaled down when its longest side exceeds `max`. Returns the original size too.
 * Pass a fetched file as the Blob itself: the app's CSP has no `blob:` in connect-src, so fetching
 * an object URL fails in the desktop app ("Load failed") while it works in a plain browser.
 */
export async function loadSource(
  src: string | Blob,
  max: number,
): Promise<{ bitmap: ImageBitmap; original: [number, number] }> {
  let blob: Blob;
  if (typeof src === "string") {
    const res = await fetch(src);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    blob = await res.blob();
  } else blob = src;
  const opts: ImageBitmapOptions = {
    premultiplyAlpha: "none",
    colorSpaceConversion: "default",
    imageOrientation: "from-image",
  };
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob, opts);
  } catch {
    // Older WebKit knows only "none"/"flipY" and rejects the newer default by name.
    bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none" });
  }
  const original: [number, number] = [bitmap.width, bitmap.height];
  const long = Math.max(bitmap.width, bitmap.height);
  if (long <= max) return { bitmap, original };
  const k = max / long;
  const scaled = await createImageBitmap(bitmap, {
    resizeWidth: Math.round(bitmap.width * k),
    resizeHeight: Math.round(bitmap.height * k),
    resizeQuality: "high",
    premultiplyAlpha: "none",
  });
  bitmap.close();
  return { bitmap: scaled, original };
}

/** Renders the recipe at full output size on a throwaway context and encodes it. */
export async function exportImage(
  bitmap: ImageBitmap,
  recipe: Recipe,
  type: "image/png" | "image/jpeg",
): Promise<Blob> {
  const canvas = document.createElement("canvas");
  const r = new Renderer(canvas);
  try {
    r.setSource(bitmap);
    const [w, h] = outputSize(r.width, r.height, recipe.geometry);
    r.draw(recipe, { width: w, height: h });
    return await new Promise<Blob>((ok, fail) =>
      canvas.toBlob((b) => (b ? ok(b) : fail(new Error("encode"))), type, 0.95),
    );
  } finally {
    r.dispose(true);
    canvas.width = canvas.height = 0;
  }
}

/** Small JPEG data URLs of `recipes` drawn from one shared preview bitmap (preset thumbnails). */
export function renderThumbs(bitmap: ImageBitmap, recipes: Recipe[], size: number): string[] {
  const canvas = document.createElement("canvas");
  const r = new Renderer(canvas);
  try {
    r.setSource(bitmap);
    return recipes.map((rec) => {
      const [w, h] = outputSize(r.width, r.height, rec.geometry);
      const k = size / Math.max(w, h);
      r.draw(rec, {
        width: Math.max(1, Math.round(w * k)),
        height: Math.max(1, Math.round(h * k)),
      });
      return canvas.toDataURL("image/jpeg", 0.85);
    });
  } finally {
    r.dispose(true);
    canvas.width = canvas.height = 0;
  }
}
