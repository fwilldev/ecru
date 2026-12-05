import type { Asset } from "./assets";

/** Canned prompt-AI output for the prototype. Phase 6 streams real LLM responses through the Rust core. */

const DESCRIBE: Record<string, string> = {
  portrait:
    "A lone figure in profile against a saturated backdrop, face in deep shadow, a thin rim of colored light tracing the jaw and shoulder. Soft haze, low key, shallow depth of field.",
  city: "A dense skyline at dusk, towers as dark silhouettes, scattered warm windows, a violet haze over the rooftops and a wet reflective street at the bottom of the frame.",
  texture:
    "Diagonal streaks of rain on cold glass, cool blue palette, out-of-focus light behind, fine grain. Calm, abstract, works as a style reference.",
  product:
    "A single glass bottle on a low plinth, soft top light, long gentle shadow, clean seamless backdrop, warm neutral palette. Minimal editorial still life.",
  landscape:
    "Layered mountain ridges dissolving into mist, a small pale moon high in the frame, cold teal palette, quiet and wide.",
  abstract:
    "Warm out-of-focus light fields, amber and rust tones, soft bokeh shapes overlapping, gentle vignette.",
};

export function enhance(prompt: string): string {
  const base = prompt.trim().replace(/\.$/, "");
  return `${base || "A quiet cinematic moment"}. Motivated key light from camera left, subtle atmospheric haze, 35 mm lens at f/2, shallow depth of field, gentle film grain, restrained teal and amber palette, slow and deliberate camera movement.`;
}

export function describe(asset: Asset | undefined): string {
  const kind = asset?.theme.split("-")[0] ?? "abstract";
  return DESCRIBE[kind] ?? DESCRIBE.abstract ?? "";
}

export function shotList(prompt: string): string {
  const idea = prompt.trim().replace(/\.$/, "") || "the scene";
  return [
    `1. Wide establishing shot: ${idea}, static camera, 4 s.`,
    "2. Medium shot: slow dolly in towards the subject, rain in the foreground, 3 s.",
    "3. Close-up: detail of the face lit by the sign, shallow focus, 2 s.",
    "4. Insert: reflections rippling in a puddle, top-down, 2 s.",
  ].join("\n");
}

/** Streams `text` word by word; returns a cancel function. */
export function stream(text: string, onText: (partial: string) => void, onDone: () => void) {
  const words = text.split(/(\s+)/);
  let i = 0;
  const id = setInterval(() => {
    i = Math.min(words.length, i + 2);
    onText(words.slice(0, i).join(""));
    if (i >= words.length) {
      clearInterval(id);
      onDone();
    }
  }, 28);
  return () => clearInterval(id);
}

export const SAMPLE_LORAS = [
  {
    name: "Halation Film v2",
    ref: "https://huggingface.co/ecru-samples/halation-film-v2",
    family: "wan2.5",
    theme: "abstract-amber",
  },
  {
    name: "Rain Streaks",
    ref: "https://huggingface.co/ecru-samples/rain-streaks",
    family: "wan2.5",
    theme: "texture-ice",
  },
  {
    name: "Analog Portrait",
    ref: "https://huggingface.co/ecru-samples/analog-portrait",
    family: "z-image",
    theme: "portrait-red",
  },
  {
    name: "Soft Product Light",
    ref: "https://huggingface.co/ecru-samples/soft-product",
    family: "z-image",
    theme: "product-cream",
  },
  {
    name: "Flux Grain",
    ref: "https://huggingface.co/ecru-samples/flux-grain",
    family: "flux.1",
    theme: "landscape-ice",
  },
];
