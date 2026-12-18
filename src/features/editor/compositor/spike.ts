/**
 * P0 compositor feasibility spike (dev only, not part of the app bundle): N layers of procedurally
 * drawn RGBA8 textures at doc size, each with a blend mode, plus masked adjustment passes, composited
 * through RGBA16F ping-pong framebuffers. `scripts/spike-compositor.mjs` opens
 * `/src/features/editor/compositor/spike.html` in Playwright WebKit and calls `window.ecruSpike`.
 */
import { BLEND_GLSL, BLEND_MODES, compositeOver, type BlendMode, type Rgba } from "./blend";

const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

const GEN = `#version 300 es
precision highp float;
in vec2 vUv;
uniform float uSeed;
out vec4 o;
void main() {
  vec2 c = vec2(0.3 + 0.4 * fract(uSeed * 0.37), 0.3 + 0.4 * fract(uSeed * 0.61));
  float d = distance(vUv, c);
  vec3 col = 0.5 + 0.5 * cos(6.2831 * (vUv.xyx * (1.0 + uSeed * 0.1) + vec3(0.0, 0.33, 0.67) + uSeed));
  float a = smoothstep(0.35, 0.33, d) * (0.6 + 0.4 * sin(uSeed + vUv.y * 20.0));
  o = vec4(col, clamp(a, 0.0, 1.0));
}`;

const MASKGEN = `#version 300 es
precision highp float;
in vec2 vUv;
uniform float uSeed;
out vec4 o;
void main() { o = vec4(smoothstep(0.2, 0.25, abs(vUv.x - 0.5 + 0.1 * sin(uSeed + vUv.y * 9.0))), 0.0, 0.0, 1.0); }`;

const LAYER = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uBack, uSrc, uMask;
uniform mat3 uMap;
uniform int uMode, uHasMask;
uniform float uOpacity;
out vec4 o;
${BLEND_GLSL}
void main() {
  vec4 bp = texture(uBack, vUv);
  vec2 q = (uMap * vec3(vUv, 1.0)).xy;
  vec4 s = texture(uSrc, q);
  float as = s.a * uOpacity * (uHasMask == 1 ? texture(uMask, q).r : 1.0);
  float ab = bp.a;
  vec3 cb = ab > 0.0 ? bp.rgb / ab : vec3(0.0);
  vec3 cs = (1.0 - ab) * s.rgb + ab * clamp(blend(uMode, cb, s.rgb), 0.0, 1.0);
  o = vec4(cs * as + bp.rgb * (1.0 - as), as + ab * (1.0 - as));
}`;

// Stand-in for the adjustment shader: exposure in linear light, saturation and contrast in display space.
const ADJUST = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uBack, uMask;
uniform float uExposure, uSat, uContrast;
out vec4 o;
void main() {
  vec4 bp = texture(uBack, vUv);
  if (bp.a <= 0.0) { o = bp; return; }
  vec3 c = bp.rgb / bp.a;
  vec3 lin = pow(c, vec3(2.2)) * exp2(uExposure);
  vec3 d = pow(lin, vec3(1.0 / 2.2));
  float l = dot(d, vec3(0.2126, 0.7152, 0.0722));
  d = mix(vec3(l), d, 1.0 + uSat);
  d = (d - 0.5) * (1.0 + uContrast) + 0.5;
  c = mix(c, clamp(d, 0.0, 1.0), texture(uMask, vUv).r);
  o = vec4(c * bp.a, bp.a);
}`;

