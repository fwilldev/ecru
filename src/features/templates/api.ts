/**
 * Templates and brand kits: types and calls into the core (src-tauri/src/templates.rs). Field names
 * are snake_case as in the `.ecru-template.json` / `.ecru-brand.json` files and the chat's tools.
 * A run expands in the core to ordinary plan steps (`templateExpand`, `templatePlan`) and starts
 * as a chain (`templateRun`), the same path the chat uses.
 */
import { invoke as tauriInvoke, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";
import { inTauri } from "../../shell/window-controls";
import type { ChainRun } from "../../core";
import type { Anchor, TextLook } from "../editor/localEdit";
import type { ChatPlan, PlanStepArgs } from "../chat/api";

export type SlotType = "image" | "video" | "text" | "choice" | "color";

export interface Slot {
  key: string;
  label: string;
  type: SlotType;
  required: boolean;
  default?: string | null;
  choices?: string[];
  /** `choice` slots: choice → prompt fragment (`{{slot:<key>.prompt}}`). */
  prompts?: Record<string, string>;
}

export interface Template {
  id: string;
  name: string;
  description: string;
  kind: "image" | "video";
  width: number;
  height: number;
  brand_id: string | null;
  slots: Slot[];
  steps: PlanStepArgs[];
  caption_hint: string;
  preview_asset_id: string | null;
  /** The starter it came from. */
  starter: string | null;
  created_at: number;
  updated_at: number;
}

export interface LogoPlacement {
  anchor?: Anchor;
  width_pct?: number;
  margin_pct?: number;
  opacity?: number;
}

export interface Brand {
  id: string;
  name: string;
  handle: string;
  logos: { default?: string | null; dark?: string | null; light?: string | null };
  colors: Record<string, string>;
  fonts: string[];
  text_styles: Record<string, TextLook>;
  style_phrase: string;
  style_refs: string[];
  logo_placement: LogoPlacement;
  created_at: number;
  updated_at: number;
}

/** Which template a plan came from (stored on the plan). */
export interface TemplateUse {
  id: string;
  name: string;
  brand?: string | null;
  brandName?: string | null;
  vars: Record<string, unknown>;
  overrides: Record<string, unknown>;
  /** The steps were changed freely; the template only names the starting point. */
  free?: boolean;
}

export interface ImportReport<T> {
  item: T;
  missing_assets: string[];
  missing_fonts: string[];
  missing_brand: boolean;
}

/** Slot values: a list for one image, video or text slot makes a batch. */
export type Vars = Record<string, string | string[]>;

export const STANDARD_COLORS = ["primary", "secondary", "text", "background"] as const;
export const STANDARD_STYLES = ["headline", "body", "caption"] as const;
export const FORMATS: [number, number][] = [
  [1080, 1350],
  [1080, 1080],
  [1080, 1920],
  [1920, 1080],
];

export const emptyTemplate = (): Template => ({
  id: "",
  name: "",
  description: "",
  kind: "image",
  width: 1080,
  height: 1350,
  brand_id: null,
  slots: [{ key: "image", label: "Image", type: "image", required: true }],
  steps: [
    {
      action: "local_edit",
      label: "Layout",
      source: "{{slot:image}}",
      ops: [{ op: "canvas", id: "canvas", width: 1080, height: 1350, fit: "cover" }],
    },
  ],
  caption_hint: "",
  preview_asset_id: null,
  starter: null,
  created_at: 0,
  updated_at: 0,
});

export const emptyBrand = (): Brand => ({
  id: "",
  name: "",
  handle: "",
  logos: {},
  // Colour names: user content, not design tokens (raw hex stays in tokens.css).
  colors: { primary: "white", secondary: "silver", text: "white", background: "black" },
  fonts: ["archivo"],
  text_styles: {
    headline: { font: "archivo", weight: 800, size_pct: 6.5, color: "white", line_height: 1.05 },
    body: { font: "archivo", weight: 500, size_pct: 3.6, color: "white", line_height: 1.3 },
    caption: { font: "archivo", weight: 600, size_pct: 2.4, color: "white", uppercase: true },
  },
  style_phrase: "",
  style_refs: [],
  logo_placement: {},
  created_at: 0,
  updated_at: 0,
});

/** The core in the app; a sample mock in the browser preview (`mock.ts`). */
const invoke = <T>(cmd: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> =>
  inTauri
    ? tauriInvoke<T>(cmd, args, options)
    : import("./mock").then((m) => m.mockCall(cmd, args as Record<string, unknown>) as Promise<T>);

export const templatesList = () => invoke<Template[]>("templates_list");
export const templateSave = (template: Template) => invoke<Template>("template_save", { template });
export const templateDelete = (id: string) => invoke<null>("template_delete", { id });
export const templateDuplicate = (id: string) => invoke<Template>("template_duplicate", { id });
/** Path of the file written to Downloads. */
export const templateExport = (id: string) => invoke<string>("template_export", { id });
export const templateImport = async (file: File) =>
  invoke<ImportReport<Template>>("template_import", new Uint8Array(await file.arrayBuffer()));

/** Plan steps of a (possibly unsaved) template with these values; nothing runs. */
export const templateExpand = (
  template: Template,
  vars: Vars,
  brand?: string | null,
  overrides?: Record<string, unknown>,
) =>
  invoke<PlanStepArgs[]>("template_expand", {
    template,
    brand: brand ?? null,
    vars,
    overrides: overrides ?? null,
  });

export interface TemplateRunRequest {
  template: string;
  brand?: string | null;
  vars: Vars;
  overrides?: Record<string, unknown>;
}

const runReq = (r: TemplateRunRequest) => ({
  req: { template: r.template, brand: r.brand ?? null, vars: r.vars, overrides: r.overrides ?? {} },
});
/** Expanded, validated and priced; nothing starts. */
export const templatePlan = (r: TemplateRunRequest) =>
  invoke<ChatPlan>("template_plan_cmd", runReq(r));
/** Starts the run as a chain; progress arrives as `chain-event`. */
export const templateRun = (r: TemplateRunRequest) => invoke<ChainRun>("template_run", runReq(r));

export const brandsList = () => invoke<Brand[]>("brands_list");
export const brandSave = (brand: Brand) => invoke<Brand>("brand_save", { brand });
export const brandDelete = (id: string) => invoke<null>("brand_delete", { id });
export const brandDuplicate = (id: string) => invoke<Brand>("brand_duplicate", { id });
export const brandExport = (id: string) => invoke<string>("brand_export", { id });
export const brandImport = async (file: File) =>
  invoke<ImportReport<Brand>>("brand_import", new Uint8Array(await file.arrayBuffer()));
