import { describe, expect, it } from "vitest";
import rust from "../../src-tauri/src/llm.rs?raw";
import {
  ADULT_RULE,
  DEFAULT_PROMPTS,
  PROMPT_IDS,
  buildMessages,
  parsePromptSuggestions,
  parseShots,
  parseSuggestions,
  suggestContext,
  systemPrompt,
} from "./prompts";

describe("system prompts", () => {
  it("ships one file per task and modality, all asking for English output", () => {
    expect(PROMPT_IDS).toEqual([
      "character.caption",
      "character.caption-tags",
      "character.expand",
      "character.field",
      "character.phrase",
      "character.suggest",
      "chat-title",
      "describe.image",
      "describe.video",
      "edit-prompt",
      "enhance.image",
      "enhance.video",
      "shots",
      "suggest",
      "svg.create",
      "svg.edit",
      "svg.ops",
      "tags",
    ]);
    // A chat title follows the language of the user's message.
    for (const id of PROMPT_IDS.filter((x) => x !== "chat-title"))
      expect(DEFAULT_PROMPTS[id], id).toMatch(/in English/);
    expect(DEFAULT_PROMPTS["chat-title"]).toMatch(/language of the message/);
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

describe("composer suggest", () => {
  it("knows the task, the references and the character, and attaches the reference image", () => {
    const m = buildMessages(
      "suggest",
      {
        prompt: "ein 25-jähriger Mann",
        modality: "image",
        model: { name: "Seedream 5.5", family: "seedream" },
        task: "edit",
        refs: 2,
        character: "General: man in his twenties",
        phrase: "Ivo, short grey hair",
        imageAssetId: "a1",
      },
      {},
    );
    expect(m[0]?.content).toBe(DEFAULT_PROMPTS.suggest);
    const parts = m[1]?.content as { type: string; text?: string; assetId?: string }[];
    expect(parts[1]).toEqual({ type: "image", assetId: "a1" });
    const text = parts[0]?.text ?? "";
    expect(text).toContain("Target model: Seedream 5.5 (seedream)");
    expect(text).toContain("image edit");
    expect(text).toContain("Reference images: 2");
    expect(text).toContain("do not repeat it): Ivo, short grey hair");
    expect(text).toContain("Idea: ein 25-jähriger Mann");
  });

  it("knows the outfit: appended, only in the images, or any clothing", () => {
    const ctx = { prompt: "", modality: "image" as const };
    expect(
      suggestContext({ ...ctx, outfit: { prompt: "denim jacket", appended: true } }),
    ).toContain(
      "Clothing (appended to the prompt automatically; do not repeat it or describe other clothing): denim jacket",
    );
    expect(suggestContext({ ...ctx, outfit: { prompt: "", appended: false } })).toContain(
      "do not describe different clothing): as in the reference images",
    );
    expect(suggestContext({ ...ctx, outfit: "any" })).toContain("Clothing: free");
    expect(suggestContext(ctx)).not.toContain("Clothing");
  });

  it("parses JSON arrays, numbered lists and paragraphs; at most three", () => {
    expect(
      parsePromptSuggestions(
        'Sure:\n```json\n["a mountain", {"prompt": "b peak"}, "", "c", "d"]\n```',
      ),
    ).toEqual(["a mountain", "b peak", "c"]);
    expect(parsePromptSuggestions('Here you go:\n1. "First one"\n2) **Second**\n- third')).toEqual([
      "First one",
      "Second",
      "third",
    ]);
    expect(parsePromptSuggestions("One long\nprompt.\n\nTwo.\n\nOptions:")).toEqual([
      "One long prompt.",
      "Two.",
    ]);
    expect(parsePromptSuggestions("[not json] 1. still a list")).toEqual([
      "[not json] 1. still a list",
    ]);
  });
});
