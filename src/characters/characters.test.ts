import { describe, expect, it } from "vitest";
import { SAMPLE_CATALOG } from "../data/catalog";
import { slotsOf } from "../data/store";
import type { CatalogModel } from "../catalog/types";
import {
  ADULT_PROMPT,
  ANY_CLOTHING,
  characterOutfits,
  renameOutfitImages,
  VIEWS,
  anchorsFor,
  characterModels,
  addImages,
  extraView,
  fillFromCharacter,
  portraitModels,
  recommendedFirst,
  recommendedRank,
  viewPrompt,
} from "./characters";

const set = [
  { view: "face", assetId: "f" },
  { view: "body", assetId: "b" },
  { view: "three_quarter", assetId: "q" },
  { view: "side", assetId: "s" },
  { view: "back", assetId: "k" },
  { view: "profile", assetId: "p" },
];

describe("auto-fill reference slots from a character set", () => {
  it("edit with several reference slots: face first, then body and the other views", () => {
    const slots = [
      { role: "reference" as const },
      { role: "reference" as const },
      { role: "reference" as const },
    ];
    expect(fillFromCharacter(slots, set, "edit")).toEqual(["f", "b", "q"]);
  });

  it("I2V: the start frame takes the full-body view, references the face; end frame stays", () => {
    const slots = [
      { role: "first" as const },
      { role: "last" as const },
      { role: "reference" as const },
      { role: "reference" as const },
    ];
    expect(fillFromCharacter(slots, set, "i2v", [null, "end", null, null])).toEqual([
      "b",
      "end",
      "f",
      "q",
    ]);
  });

  it("one slot gets the face; style and video slots keep their content", () => {
    expect(fillFromCharacter([{ role: "reference" }], set, "edit")).toEqual(["f"]);
    expect(
      fillFromCharacter(
        [{ role: "style" }, { role: "video" }, { role: "reference" }],
        set,
        "edit",
        ["st", "vid", null],
      ),
    ).toEqual(["st", "vid", "f"]);
  });

  it("works with a partial set and never uses an image twice", () => {
    const partial = [{ view: "face", assetId: "f" }];
    const slots = [{ role: "first" as const }, { role: "reference" as const }];
    expect(fillFromCharacter(slots, partial, "i2v")).toEqual(["f", null]);
  });

  it("free extras come after the fixed views, in the order they were added", () => {
    const withExtras = [
      { view: extraView("x1"), assetId: "x1" },
      { view: "face", assetId: "f" },
      { view: extraView("x2"), assetId: "x2" },
    ];
    const refs = [{ role: "reference" as const }, { role: "reference" as const }];
    expect(fillFromCharacter(refs, withExtras, "edit")).toEqual(["f", "x1"]);
    expect(fillFromCharacter([...refs, { role: "reference" }], withExtras, "edit")).toEqual([
      "f",
      "x1",
      "x2",
    ]);
    expect(fillFromCharacter(refs, set, "edit")).toEqual(["f", "b"]);
  });

  it("adding images: free by default, a view replaces its holder, which becomes an extra", () => {
    const base = [{ view: "face", assetId: "f" }];
    expect(addImages(base, ["a", "f", "a"])).toEqual([
      { view: "face", assetId: "f" },
      { view: "extra:a", assetId: "a" },
    ]);
    expect(addImages(base, ["n", "m"], "face")).toEqual([
      { view: "extra:f", assetId: "f" },
      { view: "face", assetId: "n" },
      { view: "extra:m", assetId: "m" },
    ]);
  });

  const dressed = [
    ...set,
    { view: extraView("x"), assetId: "x" },
    { view: "outfit:Casual:back", assetId: "cb" },
    { view: "outfit:Casual:front", assetId: "cf" },
    { view: "outfit:Casual:side", assetId: "cs" },
    { view: "outfit:Gala:front", assetId: "gf" },
  ];
  const refs = (n: number) => Array.from({ length: n }, () => ({ role: "reference" as const }));

  it("outfit: face, outfit front/side/back, profile, extras; no base body or three-quarter views", () => {
    expect(fillFromCharacter(refs(8), dressed, "edit", [], "Casual")).toEqual([
      "f",
      "cf",
      "cs",
      "cb",
      "p",
      "x",
      null,
      null,
    ]);
  });

  it("outfit, I2V: the start frame is the outfit front; few slots keep the priority", () => {
    const slots = [{ role: "first" as const }, ...refs(2)];
    expect(fillFromCharacter(slots, dressed, "i2v", [], "Casual")).toEqual(["cf", "f", "cs"]);
    expect(fillFromCharacter(refs(2), dressed, "edit", [], "Casual")).toEqual(["f", "cf"]);
    expect(fillFromCharacter(refs(1), dressed, "edit", [], "Casual")).toEqual(["f"]);
    // An outfit without images falls back to the face for the start frame.
    expect(fillFromCharacter(slots, set, "i2v", [], "Bare")).toEqual(["f", "p", null]);
  });

  it("any clothing: face and profile, then extras; never a body, three-quarter or outfit view", () => {
    expect(fillFromCharacter(refs(6), dressed, "edit", [], ANY_CLOTHING)).toEqual([
      "f",
      "p",
      "x",
      null,
      null,
      null,
    ]);
    const slots = [{ role: "first" as const }, ...refs(1)];
    expect(fillFromCharacter(slots, dressed, "i2v", [], ANY_CLOTHING)).toEqual(["f", "p"]);
  });

  it("base clothing keeps the old order and ignores outfit images", () => {
    expect(fillFromCharacter(refs(8), dressed, "edit")).toEqual([
      "f",
      "b",
      "q",
      "s",
      "p",
      "k",
      "x",
      null,
    ]);
  });

  it("outfits: from description and images; rename moves images, delete makes them extras", () => {
    const description = "General: woman\nOutfit Casual: denim jacket\nOutfit Empty: ";
    expect(characterOutfits({ description, images: dressed })).toEqual([
      {
        name: "Casual",
        prompt: "denim jacket",
        images: [
          { name: "Casual", side: "front", view: "outfit:Casual:front", assetId: "cf" },
          { name: "Casual", side: "side", view: "outfit:Casual:side", assetId: "cs" },
          { name: "Casual", side: "back", view: "outfit:Casual:back", assetId: "cb" },
        ],
      },
      { name: "Empty", prompt: "", images: [] },
      {
        name: "Gala",
        prompt: "",
        images: [{ name: "Gala", side: "front", view: "outfit:Gala:front", assetId: "gf" }],
      },
    ]);
    const renamed = renameOutfitImages(dressed, "Casual", "Street");
    expect(renamed.find((i) => i.assetId === "cs")?.view).toBe("outfit:Street:side");
    expect(renamed.find((i) => i.assetId === "gf")?.view).toBe("outfit:Gala:front");
    expect(renameOutfitImages(dressed, "Gala", null).find((i) => i.assetId === "gf")?.view).toBe(
      "extra:gf",
    );
  });

  it("adding images to outfit sides: in order, the rest as extras, holders become extras", () => {
    const base = [{ view: "outfit:Casual:front", assetId: "old" }];
    expect(
      addImages(
        base,
        ["a", "b", "c", "d"],
        ["outfit:Casual:front", "outfit:Casual:side", "outfit:Casual:back"],
      ),
    ).toEqual([
      { view: "extra:old", assetId: "old" },
      { view: "outfit:Casual:front", assetId: "a" },
      { view: "outfit:Casual:side", assetId: "b" },
      { view: "outfit:Casual:back", assetId: "c" },
      { view: "extra:d", assetId: "d" },
    ]);
  });

  it("fills the real slots of the sample models per task", () => {
    for (const m of SAMPLE_CATALOG) {
      for (const task of m.tasks) {
        const slots = slotsOf(m, task);
        const filled = fillFromCharacter(slots, set, task);
        const ids = filled.filter(Boolean);
        expect(new Set(ids).size, `${m.model} ${task}`).toBe(ids.length);
        slots.forEach((s, i) => {
          if (s.role === "reference" || s.role === "first")
            expect(filled[i], `${m.model} ${task} slot ${i}`).toBeTruthy();
        });
      }
    }
  });
});

