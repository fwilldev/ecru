/**
 * GLSL of the layer compositor. Every pass draws one full-target triangle; a target pixel maps to the
 * canvas point `uView.xy + gl_FragCoord.xy / uView.z`, so GL row 0 holds the top of the view (the
 * screen pass flips, `readPixels` then returns rows top-down). Buffers hold premultiplied colour in
 * display (sRGB-encoded) space (decisions D2).
 */
import { BLEND_GLSL } from "./blend";

export const VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

const HEAD = `#version 300 es
precision highp float;
precision highp int;
uniform vec3 uView;
out vec4 o;
vec2 docAt(vec2 fc) { return uView.xy + fc / uView.z; }
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
uint pcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
uniform uint uSeed;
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
vec3 toLinear(vec3 c) {
  c = max(c, 0.0);
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
vec3 toSrgb(vec3 c) {
  c = max(c, 0.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
vec3 unpremul(vec4 p) { return p.a > 0.0 ? p.rgb / p.a : vec3(0.0); }
`;

/**
 * A layer's pixels sampled through its placement into a view-size buffer (premultiplied). `uInv` is
 * projective (perspective quads); a liquify field shifts where the content is read.
 */
export const CONTENT = `${HEAD}
uniform sampler2D uSrc, uDisp;
uniform mat3 uInv;
uniform vec2 uSize, uContent;
uniform int uNearest, uHasDisp;
bool outside(vec2 uv) { return uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0; }
void main() {
  vec3 h = uInv * vec3(docAt(gl_FragCoord.xy), 1.0);
  vec2 uv = h.xy / h.z;
  // Mip level from derivatives taken in uniform control flow: after the early returns below, the
  // 2×2 quads on the layer's edge had none and sampled a coarse mip level, so a layer that is
  // transparent at its border still tinted the pixels under it.
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  if (h.z <= 0.0) { o = vec4(0.0); return; }
  if (outside(uv)) { o = vec4(0.0); return; }
  if (uHasDisp == 1) {
    uv += texture(uDisp, uv).rg / uContent;
    if (outside(uv)) { o = vec4(0.0); return; }
  }
  vec4 s = uNearest == 1
    ? texelFetch(uSrc, ivec2(min(floor(uv * uSize), uSize - 1.0)), 0)
    : textureGrad(uSrc, uv, dx, dy);
  o = vec4(s.rgb * s.a, s.a);
}`;

/**
 * Layer effects on a content buffer (premultiplied, view pixels): 0 tint the alpha shifted by
 * `uOff` (shadow, glow), 1 tint the alpha dilated by `uA` (outside stroke), 2 colour overlay,
 * 3 `uSrc` over `uAux`.
 */
export const EFFECT = `${HEAD}
uniform sampler2D uSrc, uAux;
uniform vec2 uSize, uOff;
uniform int uType;
uniform vec3 uColor;
uniform float uA, uOpacity, uSpread;
float alphaAt(vec2 fc) {
  ivec2 p = ivec2(clamp(fc, vec2(0.0), uSize - 1.0));
  return texelFetch(uSrc, p, 0).a;
}
void main() {
  vec2 fc = gl_FragCoord.xy;
  vec4 s = texelFetch(uSrc, ivec2(fc), 0);
  if (uType == 0) {
    float a = clamp(alphaAt(fc - uOff) / max(0.01, 1.0 - uSpread), 0.0, 1.0) * uOpacity;
    o = vec4(uColor * a, a);
  } else if (uType == 1) {
    float a = s.a;
    if (uA >= 0.5) {
      for (int i = 1; i <= 16; i++) {
        float r = uA * float(i) / 16.0;
        int n = 8 + 2 * min(i, 8);
        for (int k = 0; k < 24; k++) {
          if (k >= n) break;
          float ang = 6.2831853 * float(k) / float(n);
          a = max(a, alphaAt(fc + vec2(cos(ang), sin(ang)) * r));
        }
      }
    }
    a *= uOpacity;
    o = vec4(uColor * a, a);
  } else if (uType == 2) {
    o = vec4(mix(unpremul(s), uColor, uOpacity) * s.a, s.a);
  } else {
    vec4 b = texelFetch(uAux, ivec2(fc), 0);
    o = s + b * (1.0 - s.a);
  }
}`;

const MASK = `
uniform sampler2D uMask, uClip;
uniform mat3 uMaskInv;
uniform int uHasMask, uMaskInvert, uHasClip;
uniform float uDensity, uOpacity;
float coverage(vec2 fc) {
  float m = 1.0;
  if (uHasMask == 1) {
    vec2 uv = (uMaskInv * vec3(docAt(fc), 1.0)).xy;
    if (uv.x >= 0.0 && uv.y >= 0.0 && uv.x <= 1.0 && uv.y <= 1.0) m = texture(uMask, uv).r;
    if (uMaskInvert == 1) m = 1.0 - m;
    m = 1.0 - uDensity * (1.0 - m);
  }
  if (uHasClip == 1) m *= texelFetch(uClip, ivec2(fc), 0).a;
  return m * uOpacity;
}`;