const FINAL = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uBack;
out vec4 o;
void main() {
  vec4 bp = texture(uBack, vUv);
  vec2 cell = floor(gl_FragCoord.xy / 8.0);
  vec3 checker = mod(cell.x + cell.y, 2.0) < 1.0 ? vec3(0.8) : vec3(0.6);
  o = vec4(bp.rgb + checker * (1.0 - bp.a), 1.0);
}`;

export interface SpikeOptions {
  size: number;
  layers: number;
  adjustments: number;
  /** Composite resolution: the document size ("full") or a preview size in px ("view"). */
  composite: "full" | "view";
  view: number;
  frames: number;
}

export interface SpikeResult {
  ok: boolean;
  error?: string;
  renderer: string;
  maxTexture: number;
  colorBufferFloat: boolean;
  options: SpikeOptions;
  allocMs: number;
  uploadMs: number;
  frameMs: { median: number; p95: number; min: number };
  estimatedMB: { layers: number; masks: number; accumulators: number; total: number };
  contextLost: boolean;
}

type Gl = WebGL2RenderingContext;

function must<T>(v: T | null | undefined): T {
  if (v == null) throw new Error("WebGL object or value missing");
  return v;
}

function program(gl: Gl, frag: string) {
  const make = (type: number, src: string) => {
    const s = must(gl.createShader(type));
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "");
    return s;
  };
  const p = must(gl.createProgram());
  gl.attachShader(p, make(gl.VERTEX_SHADER, VERT));
  gl.attachShader(p, make(gl.FRAGMENT_SHADER, frag));
  gl.bindAttribLocation(p, 0, "aPos");
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "");
  const u = (n: string) => gl.getUniformLocation(p, n);
  return { p, u };
}

function texture(gl: Gl, w: number, h: number, internal: number, mips: boolean) {
  const t = must(gl.createTexture());
  gl.bindTexture(gl.TEXTURE_2D, t);
  const levels = mips ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1;
  gl.texStorage2D(gl.TEXTURE_2D, levels, internal, w, h);
  gl.texParameteri(
    gl.TEXTURE_2D,
    gl.TEXTURE_MIN_FILTER,
    mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

function target(gl: Gl, t: WebGLTexture) {
  const f = must(gl.createFramebuffer());
  gl.bindFramebuffer(gl.FRAMEBUFFER, f);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  return f;
}

function setup(canvas: HTMLCanvasElement) {
  const gl = must(canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: true }));
  const colorBufferFloat = !!gl.getExtension("EXT_color_buffer_float");
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const dbg = gl.getExtension("WEBGL_debug_renderer_info");
  const renderer = String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  return { gl, colorBufferFloat, renderer };
}

const draw = (gl: Gl) => gl.drawArrays(gl.TRIANGLES, 0, 3);
const MB = 1024 * 1024;

export function runSpike(opts: SpikeOptions): SpikeResult {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = opts.view;
  document.body.replaceChildren(canvas);
  let contextLost = false;
  canvas.addEventListener("webglcontextlost", () => (contextLost = true));
  const { gl, colorBufferFloat, renderer } = setup(canvas);
  const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  const comp = opts.composite === "full" ? opts.size : opts.view;
  const mips = opts.composite === "view";
  const mipFactor = mips ? 4 / 3 : 1;
  const estimatedMB = {
    layers: (opts.layers * opts.size ** 2 * 4 * mipFactor) / MB,
    masks: (opts.adjustments * opts.size ** 2 * mipFactor) / MB,
    accumulators: (2 * comp ** 2 * 8) / MB,
    total: 0,
  };
  estimatedMB.total = estimatedMB.layers + estimatedMB.masks + estimatedMB.accumulators;
  const base = {
    renderer,
    maxTexture,
    colorBufferFloat,
    options: opts,
    estimatedMB,
    allocMs: 0,
    uploadMs: 0,
    frameMs: { median: 0, p95: 0, min: 0 },
  };
  try {
    const gen = program(gl, GEN);
    const maskGen = program(gl, MASKGEN);
    const layer = program(gl, LAYER);
    const adjust = program(gl, ADJUST);
    const final = program(gl, FINAL);

    let t0 = performance.now();
    const layers = Array.from({ length: opts.layers }, (_, i) => {
      const t = texture(gl, opts.size, opts.size, gl.RGBA8, mips);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target(gl, t));
      gl.viewport(0, 0, opts.size, opts.size);
      gl.useProgram(gen.p);
      gl.uniform1f(gen.u("uSeed"), i + 1);
      draw(gl);
      if (mips) {
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.generateMipmap(gl.TEXTURE_2D);
      }
      return t;
    });
    const masks = Array.from({ length: opts.adjustments }, (_, i) => {
      const t = texture(gl, opts.size, opts.size, gl.R8, mips);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target(gl, t));
      gl.useProgram(maskGen.p);
      gl.uniform1f(maskGen.u("uSeed"), i + 1);
      draw(gl);
      if (mips) {
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.generateMipmap(gl.TEXTURE_2D);
      }
      return t;
    });
    const acc = [0, 1].map(() => {
      const t = texture(gl, comp, comp, gl.RGBA16F, false);
      return { t, f: target(gl, t) };
    });
    const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    sync();
    base.allocMs = performance.now() - t0;
    if (gl.getError() === gl.OUT_OF_MEMORY) throw new Error("GL_OUT_OF_MEMORY while allocating");

    // One realistic upload: a doc-size 2D canvas (as a decoded image or rasterised text layer would be).
    const src = document.createElement("canvas");
    src.width = src.height = opts.size;
    const ctx = must(src.getContext("2d"));
    ctx.fillStyle = "rgb(204 51 51)";
    ctx.fillRect(0, 0, opts.size / 2, opts.size / 2);
    t0 = performance.now();
    gl.bindTexture(gl.TEXTURE_2D, must(layers[0]));
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
    if (mips) gl.generateMipmap(gl.TEXTURE_2D);
    sync();
    base.uploadMs = performance.now() - t0;

    const identity = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const adjustAt = new Set(
      Array.from({ length: opts.adjustments }, (_, i) =>
        Math.floor(((i + 1) * opts.layers) / (opts.adjustments + 1)),
      ),
    );
    const frame = () => {
      let cur = 0;
      gl.viewport(0, 0, comp, comp);
      gl.bindFramebuffer(gl.FRAMEBUFFER, must(acc[0]).f);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      let mi = 0;
      const pass = (fn: () => void) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, must(acc[1 - cur]).f);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, must(acc[cur]).t);
        fn();
        draw(gl);
        cur = 1 - cur;
      };
      layers.forEach((t, i) => {
        pass(() => {
          gl.useProgram(layer.p);
          gl.uniform1i(layer.u("uBack"), 0);
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, t);
          gl.uniform1i(layer.u("uSrc"), 1);
          gl.activeTexture(gl.TEXTURE2);
          gl.bindTexture(gl.TEXTURE_2D, masks[0] ?? null);
          gl.uniform1i(layer.u("uMask"), 2);
          gl.uniform1i(layer.u("uHasMask"), i % 4 === 3 && masks.length ? 1 : 0);
          gl.uniform1i(layer.u("uMode"), i === 0 ? 0 : i % BLEND_MODES.length);
          gl.uniform1f(layer.u("uOpacity"), i === 0 ? 1 : 0.8);
          gl.uniformMatrix3fv(layer.u("uMap"), false, identity);
        });
        if (adjustAt.has(i) && mi < masks.length) {
          const m = must(masks[mi++]);
          pass(() => {
            gl.useProgram(adjust.p);
            gl.uniform1i(adjust.u("uBack"), 0);
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D, m);
            gl.uniform1i(adjust.u("uMask"), 1);
            gl.uniform1f(adjust.u("uExposure"), 0.5);
            gl.uniform1f(adjust.u("uSat"), 0.4);
            gl.uniform1f(adjust.u("uContrast"), 0.2);
          });
        }
      });
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, opts.view, opts.view);
      gl.useProgram(final.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, must(acc[cur]).t);
      gl.uniform1i(final.u("uBack"), 0);
      draw(gl);
      sync();
    };
    frame();
    frame();
    const times: number[] = [];
    for (let i = 0; i < opts.frames; i++) {
      const s = performance.now();
      frame();
      times.push(performance.now() - s);
    }
    times.sort((a, b) => a - b);
    base.frameMs = {
      median: must(times[Math.floor(times.length / 2)]),
      p95: must(times[Math.floor(times.length * 0.95)]),
      min: must(times[0]),
    };
    if (gl.isContextLost()) throw new Error("context lost");
    return { ok: true, ...base, contextLost };
  } catch (e) {
    return { ok: false, error: String(e), ...base, contextLost: contextLost || gl.isContextLost() };
  }
}

/** GPU blend vs the TypeScript reference: max abs error per mode over a few colour pairs. */
export function checkBlend(): Record<string, number> {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const { gl } = setup(canvas);
  const layer = program(gl, LAYER);
  const pairs: [Rgba, Rgba][] = [
    [
      [0.2, 0.5, 0.8, 1],
      [0.6, 0.3, 0.1, 0.7],
    ],
    [
      [0.9, 0.1, 0.4, 1],
      [0.25, 0.75, 0.5, 1],
    ],
    [
      [0.5, 0.5, 0.5, 0.6],
      [0.1, 0.9, 0.3, 0.5],
    ],
    [
      [0.05, 0.3, 0.95, 1],
      [0.8, 0.8, 0.2, 0.9],
    ],
  ];
  const tex = (c: Rgba) => {
    const t = texture(gl, 1, 1, gl.RGBA32F, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RGBA, gl.FLOAT, new Float32Array(c));
    return t;
  };
  const out = texture(gl, 1, 1, gl.RGBA32F, false);
  gl.getExtension("EXT_color_buffer_float");
  const fb = target(gl, out);
  const result: Record<string, number> = {};
  BLEND_MODES.forEach((mode: BlendMode, mi) => {
    let err = 0;
    for (const [b, s] of pairs) {
      const back = tex([b[0] * b[3], b[1] * b[3], b[2] * b[3], b[3]]);
      const src = tex(s);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.viewport(0, 0, 1, 1);
      gl.useProgram(layer.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, back);
      gl.uniform1i(layer.u("uBack"), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, src);
      gl.uniform1i(layer.u("uSrc"), 1);
      gl.uniform1i(layer.u("uMask"), 1);
      gl.uniform1i(layer.u("uHasMask"), 0);
      gl.uniform1i(layer.u("uMode"), mi);
      gl.uniform1f(layer.u("uOpacity"), 1);
      gl.uniformMatrix3fv(layer.u("uMap"), false, new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]));
      draw(gl);
      const px = new Float32Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, px);
      const want = compositeOver(mode, b, s);
      const a = must(px[3]);
      const got = [must(px[0]) / a, must(px[1]) / a, must(px[2]) / a, a];
      got.forEach((v, i) => (err = Math.max(err, Math.abs(v - must(want[i])))));
    }
    result[mode] = err;
  });
  return result;
}

declare global {
  interface Window {
    ecruSpike?: { runSpike: typeof runSpike; checkBlend: typeof checkBlend };
  }
}
window.ecruSpike = { runSpike, checkBlend };
