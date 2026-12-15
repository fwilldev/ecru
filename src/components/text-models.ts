/** Display names of model makers, keyed by the lower-case alphanumeric form of an id prefix or family. */
const MAKERS: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  deepseek: "DeepSeek",
  deepseekai: "DeepSeek",
  mistral: "Mistral",
  mistralai: "Mistral",
  meta: "Meta",
  metallama: "Meta",
  qwen: "Qwen",
  alibaba: "Alibaba",
  xai: "xAI",
  spacexai: "xAI",
  moonshot: "Moonshot",
  moonshotai: "Moonshot",
  zhipu: "Zhipu",
  zhipuai: "Zhipu",
  zai: "Zhipu",
  zaiorg: "Zhipu",
  minimax: "MiniMax",
  bytedance: "ByteDance",
  blackforestlabs: "Black Forest Labs",
  nvidia: "NVIDIA",
  microsoft: "Microsoft",
  amazon: "Amazon",
  cohere: "Cohere",
  perplexity: "Perplexity",
  nousresearch: "Nous Research",
  openrouter: "OpenRouter",
  stabilityai: "Stability AI",
  ai21: "AI21",
  ibm: "IBM",
  ibmgranite: "IBM",
};

/** Makers recognised in ids and names without a `maker/` prefix; the first match wins. */
const PATTERNS: [RegExp, string][] = [
  [/claude/, "Anthropic"],
  [/gpt|\bo[134]\b|davinci/, "OpenAI"],
  [/gemini|gemma/, "Google"],
  [/deepseek/, "DeepSeek"],
  [/llama/, "Meta"],
  [/qwen|qwq/, "Qwen"],
  [/mistral|codestral|mixtral|ministral|pixtral|devstral|magistral/, "Mistral"],
  [/grok/, "xAI"],
  [/kimi|moonshot/, "Moonshot"],
  [/\bglm/, "Zhipu"],
  [/minimax/, "MiniMax"],
  [/\bphi-?\d/, "Microsoft"],
  [/command-r/, "Cohere"],
  [/sonar/, "Perplexity"],
];

export const OTHER_MAKER = "Other";

/** Group heading for a maker or family key: the known spelling, else title case ("nano-banana" → "Nano Banana"). */
export function makerName(raw: string): string {
  const known = MAKERS[raw.toLowerCase().replace(/[^a-z0-9]/g, "")];
  if (known) return known;
  // A spelling with capitals is deliberate ("FLUX", "Local workflows").
  if (/[A-Z]/.test(raw)) return raw;
  return raw
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/** The maker of a text model: the id's `maker/` prefix, else a known name in id or name, else "Other". */
export function makerOf(id: string, name = ""): string {
  const prefix = id.includes("/") ? id.split("/")[0] : "";
  if (prefix) return makerName(prefix);
  const text = `${id} ${name}`.toLowerCase();
  return PATTERNS.find(([re]) => re.test(text))?.[1] ?? OTHER_MAKER;
}

const perMillion = (usdPerToken: number) => {
  // Rounded first: 0.000003 * 1e6 is 3.0000000000000004.
  const v = Math.round(usdPerToken * 1e10) / 1e4;
  return `$${Number.isInteger(v) ? v : v.toFixed(v < 0.1 ? 3 : 2)}`;
};

/** "$3 / $15": input / output USD per 1M tokens from per-token prices; undefined without a price. */
export const tokenPrice = (price?: [number, number] | null) =>
  price ? `${perMillion(price[0])} / ${perMillion(price[1])}` : undefined;
