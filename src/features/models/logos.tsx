import { cx } from "../../components";

/** Brand marks copied unmodified from the landing page (`docs/logos.md`), drawn single-colour via mask. */
const FILES = import.meta.glob<string>("../../assets/logos/*.{svg,png}", {
  eager: true,
  query: "?url",
  import: "default",
});
const URLS: Record<string, string> = Object.fromEntries(
  Object.entries(FILES).map(([path, url]) => [path.replace(/^.*\/([^/]+)\.\w+$/, "$1"), url]),
);

/** Provider package id → logo file, where they differ. */
const PROVIDER_FILE: Record<string, string> = {
  "comfyui-local": "comfyui",
  ltx: "lightricks",
  "claude-code": "anthropic",
  chatgpt: "openai",
  byteplus: "bytedance",
};

/** Maker (display name) → logo file. */
const MAKER_FILE: Record<string, string> = {
  ByteDance: "bytedance",
  Google: "gemini",
  OpenAI: "openai",
  "Black Forest Labs": "bfl",
  Alibaba: "alibaba",
  Qwen: "alibaba",
  Kling: "kling",
  MiniMax: "minimax",
  xAI: "xai",
  Recraft: "recraft",
  Ideogram: "ideogram",
  Luma: "luma",
  Runway: "runway",
  Vidu: "vidu",
  PixVerse: "pixverse",
  Lightricks: "lightricks",
  Anthropic: "anthropic",
  DeepSeek: "deepseek",
  Mistral: "mistral",
};

/** Model families with a mark of their own (the landing shows Nano Banana and Veo this way). */
const MODEL_FILE: [RegExp, string][] = [
  [/nano banana/i, "nanobanana"],
  [/\bveo\b/i, "deepmind"],
  [/flux/i, "flux"],
];

export const providerLogo = (id: string) => URLS[PROVIDER_FILE[id] ?? id];

export const makerLogo = (maker: string, model = "") =>
  URLS[MODEL_FILE.find(([re]) => re.test(model))?.[1] ?? MAKER_FILE[maker] ?? ""];

/** A mark in `currentColor`; nothing when there is none (the name next to it stands alone, never an invented logo). */
export function Logo({ src, className }: { src?: string; className?: string }) {
  if (!src) return null;
  return (
    <span
      className={cx("brand-logo", className)}
      aria-hidden
      style={{ maskImage: `url("${src}")`, WebkitMaskImage: `url("${src}")` }}
    />
  );
}
