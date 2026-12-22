import { describe, expect, it } from "vitest";
import type { Slot } from "./store";
import {
  compactSlots,
  hasGaps,
  lostMentions,
  numberedSlots,
  readReferences,
  refLine,
  sortMentions,
  withReferences,
  type RefPrompt,
} from "./refs";

const refs = (n: number): Slot[] =>
  Array.from({ length: n }, () => ({ role: "reference", field: "image_urls" }));
const req = (p: Partial<RefPrompt>): RefPrompt => ({
  slots: refs(4),
  filled: ["a", "b", null, null],
  uses: {},
  auto: true,
  ...p,
});

describe("auto sort", () => {
  it("closes gaps in order and keeps frames and masks where they are", () => {
    expect(compactSlots(refs(4), ["a", null, "c", null])).toEqual(["a", "c", null, null]);
    expect(hasGaps(refs(4), ["a", null, "c"])).toBe(true);
    expect(hasGaps(refs(4), ["a", "c"])).toBe(false);
    const frames: Slot[] = [
      { role: "first", field: "start" },
      { role: "last", field: "end" },
    ];
    expect(compactSlots(frames, [null, "z"])).toEqual([null, "z"]);
    expect(numberedSlots(frames)).toEqual([]);
    expect(numberedSlots([...refs(2), { role: "mask", field: "mask" }])).toEqual([0, 1]);
  });

  it("moves the mentions with their images and marks lost ones", () => {
    const before = ["a", null, "c", null];
    expect(sortMentions("the coat of Image 3 on image 1, not image 2", refs(4), before)).toBe(
      "the coat of Image 2 on Image 1, not Image ?",
    );
    expect(sortMentions("Image 3 twice", refs(4), ["a", null, "a", null])).toBe("Image 2 twice");
    expect(lostMentions("Image 1 and Image 2", refs(4), before)).toEqual(["Image 2"]);
    expect(lostMentions("Image ? and Image 9", refs(4), before)).toEqual(["Image ?"]);
  });
});

describe("references in the sent prompt", () => {
  it("names the images nobody mentioned, and what they are for", () => {
    expect(withReferences("a walk", req({}))).toBe("Reference images: Image 1, Image 2. a walk");
    expect(withReferences("a walk", req({ uses: { a: "person", b: "outfit" } }))).toBe(
      "Reference images: Image 1 = the person, Image 2 = the outfit to wear. a walk",
    );
    expect(refLine("Image 1 meets Image 2", req({}))).toBe("");
    expect(refLine("a walk", req({ auto: false }))).toBe("");
    expect(refLine("", req({}))).toBe("");
    expect(refLine("a walk", req({ filled: ["a"] }))).toBe("");
  });

  it("writes the model's token with the position the provider sees", () => {
    const r = req({ filled: ["a", null, "c", null], token: "<Picture {index}>" });
    expect(withReferences("Image 1 wears @image3", r)).toBe("<Picture 1> wears <Picture 2>");
    // Typed provider syntax, other words and empty slots stay.
    expect(withReferences("<Image 1> image 2 image 12 images 3", r)).toContain(
      "<Image 1> image 2 image 12 images 3",
    );
  });

  it.each(["Image {index}", "@Image{index}", "<<<image_{index}>>>", "[Image {index}]"])(
    "reads a sent prompt back (%s)",
    (token) => {
      const sent = withReferences(
        "put Image 2 on her",
        req({ uses: { a: "person", b: "outfit" }, token }),
      );
      expect(readReferences(sent, token)).toEqual({
        prompt: "put Image 2 on her",
        uses: ["person", "outfit"],
      });
    },
  );
});