/** Blends a content buffer onto the accumulator with mode, opacity, mask and clipping. */
export const BLEND = `${HEAD}
${MASK}
uniform sampler2D uBack, uSrc;
uniform int uMode;
${BLEND_GLSL}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 bp = texelFetch(uBack, p, 0);
  vec4 s = texelFetch(uSrc, p, 0) * coverage(gl_FragCoord.xy);
  vec3 cs = unpremul(s);
  vec3 cb = unpremul(bp);
  vec3 c = (1.0 - bp.a) * cs + bp.a * clamp(blend(uMode, cb, cs), 0.0, 1.0);
  o = vec4(c * s.a + bp.rgb * (1.0 - s.a), s.a + bp.a * (1.0 - s.a));
}`;

/** One adjustment on the composite below, mixed in by the layer's coverage. */
export const ADJUST = `${HEAD}
${MASK}
uniform sampler2D uBack, uCurve;
uniform highp sampler3D uLut;
uniform int uType;
uniform vec2 uDoc;
uniform vec2 uBackSize;
// basic
uniform float uExposure, uBrightness, uContrast, uHighlights, uShadows, uWhites, uBlacks;
uniform float uTemp, uTint, uSat, uVib, uSharp, uVig, uVigMid, uVigFeather, uGrain, uGrainSize;
// levels: inBlack, inWhite, gamma, outBlack, outWhite (0…1 except gamma)
uniform float uLv[5];
// hsl: per range hue / sat / lum shift −1…1 and the range centres in degrees
uniform vec3 uHsl[8];
uniform float uHslC[8];
// colour balance: shadows, midtones, highlights (cyan-red, magenta-green, yellow-blue, −1…1)
uniform vec3 uCb[3];
uniform int uCbKeep;
// black and white: reds, yellows, greens, cyans, blues, magentas (fractions)
uniform float uBw[6];
uniform float uLutN, uLutMix, uSteps, uLevel;

vec4 back(vec2 off) {
  return texture(uBack, (gl_FragCoord.xy + off) / uBackSize);
}
vec3 rgb2hsl(vec3 c) {
  float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b));
  float l = (mx + mn) * 0.5;
  if (mx == mn) return vec3(0.0, 0.0, l);
  float d = mx - mn;
  float s = l > 0.5 ? d / (2.0 - mx - mn) : d / (mx + mn);
  float h = mx == c.r ? (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0)
    : mx == c.g ? (c.b - c.r) / d + 2.0 : (c.r - c.g) / d + 4.0;
  return vec3(h * 60.0, s, l);
}
float hue2rgb(float p, float q, float t) {
  t = fract(t);
  if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t;
  if (t < 0.5) return q;
  if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
  return p;
}
vec3 hsl2rgb(vec3 h) {
  if (h.y <= 0.0) return vec3(h.z);
  float q = h.z < 0.5 ? h.z * (1.0 + h.y) : h.z + h.y - h.z * h.y;
  float p = 2.0 * h.z - q;
  float t = h.x / 360.0;
  return vec3(hue2rgb(p, q, t + 1.0 / 3.0), hue2rgb(p, q, t), hue2rgb(p, q, t - 1.0 / 3.0));
}
float hueDist(float a, float b) { float d = mod(abs(a - b), 360.0); return d > 180.0 ? 360.0 - d : d; }
float hslWeight(float h, int i) {
  float c = uHslC[i];
  bool fwd = mod(h - c + 360.0, 360.0) < 180.0;
  float span = hueDist(fwd ? uHslC[(i + 1) % 8] : uHslC[(i + 7) % 8], c);
  return max(0.0, 1.0 - hueDist(h, c) / span);
}

vec3 basic(vec3 d, vec2 q) {
  if (uSharp > 0.0) {
    float k = max(1.0, uView.z);
    vec3 b = 2.0 * (unpremul(back(vec2(-k, 0))) + unpremul(back(vec2(k, 0)))
      + unpremul(back(vec2(0, -k))) + unpremul(back(vec2(0, k))))
      + unpremul(back(vec2(-k, -k))) + unpremul(back(vec2(k, -k)))
      + unpremul(back(vec2(-k, k))) + unpremul(back(vec2(k, k)));
    d = max(d + uSharp * (d - b / 12.0), 0.0);
  }
  vec3 c = toLinear(d);
  vec3 wb = vec3(1.0 + 0.3 * uTemp, 1.0 - 0.25 * uTint, 1.0 - 0.3 * uTemp);
  c *= exp2(uExposure) * wb / dot(wb, LUMA);
  d = toSrgb(c);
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
  vec2 n = (q / uDoc - 0.5) * 2.0;
  float r = length(n) * 0.7071;
  float r0 = 0.9 * uVigMid;
  d *= 1.0 + 0.8 * uVig * smoothstep(r0, r0 + 0.05 + 0.95 * uVigFeather, r);
  if (uGrain > 0.0) {
    float gn = valueNoise(q / (1.0 + 4.0 * uGrainSize)) - 0.5;
    float m = clamp(dot(d, LUMA), 0.0, 1.0);
    d += gn * uGrain * 0.25 * (0.4 + 2.4 * m * (1.0 - m));
  }
  return d;
}

vec3 adjust(vec3 c, vec2 q) {
  if (uType == 0) return basic(c, q);
  if (uType == 1) {
    vec3 k = clamp(c, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0;
    return vec3(texture(uCurve, vec2(k.r, 0.5)).r, texture(uCurve, vec2(k.g, 0.5)).g,
      texture(uCurve, vec2(k.b, 0.5)).b);
  }
  if (uType == 2) {
    vec3 x = clamp((c - uLv[0]) / max(uLv[1] - uLv[0], 1.0 / 255.0), 0.0, 1.0);
    return uLv[3] + pow(x, vec3(1.0 / uLv[2])) * (uLv[4] - uLv[3]);
  }
  if (uType == 3) {
    vec3 h = rgb2hsl(clamp(c, 0.0, 1.0));
    vec3 shift = vec3(0.0);
    for (int i = 0; i < 8; i++) shift += hslWeight(h.x, i) * uHsl[i];
    // Weighted by saturation so greys stay grey.
    float w = smoothstep(0.0, 0.15, h.y);
    h.x = mod(h.x + 30.0 * shift.x * w + 360.0, 360.0);
    h.y = clamp(h.y * (1.0 + shift.y * w), 0.0, 1.0);
    h.z = clamp(h.z + 0.25 * shift.z * w * h.y * (shift.z > 0.0 ? 1.0 - h.z : h.z) * 4.0, 0.0, 1.0);
    return hsl2rgb(h);
  }
  if (uType == 4) {
    float l = dot(clamp(c, 0.0, 1.0), LUMA);
    float ws = 1.0 - smoothstep(0.0, 0.5, l);
    float wh = smoothstep(0.5, 1.0, l);
    float wm = 1.0 - ws - wh;
    vec3 s = ws * uCb[0] + wm * uCb[1] + wh * uCb[2];
    vec3 r = clamp(c + 0.2 * s, 0.0, 1.0);
    if (uCbKeep == 1) r = clamp(r + (l - dot(r, LUMA)), 0.0, 1.0);
    return r;
  }
  if (uType == 5) {
    vec3 k = clamp(c, 0.0, 1.0);
    float mn = min(k.r, min(k.g, k.b));
    float mx = max(k.r, max(k.g, k.b));
    float mid = k.r + k.g + k.b - mn - mx;
    // Primary = the largest channel; secondary = the mix of the two largest (yellow, cyan, magenta).
    int pr = k.r >= k.g && k.r >= k.b ? 0 : (k.g >= k.b ? 2 : 4);
    int lo = k.r <= k.g && k.r <= k.b ? 0 : (k.g <= k.b ? 1 : 2);
    int sec = lo == 2 ? 1 : (lo == 0 ? 3 : 5);
    float g = mn + (mx - mid) * uBw[pr] + (mid - mn) * uBw[sec];
    return vec3(clamp(g, 0.0, 1.0));
  }
  if (uType == 6) {
    vec3 k = clamp(c, 0.0, 1.0) * ((uLutN - 1.0) / uLutN) + 0.5 / uLutN;
    return mix(c, texture(uLut, k).rgb, uLutMix);
  }
  if (uType == 7) return 1.0 - c;
  if (uType == 8) return floor(clamp(c, 0.0, 1.0) * (uSteps - 1.0) + 0.5) / (uSteps - 1.0);
  if (uType == 9) return vec3(step(uLevel, dot(c, LUMA)));
  return c;
}

void main() {
  vec4 bp = texelFetch(uBack, ivec2(gl_FragCoord.xy), 0);
  if (bp.a <= 0.0) { o = bp; return; }
  vec3 c = bp.rgb / bp.a;
  vec3 a = adjust(c, docAt(gl_FragCoord.xy));
  c = mix(c, a, coverage(gl_FragCoord.xy));
  o = vec4(clamp(c, 0.0, 4.0) * bp.a, bp.a);
}`;

