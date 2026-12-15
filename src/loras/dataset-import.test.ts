import { describe, expect, it } from "vitest";
import {
  importCaption,
  importSummary,
  parseVisionAnswer,
  perImageUsd,
  pool,
  stripOldTrigger,
  visionMessages,
  visionPrompt,
  type ImportItem,
} from "./dataset-import";

describe("vision answer", () => {
  it("reads the strict JSON, also inside code fences or with text around it", () => {
    expect(
      parseVisionAnswer('{"framing":"portrait","nude":false,"caption":"a close-up, smiling"}'),
    ).toEqual({ group: "face", nude: false, caption: "a close-up, smiling" });
    expect(
      parseVisionAnswer(
        'Sure!\n```json\n{ "framing": "Full", "nude": true, "caption": "full body,\n standing" }\n```',
      ),
    ).toEqual({ group: "full", nude: true, caption: "full body, standing" });
    expect(parseVisionAnswer('{"framing":"upper","nude":false,"caption":""}', true)).toEqual({
      group: "upper",
      nude: false,
      caption: "",
    });
  });

  it("rejects anything else (refusals, wrong shape, missing caption)", () => {
    expect(parseVisionAnswer("I can't help with that image.")).toBeNull();
    expect(parseVisionAnswer('{"framing":"legs","nude":false,"caption":"x"}')).toBeNull();
    expect(parseVisionAnswer('{"framing":"upper","nude":"no","caption":"x"}')).toBeNull();
    expect(parseVisionAnswer('{"framing":"upper","nude":false,"caption":"  "}')).toBeNull();
    expect(parseVisionAnswer('{"framing":"upper", nude: false}')).toBeNull();
    expect(parseVisionAnswer("[]")).toBeNull();
  });

  it("asks for the base's caption style, never identity, no trigger word", () => {
    const tags = visionPrompt("tags", false);
    expect(tags).toMatch(/booru-style tags/);
    expect(tags).toMatch(
      /Never describe the character's fixed identity: no face, hair, eyes, skin, body shape/,
    );
    expect(tags).toMatch(/No trigger word/);
    expect(visionPrompt("natural", false)).toMatch(/natural English sentences/);
    expect(visionPrompt("natural", true)).toMatch(/Set "caption" to ""/);
    const [sys, user] = visionMessages("asset-1", "natural", false);
    expect(sys?.role).toBe("system");
    expect(user?.content).toContainEqual({ type: "image", assetId: "asset-1" });
  });
});

describe("imported dataset", () => {
  const item = (over: Partial<ImportItem>): ImportItem => ({
    assetId: "a",
    name: "0001.jpg",
    group: "other",
    caption: "",
    zipCaption: null,
    analyzed: false,
    ...over,
  });

  it("drops the old trigger word of Ecru's own export, nothing else", () => {
    expect(stripOldTrigger(["mara_ecru, smiling", null, "mara_ecru, at the beach"])).toEqual([
      "smiling",
      null,
      "at the beach",
    ]);
    expect(stripOldTrigger(["mara_ecru, smiling", "other_tw, standing"])).toEqual([
      "mara_ecru, smiling",
      "other_tw, standing",
    ]);
    expect(stripOldTrigger(["1girl, smiling", "1girl, standing"])).toEqual([
      "1girl, smiling",
      "1girl, standing",
    ]);
    expect(stripOldTrigger(["A photo, smiling"])).toEqual(["A photo, smiling"]);
  });

  it("ZIP captions win when chosen; summary hints at too many portraits", () => {
    const zipped = item({ caption: "model caption", zipCaption: "zip caption" });
    expect(importCaption(zipped, true)).toBe("zip caption");
    expect(importCaption(zipped, false)).toBe("model caption");
    expect(importCaption(item({ caption: "model caption" }), true)).toBe("model caption");
    const items = [
      ...Array.from({ length: 13 }, (_, i) => item({ assetId: `f${i}`, group: "face" })),
      item({ group: "full" }),
    ];
    expect(importSummary(items)).toEqual({
      count: { face: 13, upper: 0, full: 1, other: 0 },
      tooManyPortraits: true,
    });
    expect(importSummary(items.slice(1)).tooManyPortraits).toBe(false);
  });

  it("prices one image only when the list has prices", () => {
    expect(perImageUsd(null)).toBeNull();
    expect(perImageUsd([1e-6, 2e-6])).toBeCloseTo(0.0016, 8);
  });

  it("runs at most 3 at once and stops starting new ones when cancelled", async () => {
    let running = 0;
    let peak = 0;
    const done: number[] = [];
    await pool([1, 2, 3, 4, 5, 6, 7], 3, async (x) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      done.push(x);
    });
    expect(peak).toBe(3);
    expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);

    const c = new AbortController();
    const started: number[] = [];
    await pool(
      [1, 2, 3, 4, 5, 6],
      3,
      async (x) => {
        started.push(x);
        if (x === 2) c.abort();
        await Promise.resolve();
      },
      c.signal,
    );
    expect(started.length).toBeLessThan(6);
  });
});
