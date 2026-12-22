/**
 * WebGL2 layer compositor (decisions D2). Layer pixels, masks and LUTs are textures keyed by layer or
 * file id; `render` walks the layer tree into view-size RGBA16F buffers (content pass → filters →
 * blend or adjustment pass) and either draws the screen or reads the result back for export. Preview
 * and export run the same passes; only the view (origin, scale, size) differs.
 */
import { BLEND_MODES } from "./blend";
import { ADJUST, BLEND, CONTENT, EFFECT, FILTER, OUTPUT, SCREEN, VERT } from "./shaders";
import { mat3 } from "./transform";
import { contentToCanvas, glMat3, inv, mul } from "./perspective";
import {
  curvesTexture,
  filterReach,
  HSL_CENTRES,
  HSL_RANGES,
  BW_CHANNELS,
  type Adjustment,
  type Filter,
} from "../adjustments";
import { contentSize, walk, type Effect, type EditorDocument, type Layer } from "../document";
import type { Field } from "../tools/liquify";

/** A target pixel (x, y) shows the canvas point (ox + x / scale, oy + y / scale). */
export interface View {
  ox: number;
  oy: number;
  scale: number;
  width: number;
  height: number;
}

interface Tex {
  t: WebGLTexture;
  w: number;
  h: number;
  bytes: number;
  sig?: string;
  /** One channel (masks). */
  red?: boolean;
}

type Pixels8 = Uint8Array | Uint8ClampedArray;

interface Buf {
  t: WebGLTexture;
  f: WebGLFramebuffer;
  w: number;
  h: number;
}

type Prog = { p: WebGLProgram; u: (n: string) => WebGLUniformLocation | null };

/** Layer and mask textures above this many bytes put up the "preview reduced" note (D2). */
export const TEXTURE_BUDGET = 1.5 * 1024 ** 3;
const TILE = 2048;

const ADJUST_INDEX: Record<Adjustment["type"], number> = {
  basic: 0,
  curves: 1,
  levels: 2,
  hsl: 3,
  color_balance: 4,
  bw: 5,
  lut: 6,
  invert: 7,
  posterize: 8,
  threshold: 9,
};
const FILTER_INDEX: Record<Filter["type"], number> = {
  blur: 0,
  sharpen: 1,
  noise: 2,
  pixelate: 3,
  vignette: 4,
  grain: 5,
};

export const contentKey = (id: string) => `c:${id}`;
export const maskKey = (id: string) => `m:${id}`;
export const lutKey = (file: string) => `l:${file}`;
export const fieldKey = (id: string) => `d:${id}`;

/** Canvas pixels an effect reaches beyond its layer (export tiles overlap by this). */
export const effectReach = (e: Effect) =>
  e.type === "color_overlay" ? 0 : Math.ceil(e.distance + e.size * (e.type === "stroke" ? 1 : 2));