/** Layer filters on a content buffer (premultiplied). */
export const FILTER = `${HEAD}
uniform sampler2D uSrc, uAux;
uniform vec2 uSize;
uniform vec2 uDoc;
uniform int uType;
uniform vec2 uDir;
uniform float uA, uB, uC;
vec4 at(vec2 fc) { return texture(uSrc, fc / uSize); }
void main() {
  vec2 fc = gl_FragCoord.xy;
  vec4 s = texelFetch(uSrc, ivec2(fc), 0);
  if (uType == 0) {
    // Separable Gaussian, sigma uA in buffer pixels; at most 64 taps per side, spread when wider.
    float sigma = max(uA, 0.01);
    float reach = ceil(3.0 * sigma);
    float stride = max(1.0, reach / 64.0);
    vec4 acc = vec4(0.0);
    float wsum = 0.0;
    for (float i = -64.0; i <= 64.0; i += 1.0) {
      float x = i * stride;
      if (abs(x) > reach) continue;
      float w = exp(-0.5 * x * x / (sigma * sigma));
      acc += w * at(fc + uDir * x);
      wsum += w;
    }
    o = acc / wsum;
  } else if (uType == 1) {
    // Unsharp mask: uAux holds the blurred buffer, uA the amount.
    vec4 b = texelFetch(uAux, ivec2(fc), 0);
    o = vec4(clamp(s.rgb + uA * (s.rgb - b.rgb), 0.0, s.a), s.a);
  } else if (uType == 2) {
    vec2 q = docAt(fc);
    ivec2 ip = ivec2(floor(q));
    vec3 n = uB > 0.5 ? vec3(hash(ip, 3u)) : vec3(hash(ip, 3u), hash(ip, 5u), hash(ip, 9u));
    o = vec4(clamp(s.rgb + (n - 0.5) * uA * s.a, 0.0, s.a), s.a);
  } else if (uType == 3) {
    vec2 q = docAt(fc);
    vec2 cell = (floor(q / uA) + 0.5) * uA;
    vec2 f = (cell - uView.xy) * uView.z;
    o = texelFetch(uSrc, ivec2(clamp(f, vec2(0.0), uSize - 1.0)), 0);
  } else if (uType == 4) {
    vec2 n = (docAt(fc) / uDoc - 0.5) * 2.0;
    float r = length(n) * 0.7071;
    float r0 = 0.9 * uB;
    o = vec4(clamp(s.rgb * (1.0 + 0.8 * uA * smoothstep(r0, r0 + 0.05 + 0.95 * uC, r)), 0.0, s.a), s.a);
  } else {
    vec2 q = docAt(fc);
    float gn = valueNoise(q / (1.0 + 4.0 * uB)) - 0.5;
    vec3 d = unpremul(s);
    float m = clamp(dot(d, LUMA), 0.0, 1.0);
    d += gn * uA * 0.25 * (0.4 + 2.4 * m * (1.0 - m));
    o = vec4(clamp(d, 0.0, 1.0) * s.a, s.a);
  }
}`;

