/**
 * Templates in the browser preview (no core): starters, one sample brand kit and a simplified
 * expansion, so the Templates tab and template plans in the chat can be seen and screenshotted.
 * The real expansion and validation are in src-tauri/src/templates.rs.
 */
import { actions, getState } from "../../data/store";
import logo from "../../assets/ecru-logo-cream.svg";
import type { ChatPlan, PlanStepArgs } from "../chat/api";
import { SAMPLE_CATALOG, offerKey } from "../../data/catalog";
import type { LocalOp } from "../editor/localEdit";
import type { Brand, Template, TemplateRunRequest, Vars } from "./api";

/** The chat mock's logo id (`backend.ts`), added to the sample library once. */
export const MOCK_LOGO = "sample-logo";

function ensureLogo() {
  if (getState().assets.some((a) => a.id === MOCK_LOGO)) return;
  const src = getState().assets.find((a) => a.status === "done" && a.kind === "image");
  if (!src) return;
  actions.addAssets([
    {
      ...src,
      id: MOCK_LOGO,
      jobId: MOCK_LOGO,
      kind: "svg",
      prompt: "Ecru logo",
      modelName: "Import",
      media: { thumb: logo, full: logo },
      aspect: 3,
    },
  ]);
}

const post = (fit: string): PlanStepArgs[] => [
  {
    action: "local_edit",
    label: "Layout",
    source: "{{slot:image}}",
    ops: [
      { id: "canvas", op: "canvas", fit, background: "blur" } as unknown as LocalOp,
      {
        id: "scrim",
        op: "shape",
        anchor: "bottom",
        w_pct: 100,
        h_pct: 38,
        gradient: { from: "transparent", to: "rgba(0,0,0,0.7)", direction: "bottom" },
      },
      {
        id: "headline",
        op: "text",
        text: "{{slot:headline}}",
        style: "headline",
        anchor: "bottom-left",
        max_width_pct: 70,
        margin_pct: 6,
        fit: true,
        max_height_pct: 26,
      } as unknown as LocalOp,
      {
        id: "logo",
        op: "overlay_image",
        asset: "{{brand.logo.dark}}",
        anchor: "bottom-right",
        width_pct: 14,
        margin_pct: 5,
      },
    ],
  },
];

const base = {
  description: "",
  brand_id: null,
  caption_hint: "",
  preview_asset_id: null,
  created_at: 0,
  updated_at: 0,
};
const imageSlots = [
  { key: "image", label: "Image", type: "image" as const, required: true },
  { key: "headline", label: "Headline", type: "text" as const, required: false },
];

let templates: Template[] = [
  {
    ...base,
    id: "starter-ig-post",
    starter: "starter-ig-post",
    name: "Instagram post 4:5",
    description: "Portrait post with a headline over a dark fade and the logo bottom right.",
    kind: "image",
    width: 1080,
    height: 1350,
    brand_id: "mock-brand",
    slots: imageSlots,
    steps: post("cover"),
    caption_hint: "Instagram caption: one or two sentences, then 5 to 8 hashtags.",
  },
  {
    ...base,
    id: "starter-ig-square",
    starter: "starter-ig-square",
    name: "Instagram square",
    description: "Square post with a headline over a dark fade and the logo bottom right.",
    kind: "image",
    width: 1080,
    height: 1080,
    slots: imageSlots,
    steps: post("cover"),
  },
  {
    ...base,
    id: "starter-story",
    starter: "starter-story",
    name: "Story 9:16",
    description: "The image fits on a blurred copy of itself, headline on top, logo at the bottom.",
    kind: "image",
    width: 1080,
    height: 1920,
    slots: imageSlots,
    steps: post("contain"),
  },
  {
    ...base,
    id: "starter-reel",
    starter: "starter-reel",
    name: "Reel / video overlay 9:16",
    description: "A video reframed to 9:16 with a headline and the logo, for the whole clip.",
    kind: "video",
    width: 1080,
    height: 1920,
    slots: [
      { key: "video", label: "Video", type: "video", required: true },
      { key: "headline", label: "Headline", type: "text", required: false },
    ],
    steps: post("cover").map((s) => ({ ...s, source: "{{slot:video}}" })),
  },
  {
    ...base,
    id: "starter-product-shot",
    starter: "starter-product-shot",
    name: "Product shot",
    description:
      "The product placed in a chosen scene by an image edit model, unchanged, with the logo.",
    kind: "image",
    width: 1080,
    height: 1350,
    brand_id: "mock-brand",
    slots: [
      { key: "product", label: "Product image", type: "image", required: true },
      { key: "name", label: "Product name", type: "text", required: false },
      {
        key: "scene",
        label: "Scene",
        type: "choice",
        required: true,
        default: "Marble",
        choices: ["Studio white", "Marble", "Wood table", "Outdoor lifestyle", "Gradient backdrop"],
        prompts: {
          "Studio white": "on a seamless pure white studio background",
          Marble: "on a polished white marble surface, soft window light",
          "Wood table": "on a warm natural wooden table, soft daylight",
          "Outdoor lifestyle": "outdoors in a natural lifestyle setting, golden-hour sunlight",
          "Gradient backdrop": "in front of a smooth colour gradient studio backdrop",
        },
      },
      {
        key: "cutout",
        label: "Cut out the product first",
        type: "choice",
        required: true,
        default: "No",
        choices: ["No", "Yes"],
      },
    ],
    steps: [
      {
        action: "generate",
        label: "Cut out",
        task: "remove-background",
        if: "{{slot:cutout}}",
        references: ["{{slot:product}}"],
      } as PlanStepArgs,
      {
        action: "generate",
        label: "Product in the scene",
        task: "image-to-image",
        references: ["{{step:1}}"],
        aspect_hint: "{{format.aspect}}",
        prompt:
          "Professional commercial product photograph of the exact product from the first reference image ({{slot:name}}). Keep the product completely unchanged. Place it {{slot:scene.prompt}}. {{brand.style}}. No added text.",
      },
      {
        action: "local_edit",
        label: "Layout",
        source: "{{step:2}}",
        ops: [
          { id: "canvas", op: "canvas", fit: "cover" } as unknown as LocalOp,
          {
            id: "logo",
            op: "overlay_image",
            asset: "{{brand.logo}}",
            anchor: "bottom-right",
            width_pct: 14,
            margin_pct: 4,
          },
        ],
      },
    ],
  },
];