describe("wizard", () => {
  it("every view prompt carries the adult rule, with and without underwear", () => {
    for (const v of VIEWS) {
      expect(viewPrompt(v, "a tall man with a red beard")).toContain(ADULT_PROMPT);
      expect(viewPrompt(v, "x", { underwear: true })).toContain(ADULT_PROMPT);
    }
    expect(viewPrompt("body", "x", { underwear: true })).toContain("underwear");
    expect(viewPrompt("body", "x")).toContain("tight-fitting");
  });

  it("anchors: none for the face, the face for the body, face and body for the rest", () => {
    expect(anchorsFor("face", set)).toEqual([]);
    expect(anchorsFor("body", set)).toEqual(["f"]);
    expect(anchorsFor("back", set)).toEqual(["f", "b"]);
  });

  it("marks multi-reference edit models as suitable and lists them first", () => {
    const models = characterModels(SAMPLE_CATALOG);
    expect(models.length).toBeGreaterThan(0);
    for (const m of models) expect(m.refs).toBeGreaterThan(0);
    const firstUnsuitable = models.findIndex((m) => !m.suitable);
    if (firstUnsuitable >= 0)
      expect(models.slice(firstUnsuitable).every((m) => !m.suitable)).toBe(true);
    const named = {
      ...(models[0]?.model as CatalogModel),
      name: "Nano Banana",
      media: { images: [{ field: "image", max: 1 }] },
    };
    expect(characterModels([named])[0]?.suitable).toBe(true);
    expect(portraitModels(SAMPLE_CATALOG).every((m) => m.tasks.includes("t2i"))).toBe(true);
  });
});

describe("recommended character models", () => {
  const m = (name: string, model = name.toLowerCase()) => ({ name, model }) as CatalogModel;

  it("ranks Fabian's picks in order, whatever the provider prefix", () => {
    expect(recommendedRank(m("ByteDance Seed: Seedream 5.5"))).toBe(0);
    expect(recommendedRank(m(" Seedream 5.0 Pro"))).toBe(1);
    expect(recommendedRank(m("Black Forest Labs: FLUX.2 Pro"))).toBe(2);
    expect(recommendedRank(m("Kling 2.6 Pro"))).toBe(3);
    expect(recommendedRank(m("Google: Nano Banana Pro (Gemini 3 Pro Image)"))).toBe(4);
    expect(recommendedRank(m("Seedream 5.0 Lite"))).toBe(-1);
    expect(recommendedRank(m("Google: Nano Banana 2"))).toBe(-1);
    expect(recommendedRank(m("PixelWave"))).toBe(-1);
  });

  it("puts recommended models first and keeps the rest in order", () => {
    const list = [m("PixelWave"), m("Nano Banana Pro"), m("Atomix XL"), m("Seedream 5.5")];
    expect(recommendedFirst(list, (x) => x).map((x) => x.name)).toEqual([
      "Seedream 5.5",
      "Nano Banana Pro",
      "PixelWave",
      "Atomix XL",
    ]);
  });
});
