/**
 * Fonts for local edits and templates. The registry is `src/data/fonts.json`, the same file the
 * core validates against (src-tauri/src/fonts.rs); the user's imported fonts come from the core.
 * Bundled OFL fonts (latin subset) and user fonts load lazily as `FontFace`s when a render or a
 * preview needs them, never at app start. A font that cannot load is drawn with Archivo and
 * reported as missing, so the UI can say so.
 */
import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import registry from "../../data/fonts.json";
import fraunces from "@fontsource-variable/fraunces/files/fraunces-latin-wght-normal.woff2?url";
import inter from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url";
import playfair from "@fontsource-variable/playfair-display/files/playfair-display-latin-wght-normal.woff2?url";
import montserrat from "@fontsource-variable/montserrat/files/montserrat-latin-wght-normal.woff2?url";
import oswald from "@fontsource-variable/oswald/files/oswald-latin-wght-normal.woff2?url";
import spaceGrotesk from "@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2?url";
import caveat from "@fontsource-variable/caveat/files/caveat-latin-wght-normal.woff2?url";
import lora from "@fontsource-variable/lora/files/lora-latin-wght-normal.woff2?url";
import bebas from "@fontsource/bebas-neue/files/bebas-neue-latin-400-normal.woff2?url";
import anton from "@fontsource/anton/files/anton-latin-400-normal.woff2?url";
import dmSerif from "@fontsource/dm-serif-display/files/dm-serif-display-latin-400-normal.woff2?url";
import poppins400 from "@fontsource/poppins/files/poppins-latin-400-normal.woff2?url";
import poppins500 from "@fontsource/poppins/files/poppins-latin-500-normal.woff2?url";
import poppins600 from "@fontsource/poppins/files/poppins-latin-600-normal.woff2?url";
import poppins700 from "@fontsource/poppins/files/poppins-latin-700-normal.woff2?url";
import poppins800 from "@fontsource/poppins/files/poppins-latin-800-normal.woff2?url";

export interface FontInfo {
  id: string;
  label: string;
  /** CSS family drawn with. */
  family: string;
  fallback: string;
  kind: "app" | "system" | "bundled" | "user";
  /** A user font whose file is gone. */
  missing?: boolean;
  /** Files of a font installed from the online catalog (subsets, weights). */
  faces?: { weight: string; style: string; range: string }[];
  /** `fontsource:<id>` for a font from the online catalog. */
  source?: string;
}

export const BUILTIN = registry as FontInfo[];
export const FALLBACK = "archivo";

/** Font files of the bundled fonts: URL and the weight (range) it covers. */
export const FILES: Record<string, [string, string][]> = {
  fraunces: [[fraunces, "100 900"]],
  inter: [[inter, "100 900"]],
  "playfair-display": [[playfair, "400 900"]],
  montserrat: [[montserrat, "100 900"]],
  oswald: [[oswald, "200 700"]],
  "space-grotesk": [[spaceGrotesk, "300 700"]],
  caveat: [[caveat, "400 700"]],
  lora: [[lora, "400 700"]],
  "bebas-neue": [[bebas, "400"]],
  anton: [[anton, "400"]],
  "dm-serif-display": [[dmSerif, "400"]],
  poppins: [
    [poppins400, "400"],
    [poppins500, "500"],
    [poppins600, "600"],
    [poppins700, "700"],
    [poppins800, "800"],
  ],
};

let user: FontInfo[] = [];
const listeners = new Set<() => void>();
let snapshot: FontInfo[] = BUILTIN;

function publish(list: FontInfo[]) {
  user = list.filter((f) => f.kind === "user");
  snapshot = [...BUILTIN, ...user];
  listeners.forEach((l) => l());
}

/** Reloads the font list from the core (after an import or removal). */
export async function reloadFonts(): Promise<FontInfo[]> {
  publish(await invoke<FontInfo[]>("fonts_list"));
  // A font that was missing may be there now.
  for (const id of settled) if (!loading.has(id)) settled.delete(id);
  return snapshot;
}

/** Every font: built-in first, then the user's. */
export function useFonts(): FontInfo[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => snapshot,
  );
}

export const fontInfo = (id: string | undefined): FontInfo | undefined =>
  snapshot.find((f) => f.id === (id ?? FALLBACK));

const stackOf = (f: FontInfo) => `"${f.family}", ${f.fallback}`;

/** The CSS font stack of a font id; unknown or missing fonts get Archivo's. */
export function fontStack(id: string | undefined): string {
  const f = fontInfo(id);
  const archivo = BUILTIN.find((x) => x.id === FALLBACK);
  return f && !f.missing ? stackOf(f) : archivo ? stackOf(archivo) : "sans-serif";
}

const loading = new Map<string, Promise<boolean>>();
/** Fonts whose load has ended, well or not. */
const settled = new Set<string>();

/** Drawing with this font needs no more waiting (a missing one falls back to Archivo). */
export const fontSettled = (id: string) => {
  const kind = fontInfo(id)?.kind;
  return kind === "app" || kind === "system" || settled.has(id);
};

const WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900];

/** The weights a font really has; all of them when that is not known. */
export function weightsOf(id: string): number[] {
  const f = fontInfo(id);
  const spans = (f?.faces?.map((x) => x.weight) ?? FILES[id]?.map(([, w]) => w) ?? []).map((w) =>
    w.split(" ").map(Number),
  );
  const has = WEIGHTS.filter((w) => spans.some(([a = 0, b = a]) => w >= a && w <= b));
  return has.length ? has : WEIGHTS;
}

async function load(f: FontInfo): Promise<boolean> {
  if (typeof FontFace === "undefined" || typeof document === "undefined") return true;
  if (f.kind === "app" || f.kind === "system") return true;
  if (f.missing) return false;
  try {
    const faces =
      f.kind !== "user"
        ? (FILES[f.id] ?? []).map(
            ([url, weight]) => new FontFace(f.family, `url(${url})`, { weight }),
          )
        : f.faces?.length
          ? await Promise.all(
              f.faces.map(
                async (x, face) =>
                  new FontFace(
                    f.family,
                    await invoke<ArrayBuffer>("font_bytes", { id: f.id, face }),
                    {
                      weight: x.weight,
                      style: x.style,
                      ...(x.range ? { unicodeRange: x.range } : {}),
                    },
                  ),
              ),
            )
          : [
              new FontFace(
                f.family,
                await invoke<ArrayBuffer>("font_bytes", { id: f.id, face: null }),
              ),
            ];
    for (const face of faces) document.fonts.add(await face.load());
    return faces.length > 0;
  } catch {
    return false;
  }
}

/** Loads a font once; false when it cannot be used (then Archivo draws instead). */
export function loadFont(id: string): Promise<boolean> {
  const f = fontInfo(id);
  if (!f) return Promise.resolve(false);
  let p = loading.get(id);
  if (!p) {
    p = load(f);
    loading.set(id, p);
    // A failed load may work after the user imports the font again.
    void p.then((ok) => {
      settled.add(id);
      if (!ok) loading.delete(id);
    });
  }
  return p;
}

/** Loads the fonts; returns the ids that fell back to Archivo. */
export async function ensureFonts(ids: (string | undefined)[]): Promise<string[]> {
  const unique = [...new Set(ids.filter((i): i is string => !!i))];
  const ok = await Promise.all(unique.map(loadFont));
  return unique.filter((_, i) => !ok[i]);
}

/** Imports a TTF, OTF, WOFF or WOFF2 file into Ecru. */
export async function importFont(file: File): Promise<FontInfo> {
  const f = await invoke<FontInfo>("font_import", new Uint8Array(await file.arrayBuffer()), {
    headers: { "x-file-name": encodeURIComponent(file.name) },
  });
  await reloadFonts();
  return f;
}

/** A font from the online catalog (search result of the core's `font_search`). */
export interface CatalogHit {
  name: string;
  /** The id text ops use. */
  font: string;
  installed: boolean;
  category: string;
  licence?: string;
  variable?: boolean;
  weights?: number[];
  catalog_id?: string;
}

/** Installed fonts first, then the online catalog (Fontsource), by name or description. */
export const searchFonts = (
  query: string,
  category?: string,
): Promise<{ fonts: CatalogHit[]; catalog_error?: string }> =>
  "__TAURI_INTERNALS__" in window
    ? invoke<{ fonts: CatalogHit[]; catalog_error?: string }>("font_search", {
        query,
        category: category ?? null,
      })
    : Promise.resolve({ fonts: MOCK_HITS.filter((h) => !category || h.category === category) });

/** The browser preview has no core: a fixed answer for "handwritten". */
const MOCK_HITS: CatalogHit[] = [
  { name: "Caveat", font: "caveat", installed: true, category: "handwriting", licence: "OFL-1.1" },
  ...["Dancing Script", "Pacifico", "Great Vibes", "Satisfy"].map((name) => ({
    name,
    font: `user-fs${name.toLowerCase().replace(/[^a-z0-9]/g, "")}`,
    installed: false,
    category: "handwriting",
    licence: "OFL-1.1",
    catalog_id: name.toLowerCase().replace(/ /g, "-"),
  })),
];

/** Downloads a catalog font (free, open licence) into Ecru's fonts. */
export async function installFont(catalogId: string): Promise<FontInfo> {
  const f = await invoke<FontInfo>("font_install", { catalogId });
  await reloadFonts();
  return f;
}

/** A sample of a catalog font before it is installed: loaded as a temporary family. */
export async function sampleFont(catalogId: string): Promise<string> {
  const family = `ecru-sample-${catalogId}`;
  if ([...document.fonts].some((f) => f.family === family)) return family;
  const bytes = await invoke<ArrayBuffer>("font_sample", { catalogId });
  document.fonts.add(await new FontFace(family, bytes).load());
  return family;
}

export async function removeFont(id: string): Promise<void> {
  await invoke("font_remove", { id });
  loading.delete(id);
  settled.delete(id);
  await reloadFonts();
}
