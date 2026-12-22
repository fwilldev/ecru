import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CatalogModel } from "../../catalog/types";
import { parseFamilies, setIntel } from "../../catalog/intel";
import { bundledIntel } from "../../catalog/intel.fixture";
import { offerKey } from "../../data/catalog";
import { modelKey } from "../../catalog/merge";
import {
  ACTION_DEFS,
  ACTIONS,
  editStyle,
  maskMode,
  maskSpec,
  standInPrompt,
  type ActionId,
} from "./ai/actions";
import { choicesFor, defaultChoice, editElo, effectKey, modelsFor } from "./ai/guide";
import { parseAiPrefs } from "./ai/prefs";
import { decodeMask, encodeMask } from "./ai/mask";
import { blendLayer, contextRegion, cropCoverage, deriveMasks, growFor } from "./ai/region";
import { localOffers } from "./local/catalog";
import { modelsState } from "./local/models";
import { EDITOR_SAMPLES } from "./ai/samples";

const snaps = import.meta.glob<CatalogModel[]>("../../catalog/__snapshots__/*.models.json", {
  eager: true,
  import: "default",
});
const snap = (id: string) => snaps[`../../catalog/__snapshots__/${id}.models.json`] ?? [];
const all = Object.values(snaps).flat();
const find = (id: string, model: string) => {
  const m = snap(id).find((x) => x.model === model);
  if (!m) throw new Error(`${id}:${model} missing from the snapshot`);
  return m;
};

beforeAll(() => setIntel(bundledIntel()));
afterAll(() => setIntel(null));

describe("edit style", () => {
  it("classifies real catalog models", () => {
    // The owner's case: an inpaint model with an optional mask is not an instruction editor.
    expect(editStyle(find("nanogpt", "flux-lora/inpainting"))).toBe("inpaint");
    expect(editStyle(find("fal", "fal-ai/flux-pro/v1/fill"))).toBe("inpaint");
    expect(editStyle(find("fal", "fal-ai/qwen-image-edit/inpaint"))).toBe("inpaint");
    // Ranked family, but an inpaint template: a description, not a command.
    expect(editStyle(find("comfyui-local", "flux2-klein-inpaint"))).toBe("inpaint");
    // On the Arena edit board.
    expect(editStyle(find("nanogpt", "gpt-image-2"))).toBe("instruct");
    expect(editStyle(find("openai", "edit:gpt-image-2.6-sunburst"))).toBe("instruct");
    expect(editElo(find("bfl", "flux-kontext-pro"))).toBeGreaterThan(1000);
    // Curated `instruct-edit` families the board does not match.
    expect(editStyle(find("nanogpt", "flux-kontext"))).toBe("instruct");
    expect(editStyle(find("deepinfra", "PrunaAI/p-image-Edit"))).toBe("instruct");
    expect(editStyle(find("comfyui-local", "qwen-image-edit"))).toBe("instruct");
    // Plain image-to-image.
    expect(editStyle(find("fal", "fal-ai/fast-sdxl/image-to-image"))).toBe("img2img");
    expect(editStyle(find("replicate", "qwen/qwen-image"))).toBe("img2img");
    expect(editStyle(find("fal", "fal-ai/bria/eraser"))).toBeNull();
  });

  it("reads curated rules by name and by model id", () => {
    const fam = parseFamilies('families:\n  - match: [a*, "id:x/*"] # c\n    tags: [t, u]\n');
    expect(fam).toEqual([{ match: ["a*", "id:x/*"], tags: ["t", "u"] }]);
  });
});

