#!/usr/bin/env node
// Renders the bundled placeholder media for the Studio prototype into public/sample/.
// Abstract, deterministic art (same generator as design/mockup) rasterized with Playwright,
// plus short MP4 clips panned over a still with ffmpeg. Usage: node scripts/gen-sample-media.mjs
/* global document, Image */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const root = join(import.meta.dirname, "..", "public", "sample");
const THEMES = [
  "portrait-neon",
  "portrait-red",
  "city-neon",
  "city-dusk",
  "texture-ice",
  "product-cream",
  "product-amber",
  "landscape-teal",
  "landscape-ice",
  "abstract-amber",
];
const RATIOS = { "16x9": 16 / 9, "9x16": 9 / 16, "1x1": 1, "3x4": 3 / 4 };
const VIDEOS = [
  ["city-dusk", "16x9"],
  ["city-neon", "16x9"],
  ["landscape-teal", "16x9"],
  ["portrait-neon", "9x16"],
];

// Runs in the browser: returns base64 WebP/PNG of the abstract placeholder.
function render({ kind, pal, ratio, seed, long, type }) {
  const PALETTES = {
    neon: ["#1a0b2e", "#3b0f4f", "#ff4f8b", "#08061a"],
    teal: ["#0b2a33", "#14505c", "#5fd4c4", "#04161a"],
    amber: ["#2b1408", "#6a3212", "#ffb35c", "#120703"],
    dusk: ["#2a2540", "#7a5277", "#f5a97f", "#16121f"],
    cream: ["#e4d6bb", "#b59c78", "#fff6e2", "#5a4632"],
    red: ["#2a0a0a", "#6b1717", "#ff6b4a", "#100303"],
    ice: ["#1c2733", "#506a84", "#dcebf7", "#0b1219"],
  };
  const rng = (s) => {
    let a = s >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const p = PALETTES[pal];
  const r = rng(seed);
  const h = 400;
  const w = Math.round(h * ratio);
  const s = Math.min(w, h);
  let body = "";
  if (kind === "portrait") {
    const cx = w * (0.42 + r() * 0.16);
    const bw = Math.min(w * 0.42, h * 0.32);
    body += `<path d="M${cx - bw} ${h} C${cx - bw * 0.86} ${h * 0.66} ${cx - bw * 0.48} ${h * 0.6} ${cx} ${h * 0.6} C${cx + bw * 0.48} ${h * 0.6} ${cx + bw * 0.86} ${h * 0.66} ${cx + bw} ${h} Z" fill="${p[3]}"/>`;
    body += `<ellipse cx="${cx}" cy="${h * 0.4}" rx="${s * 0.12 * (h / s) ** 0.5}" ry="${h * 0.155}" fill="${p[3]}"/>`;
    body += `<path d="M${cx + h * 0.1} ${h * 0.3} A${h * 0.12} ${h * 0.155} 0 0 1 ${cx + h * 0.06} ${h * 0.53}" stroke="${p[2]}" stroke-width="5" fill="none" opacity=".85"/>`;
  } else if (kind === "city") {
    let x = -10;
    while (x < w) {
      const bw = 30 + r() * 70;
      const bh = h * (0.25 + r() * 0.5);
      body += `<rect x="${x}" y="${h - bh}" width="${bw}" height="${bh}" fill="${p[3]}" opacity="${0.75 + r() * 0.25}"/>`;
      for (let i = 0; i < 6; i++) {
        if (r() > 0.45)
          body += `<rect x="${x + 6 + r() * (bw - 14)}" y="${h - bh + 10 + r() * (bh - 20)}" width="4" height="7" fill="${p[2]}" opacity="${0.4 + r() * 0.6}"/>`;
      }
      x += bw + 4;
    }
    body += `<rect x="0" y="${h * 0.86}" width="${w}" height="${h * 0.14}" fill="${p[2]}" opacity=".12"/>`;
  } else if (kind === "texture") {
    for (let i = 0; i < 90 * ratio + 40; i++) {
      const x = r() * w * 1.2;
      const y = r() * h;
      const l = 20 + r() * 70;
      body += `<line x1="${x}" y1="${y}" x2="${x - l * 0.3}" y2="${y + l}" stroke="${p[2]}" stroke-width="${0.6 + r() * 1.4}" opacity="${0.12 + r() * 0.35}"/>`;
    }
  } else if (kind === "product") {
    const cx = w * 0.5;
    const u = Math.min(h, w * 1.4);
    body += `<rect x="0" y="${h * 0.68}" width="${w}" height="${h * 0.32}" fill="${p[1]}" opacity=".55"/>`;
    body += `<ellipse cx="${cx}" cy="${h * 0.79}" rx="${u * 0.2}" ry="${u * 0.035}" fill="${p[3]}" opacity=".45"/>`;
    body += `<rect x="${cx - u * 0.11}" y="${h * 0.79 - u * 0.45}" width="${u * 0.22}" height="${u * 0.45}" fill="${p[3]}"/>`;
    body += `<rect x="${cx - u * 0.045}" y="${h * 0.79 - u * 0.57}" width="${u * 0.09}" height="${u * 0.13}" fill="${p[3]}"/>`;
    body += `<rect x="${cx - u * 0.085}" y="${h * 0.79 - u * 0.41}" width="${u * 0.02}" height="${u * 0.36}" fill="${p[2]}" opacity=".7"/>`;
  } else if (kind === "landscape") {
    for (let i = 0; i < 4; i++) {
      const base = h * (0.45 + i * 0.13);
      let d = `M0 ${h} L0 ${base}`;
      for (let x = 0; x <= w; x += w / 8) d += ` L${x} ${base - r() * h * 0.16}`;
      d += ` L${w} ${h} Z`;
      body += `<path d="${d}" fill="${p[3]}" opacity="${0.35 + i * 0.2}"/>`;
    }
    body += `<circle cx="${w * (0.2 + r() * 0.6)}" cy="${h * 0.28}" r="${s * 0.07}" fill="${p[2]}" opacity=".9"/>`;
  } else {
    for (let i = 0; i < 6; i++) {
      body += `<circle cx="${r() * w}" cy="${r() * h}" r="${s * (0.1 + r() * 0.35)}" fill="${p[i % 2 ? 2 : 1]}" opacity="${0.18 + r() * 0.4}" filter="url(#b)"/>`;
    }
  }
  const gx = r() * w;
  const gy = r() * h * 0.6;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
<defs>
<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${p[0]}"/><stop offset="1" stop-color="${p[1]}"/></linearGradient>
<radialGradient id="l" cx="${gx}" cy="${gy}" r="${h * 0.7}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${p[2]}" stop-opacity=".55"/><stop offset="1" stop-color="${p[2]}" stop-opacity="0"/></radialGradient>
<radialGradient id="v" cx=".5" cy=".5" r=".75"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".55"/></radialGradient>
<filter id="b"><feGaussianBlur stdDeviation="${s * 0.06}"/></filter>
<filter id="n"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="${seed}"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .5 0"/></filter>
</defs>
<rect width="${w}" height="${h}" fill="url(#g)"/>
<rect width="${w}" height="${h}" fill="url(#l)"/>
${body}
<rect width="${w}" height="${h}" fill="url(#v)"/>
<rect width="${w}" height="${h}" filter="url(#n)" opacity=".14"/>
</svg>`;
  const scale = long / Math.max(w, h);
  const cw = Math.round(w * scale);
  const ch = Math.round(h * scale);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = cw;
      c.height = ch;
      c.getContext("2d").drawImage(img, 0, 0, cw, ch);
      resolve(c.toDataURL(type, 0.82).split(",")[1]);
    };
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  });
}

for (const d of ["img", "thumb", "video"]) mkdirSync(join(root, d), { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage();
const save = async (file, opts) =>
  writeFileSync(file, Buffer.from(await page.evaluate(render, opts), "base64"));

let seed = 4100;
for (const theme of THEMES) {
  const [kind, pal] = theme.split("-");
  for (const [rk, ratio] of Object.entries(RATIOS)) {
    seed += 17;
    const base = { kind, pal, ratio, seed, type: "image/webp" };
    await save(join(root, "img", `${theme}-${rk}.webp`), { ...base, long: 1024 });
    await save(join(root, "thumb", `${theme}-${rk}.webp`), { ...base, long: 320 });
  }
}

const tmp = mkdtempSync(join(tmpdir(), "ecru-media-"));
for (const [theme, rk] of VIDEOS) {
  const [kind, pal] = theme.split("-");
  const still = join(tmp, `${theme}.png`);
  await save(still, { kind, pal, ratio: RATIOS[rk], seed: 9000, long: 1600, type: "image/png" });
  const size = rk === "16x9" ? "640x360" : "360x640";
  // 4 s slow push-in, 24 fps, H.264 baseline-friendly for every webview.
  execFileSync("ffmpeg", [
    "-y",
    "-loglevel",
    "error",
    "-loop",
    "1",
    "-i",
    still,
    "-vf",
    `zoompan=z='1+0.0018*on':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=96:s=${size}:fps=24,format=yuv420p`,
    "-frames:v",
    "96",
    "-c:v",
    "libx264",
    "-crf",
    "30",
    "-preset",
    "slow",
    "-movflags",
    "+faststart",
    "-an",
    join(root, "video", `${theme}-${rk}.mp4`),
  ]);
}
rmSync(tmp, { recursive: true, force: true });
await browser.close();
