/**
 * Text model variants: hosts and re-uploaders publish the same model under many ids
 * ("lyber/deepseek-v4.1-flash-1017-abliterated:thinking"). `baseModel` splits an id or a display
 * name into the base model and what makes this one a variant, by name matching only (no curated
 * list). What stays in the base key is what makes a different model: "Flash" vs "Pro", sizes
 * ("9b"), "vision", "terminus", and a second model name inside (distills and merges).
 */

export interface VariantFacets {
  /** Date or snapshot tag: "1017", "20260423", "2025-08-13". */
  snapshot?: string;
  thinking?: boolean;
  /** The word the publisher used. */
  uncensored?: "uncensored" | "abliterated" | "heretic";
  tee?: boolean;
  preview?: boolean;
  /** A moving alias ("-latest", "~…"). */
  latest?: boolean;
  /** Quantisation or a re-packing: "fp8", "q4_k_m", "lossless-csf". */
  quant?: string;
  /** Re-uploader or host when it is not the maker: "lyber", "Lyber". */
  publisher?: string;
  /** Other provider tags (`:free`, `:non-zdr`). */
  tags?: string[];
}

export interface BaseModel {
  /** Lower-case identity of the base model; equal keys = same model. */
  key: string;
  /** The input without its variant parts, original casing (a display name for names). */
  name: string;
  facets: VariantFacets;
  /** Any facet set. */
  variant: boolean;
}

/** Id prefixes that name the maker itself, so they are no publisher. */
const MAKERS = new Set([
  "deepseek",
  "deepseek-ai",
  "qwen",
  "alibaba",
  "z-ai",
  "zai",
  "zai-org",
  "zhipu",
  "zhipuai",
  "thudm",
  "moonshotai",
  "moonshot",
  "kimi",
  "meta-llama",
  "meta",
  "mistralai",
  "mistral",
  "anthropic",
  "openai",
  "google",
  "x-ai",
  "xai",
  "spacexai",
  "minimax",
  "minimaxai",
  "cohere",
  "amazon",
  "microsoft",
  "nvidia",
  "ibm-granite",
  "ai21",
  "perplexity",
  "baidu",
  "bytedance",
  "bytedance-seed",
  "tencent",
  "stepfun",
  "nousresearch",
]);

/** Words in brackets that describe the model, not who published it: "(Fast)", "(Free)". */
const QUALIFIERS = new Set([
  "fast",
  "turbo",
  "mini",
  "highspeed",
  "original",
  "free",
  "beta",
  "nitro",
  "online",
  "extended",
  "floor",
  "exacto",
  "non-zdr",
]);

const QUANT =
  /[-_ .](q\d(?:_k)?(?:_[a-z]+)?|iq\d_\w+|fp8|fp16|bf16|int4|int8|w4a16|w8a8|awq|gptq|gguf|mlx|exl2|nf4|\d+bit)(?=$|[-_ ])/gi;

/** Applies a facet word; false when the word is part of the model. */
function facetWord(w: string, f: VariantFacets): boolean {
  const lw = w.toLowerCase();
  if (lw === "thinking") f.thinking = true;
  else if (lw === "uncensored" || lw === "unc") f.uncensored ??= "uncensored";
  else if (lw === "abliterated" || lw === "heretic") f.uncensored ??= lw;
  else if (lw === "tee") f.tee = true;
  else if (lw === "preview" || lw === "exp" || lw === "experimental") f.preview = true;
  else if (lw === "latest") f.latest = true;
  else return false;
  return true;
}

const keyOf = (words: string[]) =>
  words
    .join(" ")
    .toLowerCase()
    // "qwen3.5" = "Qwen 3.5", "v4.1" = "V4.1"
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/(?<!\d)\.|\.(?!\d)/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => (/^\d+(\.\d+)+$/.test(t) ? t.replace(/(\.0)+$/, "") : t))
    .join(" ");

export function baseModel(input: string): BaseModel {
  const f: VariantFacets = {};
  const tags: string[] = [];
  let s = input.trim();
  if (s.startsWith("~")) {
    f.latest = true;
    s = s.slice(1);
  }
  // "DeepSeek: DeepSeek V4.1 Flash" (OpenRouter names).
  s = s.replace(/^[^:/()]{1,40}:\s+/, "");
  s = s.replace(/@[\w.-]+$/, "");
  for (let m = /:([\w.-]+)$/.exec(s); m; m = /:([\w.-]+)$/.exec(s)) {
    if (!facetWord(m[1] ?? "", f)) tags.push((m[1] ?? "").toLowerCase());
    s = s.slice(0, m.index);
  }
  // Name form: "(Lyber)", "(April preview, Thinking)", "(Fast)".
  const kept: string[] = [];
  s = s.replace(/\(([^)]*)\)/g, (_, inner: string) => {
    for (const part of inner
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean)) {
      const words = part.split(/\s+/);
      const facets = words.filter((w) => facetWord(w, f));
      if (facets.length) continue;
      if (words.length === 1 && QUALIFIERS.has(part.toLowerCase())) kept.push(part);
      else if (words.length === 1 && !/\d/.test(part)) f.publisher ??= part;
    }
    return " ";
  });
  const slash = /^([\w.-]+)\/(.+)$/.exec(s);
  if (slash && !/\s/.test(slash[1] ?? "")) {
    const prefix = slash[1] ?? "";
    if (prefix.toLowerCase() === "tee") f.tee = true;
    else if (!MAKERS.has(prefix.toLowerCase())) f.publisher ??= prefix;
    s = (slash[2] ?? "").split("/").at(-1) ?? "";
  }
  s = s.replace(QUANT, (_, q: string) => {
    f.quant = q.toLowerCase();
    return "";
  });
  s = s.replace(/[-_ ]lossless(?:[-_][a-z0-9]+)*$/i, (m) => {
    f.quant = m.slice(1).toLowerCase();
    return "";
  });
  // "claude-opus-5-5" = "claude-opus-5.5"
  s = s.replace(/(^|[^\d.])(\d)-(\d)(?=$|[-_ ])/g, "$1$2.$3");
  const words = s.split(/[-_\s]+/).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i] ?? "";
    if (
      i > 0 &&
      /^\d{4}$/.test(w) &&
      /^\d{2}$/.test(words[i + 1] ?? "") &&
      /^\d{2}$/.test(words[i + 2] ?? "")
    ) {
      f.snapshot ??= `${w}-${words[i + 1]}-${words[i + 2]}`;
      i += 2;
    } else if (i > 0 && /^(\d{4}|\d{8})$/.test(w)) f.snapshot ??= w;
    else if (!facetWord(w, f)) out.push(w);
  }
  out.push(...kept);
  if (tags.length) f.tags = tags;
  return { key: keyOf(out), name: out.join(" "), facets: f, variant: Object.keys(f).length > 0 };
}