describe("models per action", () => {
  const nano = snap("nanogpt");

  it("never offers inpaint models for commands or Remove, nor img2img outside Fill", () => {
    const inpaint = "flux-lora/inpainting";
    expect(modelsFor("instruct", nano).map((m) => m.model)).not.toContain(inpaint);
    expect(modelsFor("remove", nano).map((m) => m.model)).not.toContain(inpaint);
    expect(modelsFor("fill", nano).map((m) => m.model)).toContain(inpaint);
    for (const a of ["instruct", "remove", "relight", "expand"] as ActionId[])
      for (const m of modelsFor(a, all))
        if (m.tasks.includes("edit") && !ACTION_DEFS[a].tasks.some((t) => m.tasks.includes(t)))
          expect(editStyle(m), `${a}: ${m.provider}/${m.model}`).not.toBe("img2img");
    for (const m of modelsFor("instruct", all)) expect(editStyle(m)).toBe("instruct");
  });

  it("ranks instruction models by Arena edit Elo, then price", () => {
    const list = choicesFor("instruct", all);
    const rec = list.filter((c) => c.recommended);
    expect(rec.length).toBeGreaterThan(0);
    // At most six models, each with every offer of it.
    expect(new Set(rec.map((c) => modelKey(c.model, "edit"))).size).toBe(6);
    const elos = rec.map((c) => editElo(c.model) ?? 0);
    expect(elos).toEqual([...elos].sort((a, b) => b - a));
    expect(list.slice(0, rec.length).every((c) => c.recommended)).toBe(true);
    expect(rec.every((c) => c.reason === "instruct")).toBe(true);
  });

  it("orders Fill: the best instruction models, then inpaint models", () => {
    const rec = choicesFor("fill", all).filter((c) => c.recommended);
    const first = rec.findIndex((c) => c.reason === "describe");
    expect(first).toBeGreaterThan(0);
    expect(rec.slice(0, first).every((c) => c.reason === "instruct")).toBe(true);
    expect(rec.slice(first).every((c) => c.reason === "describe")).toBe(true);
    const elos = rec.slice(0, first).map((c) => editElo(c.model) ?? 0);
    expect(elos).toEqual([...elos].sort((a, b) => b - a));
  });

  it("orders Remove: local erase, erasers, instruction models; no prompt for any", () => {
    const locals = localOffers(
      modelsState().list.map((m) => ({ ...m, installed: m.id === "migan" })),
    );
    const list = choicesFor("remove", [...all, ...locals]);
    expect(list[0]?.model.model).toBe("migan");
    const kinds = list
      .filter((c) => c.recommended)
      .map((c) =>
        c.model.provider === "local" ? "local" : c.model.tasks.includes("erase") ? "erase" : "edit",
      );
    const firstEdit = kinds.indexOf("edit");
    expect(kinds.slice(1, firstEdit).every((k) => k === "erase")).toBe(true);
    expect(list.filter((c) => c.model.provider !== "local").every((c) => c.reason === "noPrompt"));
    expect(list.some((c) => editStyle(c.model) === "inpaint")).toBe(false);
  });

  it("picks the last choice while it fits, else the best recommended usable model", () => {
    const list = choicesFor("instruct", all);
    const best = list.find((c) => c.recommended)?.model;
    const other = list.find((c) => !c.recommended)?.model;
    expect(defaultChoice(list, undefined, offerKey)).toBe(best);
    expect(other && defaultChoice(list, offerKey(other), offerKey)).toBe(other);
    // A remembered inpaint model cannot run an instruction edit: the recommended one instead.
    expect(defaultChoice(list, "nanogpt:flux-lora/inpainting", offerKey)).toBe(best);
    const locals = localOffers(modelsState().list.map((m) => ({ ...m, installed: false })));
    const eraser = find("fal", "fal-ai/bria/eraser");
    expect(defaultChoice(choicesFor("remove", [...locals, eraser]), undefined, offerKey)).toBe(
      eraser,
    );
  });

  it("reads the stored preferences defensively", () => {
    expect(parseAiPrefs(null)).toEqual({ showAll: false, last: {} });
    expect(parseAiPrefs("{bad")).toEqual({ showAll: false, last: {} });
    expect(parseAiPrefs('{"showAll":true,"last":{"fill":"fal:x","remove":3}}')).toEqual({
      showAll: true,
      last: { fill: "fal:x" },
    });
  });
});

describe("prompts and effects", () => {
  const banana = EDITOR_SAMPLES.find((m) => m.model === "fal-ai/nano-banana/edit") as CatalogModel;
  const fill = EDITOR_SAMPLES.find((m) => m.model === "fal-ai/flux-pro/v1/fill") as CatalogModel;
  const gpt = find("openai", "edit:gpt-image-2.6-sunburst");

  it("turns descriptions into commands only for instruction models", () => {
    expect(standInPrompt("fill", fill, "a wooden bench")).toBe("a wooden bench");
    expect(standInPrompt("fill", banana, "a wooden bench")).toMatch(
      /^In the centre of the image, show: a wooden bench\./,
    );
    expect(standInPrompt("fill", gpt, "a wooden bench")).toMatch(
      /^Fill the masked area with: a wooden bench\./,
    );
    expect(standInPrompt("remove", banana, "")).toMatch(/^Remove the object in the centre/);
    expect(standInPrompt("remove", gpt, "")).toMatch(/^Remove the object in the masked area/);
    expect(standInPrompt("instruct", banana, "Remove these plants")).toBe("Remove these plants");
  });

  it("says what a run changes", () => {
    expect(effectKey("instruct", true, false)).toBe("sel");
    expect(effectKey("instruct", false, false)).toBe("whole");
    expect(effectKey("instruct", false, true)).toBe("layer");
    expect(effectKey("upscale", true, false)).toBe("tight");
    expect(effectKey("bg_replace", true, false)).toBe("bgReplaceSel");
    expect(effectKey("select_text", true, false)).toBe("select");
    expect(effectKey("expand", true, false)).toBe("expand");
  });

  it("restricts every pixel-changing action to the selection", () => {
    // Harmonize changes its layer's own shape.
    const free = new Set([
      "harmonize",
      "expand",
      "bg_remove",
      "split",
      "select_text",
      "select_subject",
    ]);
    for (const a of ACTIONS)
      if (!free.has(a) && ACTION_DEFS[a].result !== "selection")
        expect(ACTION_DEFS[a].selection, a).not.toBe("none");
  });
});