let brands: Brand[] = [
  {
    id: "mock-brand",
    name: "Ecru Studio",
    handle: "@ecru.studio",
    logos: { default: MOCK_LOGO, dark: MOCK_LOGO },
    colors: { primary: "wheat", secondary: "tan", text: "white", background: "black" },
    fonts: ["fraunces", "inter"],
    text_styles: {
      headline: {
        font: "fraunces",
        weight: 700,
        size_pct: 7,
        color: "white",
        line_height: 1.05,
        shadow: true,
      },
      body: { font: "inter", weight: 500, size_pct: 3.6, color: "white", line_height: 1.3 },
      caption: {
        font: "inter",
        weight: 600,
        size_pct: 2.4,
        color: "wheat",
        uppercase: true,
        letter_spacing: 0.08,
      },
    },
    style_phrase: "warm film look, soft grain",
    style_refs: [],
    logo_placement: {},
    created_at: 0,
    updated_at: 0,
  },
];

const DEFAULT_STYLE = {
  font: "archivo",
  weight: 800,
  size_pct: 6.5,
  color: "white",
  line_height: 1.05,
  shadow: true,
};

/** Simplified `templates::expand`: slots, brand placeholders, text styles, overrides, batches. */
export function mockExpand(
  t: Template,
  vars: Vars,
  brandKey?: string | null,
  overrides: Record<string, unknown> = {},
): PlanStepArgs[] {
  const b = brands.find((x) => x.id === (brandKey ?? t.brand_id) || x.name === brandKey);
  const fmt = overrides.format as { width: number; height: number } | undefined;
  const [W, H] = [fmt?.width ?? t.width, fmt?.height ?? t.height];
  const batchKey = Object.keys(vars).find((k) => Array.isArray(vars[k]));
  const items = batchKey ? (vars[batchKey] as string[]) : [""];
  const out: PlanStepArgs[] = [];
  for (const item of items) {
    const values: Record<string, string> = {};
    for (const s of t.slots) {
      const v = s.key === batchKey ? item : vars[s.key];
      values[s.key] = typeof v === "string" ? v : (s.default ?? "");
    }
    const resolve = (p: string): string => {
      if (p.startsWith("step:")) return `{{${p}}}`;
      if (p.startsWith("slot:") && p.endsWith(".prompt")) {
        const k = p.slice(5, -7);
        return t.slots.find((s) => s.key === k)?.prompts?.[values[k] ?? ""] ?? "";
      }
      if (p.startsWith("slot:")) return values[p.slice(5)] ?? "";
      if (p === "format.aspect")
        return W > H ? "16:9" : W === H ? "1:1" : H / W > 1.5 ? "9:16" : "4:5";
      if (p.startsWith("brand.logo"))
        return (p.endsWith("dark") ? b?.logos.dark : undefined) ?? b?.logos.default ?? "";
      if (p.startsWith("brand.color.")) return b?.colors[p.slice(12)] ?? "white";
      if (p === "brand.style") return b?.style_phrase ?? "";
      if (p === "brand.handle") return b?.handle ?? "";
      return "";
    };
    const fill = (v: unknown): unknown =>
      typeof v === "string"
        ? v.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, p: string) => resolve(p))
        : Array.isArray(v)
          ? v.map(fill).filter((x) => x !== "")
          : v && typeof v === "object"
            ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]))
            : v;
    const base = out.length;
    const map: (number | string)[] = [];
    const kept: PlanStepArgs[] = [];
    t.steps.forEach((orig, j) => {
      const patch = overrides[`step:${j + 1}`];
      const st = {
        ...orig,
        ...(patch && typeof patch === "object" ? patch : {}),
      } as PlanStepArgs & {
        if?: string;
      };
      const ops = (st.ops ?? []).map((o) => {
        let op = { ...o } as Record<string, unknown>;
        if (op.op === "canvas") Object.assign(op, { width: W, height: H });
        const lp = typeof op.id === "string" ? overrides[op.id] : undefined;
        if (lp && typeof lp === "object") op = { ...op, ...lp };
        if (op.op === "text" && typeof op.style === "string") {
          const style = b?.text_styles[op.style] ?? DEFAULT_STYLE;
          delete op.style;
          op = { ...style, ...op };
        }
        return fill(op) as LocalOp;
      });
      const filled = fill({ ...st, ops: undefined }) as PlanStepArgs & { if?: string };
      if ("if" in filled && /^(|no|false|off|none|0)$/i.test(String(filled.if ?? ""))) {
        map.push(filled.references?.[0] ?? filled.source ?? "");
        return;
      }
      delete filled.if;
      if (st.ops)
        filled.ops = ops.filter((o) =>
          o.op === "overlay_image" ? !!o.asset : o.op === "text" ? !!o.text.trim() : true,
        );
      if (filled.action === "generate") {
        filled.template_step = j + 1;
        filled.prompt = filled.prompt
          ?.replace(/\(\s*\)/g, "")
          .replace(/\s+([.,])/g, "$1")
          .replace(/\.\s*\./g, ".");
        filled.model ??= mockModel(filled.task ?? "image-to-image");
      }
      kept.push(filled);
      map.push(base + kept.length);
    });
    const remap = (v: unknown): unknown =>
      typeof v === "string"
        ? v.replace(/^\{\{step:(\d+)\}\}$/, (m, n: string) => {
            const to = map[Number(n) - 1];
            return typeof to === "number" ? `{{step:${to}}}` : (to ?? m);
          })
        : Array.isArray(v)
          ? v.map(remap)
          : v && typeof v === "object"
            ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, remap(x)]))
            : v;
    out.push(...kept.map((k) => remap(k) as PlanStepArgs));
  }
  return out;
}

