// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { ChatPlan } from "./api";
import {
  PENDING,
  applyEvent,
  clearDraft,
  queueAttachments,
  readDraft,
  takeQueued,
  writeDraft,
  applyProgress,
  defaultLlm,
  editStep,
  hasWords,
  idRange,
  insertMention,
  isEdited,
  lastLine,
  markParts,
  mentionQuery,
  pendingPair,
  prefLines,
  prefsOf,
  searchWords,
  stepRef,
  thinkingLevels,
  thinkingOf,
  thoughtSecs,
} from "./state";

const plan: ChatPlan = {
  id: "p1",
  title: "Lanterns",
  summary: null,
  steps: [
    {
      args: { action: "generate", model: "mock:a", prompt: "a lantern", count: 2 },
      quote: {
        modelName: "A",
        content: null,
        count: 2,
        perJobUsd: 0.01,
        lowerBound: false,
        priceSource: null,
      },
    },
  ],
  estimate: { totalUsd: 0.02, unknown: false, lowerBound: false, allowed: true, problem: null },
  project: null,
  runId: null,
};

describe("applyEvent", () => {
  it("streams one answer into the pending pair", () => {
    let l = pendingPair("c", "hi", ["ast_1"], 1);
    for (const e of [
      { type: "started", userMessageId: "u1", messageId: "m1" },
      { type: "text_delta", text: "Here " },
      { type: "tool_call", id: "t1", name: "list_models", arguments: { task: "text-to-image" } },
      { type: "tool_result", id: "t1", name: "list_models", ok: true, summary: "8 models" },
      { type: "text_delta", text: "is a plan." },
      { type: "plan", plan },
      { type: "done", messageId: "m1", costUsd: 0.001, cancelled: false },
    ] as const)
      l = applyEvent(l, e);
    expect(l.map((m) => m.id)).toEqual(["u1", "m1"]);
    expect(l[0]?.content.attachments).toEqual(["ast_1"]);
    const a = l[1];
    expect(a?.content.text).toBe("Here is a plan.");
    expect(a?.content.toolCalls).toEqual([
      expect.objectContaining({
        name: "list_models",
        ok: true,
        summary: "8 models",
        running: false,
      }),
    ]);
    expect(a?.planStatus).toBe("proposed");
    expect(a?.streaming).toBe(false);
    expect(a?.costUsd).toBe(0.001);
  });

  it("keeps errors and questions as they came", () => {
    let l = pendingPair("c", "?", [], 1);
    l = applyEvent(l, {
      type: "ask_user",
      question: "Image or video?",
      choices: ["Image", "Video"],
    });
    l = applyEvent(l, { type: "error", messageId: PENDING, message: "refused: policy" });
    expect(l[1]?.content.ask?.choices).toEqual(["Image", "Video"]);
    expect(l[1]?.content.error).toBe("refused: policy");
    expect(l[1]?.streaming).toBe(false);
  });
});

describe("applyProgress", () => {
  it("sets status and results on the plan's message only", () => {
    const l = applyEvent(pendingPair("c", "x", [], 1), { type: "plan", plan });
    const done = applyProgress(l, {
      messageId: PENDING,
      planId: "p1",
      status: "done",
      jobIds: ["j1"],
      assetIds: ["ast_9"],
      runId: null,
      steps: null,
      error: null,
    });
    expect(done[1]?.planStatus).toBe("done");
    expect(done[1]?.assetIds).toEqual(["ast_9"]);
    expect(done[0]?.planStatus).toBeNull();
  });
});

describe("plan edits", () => {
  it("edits one step and notices the change", () => {
    const next = editStep(plan, 0, { prompt: "two lanterns", count: undefined });
    expect(next.steps[0]?.args).toEqual({
      action: "generate",
      model: "mock:a",
      prompt: "two lanterns",
    });
    expect(isEdited(plan, next)).toBe(true);
    expect(isEdited(plan, editStep(plan, 0, {}))).toBe(false);
    expect(plan.steps[0]?.args.count).toBe(2);
  });

  it("reads step references", () => {
    expect(stepRef("{{step:2}}")).toEqual([2, false]);
    expect(stepRef("{{step:1:last_frame}}")).toEqual([1, true]);
    expect(stepRef("ast_1")).toBeNull();
  });
});

describe("preferences", () => {
  it("reads swaps from settings and words them for the core", () => {
    const prefs = prefsOf({
      "chat.pref.text-to-image": JSON.stringify({ model: "x:b", over: "x:a" }),
      "chat.pref.image-to-video": "",
      "chat.pref.broken": "{",
      other: "1",
    });
    expect(prefLines(prefs)).toEqual(["user preferred x:b over x:a for text-to-image"]);
  });

  it("starts with the last LLM, else the first ready provider's default text model", () => {
    const providers = [
      { id: "off", keySet: false, chatDefaultModel: "m0", defaultModel: null },
      { id: "or", keySet: true, chatDefaultModel: "deepseek", defaultModel: "x" },
    ];
    expect(defaultLlm({}, providers)).toEqual({ providerId: "or", model: "deepseek" });
    expect(defaultLlm({ "chat.model.or": "mine" }, providers)?.model).toBe("mine");
    const last = JSON.stringify({ providerId: "or", model: "picked" });
    expect(defaultLlm({ "chat.llm.last": last }, providers)?.model).toBe("picked");
    const gone = JSON.stringify({ providerId: "off", model: "m0" });
    expect(defaultLlm({ "chat.llm.last": gone }, providers)?.providerId).toBe("or");
    expect(defaultLlm({}, [])).toBeNull();
  });
});