describe("pixels outside the blend mask", () => {
  // A 64×48 canvas with a selection; each model's stand-in result changes every pixel of the crop.
  const W = 64;
  const H = 48;
  const image = new Uint8ClampedArray(W * H * 4).map((_, i) => (i * 37) % 251);
  const sel = { w: W, h: H, data: new Uint8Array(W * H) };
  for (let y = 18; y < 30; y++) sel.data.fill(255, y * W + 24, y * W + 40);
  const fill = EDITOR_SAMPLES.find((m) => m.model === "fal-ai/flux-pro/v1/fill") as CatalogModel;
  const banana = EDITOR_SAMPLES.find((m) => m.model === "fal-ai/nano-banana/edit") as CatalogModel;
  const models: Record<string, CatalogModel> = {
    field: { ...fill, media: { ...fill.media, mask: { field: "mask_url" } } },
    in_image: { ...fill, media: { ...fill.media, mask: { field: "x", format: "alpha_in_image" } } },
    composite: banana,
  };

  for (const action of [
    "instruct",
    "fill",
    "remove",
    "relight",
    "detail",
    "face",
    "upscale",
  ] as const)
    for (const mode of ["field", "in_image", "composite"] as const)
      it(`${action} × ${mode}`, () => {
        const m = models[mode] as CatalogModel;
        expect(maskMode(m)).toBe(mode);
        const b = { x: 24, y: 18, w: 16, h: 12 };
        const r = action === "upscale" || action === "face" ? b : contextRegion(b, W, H, 0.5, 8);
        const cov = cropCoverage(sel, r);
        const masks = deriveMasks(cov, r.w, r.h, growFor(r));
        // What the model gets: the crop and its mask as the endpoint wants it (none in composite).
        const crop = new Uint8ClampedArray(r.w * r.h * 4);
        for (let y = 0; y < r.h; y++)
          crop.set(
            image.subarray(((r.y + y) * W + r.x) * 4, ((r.y + y) * W + r.x + r.w) * 4),
            y * r.w * 4,
          );
        const sent = mode === "composite" ? null : encodeMask(masks.model, maskSpec(m), crop);
        if (mode === "field")
          expect([...decodeMask(sent ?? crop, maskSpec(m))]).toEqual([...masks.model]);
        // The stand-in result ignores the mask and changes every pixel.
        const result = crop.map((v, i) => (i % 4 === 3 ? 255 : 255 - v));
        const layer = blendLayer(result, masks.blend);
        const out = new Uint8ClampedArray(image);
        for (let y = 0; y < r.h; y++)
          for (let x = 0; x < r.w; x++) {
            const s = (y * r.w + x) * 4;
            const d = ((r.y + y) * W + r.x + x) * 4;
            const a = (layer[s + 3] ?? 0) / 255;
            for (let k = 0; k < 3; k++)
              out[d + k] = Math.round((layer[s + k] ?? 0) * a + (out[d + k] ?? 0) * (1 - a));
          }
        let changedInside = 0;
        for (let y = 0; y < H; y++)
          for (let x = 0; x < W; x++) {
            const i = y * W + x;
            const lx = x - r.x;
            const ly = y - r.y;
            const inBlend =
              lx >= 0 && ly >= 0 && lx < r.w && ly < r.h && (masks.blend[ly * r.w + lx] ?? 0) > 0;
            const same = [0, 1, 2, 3].every((k) => out[i * 4 + k] === image[i * 4 + k]);
            if (!inBlend) expect(same, `${x},${y}`).toBe(true);
            else if (!same) changedInside++;
            // The blend mask stays inside the area the model was asked to repaint.
            if (inBlend) expect(masks.model[ly * r.w + lx]).toBe(255);
          }
        expect(changedInside).toBeGreaterThan(0);
      });
});
