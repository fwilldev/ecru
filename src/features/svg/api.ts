/** SVG studio commands; shapes mirror src-tauri/src/svg. The core sanitizes every SVG it gets or returns. */
import { invoke } from "@tauri-apps/api/core";
import type { LibraryItem } from "../../core";

export interface SvgInfo {
  width: number;
  height: number;
  viewBox: string | null;
  elements: number;
  bytes: number;
}

export interface Swatch {
  color: string;
  uses: number;
}

export interface SvgText {
  key: string;
  text: string;
  fontFamily: string | null;
  fontSize: string | null;
  fontWeight: string | null;
}

export interface SvgElement {
  key: string;
  name: string;
  depth: number;
  label: string;
  hidden: boolean;
}

export interface SvgDoc {
  code: string;
  info: SvgInfo;
  /** PNG data URL rendered by resvg; the SVG itself never goes into the DOM. */
  preview: string;
  palette: Swatch[];
  texts: SvgText[];
  elements: SvgElement[];
  /** The input lost something in sanitizing (scripts, handlers, external links, …). */
  cleaned: boolean;
  applied: { applied: number; rejected: string[] } | null;
}

export type SvgOp =
  | { op: "set_attr"; id: string; name: string; value: string | null }
  | { op: "set_text"; id: string; text: string }
  | { op: "set_style"; id: string; props: Record<string, string | null> }
  | { op: "replace"; id: string; svg: string }
  | { op: "insert"; parent: string; index?: number; svg: string }
  | { op: "delete"; id: string }
  | { op: "recolor"; map: Record<string, string> };

export interface Trace {
  preset: "logo" | "illustration" | "lineart";
  colors?: number;
  speckle?: number;
  mode?: "spline" | "polygon" | "pixel";
}

export const svgCheck = (code: string) => invoke<SvgDoc>("svg_check", { code });
export const svgOpen = (assetId: string) => invoke<SvgDoc>("svg_open", { assetId });
export const svgApply = (code: string, ops: SvgOp[]) => invoke<SvgDoc>("svg_apply", { code, ops });
export const svgApplyAnswer = (code: string, answer: string) =>
  invoke<SvgDoc>("svg_apply_answer", { code, answer });
export const svgOutline = (code: string, selected: string[]) =>
  invoke<string>("svg_outline", { code, selected });
export const svgHit = (code: string, x: number, y: number) =>
  invoke<string | null>("svg_hit", { code, x, y });
export const svgSave = (req: {
  code: string;
  source: "llm" | "edit" | "import";
  prompt: string;
  parentId: string | null;
  project: string | null;
}) => invoke<LibraryItem>("svg_save", { req });
export const svgVectorize = (assetId: string, trace: Trace, project: string | null) =>
  invoke<LibraryItem>("svg_vectorize", { assetId, trace, project });
export const svgExport = (req: {
  code: string;
  format: "svg" | "png";
  width?: number;
  textToPaths: boolean;
  name: string;
}) => invoke<string>("svg_export", { req });
