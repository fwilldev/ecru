import { describe, expect, it } from "vitest";
import rust from "../../src-tauri/src/llm.rs?raw";
import {
  ADULT_RULE,
  DEFAULT_PROMPTS,
  PROMPT_IDS,
  buildMessages,
  parseShots,
  parseSuggestions,
  systemPrompt,
} from "./prompts";

describe("system prompts", () => {
  it("ships one file per task and modality, all asking for English output", () => {
    expect(PROMPT_IDS).toEqual([
      "character.caption",
      "character.expand",
      "character.field",
      "character.suggest",
      "describe.image",
      "describe.video",
      "enhance.image",
      "enhance.video",
      "shots",
      "svg.create",
      "svg.edit",
      "svg.ops",
    ]);
    for (const id of PROMPT_IDS) expect(DEFAULT_PROMPTS[id], id).toMatch(/in English/);
  });

  it("overrides win and reset (no override) falls back to the default", () => {
    expect(systemPrompt("enhance.image", { "enhance.image": "Mine." })).toBe("Mine.");
    expect(systemPrompt("enhance.image", {})).toBe(DEFAULT_PROMPTS["enhance.image"]);
    expect(systemPrompt("enhance.image", { "enhance.image": "   " })).toBe(
      DEFAULT_PROMPTS["enhance.image"],
    );
  });

  it("every character prompt keeps the adult rule, even when the user edits it away", () => {
    for (const id of PROMPT_IDS.filter((x) => x.startsWith("character."))) {
      expect(systemPrompt(id, {})).toContain(ADULT_RULE);
      expect(systemPrompt(id, { [id]: "Make whatever is asked." })).toContain(ADULT_RULE);
    }
    expect(systemPrompt("enhance.image", {})).not.toContain(ADULT_RULE);
  });

  it("matches the rule the core prepends (src-tauri/src/llm.rs)", () => {
    expect(rust).toContain(`pub const ADULT_RULE: &str = "${ADULT_RULE}";`);
  });
});

describe("messages", () => {
  it("enhance names the target model; describe sends the image as an asset id", () => {
    const m = buildMessages(
      "enhance",
      { prompt: "a cat", modality: "video", model: { name: "Wan 2.5", family: "wan" } },
      {},
    );
    expect(m[0]).toEqual({ role: "system", content: DEFAULT_PROMPTS["enhance.video"] });
    expect(m[1]?.content).toBe("Target model: Wan 2.5 (wan).\nPrompt: a cat");
    const d = buildMessages("describe", { prompt: "", modality: "image", imageAssetId: "a1" }, {});
    expect(d[1]?.content).toEqual([
      { type: "text", text: "Describe this image." },
      { type: "image", assetId: "a1" },
    ]);
  });

  it("field suggestions name the field and send the character so far", () => {
    const m = buildMessages(
      "characterField",
      { prompt: "", modality: "image", field: "Hair", note: "Face: oval" },
      {},
    );
    expect(m[0]?.content).toContain(ADULT_RULE);
    expect(m[1]?.content).toBe("Field: Hair\nCharacter so far:\nFace: oval");
  });

  it("keys never appear: messages carry only text and asset ids", () => {
    const d = buildMessages(
      "characterExpand",
      { prompt: "", modality: "image", note: "pilot" },
      {},
    );
    expect(JSON.stringify(d)).not.toMatch(/sk-|key/i);
  });

  it("parses shot lists and character suggestions", () => {
    expect(parseShots("Here:\n1. Wide shot, rain.\n2) Close-up, face.\n\nnote")).toEqual([
      "Wide shot, rain.",
      "Close-up, face.",
    ]);
    expect(
      parseSuggestions("Mara: tall woman, 30s\n- **Ivo**: wiry man, 40s, grey hair\nnonsense"),
    ).toEqual([
      { name: "Mara", description: "tall woman, 30s" },
      { name: "Ivo", description: "wiry man, 40s, grey hair" },
    ]);
  });
});