/** Screen: the composite over a checkerboard inside the canvas, the pasteboard outside, before/after split. */
export const SCREEN = `${HEAD}
uniform sampler2D uSrc, uBefore;
uniform vec4 uCanvas;
uniform float uSplit;
uniform int uHasBefore;
uniform vec3 uPaste;
void main() {
  ivec2 p = ivec2(gl_FragCoord.x, uCanvas.w - 1.0 - gl_FragCoord.y);
  vec2 q = docAt(vec2(p) + 0.5);
  vec4 c = (uHasBefore == 1 && gl_FragCoord.x < uSplit) ? texelFetch(uBefore, p, 0) : texelFetch(uSrc, p, 0);
  bool inside = q.x >= 0.0 && q.y >= 0.0 && q.x < uCanvas.x && q.y < uCanvas.y;
  vec2 cell = floor(vec2(p) / 8.0);
  vec3 checker = mod(cell.x + cell.y, 2.0) < 1.0 ? vec3(0.42) : vec3(0.34);
  vec3 under = inside ? checker : uPaste;
  vec3 rgb = c.rgb + under * (1.0 - c.a);
  if (!inside) rgb = mix(uPaste, rgb, 0.25);
  ivec2 f = ivec2(gl_FragCoord.xy);
  rgb += (hash(f, 7u) + hash(f, 11u) - 1.0) / 255.0;
  o = vec4(clamp(rgb, 0.0, 1.0), 1.0);
}`;

/** Export: straight alpha, dithered to 8 bits. */
export const OUTPUT = `${HEAD}
uniform sampler2D uSrc;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 c = texelFetch(uSrc, p, 0);
  vec3 rgb = unpremul(c);
  vec2 q = floor(docAt(gl_FragCoord.xy));
  rgb += (hash(ivec2(q), 7u) + hash(ivec2(q), 11u) - 1.0) / 255.0;
  o = vec4(clamp(rgb, 0.0, 1.0), clamp(c.a, 0.0, 1.0));
}`;