const TASK_OF: Record<string, string> = {
  "text-to-image": "t2i",
  "image-to-image": "edit",
  "image-to-video": "i2v",
  "text-to-video": "t2v",
  "remove-background": "bg_remove",
};

function mockModel(task: string): string | undefined {
  const m = SAMPLE_CATALOG.find((x) => x.tasks.includes(TASK_OF[task] as never) && x.priceHint);
  return m && offerKey(m);
}

function quoteOf(args: PlanStepArgs) {
  const m =
    args.action === "generate" ? SAMPLE_CATALOG.find((x) => offerKey(x) === args.model) : undefined;
  const usd = m?.priceHint ? m.priceHint.usd * (m.priceHint.unit === "second" ? 5 : 1) : 0;
  return {
    args,
    quote: {
      modelName: m?.name ?? null,
      content: m?.content ?? null,
      count: 1,
      perJobUsd: usd,
      lowerBound: false,
      priceSource: m ? "catalog" : null,
    },
  };
}

export function mockPlan(r: TemplateRunRequest): ChatPlan {
  const t = templates.find((x) => x.id === r.template || x.name === r.template);
  if (!t) throw new Error(`no template ${r.template}`);
  const b = brands.find((x) => x.id === (r.brand ?? t.brand_id));
  const steps = mockExpand(t, r.vars, r.brand, r.overrides).map(quoteOf);
  const total = steps.reduce((n, s) => n + (s.quote.perJobUsd ?? 0), 0);
  return {
    id: Math.random().toString(36).slice(2, 10),
    title: t.name,
    summary: null,
    steps,
    estimate: { totalUsd: total, unknown: false, lowerBound: false, allowed: true, problem: null },
    project: null,
    runId: null,
    template: {
      id: t.id,
      name: t.name,
      brand: b?.id ?? null,
      brandName: b?.name ?? null,
      vars: r.vars,
      overrides: r.overrides ?? {},
    },
  };
}

/** The commands of `api.ts` in the browser preview. */
export async function mockCall(cmd: string, a: Record<string, unknown> = {}): Promise<unknown> {
  ensureLogo();
  const req = a.req as TemplateRunRequest;
  switch (cmd) {
    case "templates_list":
      return templates;
    case "brands_list":
      return brands;
    case "template_save": {
      const t = { ...(a.template as Template) };
      t.id ||= `mock-${Math.random().toString(36).slice(2, 8)}`;
      templates = [...templates.filter((x) => x.id !== t.id), t];
      return t;
    }
    case "brand_save": {
      const b = { ...(a.brand as Brand) };
      b.id ||= `mock-${Math.random().toString(36).slice(2, 8)}`;
      brands = [...brands.filter((x) => x.id !== b.id), b];
      return b;
    }
    case "template_delete":
      templates = templates.filter((x) => x.id !== a.id);
      return null;
    case "brand_delete":
      brands = brands.filter((x) => x.id !== a.id);
      return null;
    case "template_expand":
      return mockExpand(
        a.template as Template,
        a.vars as Vars,
        a.brand as string | null,
        (a.overrides as Record<string, unknown> | null) ?? {},
      );
    case "template_plan_cmd":
      return mockPlan(req);
    default:
      throw new Error(`${cmd} works in the desktop app only`);
  }
}