describe("mentions", () => {
  it("finds the @ being typed and replaces it", () => {
    expect(mentionQuery("use @Mi", 7)).toEqual({ start: 4, query: "Mi" });
    expect(mentionQuery("mail@x", 6)).toBeNull();
    expect(mentionQuery("@a\nb", 4)).toBeNull();
    expect(insertMention("use @Mi now", 4, 7, "Mira (Coat)")).toEqual({
      text: "use @Mira (Coat) now",
      caret: 17,
    });
    expect(insertMention("@x", 0, 2, "Mira").text).toBe("@Mira ");
  });
});

describe("thinking", () => {
  it("streams apart from the text and times each block until the answer starts", () => {
    let l = pendingPair("c", "hi", [], 0);
    l = applyEvent(l, { type: "thinking_delta", text: "Weighing" }, 1000);
    l = applyEvent(l, { type: "thinking_delta", text: " options" }, 2000);
    l = applyEvent(l, { type: "text_delta", text: "Hello" }, 4000);
    l = applyEvent(l, { type: "thinking_delta", text: "\n\nAgain" }, 5000);
    l = applyEvent(l, { type: "thinking_ignored" }, 5000);
    l = applyEvent(l, { type: "done", messageId: "m", costUsd: null, cancelled: false }, 7000);
    const m = l[1] as (typeof l)[number];
    expect(m.content.text).toBe("Hello");
    expect(m.content.thinking).toBe("Weighing options\n\nAgain");
    expect(m.content.thinkingMs).toBe(5000);
    expect(m.thinkingSince).toBeUndefined();
    expect(m.thinkingIgnored).toBe(true);
    expect(thoughtSecs(m.content.thinkingMs)).toBe(5);
    expect(thoughtSecs(200)).toBe(1);
    expect(lastLine("first\n\n second line \n")).toBe("second line");
  });

  it("offers max only for Claude Code", () => {
    expect(thinkingLevels("claude-code")).toContain("max");
    expect(thinkingLevels("openai")).toEqual(["off", "low", "medium", "high"]);
  });

  it("picks the chat's level, else the last used, else by model; off and disabled without reasoning", () => {
    expect(thinkingOf(null, undefined, { reasoning: true }, "openai")).toEqual({
      value: "low",
      disabled: false,
    });
    expect(thinkingOf(undefined, undefined, { reasoning: null }, "openai").value).toBe("off");
    expect(thinkingOf(undefined, undefined, undefined, "openai").value).toBe("off");
    expect(thinkingOf(null, "high", { reasoning: null }, "openai").value).toBe("high");
    expect(thinkingOf("medium", "high", { reasoning: true }, "openai").value).toBe("medium");
    expect(thinkingOf("high", undefined, { reasoning: false }, "openai")).toEqual({
      value: "off",
      disabled: true,
    });
    expect(thinkingOf("max", undefined, { reasoning: true }, "openai").value).toBe("high");
    expect(thinkingOf("max", undefined, { reasoning: true }, "claude-code").value).toBe("max");
    expect(thinkingOf(null, "bogus", { reasoning: true }, "openai").value).toBe("low");
  });
});

describe("chat list", () => {
  it("finds titles by all words, whatever the case, and marks them", () => {
    const words = searchWords("  Neon  BÄR ");
    expect(words).toEqual(["neon", "bär"]);
    expect(hasWords("Ein Bär im Neonlicht", words)).toBe(true);
    expect(hasWords("Ein Bär", words)).toBe(false);
    expect(markParts("Ein Bär im Neonlicht", words)).toEqual([
      "Ein ",
      "Bär",
      " im ",
      "Neon",
      "licht",
    ]);
    expect(markParts("a (b) c", searchWords("(b)"))).toEqual(["a ", "(b)", " c"]);
    expect(markParts("plain", [])).toEqual(["plain"]);
  });

  it("selects the range between two chats in either direction", () => {
    const ids = ["a", "b", "c", "d"];
    expect(idRange(ids, "b", "d")).toEqual(["b", "c", "d"]);
    expect(idRange(ids, "c", "a")).toEqual(["a", "b", "c"]);
    expect(idRange(ids, null, "c")).toEqual(["c"]);
    expect(idRange(ids, "gone", "c")).toEqual(["c"]);
  });
});

describe("chat drafts", () => {
  it("keeps text and attachments per chat and forgets empty ones", () => {
    writeDraft("c1", { text: "a fox", attachments: ["a1"] });
    writeDraft("c2", { text: "other", attachments: [] });
    expect(readDraft("c1")).toEqual({ text: "a fox", attachments: ["a1"] });
    expect(readDraft("c2").text).toBe("other");
    writeDraft("c1", { text: "", attachments: [] });
    expect(localStorage.getItem("ecru.chat.draft.c1")).toBeNull();
    clearDraft("c2");
    expect(readDraft("c2")).toEqual({ text: "", attachments: [] });
  });

  it("reads broken entries as empty", () => {
    localStorage.setItem("ecru.chat.draft.bad", "{nope");
    expect(readDraft("bad")).toEqual({ text: "", attachments: [] });
  });

  it("hands queued tab drops over once, without duplicates", () => {
    queueAttachments(["a", "b"]);
    queueAttachments(["b", "c"]);
    expect(takeQueued()).toEqual(["a", "b", "c"]);
    expect(takeQueued()).toEqual([]);
  });
});
