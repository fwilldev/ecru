/** P11: Auto model, top picks, prompt help and the new actions, on the catalog snapshots. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CatalogModel } from "../../catalog/types";
import { setIntel } from "../../catalog/intel";
import { bundledIntel } from "../../catalog/intel.fixture";
import { offerKey } from "../../data/catalog";
import en from "../../i18n/en.json";
import { ACTIONS, GROUPS, editStyle, isCommand, standInPrompt } from "./ai/actions";
import {
  VALUE_ELO,
  VALUE_PRICE,
  choicesFor,
  editElo,
  picksFor,
  resolveChoice,
  unavailable,
  whyKey,
} from "./ai/guide";
import { isLocal, localOffers } from "./local/catalog";
import { modelsState } from "./local/models";
import { editorCatalog } from "./ai/PromptBar";
import { paidModel } from "./chat";
import { newDocument, type Layer } from "./document";

const snaps = import.meta.glob<CatalogModel[]>("../../catalog/__snapshots__/*.models.json", {
  eager: true,
  import: "default",
});
const bySnap = Object.entries(snaps).map(([k, v]) => [k.split("/").pop() ?? k, v] as const);
const all = Object.values(snaps).flat();
const usd = (m: CatalogModel) => (m.priceHint?.unit === "image" ? m.priceHint.usd : null);
const locals = (installed: boolean) =>
  localOffers(modelsState().list.map((m) => ({ ...m, installed })));

beforeAll(() => setIntel(bundledIntel()));
afterAll(() => setIntel(null));

describe("Auto model", () => {
  it("takes the best edit model of whatever providers there are, never one that is not ready", () => {
    for (const [name, list] of bySnap)
      for (const a of ACTIONS) {
        const choices = choicesFor(a, [...list, ...locals(false)]);
        const r = resolveChoice(choices, undefined, offerKey);
        if (!r) continue;
        const ready = choices.some((c) => !isLocal(c.model));
        if (ready) expect(isLocal(r.choice.model), `${name} ${a}`).toBe(false);
        if (a === "instruct" || a === "harmonize") {
          const top = Math.max(0, ...choices.map((c) => editElo(c.model) ?? 0));
          expect(editElo(r.choice.model) ?? 0, `${name} ${a}`).toBe(top);
        }
      }
  });

  it("says why, and a manual choice sticks until it no longer fits", () => {
    const list = choicesFor("fill", all);
    const auto = resolveChoice(list, undefined, offerKey);
    expect(auto?.auto).toBe(true);
    expect(auto && whyKey(auto.choice)).toBe("instructBest");
    const other = list.find((c) => c.reason === "describe");
    const mine = resolveChoice(list, other && offerKey(other.model), offerKey);
    expect(mine).toEqual({ choice: other, auto: false });
    expect(resolveChoice(list, "gone:model", offerKey)).toEqual(auto);
    for (const a of ACTIONS)
      for (const c of choicesFor(a, [...all, ...locals(true)]).slice(0, 40)) {
        expect(en.editorAi.why).toHaveProperty(whyKey(c));
        expect(en.editorAi.autoWhy).toHaveProperty(whyKey(c));
      }
  });
});

describe("top picks", () => {
  it("are derived: best Elo, good Elo at a low price, free here", () => {
    for (const [name, list] of bySnap)
      for (const a of ["fill", "instruct", "remove", "bg_replace"] as const) {
        const choices = choicesFor(a, [...list, ...locals(true)]);
        const picks = picksFor(choices, usd);
        expect(picks.length, name).toBeLessThanOrEqual(3);
        expect(new Set(picks.map((p) => p.kind)).size).toBe(picks.length);
        const best = picks.find((p) => p.kind === "quality")?.model;
        const value = picks.find((p) => p.kind === "value")?.model;
        const top = Math.max(0, ...choices.map((c) => editElo(c.model) ?? 0));
        if (best) expect(editElo(best)).toBe(top);
        if (value && best) {
          expect(editElo(value) ?? 0).toBeGreaterThanOrEqual(top - VALUE_ELO);
          expect(usd(value) ?? 1).toBeLessThanOrEqual((usd(best) ?? 0) * VALUE_PRICE);
        }
        const free = picks.find((p) => p.kind === "local")?.model;
        if (a === "remove") expect(free && isLocal(free)).toBe(true);
        else expect(free).toBeUndefined();
      }
  });

  it("offers a cheaper pick only where there is one", () => {
    const names = (id: string) => {
      const list = bySnap.find(([k]) => k.startsWith(id))?.[1] ?? [];
      return picksFor(choicesFor("fill", list), usd).map((p) => `${p.kind}: ${p.model.name}`);
    };
    expect(names("bfl.")).toEqual(["quality: FLUX.2 Max", "value: FLUX.2 Klein 4B"]);
    // Its best model already costs less than the others.
    expect(names("apimart.")).toEqual(["quality: GPT Image 2"]);
  });
});

describe("prompts", () => {
  const rec = () => choicesFor("fill", all);
  const instruct = () => rec().find((c) => c.reason === "instruct")?.model as CatalogModel;
  const inpaint = () => rec().find((c) => c.reason === "describe")?.model as CatalogModel;

  it("Fill without a prompt continues the surroundings", () => {
    expect(editStyle(instruct())).toBe("instruct");
    expect(standInPrompt("fill", instruct(), "")).toMatch(/continues the surroundings/);
    expect(standInPrompt("fill", inpaint(), " ")).toMatch(/continuation of the surrounding/);
  });

  it("a command stays a command, a description is wrapped", () => {
    expect(standInPrompt("fill", instruct(), "Remove the bin.")).toMatch(/: Remove the bin\. Keep/);
    expect(standInPrompt("fill", instruct(), "a $& bench")).toContain("a $& bench");
  });

  it("knows commands from descriptions, in English and German", () => {
    for (const p of [
      "remove the plants",
      "Make the sky stormy",
      "Entferne die Pflanzen",
      "add a dog",
    ])
      expect(isCommand(p), p).toBe(true);
    for (const p of [
      "a wooden bench",
      "additional lights on a wall",
      "makeup on a table",
      "rote Bank",
    ])
      expect(isCommand(p), p).toBe(false);
  });
});

describe("actions", () => {
  it("each has a name, a sentence and a group", () => {
    for (const a of ACTIONS) {
      expect(en.editorAi.actions).toHaveProperty(a);
      expect(en.editorAi.about).toHaveProperty(a);
    }
    for (const g of GROUPS) expect(en.editorAi.groups).toHaveProperty(g);
  });

  it("Harmonize needs a layer and an instruction model", () => {
    expect(unavailable("harmonize", all, false, false)).toEqual({ reason: "layer" });
    expect(unavailable("harmonize", all, false, true)).toBeNull();
    expect(choicesFor("harmonize", all).every((c) => editStyle(c.model) === "instruct")).toBe(true);
  });
});

it("the chat sees that running a provider layer again costs money", () => {
  const m = editorCatalog().find((x) => !isLocal(x)) as CatalogModel;
  const doc = newDocument("a", 10, 10);
  const layer = {
    ...doc.layers[0],
    id: "g",
    name: "Fill",
    kind: "generative",
    gen: { action: "fill", provider: m.provider, model: m.model, prompt: "x", params: {} },
  } as unknown as Layer;
  const again = { op: "ai", layer: "Fill", prompt: "y" };
  const paid = paidModel(again, editorCatalog(), { ...doc, layers: [...doc.layers, layer] });
  expect(paid?.model).toBe(m.model);
  expect(paidModel(again, editorCatalog(), doc)).toBeNull();
});