export class Compositor {
  readonly gl: WebGL2RenderingContext;
  readonly maxTexture: number;
  readonly float: boolean;
  private progs: Record<
    "content" | "blend" | "adjust" | "filter" | "effect" | "screen" | "output",
    Prog
  >;
  private tex = new Map<string, Tex>();
  private free: Buf[] = [];
  private all: Buf[] = [];
  private empty: WebGLTexture;
  private empty3d: WebGLTexture;
  private mipFbo: [WebGLFramebuffer, WebGLFramebuffer] | null = null;
  lost = false;

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) throw new Error("webgl2");
    this.gl = gl;
    canvas.addEventListener("webglcontextlost", () => (this.lost = true));
    this.float = !!gl.getExtension("EXT_color_buffer_float");
    this.maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.progs = {
      content: program(gl, CONTENT),
      blend: program(gl, BLEND),
      adjust: program(gl, ADJUST),
      filter: program(gl, FILTER),
      effect: program(gl, EFFECT),
      screen: program(gl, SCREEN),
      output: program(gl, OUTPUT),
    };
    this.empty = must(gl.createTexture());
    gl.bindTexture(gl.TEXTURE_2D, this.empty);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array(4),
    );
    this.empty3d = must(gl.createTexture());
    gl.bindTexture(gl.TEXTURE_3D, this.empty3d);
    gl.texImage3D(
      gl.TEXTURE_3D,
      0,
      gl.RGBA8,
      1,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array(4),
    );
  }

  has = (key: string) => this.tex.has(key);

  /** Bytes of layer, mask and LUT textures (mip chains included). */
  get textureBytes() {
    let n = 0;
    for (const t of this.tex.values()) n += t.bytes;
    return n;
  }

  /** RGBA8 straight-alpha pixels with mipmaps; replaces what was under `key`. */
  upload(key: string, src: TexImageSource | ImageData, w: number, h: number) {
    const gl = this.gl;
    const t = this.slot(key, w, h, 4, true);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
    this.finish2d();
  }

  /**
   * Updates rectangles of an uploaded RGBA texture or mask (brush strokes) and only the texels of
   * its mip chain above them. `generateMipmap` rebuilds the chain of the whole texture, which on a
   * photo costs more than a frame.
   */
  uploadRects(key: string, parts: { x: number; y: number; w: number; h: number; px: Pixels8 }[]) {
    const tx = this.tex.get(key);
    if (!tx || !parts.length) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tx.t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const format = tx.red ? gl.RED : gl.RGBA;
    let [x0, y0, x1, y1] = [tx.w, tx.h, 0, 0];
    for (const { x, y, w, h, px } of parts) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, w, h, format, gl.UNSIGNED_BYTE, px);
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + w);
      y1 = Math.max(y1, y + h);
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    this.mipFbo ??= [must(gl.createFramebuffer()), must(gl.createFramebuffer())];
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.mipFbo[0]);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.mipFbo[1]);
    gl.enable(gl.SCISSOR_TEST);
    let [w, h] = [tx.w, tx.h];
    for (let level = 1; w > 1 || h > 1; level++) {
      const [pw, ph] = [w, h];
      w = Math.max(1, w >> 1);
      h = Math.max(1, h >> 1);
      // Odd sizes do not halve exactly: one texel more on each side.
      x0 = Math.max(0, Math.floor((x0 * w) / pw) - 1);
      y0 = Math.max(0, Math.floor((y0 * h) / ph) - 1);
      x1 = Math.min(w, Math.ceil((x1 * w) / pw) + 1);
      y1 = Math.min(h, Math.ceil((y1 * h) / ph) + 1);
      const attach = (target: number, l: number) =>
        gl.framebufferTexture2D(target, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tx.t, l);
      attach(gl.READ_FRAMEBUFFER, level - 1);
      attach(gl.DRAW_FRAMEBUFFER, level);
      // The whole level scaled with linear filtering, like generateMipmap; the scissor keeps the
      // work to the changed part.
      gl.scissor(x0, y0, x1 - x0, y1 - y0);
      gl.blitFramebuffer(0, 0, pw, ph, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** A layer's or mask's pixels from the first mip level of at most `max` px per side (thumbnails). */
  small(key: string, max: number): ImageData | null {
    const tx = this.tex.get(key);
    if (!tx || this.lost) return null;
    const gl = this.gl;
    let [w, h, level] = [tx.w, tx.h, 0];
    for (; Math.max(w, h) > max; level++) {
      w = Math.max(1, w >> 1);
      h = Math.max(1, h >> 1);
    }
    const f = must(gl.createFramebuffer());
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tx.t, level);
    const img = new ImageData(w, h);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(img.data.buffer));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(f);
    if (tx.red)
      for (let i = 0; i < img.data.length; i += 4)
        img.data[i + 1] = img.data[i + 2] = img.data[i] as number;
    return img;
  }

  /** 8-bit mask (R8) with mipmaps. */
  uploadMask(key: string, data: Uint8Array, w: number, h: number) {
    const gl = this.gl;
    const t = this.slot(key, w, h, 1, true);
    (this.tex.get(key) as Tex).red = true;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    this.finish2d();
  }

  /** A 3D LUT (RGB, red fastest) as an RGB16F 3D texture. */
  uploadLut(key: string, size: number, data: Float32Array) {
    const gl = this.gl;
    this.drop(key);
    const t = must(gl.createTexture());
    gl.bindTexture(gl.TEXTURE_3D, t);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, size, size, size, 0, gl.RGB, gl.FLOAT, data);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R])
      gl.texParameteri(gl.TEXTURE_3D, p, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    this.tex.set(key, { t, w: size, h: size * size, bytes: size ** 3 * 6 });
  }

  /** A liquify field as an RG16F texture (linear filtering of the displacement). */
  uploadField(key: string, f: Field) {
    const gl = this.gl;
    const t = this.slot(key, f.w, f.h, 4, false);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, f.w, f.h, 0, gl.RG, gl.FLOAT, f.data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /** Updates cells `r` of an uploaded field (during a liquify stroke). */
  uploadFieldRect(key: string, f: Field, r: { x: number; y: number; w: number; h: number }) {
    const tx = this.tex.get(key);
    if (!tx || tx.w !== f.w || tx.h !== f.h) return this.uploadField(key, f);
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tx.t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, f.w);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, r.x);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, r.y);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, r.x, r.y, r.w, r.h, gl.RG, gl.FLOAT, f.data);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  }

  drop(key: string) {
    const t = this.tex.get(key);
    if (!t) return;
    this.gl.deleteTexture(t.t);
    this.tex.delete(key);
  }

  /** Drops every texture whose key is not in `keep`. */
  prune(keep: Set<string>) {
    for (const k of [...this.tex.keys()]) if (!keep.has(k) && !k.startsWith("x:")) this.drop(k);
  }

  private slot(key: string, w: number, h: number, bpp: number, mips: boolean) {
    this.drop(key);
    const t = must(this.gl.createTexture());
    this.tex.set(key, { t, w, h, bytes: w * h * bpp * (mips ? 4 / 3 : 1) });
    return t;
  }

  private finish2d() {
    const gl = this.gl;
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  private buffer(w: number, h: number): Buf {
    const i = this.free.findIndex((b) => b.w === w && b.h === h);
    if (i >= 0) return this.free.splice(i, 1)[0] as Buf;
    const gl = this.gl;
    const t = must(gl.createTexture());
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, this.float ? gl.RGBA16F : gl.RGBA8, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const f = must(gl.createFramebuffer());
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    const b = { t, f, w, h };
    this.all.push(b);
    return b;
  }

  private release(b: Buf | null) {
    if (b) this.free.push(b);
  }

  /** Frees view buffers of other sizes (after a resize or an export). */
  trim(w: number, h: number) {
    const gl = this.gl;
    this.all = this.all.filter((b) => {
      if (b.w === w && b.h === h) return true;
      gl.deleteTexture(b.t);
      gl.deleteFramebuffer(b.f);
      return false;
    });
    this.free = this.free.filter((b) => this.all.includes(b));
  }

  private bindTex(unit: number, t: WebGLTexture, target: number = this.gl.TEXTURE_2D) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(target, t);
  }

  private use(p: Prog, view: View, seed: number) {
    const gl = this.gl;
    gl.useProgram(p.p);
    gl.uniform3f(p.u("uView"), view.ox, view.oy, view.scale);
    gl.uniform1ui(p.u("uSeed"), seed >>> 0);
  }

  private draw(target: Buf) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.f);
    gl.viewport(0, 0, target.w, target.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private clear(b: Buf) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, b.f);
    gl.viewport(0, 0, b.w, b.h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  private setMask(p: Prog, l: Layer, clip: Buf | null, opacity: number) {
    const gl = this.gl;
    const m = l.mask;
    const mt = m && m.enabled ? this.tex.get(maskKey(l.id)) : undefined;
    gl.uniform1i(p.u("uHasMask"), mt && m ? 1 : 0);
    this.bindTex(3, mt?.t ?? this.empty);
    gl.uniform1i(p.u("uMask"), 3);
    if (m && mt) {
      gl.uniformMatrix3fv(
        p.u("uMaskInv"),
        false,
        mat3({ a: 1 / m.w, b: 0, c: -m.x / m.w, d: 0, e: 1 / m.h, f: -m.y / m.h }),
      );
      gl.uniform1i(p.u("uMaskInvert"), m.invert ? 1 : 0);
      gl.uniform1f(p.u("uDensity"), m.density);
    }
    gl.uniform1i(p.u("uHasClip"), clip ? 1 : 0);
    this.bindTex(4, clip?.t ?? this.empty);
    gl.uniform1i(p.u("uClip"), 4);
    gl.uniform1f(p.u("uOpacity"), opacity);
  }

  /** The layer's own pixels placed in the view; null when it has none (yet). */
  private content(l: Layer, doc: EditorDocument, view: View): Buf | null {
    const tx = this.tex.get(contentKey(l.id));
    if (!tx) return null;
    const gl = this.gl;
    const { w, h } = contentSize(l, doc);
    const toUv = mul([1 / w, 0, 0, 0, 1 / h, 0, 0, 0, 1], inv(contentToCanvas(l.transform, w, h)));
    const p = this.progs.content;
    const out = this.buffer(view.width, view.height);
    this.use(p, view, doc.seed);
    this.bindTex(0, tx.t);
    gl.uniform1i(p.u("uSrc"), 0);
    const disp = l.liquify ? this.tex.get(fieldKey(l.id)) : undefined;
    this.bindTex(1, disp?.t ?? this.empty);
    gl.uniform1i(p.u("uDisp"), 1);
    gl.uniform1i(p.u("uHasDisp"), disp ? 1 : 0);
    gl.uniform2f(p.u("uContent"), w, h);
    gl.uniformMatrix3fv(p.u("uInv"), false, glMat3(toUv));
    gl.uniform2f(p.u("uSize"), tx.w, tx.h);
    const px = view.scale * Math.abs(l.transform.scaleX) * (tx.w / w);
    gl.uniform1i(
      p.u("uNearest"),
      px >= 2 && l.transform.rotation === 0 && !l.transform.quad && !disp ? 1 : 0,
    );
    this.draw(out);
    return out;
  }

  /** Separable Gaussian of a view buffer, sigma in view pixels. */
  private gauss(from: Buf, sigma: number, doc: EditorDocument, view: View): Buf {
    const gl = this.gl;
    const p = this.progs.filter;
    const pass = (src: Buf, dx: number, dy: number) => {
      const out = this.buffer(view.width, view.height);
      this.use(p, view, doc.seed);
      this.bindTex(0, src.t);
      gl.uniform1i(p.u("uSrc"), 0);
      this.bindTex(1, this.empty);
      gl.uniform1i(p.u("uAux"), 1);
      gl.uniform2f(p.u("uSize"), view.width, view.height);
      gl.uniform2f(p.u("uDoc"), doc.width, doc.height);
      gl.uniform1i(p.u("uType"), 0);
      gl.uniform2f(p.u("uDir"), dx, dy);
      gl.uniform1f(p.u("uA"), sigma);
      this.draw(out);
      return out;
    };
    const a = pass(from, 1, 0);
    const b = pass(a, 0, 1);
    this.release(a);
    return b;
  }

  /** Shadow, glow and stroke under the content, colour overlay on it (decisions D8). */
  private effects(src: Buf, fx: Effect[], doc: EditorDocument, view: View): Buf {
    const on = fx.filter((e) => e.enabled && e.opacity > 0);
    if (!on.length) return src;
    const gl = this.gl;
    const p = this.progs.effect;
    const pass = (from: Buf, set: () => void, aux?: Buf): Buf => {
      const out = this.buffer(view.width, view.height);
      this.use(p, view, doc.seed);
      this.bindTex(0, from.t);
      gl.uniform1i(p.u("uSrc"), 0);
      this.bindTex(1, aux?.t ?? this.empty);
      gl.uniform1i(p.u("uAux"), 1);
      gl.uniform2f(p.u("uSize"), view.width, view.height);
      set();
      this.draw(out);
      return out;
    };
    const rgb = (hex: string) => {
      const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex);
      return [1, 2, 3].map((i) => parseInt(m?.[i] ?? "0", 16) / 255) as [number, number, number];
    };
    const tint =
      (e: Effect, type: number, off: [number, number], a = 0) =>
      () => {
        gl.uniform1i(p.u("uType"), type);
        gl.uniform3f(p.u("uColor"), ...rgb(e.color));
        gl.uniform1f(p.u("uOpacity"), e.opacity);
        gl.uniform1f(p.u("uSpread"), e.spread / 100);
        gl.uniform2f(p.u("uOff"), off[0], off[1]);
        gl.uniform1f(p.u("uA"), a);
      };
    let under: Buf | null = null;
    for (const type of ["drop_shadow", "outer_glow", "stroke"] as const)
      for (const e of on.filter((x) => x.type === type)) {
        let piece: Buf;
        if (type === "stroke") piece = pass(src, tint(e, 1, [0, 0], e.size * view.scale));
        else {
          const r = (e.angle * Math.PI) / 180;
          const d = type === "drop_shadow" ? e.distance * view.scale : 0;
          const flat = pass(src, tint(e, 0, [-Math.cos(r) * d, Math.sin(r) * d]));
          piece =
            e.size * view.scale >= 0.3
              ? this.gauss(flat, (e.size / 2) * view.scale, doc, view)
              : flat;
          if (piece !== flat) this.release(flat);
        }
        if (under) {
          const top = piece;
          const below = under;
          piece = pass(top, tint(e, 3, [0, 0]), below);
          this.release(top);
          this.release(below);
        }
        under = piece;
      }
    let content = src;
    for (const e of on.filter((x) => x.type === "color_overlay")) {
      const next = pass(content, tint(e, 2, [0, 0]));
      if (content !== src) this.release(content);
      content = next;
    }
    if (!under) {
      if (content !== src) this.release(src);
      return content;
    }
    const out = pass(content, tint(on[0] as Effect, 3, [0, 0]), under);
    this.release(under);
    if (content !== src) this.release(content);
    this.release(src);
    return out;
  }

  private filters(src: Buf, filters: Filter[], doc: EditorDocument, view: View): Buf {
    let cur = src;
    const gl = this.gl;
    const p = this.progs.filter;
    const pass = (from: Buf, set: () => void, aux?: Buf): Buf => {
      const out = this.buffer(view.width, view.height);
      this.use(p, view, doc.seed);
      this.bindTex(0, from.t);
      gl.uniform1i(p.u("uSrc"), 0);
      this.bindTex(1, aux?.t ?? this.empty);
      gl.uniform1i(p.u("uAux"), 1);
      gl.uniform2f(p.u("uSize"), view.width, view.height);
      gl.uniform2f(p.u("uDoc"), doc.width, doc.height);
      set();
      this.draw(out);
      return out;
    };
    const blur = (from: Buf, radius: number) => {
      const sigma = radius * view.scale;
      const set = (dx: number, dy: number) => () => {
        gl.uniform1i(p.u("uType"), 0);
        gl.uniform2f(p.u("uDir"), dx, dy);
        gl.uniform1f(p.u("uA"), sigma);
      };
      const a = pass(from, set(1, 0));
      const b = pass(a, set(0, 1));
      this.release(a);
      return b;
    };
    for (const f of filters) {
      if (!f.enabled) continue;
      let next: Buf;
      if (f.type === "blur") {
        if (f.radius * view.scale < 0.05) continue;
        next = blur(cur, f.radius);
      } else if (f.type === "sharpen") {
        const b = blur(cur, f.radius);
        next = pass(
          cur,
          () => {
            gl.uniform1i(p.u("uType"), 1);
            gl.uniform1f(p.u("uA"), f.amount / 100);
          },
          b,
        );
        this.release(b);
      } else {
        next = pass(cur, () => {
          gl.uniform1i(p.u("uType"), FILTER_INDEX[f.type]);
          if (f.type === "noise") {
            gl.uniform1f(p.u("uA"), f.amount / 100);
            gl.uniform1f(p.u("uB"), f.mono ? 1 : 0);
          } else if (f.type === "pixelate") gl.uniform1f(p.u("uA"), f.size);
          else if (f.type === "vignette") {
            gl.uniform1f(p.u("uA"), f.amount / 100);
            gl.uniform1f(p.u("uB"), f.midpoint / 100);
            gl.uniform1f(p.u("uC"), f.feather / 100);
          } else if (f.type === "grain") {
            gl.uniform1f(p.u("uA"), f.amount / 100);
            gl.uniform1f(p.u("uB"), f.size / 100);
          }
        });
      }
      if (cur !== src) this.release(cur);
      cur = next;
    }
    if (cur !== src) this.release(src);
    return cur;
  }

  private blendPass(
    back: Buf,
    src: Buf,
    l: Layer,
    clip: Buf | null,
    doc: EditorDocument,
    view: View,
  ) {
    const gl = this.gl;
    const p = this.progs.blend;
    const out = this.buffer(view.width, view.height);
    this.use(p, view, doc.seed);
    this.bindTex(0, back.t);
    gl.uniform1i(p.u("uBack"), 0);
    this.bindTex(1, src.t);
    gl.uniform1i(p.u("uSrc"), 1);
    gl.uniform1i(p.u("uMode"), BLEND_MODES.indexOf(l.blend));
    this.setMask(p, l, clip, l.opacity);
    this.draw(out);
    this.release(back);
    return out;
  }

  private adjustPass(
    back: Buf,
    l: Extract<Layer, { kind: "adjustment" }>,
    clip: Buf | null,
    doc: EditorDocument,
    view: View,
  ) {
    const gl = this.gl;
    const a = l.adjust;
    const p = this.progs.adjust;
    if (a.type === "lut" && !(a.ref && "file" in a.ref && this.tex.has(lutKey(a.ref.file))))
      return back;
    const out = this.buffer(view.width, view.height);
    this.use(p, view, a.type === "basic" ? (a.seed ?? doc.seed) : doc.seed);
    this.bindTex(0, back.t);
    gl.uniform1i(p.u("uBack"), 0);
    gl.uniform2f(p.u("uBackSize"), back.w, back.h);
    gl.uniform2f(p.u("uDoc"), doc.width, doc.height);
    gl.uniform1i(p.u("uType"), ADJUST_INDEX[a.type]);
    this.bindTex(1, this.empty);
    gl.uniform1i(p.u("uCurve"), 1);
    this.bindTex(2, this.empty3d, gl.TEXTURE_3D);
    gl.uniform1i(p.u("uLut"), 2);
    const f = (n: string, v: number) => gl.uniform1f(p.u(n), v);
    switch (a.type) {
      case "basic": {
        const x = a.adjust;
        f("uExposure", x.exposure);
        f("uBrightness", x.brightness / 100);
        f("uContrast", x.contrast / 100);
        f("uHighlights", x.highlights / 100);
        f("uShadows", x.shadows / 100);
        f("uWhites", x.whites / 100);
        f("uBlacks", x.blacks / 100);
        f("uTemp", x.temperature / 100);
        f("uTint", x.tint / 100);
        f("uSat", x.saturation / 100);
        f("uVib", x.vibrance / 100);
        f("uSharp", (x.sharpness / 100) * 1.5);
        f("uVig", x.vignette / 100);
        f("uVigMid", x.vignetteMidpoint / 100);
        f("uVigFeather", x.vignetteFeather / 100);
        f("uGrain", x.grain / 100);
        f("uGrainSize", x.grainSize / 100);
        break;
      }
      case "curves": {
        const key = `x:curve:${l.id}`;
        const sig = JSON.stringify([a.rgb, a.r, a.g, a.b]);
        let tx = this.tex.get(key);
        if (!tx || tx.sig !== sig) {
          const t = this.slot(key, 256, 1, 4, false);
          gl.bindTexture(gl.TEXTURE_2D, t);
          gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA8,
            256,
            1,
            0,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            curvesTexture(a),
          );
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          tx = must(this.tex.get(key));
          tx.sig = sig;
        }
        this.bindTex(1, tx.t);
        break;
      }
      case "levels":
        gl.uniform1fv(p.u("uLv"), [
          a.inBlack / 255,
          a.inWhite / 255,
          a.gamma,
          a.outBlack / 255,
          a.outWhite / 255,
        ]);
        break;
      case "hsl":
        gl.uniform3fv(
          p.u("uHsl"),
          HSL_RANGES.flatMap((r) => [
            a.ranges[r].h / 100,
            a.ranges[r].s / 100,
            a.ranges[r].l / 100,
          ]),
        );
        gl.uniform1fv(
          p.u("uHslC"),
          HSL_RANGES.map((r) => HSL_CENTRES[r]),
        );
        break;
      case "color_balance":
        gl.uniform3fv(
          p.u("uCb"),
          [...a.shadows, ...a.midtones, ...a.highlights].map((v) => v / 100),
        );
        gl.uniform1i(p.u("uCbKeep"), a.preserveLuminosity ? 1 : 0);
        break;
      case "bw":
        gl.uniform1fv(
          p.u("uBw"),
          BW_CHANNELS.map((c) => a[c] / 100),
        );
        break;
      case "lut": {
        const tx = a.ref && "file" in a.ref ? this.tex.get(lutKey(a.ref.file)) : undefined;
        if (tx) this.bindTex(2, tx.t, gl.TEXTURE_3D);
        f("uLutN", tx?.w ?? 2);
        f("uLutMix", a.intensity / 100);
        break;
      }
      case "posterize":
        f("uSteps", a.levels);
        break;
      case "threshold":
        f("uLevel", a.level / 255);
        break;
      case "invert":
        break;
    }
    // The curve table may have been created above, which rebinds the active unit: bind the source last.
    this.bindTex(0, back.t);
    this.setMask(p, l, clip, l.opacity);
    this.draw(out);
    this.release(back);
    return out;
  }

  /** Composites `layers` (bottom to top) into a fresh view buffer. */
  private stack(layers: Layer[], doc: EditorDocument, view: View): Buf {
    let acc = this.buffer(view.width, view.height);
    this.clear(acc);
    let base: Buf | null = null;
    let baseHidden = false;
    for (const l of layers) {
      if (!l.clip) {
        this.release(base);
        base = null;
        baseHidden = !l.visible;
      }
      if (!l.visible || (l.clip && baseHidden)) continue;
      const clip = l.clip ? base : null;
      if (l.kind === "adjustment") {
        acc = this.adjustPass(acc, l, clip, doc, view);
        continue;
      }
      let src = l.kind === "group" ? this.stack(l.children, doc, view) : this.content(l, doc, view);
      if (!src) {
        if (!l.clip) baseHidden = true;
        continue;
      }
      if (l.filters.length) src = this.filters(src, l.filters, doc, view);
      if (l.effects?.length) src = this.effects(src, l.effects, doc, view);
      acc = this.blendPass(acc, src, l, clip, doc, view);
      if (l.clip) this.release(src);
      else base = src;
    }
    this.release(base);
    return acc;
  }

  /** Draws `doc` into the canvas (which must already have the view's size). */
  renderScreen(
    doc: EditorDocument,
    view: View,
    opts: { before?: EditorDocument | null; split?: number; paste: [number, number, number] },
  ) {
    if (this.lost) return;
    const gl = this.gl;
    const acc = this.stack(doc.layers, doc, view);
    const before = opts.before ? this.stack(opts.before.layers, opts.before, view) : null;
    const p = this.progs.screen;
    this.use(p, view, doc.seed);
    this.bindTex(0, acc.t);
    gl.uniform1i(p.u("uSrc"), 0);
    this.bindTex(1, before?.t ?? acc.t);
    gl.uniform1i(p.u("uBefore"), 1);
    gl.uniform1i(p.u("uHasBefore"), before ? 1 : 0);
    gl.uniform1f(p.u("uSplit"), (opts.split ?? 0) * view.width);
    gl.uniform4f(p.u("uCanvas"), doc.width, doc.height, view.width, view.height);
    gl.uniform3f(p.u("uPaste"), ...opts.paste);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, view.width, view.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.release(acc);
    this.release(before);
  }

  /** Straight-alpha RGBA of the canvas rectangle `r` at scale 1 (one compositor run, no tiling). */
  private readRect(
    doc: EditorDocument,
    r: { x: number; y: number; w: number; h: number },
    margin: number,
  ) {
    const gl = this.gl;
    const view: View = {
      ox: r.x - margin,
      oy: r.y - margin,
      scale: 1,
      width: r.w + 2 * margin,
      height: r.h + 2 * margin,
    };
    const acc = this.stack(doc.layers, doc, view);
    // Output into an RGBA8 target so readPixels gets bytes on every GPU. Created before binding the
    // source: creating a texture binds it to the active unit.
    const t8 = must(gl.createTexture());
    gl.bindTexture(gl.TEXTURE_2D, t8);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, view.width, view.height);
    const f8 = must(gl.createFramebuffer());
    gl.bindFramebuffer(gl.FRAMEBUFFER, f8);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t8, 0);
    const p = this.progs.output;
    this.use(p, view, doc.seed);
    this.bindTex(0, acc.t);
    gl.uniform1i(p.u("uSrc"), 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f8);
    gl.viewport(0, 0, view.width, view.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const px = new Uint8ClampedArray(r.w * r.h * 4);
    gl.readPixels(margin, margin, r.w, r.h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.deleteFramebuffer(f8);
    gl.deleteTexture(t8);
    this.release(acc);
    return px;
  }

  /**
   * The whole canvas at full resolution, rendered in 2048² tiles that overlap by the widest filter
   * reach, stitched into a 2D canvas.
   */
  exportCanvas(doc: EditorDocument): HTMLCanvasElement {
    const out = document.createElement("canvas");
    out.width = doc.width;
    out.height = doc.height;
    const ctx = out.getContext("2d");
    if (!ctx) throw new Error("canvas");
    let reach = 2;
    walk(doc.layers, (l) => {
      for (const f of l.filters) reach = Math.max(reach, filterReach(f));
      for (const e of l.effects ?? []) if (e.enabled) reach = Math.max(reach, effectReach(e));
    });
    const margin = Math.min(512, reach);
    for (let y = 0; y < doc.height; y += TILE)
      for (let x = 0; x < doc.width; x += TILE) {
        const r = { x, y, w: Math.min(TILE, doc.width - x), h: Math.min(TILE, doc.height - y) };
        const px = this.readRect(doc, r, margin);
        ctx.putImageData(new ImageData(px, r.w, r.h), x, y);
      }
    this.trim(this.canvas.width, this.canvas.height);
    return out;
  }

  /** The whole canvas scaled to fit `max` pixels (draft thumbnails); one compositor run. */
  thumbnail(doc: EditorDocument, max: number): HTMLCanvasElement {
    const gl = this.gl;
    const k = Math.min(1, max / Math.max(doc.width, doc.height));
    const view: View = {
      ox: 0,
      oy: 0,
      scale: k,
      width: Math.max(1, Math.round(doc.width * k)),
      height: Math.max(1, Math.round(doc.height * k)),
    };
    const acc = this.stack(doc.layers, doc, view);
    const t8 = must(gl.createTexture());
    gl.bindTexture(gl.TEXTURE_2D, t8);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, view.width, view.height);
    const f8 = must(gl.createFramebuffer());
    gl.bindFramebuffer(gl.FRAMEBUFFER, f8);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t8, 0);
    const p = this.progs.output;
    this.use(p, view, doc.seed);
    this.bindTex(0, acc.t);
    gl.uniform1i(p.u("uSrc"), 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f8);
    gl.viewport(0, 0, view.width, view.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const px = new Uint8ClampedArray(view.width * view.height * 4);
    gl.readPixels(0, 0, view.width, view.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.deleteFramebuffer(f8);
    gl.deleteTexture(t8);
    this.release(acc);
    this.trim(this.canvas.width, this.canvas.height);
    const out = document.createElement("canvas");
    out.width = view.width;
    out.height = view.height;
    out.getContext("2d")?.putImageData(new ImageData(px, view.width, view.height), 0, 0);
    return out;
  }

  /** RGBA of the composite under one canvas pixel (eyedropper). */
  sample(doc: EditorDocument, x: number, y: number): [number, number, number, number] {
    const px = this.readRect(doc, { x: Math.floor(x), y: Math.floor(y), w: 1, h: 1 }, 0);
    this.trim(this.canvas.width, this.canvas.height);
    return [px[0] ?? 0, px[1] ?? 0, px[2] ?? 0, px[3] ?? 0];
  }

  dispose() {
    const gl = this.gl;
    for (const t of this.tex.values()) gl.deleteTexture(t.t);
    this.tex.clear();
    this.trim(-1, -1);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

function must<T>(v: T | null | undefined): T {
  if (v == null) throw new Error("WebGL object missing");
  return v;
}

function program(gl: WebGL2RenderingContext, frag: string): Prog {
  const make = (type: number, src: string) => {
    const s = must(gl.createShader(type));
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(s) ?? "shader");
    return s;
  };
  const p = must(gl.createProgram());
  gl.attachShader(p, make(gl.VERTEX_SHADER, VERT));
  gl.attachShader(p, make(gl.FRAGMENT_SHADER, frag));
  gl.bindAttribLocation(p, 0, "aPos");
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(p) ?? "link");
  const cache = new Map<string, WebGLUniformLocation | null>();
  return {
    p,
    u: (n) => {
      if (!cache.has(n)) cache.set(n, gl.getUniformLocation(p, n));
      return cache.get(n) ?? null;
    },
  };
}
