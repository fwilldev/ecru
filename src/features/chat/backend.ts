/**
 * The chat calls the page uses: the core's commands in the desktop app, a scripted mock LLM in the
 * browser preview (sample scenario), so the page can be seen and screenshotted without the core.
 * The mock never calls anything; its "results" are sample assets already in the store.
 */
import {
  llmModels,
  llmProviders,
  settingSet,
  settingsGet,
  type LlmModel,
  type LlmProvider,
} from "../../core";
import { SAMPLE_CATALOG, offerKey } from "../../data/catalog";
import { actions, getState } from "../../data/store";
import logo from "../../assets/ecru-logo-cream.svg";
import { previewDesign, renderLocalEdit, type LocalOp } from "../editor/localEdit";
import { refinerOf } from "../../catalog/refiner";
import { localEdit } from "../mcp/bridge";
import { dataUrl } from "../templates/preview";
import { fullOf } from "../references/common";
import { inTauri } from "../../shell/window-controls";
import { applyCharacterStep, findCharacter, type CharacterStepArgs } from "../../characters/step";
import * as api from "./api";
import { hasWords, searchWords } from "./state";
import type {
  ChatEvent,
  ChatFull,
  ChatInfo,
  ChatMessage,
  ChatPlan,
  ChatSend,
  PlanProgress,
  PlanStep,
  PlanStepArgs,
} from "./api";

const chats: ChatInfo[] = [];
const messages = new Map<string, ChatMessage[]>();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const uid = () => Math.random().toString(36).slice(2, 10);

const offerFor = (task: string) =>
  SAMPLE_CATALOG.find((m) => m.tasks.includes(task as never) && m.priceHint);

/** The mock's logo asset id: the Ecru wordmark (transparent SVG). */
const MOCK_LOGO = "sample-logo";

function quote(a: PlanStepArgs): PlanStep {
  if (["local_edit", "character", "template", "brand"].includes(a.action))
    return {
      args: a,
      quote: {
        modelName: null,
        content: null,
        count: 1,
        perJobUsd: 0,
        lowerBound: false,
        priceSource: null,
      },
    };
  const m =
    SAMPLE_CATALOG.find((x) => offerKey(x) === a.model) ??
    offerFor(a.task?.includes("video") ? "i2v" : "t2i");
  const per = m?.priceHint ? m.priceHint.usd * (m.priceHint.unit === "second" ? 5 : 1) : null;
  return {
    args: a,
    quote: {
      modelName: m?.name ?? null,
      content: m?.content ?? null,
      count: a.count ?? 1,
      perJobUsd: per,
      lowerBound: false,
      priceSource: "catalog",
    },
  };
}

/** Mock designs: result id → original source and ops (the core keeps them in app.db). */
const designs = new Map<string, api.Design>();

/** Full-size URL of an asset for the local renderer (the mock's logo is the Ecru wordmark). */
export const assetUrl = (id: string) => (id === MOCK_LOGO ? logo : fullOf(id));

/** The design behind a layout result, or null. */
export const designOf = inTauri
  ? api.designGet
  : async (id: string): Promise<api.Design | null> => designs.get(id) ?? null;

/** Renders a design again from its source and saves it as a new version; returns the asset id. */
export async function saveDesign(a: {
  source: string;
  ops: LocalOp[];
  revisionOf: string;
  name: string;
}): Promise<string> {
  if (!inTauri)
    return mockLocalEdit({
      action: "local_edit",
      source: a.source,
      ops: a.ops,
      revision_of: a.revisionOf,
    });
  const out = await localEdit({ ...a, project: null });
  return out.assetId;
}

/**
 * "Instagram post …": a free design (canvas, fade, headline, logo) on the attachment or the newest
 * image; "headline bigger / further up" on a mock design: a revision from the original source.
 */
function designPlan(text: string, last: string[], attachments: string[]): ChatPlan | null {
  const prev = last.map((id) => designs.get(id)).find(Boolean);
  if (prev && /bigger|größer|further up|weiter oben|smaller|kleiner|font|schrift/i.test(text)) {
    const ops = prev.ops.map((o) =>
      o.op === "text" && o.id === "headline"
        ? {
            ...o,
            size_pct: Math.round((o.size_pct ?? 6) * 1.2 * 10) / 10,
            offset_y_pct: (o.offset_y_pct ?? 0) - 6,
          }
        : o,
    );
    return priced({
      title: "Headline bigger and higher",
      steps: [
        quote({
          action: "local_edit",
          label: "Revised design",
          source: prev.source,
          revision_of: prev.asset,
          ops,
        }),
      ],
    });
  }
  if (!/post|story|design|instagram/i.test(text)) return null;
  const source =
    attachments[0] ?? getState().assets.find((a) => a.status === "done" && a.kind === "image")?.id;
  if (!source) return null;
  const quoted = /["'“„‚]([^"'“”‘’]+)["'”“‘’]/.exec(text)?.[1] ?? "Sommerfest im Studio";
  return priced({
    title: "Instagram post",
    steps: [
      quote({
        action: "local_edit",
        label: "Post 4:5",
        source,
        ops: [
          { op: "canvas", id: "canvas", width: 1080, height: 1350 },
          {
            op: "shape",
            id: "scrim",
            anchor: "bottom",
            w_pct: 100,
            h_pct: 45,
            opacity: 0.75,
            gradient: { from: "transparent", to: "black", direction: "bottom" },
          },
          {
            op: "text",
            id: "headline",
            text: quoted,
            anchor: "bottom-left",
            font: "fraunces",
            weight: 700,
            size_pct: 7,
            max_width_pct: 70,
            margin_pct: 7,
            offset_y_pct: -6,
            line_height: 1.05,
          },
          {
            op: "overlay_image",
            id: "logo",
            asset: MOCK_LOGO,
            anchor: "bottom-right",
            width_pct: 18,
            opacity: 0.95,
          },
        ],
      }),
    ],
  });
}

function priced(p: Pick<ChatPlan, "title" | "steps"> & Partial<ChatPlan>): ChatPlan {
  const steps = p.steps.map((s) => quote(s.args));
  const total = steps.reduce((n, s) => n + (s.quote.perJobUsd ?? 0) * s.quote.count, 0);
  return {
    id: p.id ?? uid(),
    title: p.title,
    summary: p.summary ?? null,
    steps,
    estimate: { totalUsd: total, unknown: false, lowerBound: false, allowed: true, problem: null },
    project: null,
    runId: null,
  };
}

/** "add text 'test'", "put the logo on it", "crop it square": a free local edit of the last result. */
function localPlan(text: string, last: string[]): ChatPlan | null {
  if (!/text|caption|logo|watermark|crop|square|schrift/i.test(text)) return null;
  const source =
    last[0] ?? getState().assets.find((a) => a.status === "done" && a.kind === "image")?.id;
  if (!source) return null;
  const quoted = /["'“„‚]([^"'“”‘’]+)["'”“‘’]/.exec(text)?.[1];
  const ops: LocalOp[] = [];
  if (/crop|square/i.test(text)) ops.push({ op: "crop", aspect: "1:1" });
  if (/text|caption|schrift/i.test(text) || quoted)
    ops.push({
      op: "text",
      text: quoted ?? "test",
      anchor: "bottom",
      size_pct: 8,
      color: "white",
      weight: "bold",
      shadow: true,
    });
  if (/logo|watermark/i.test(text))
    ops.push({
      op: "overlay_image",
      asset: MOCK_LOGO,
      anchor: "top-right",
      width_pct: 22,
      opacity: 0.9,
    });
  return priced({
    title: ops.some((o) => o.op === "text") ? "Text on the image" : "Local edit",
    steps: [quote({ action: "local_edit", source, ops })],
  });
}

/** The preview's character "Ecru" (seeded on first use), with a face and one outfit. */
function mockEcru() {
  const have = findCharacter(getState().characters, "Ecru");
  if (have) return have;
  const imgs = getState().assets.filter((a) => a.status === "done" && a.kind === "image");
  const ecru = {
    id: "mock-ecru",
    name: "Ecru",
    refName: "Ecru",
    description:
      "General: a woman in her late twenties, Northern European, calm and focused\nHair: shoulder-length ash-blonde hair, loose waves\nOutfit Casual: light denim jacket over a white t-shirt, black jeans, white sneakers",
    images: [
      ...(imgs[0] ? [{ view: "face", assetId: imgs[0].id }] : []),
      ...(imgs[1] ? [{ view: "outfit:Casual:front", assetId: imgs[1].id }] : []),
    ],
    updatedAt: "",
  };
  actions.setCharacters([...getState().characters, ecru]);
  return ecru;
}

/** "save the outfit", "speichere das Outfit", "give Ecru red hair": a free character step. */
function characterPlan(text: string, last: string[]): ChatPlan | null {
  const outfit = /outfit/i.test(text) && /save|speicher|keep|merk/i.test(text);
  const hair = /\b(hair|haare?)\b/i.test(text);
  if (!outfit && !hair) return null;
  const ch = mockEcru();
  const image =
    last[0] ??
    getState().assets.find(
      (a) => a.status === "done" && a.kind === "image" && a.id !== ch.images[0]?.assetId,
    )?.id;
  if (outfit)
    return priced({
      title: "Save outfit Handwerk",
      steps: [
        quote({
          action: "character",
          character_op: "add_outfit",
          character: ch.name,
          outfit: "Handwerk",
          outfit_prompt:
            "faded blue work overalls over a grey henley shirt, tan leather tool belt, brown leather work boots",
          images: image ? { front: image } : {},
        }),
      ],
    });
  return priced({
    title: "Ecru: red hair",
    steps: [
      quote({
        action: "character",
        character_op: "update",
        character: ch.name,
        fields: { hair: "shoulder-length copper-red hair, loose waves" },
        phrase: "Ecru, copper-red hair",
      }),
    ],
  });
}

/** "Instagram post for Ecru Studio with this image, text …": the post template with the brand kit. */
async function templatePlan(
  text: string,
  last: string[],
  attached: string[],
): Promise<ChatPlan | null> {
  if (!/instagram|post|story|template|vorlage/i.test(text)) return null;
  const image =
    attached[0] ??
    last[0] ??
    getState().assets.find((a) => a.status === "done" && a.kind === "image")?.id;
  if (!image) return null;
  const headline = /["'“„‚]([^"'“”‘’]+)["'”“‘’]/.exec(text)?.[1] ?? "Summer in the studio";
  const { mockPlan: plan } = await import("../templates/mock");
  return plan({
    template: /story/i.test(text) ? "starter-story" : "starter-ig-post",
    brand: "mock-brand",
    vars: { image, headline },
  });
}

function mockPlan(text: string, last: string[]): ChatPlan {
  const character = characterPlan(text, last);
  if (character) return character;
  const local = localPlan(text, last);
  if (local) return local;
  if (/hires|high.?res|sharper|schärfer/i.test(text)) {
    const source =
      last[0] ?? getState().assets.find((a) => a.status === "done" && a.kind === "image")?.id;
    const refiner = SAMPLE_CATALOG.find((m) => !m.tasks.includes("upscale") && !!refinerOf(m));
    return priced({
      title: "Hires",
      steps: [
        quote({
          action: "generate",
          task: "hires",
          model: refiner && offerKey(refiner),
          reason: "Low-denoise Krea 2 pass at 2k: sharper skin and fabric, the picture stays.",
          prompt: "",
          references: source ? [source] : [],
        }),
      ],
    });
  }
  const t2i = offerFor("t2i");
  const i2v = offerFor("i2v");
  const still = (prompt: string, count: number, refs?: string[]): PlanStepArgs => ({
    action: "generate",
    task: refs ? "image-to-image" : "text-to-image",
    model: t2i && offerKey(t2i),
    reason: "Strong prompt adherence at a low price per image.",
    prompt,
    count,
    aspect_ratio: "3:4",
    references: refs,
  });
  if (/video|animate/i.test(text))
    return priced({
      title: "Lantern festival clip",
      steps: [
        { ...quote(still("Paper lanterns rising over a dark river, warm glow, film still", 1)) },
        quote({
          action: "generate",
          task: "image-to-video",
          model: i2v && offerKey(i2v),
          reason: "Smooth camera motion from a start frame.",
          prompt: "The lanterns drift upward, slow push-in",
          references: ["{{step:1}}"],
          duration: 5,
          aspect_ratio: "16:9",
        }),
      ],
    });
  const edit = /darker|change|edit|make the/i.test(text) && last.length > 0;
  return priced({
    title: edit ? "Darker sky" : "Neon portrait set",
    summary: null,
    steps: [
      quote(
        edit
          ? still("Same scene, the sky a deep night blue, stars visible", 1, last.slice(0, 1))
          : still(
              "Portrait of a woman in a rain-soaked neon street at night, cinematic rim light",
              4,
            ),
      ),
    ],
  });
}

async function mockSend(req: ChatSend, emit: (e: ChatEvent) => void) {
  const list = messages.get(req.chatId) ?? [];
  const chat = chats.find((c) => c.id === req.chatId);
  const now = Date.now();
  const user: ChatMessage = {
    id: uid(),
    chatId: req.chatId,
    role: "user",
    content: {
      text: req.text,
      attachments: req.attachments ?? [],
      toolCalls: [],
      ask: null,
      error: null,
      cancelled: false,
    },
    plan: null,
    planStatus: null,
    jobIds: [],
    assetIds: [],
    costUsd: null,
    createdAt: now,
  };
  const reply: ChatMessage = { ...user, id: uid(), role: "assistant", createdAt: now + 1 };
  reply.content = { ...user.content, text: "", attachments: [] };
  emit({ type: "started", userMessageId: user.id, messageId: reply.id });
  if (chat && chat.title === "New chat") {
    chat.title = req.text.split(/\s+/).slice(0, 5).join(" ");
    emit({ type: "title", title: chat.title });
  }
  await wait(400);
  if (req.thinking && req.thinking !== "off") {
    const started = Date.now();
    const thought =
      "The user wants an image. A plan needs a text-to-image model;\nI should list models first, then pick one with good prompt adherence for the price.";
    reply.content.thinking = "";
    for (const w of thought.split(/(?<= )/)) {
      emit({ type: "thinking_delta", text: w });
      reply.content.thinking += w;
      await wait(60);
    }
    reply.content.thinkingMs = Date.now() - started;
  }
  const last = [...list].reverse().find((m) => m.assetIds.length)?.assetIds ?? [];
  if (/\?$/.test(req.text.trim()) && !/darker/.test(req.text)) {
    const ask = {
      question: "Should it be an image or a short video?",
      choices: ["Image", "Video"],
    };
    emit({ type: "ask_user", ...ask });
    reply.content.ask = ask;
  } else {
    const args = { task: "text-to-image" };
    emit({ type: "tool_call", id: "t1", name: "list_models", arguments: args });
    await wait(500);
    const summary = "8 models for text-to-image";
    emit({ type: "tool_result", id: "t1", name: "list_models", ok: true, summary });
    reply.content.toolCalls.push({ name: "list_models", arguments: args, ok: true, summary });
    const design = /template|vorlage|wie immer|as always/i.test(req.text)
      ? null
      : designPlan(req.text, last, req.attachments ?? []);
    if (design) {
      const step = design.steps[0]?.args;
      const src = step?.source && assetUrl(step.source);
      const pargs = { source: step?.source, ops: step?.ops };
      emit({ type: "tool_call", id: "t2", name: "preview_design", arguments: pargs });
      const shot = src
        ? await previewDesign(src, step?.ops ?? [], assetUrl, 360).catch(() => null)
        : null;
      const sum = shot ? JSON.stringify(shot.layout).slice(0, 200) : "no preview";
      emit({
        type: "tool_result",
        id: "t2",
        name: "preview_design",
        ok: !!shot,
        summary: sum,
        image: shot?.image,
      });
      reply.content.toolCalls.push({
        name: "preview_design",
        arguments: pargs,
        ok: !!shot,
        summary: sum,
      });
      // The working row shows the draft for a moment, as while a real model looks at it.
      await wait(1500);
    }
    const plan =
      design ??
      (await templatePlan(req.text, last, req.attachments ?? [])) ??
      mockPlan(req.text, last);
    const free = plan.steps[0]?.args.action === "local_edit";
    const revision = !!plan.steps[0]?.args.revision_of;
    const words = revision
      ? "Same design, rendered again from the original photo: the headline is about 20 % bigger and a bit higher; everything else stays as it was. Free."
      : design
        ? "A free design on your photo: a Fraunces headline over a soft dark fade, the logo bottom right. I checked the draft: nothing overlaps and the headline has strong contrast. Change anything on the card, then press *Run*."
        : plan.template
          ? `A free layout with the template **${plan.template.name}** and the brand kit ${plan.template.brandName ?? "–"}: logo bottom right, headline in the kit's font. Change the text or the kit on the card, then press *Run*.\n\nCaption:\n\nGolden hour in the studio, shot on film and finished by hand. Which frame is your favourite?\n\n#ecrustudio #filmlook #goldenhour #studiolife #behindthescenes #photography`
          : plan.steps[0]?.args.action === "character"
            ? "Ready to save, free. The card shows what changes; adjust the outfit prompt if you like, then press *Run*. Side and back views are missing; I can generate them next if you want."
            : free
              ? "A free local edit, no model needed: it runs on this computer. Adjust the text, position or colour on the card, then press *Run*."
              : `Here is a plan: **${plan.title}** with ${plan.steps.length === 1 ? (plan.steps[0]?.quote.modelName ?? "") : "two steps"}. It picks a model with good prompt adherence for the price; the estimate is on the card. Edit anything you like, then press *Run*.`;
    for (const w of words.split(/(?<= )/)) {
      emit({ type: "text_delta", text: w });
      reply.content.text += w;
      await wait(35);
    }
    emit({ type: "plan", plan });
    reply.plan = plan;
    reply.planStatus = "proposed";
  }
  reply.costUsd = 0.0004;
  messages.set(req.chatId, [...list, user, reply]);
  if (chat) chat.updatedAt = Date.now();
  emit({ type: "done", messageId: reply.id, costUsd: reply.costUsd, cancelled: false });
  return null;
}

/** Runs a local edit for real on a sample image and adds the result to the store as an asset. */
async function mockLocalEdit(args: PlanStepArgs): Promise<string> {
  const src = getState().assets.find((a) => a.id === args.source);
  const url = args.source && fullOf(args.source);
  if (!src || !url) throw new Error("unknown source");
  const out = await renderLocalEdit(url, args.ops ?? [], assetUrl);
  // A data URL like the template previews: the app's CSP has no `blob:`.
  const media = await dataUrl(out.blob);
  const id = `local-${uid()}`;
  actions.addAssets([
    {
      ...src,
      id,
      jobId: id,
      createdAt: Date.now(),
      modelName: "Local edit",
      cost: 0,
      media: { thumb: media, full: media },
      aspect: out.width / out.height,
    },
  ]);
  designs.set(id, {
    asset: id,
    source: args.source ?? "",
    ops: args.ops ?? [],
    revision_of: args.revision_of,
  });
  return id;
}

async function mockRun(planId: string, edited: ChatPlan | null, on: (p: PlanProgress) => void) {
  const msg = [...messages.values()].flat().find((m) => m.plan?.id === planId);
  if (!msg) throw new Error("unknown plan");
  if (edited) msg.plan = edited;
  const step = msg.plan?.steps[0]?.args;
  if (msg.plan?.steps.length === 1 && step?.action === "character") {
    const a = step as unknown as CharacterStepArgs;
    const list = getState().characters;
    const ch = findCharacter(list, a.character);
    const next = applyCharacterStep(ch, a);
    const saved = {
      ...ch,
      ...next,
      id: next.id ?? `mock-${uid()}`,
      refName: next.name,
      updatedAt: "",
    };
    await wait(500);
    actions.setCharacters([...list.filter((c) => c.id !== saved.id), saved]);
    msg.planStatus = "done";
    const done: PlanProgress = {
      messageId: msg.id,
      planId,
      status: "done",
      jobIds: [],
      assetIds: [],
      runId: null,
      steps: null,
      error: null,
    };
    on(done);
    return done;
  }
  if (msg.plan?.steps.length === 1 && step?.action === "local_edit") {
    const base: PlanProgress = {
      messageId: msg.id,
      planId,
      status: "running",
      jobIds: [],
      assetIds: [],
      runId: null,
      steps: null,
      error: null,
    };
    void mockLocalEdit(step).then(
      (id) => {
        msg.planStatus = "done";
        msg.assetIds = [id];
        on({ ...base, status: "done", assetIds: [id] });
      },
      (e) => {
        msg.planStatus = "failed";
        on({ ...base, status: "failed", error: String(e) });
      },
    );
    msg.planStatus = "running";
    return base;
  }
  const count = msg.plan?.steps.reduce((n, s) => n + (s.args.count ?? 1), 0) ?? 1;
  const video = msg.plan?.steps.some((s) => s.args.task?.includes("video"));
  const pool = getState().assets.filter(
    (a) => a.status === "done" && (video ? a.kind === "video" : a.kind === "image"),
  );
  const assets = pool.slice(0, video ? 1 : count).map((a) => a.id);
  const base: PlanProgress = {
    messageId: msg.id,
    planId,
    status: "running",
    jobIds: assets.map(() => uid()),
    assetIds: [],
    runId: null,
    steps: null,
    error: null,
  };
  msg.planStatus = "running";
  void wait(2600).then(() => {
    msg.planStatus = "done";
    msg.assetIds = assets;
    on({ ...base, status: "done", assetIds: assets });
  });
  return base;
}

const mock: { [K in keyof typeof api as K extends `chat${string}` ? K : never]: (typeof api)[K] } =
  {
    chatsList: async () => [...chats],
    chatSearch: async (query: string) => {
      const words = searchWords(query);
      return chats.flatMap((c) => {
        const m = [...(messages.get(c.id) ?? [])]
          .reverse()
          .find((x) => hasWords(x.content.text, words));
        return m ? [{ chatId: c.id, messageId: m.id, snippet: m.content.text.slice(0, 140) }] : [];
      });
    },
    chatGet: async (id: string): Promise<ChatFull> => {
      const chat = chats.find((c) => c.id === id);
      if (!chat) throw new Error("unknown chat");
      return { chat, messages: messages.get(id) ?? [], running: false };
    },
    chatCreate: async (title?: string, llm?: api.ChatLlm) => {
      const now = Date.now();
      const c: ChatInfo = {
        id: uid(),
        title: title ?? "New chat",
        llm: llm ?? null,
        quality: "balanced",
        pinned: {},
        createdAt: now,
        updatedAt: now,
      };
      chats.push(c);
      return c;
    },
    chatRename: async (id: string, title: string) => {
      const c = chats.find((x) => x.id === id);
      if (c) c.title = title;
      return null;
    },
    chatTitleApply: async (id: string, expected: string, answer: string) => {
      const c = chats.find((x) => x.id === id);
      const title = answer.split("\n")[0]?.trim().slice(0, 40) ?? "";
      if (!c || c.title !== expected || !title) return null;
      c.title = title;
      return title;
    },
    chatDelete: async (id: string) => {
      chats.splice(
        chats.findIndex((c) => c.id === id),
        1,
      );
      return null;
    },
    chatSetLlm: async (id: string, patch: Parameters<typeof api.chatSetLlm>[1]) => {
      const c = chats.find((x) => x.id === id);
      if (!c) throw new Error("unknown chat");
      Object.assign(
        c,
        Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)),
      );
      return { ...c };
    },
    chatSend: mockSend,
    chatCancel: async () => null,
    chatPlanEstimate: async (_chatId: string, plan: Parameters<typeof api.chatPlanEstimate>[1]) => {
      const use = plan.template;
      if (use && !plan.steps.length) {
        const { mockPlan: expand } = await import("../templates/mock");
        return {
          ...expand({ template: use.id, brand: use.brand, vars: use.vars as never }),
          id: plan.id ?? uid(),
        };
      }
      return { ...priced(plan), template: use ?? null };
    },
    chatPlanRun: mockRun,
    chatPlanCancel: async () => null,
    chatAssetOrigin: async () => null,
    chatLinkAssets: async (messageId: string, ids: string[]) => {
      const m = [...messages.values()].flat().find((x) => x.id === messageId);
      if (m) m.assetIds = [...m.assetIds, ...ids];
      return null;
    },
  };

export const chat: typeof mock = inTauri ? api : mock;

const mockSettings: Record<string, string> = {};
const mockProvider = (id: string, name: string, model: string): LlmProvider => ({
  id,
  name,
  baseUrl: "",
  defaultModel: model,
  chatDefaultModel: model,
  keyEnv: null,
  keySet: true,
  local: false,
  custom: false,
  api: id === "claude-code" ? "claude-code" : "openai",
  auth: "none",
});
const MOCK_MODELS: Record<string, LlmModel[]> = {
  "claude-code": [
    { id: "sonnet", name: "Claude Sonnet", vision: true, tools: true, reasoning: true },
  ],
  openrouter: [
    {
      id: "deepseek/deepseek-v4.1-flash",
      name: "DeepSeek V4.1 Flash",
      vision: false,
      tools: true,
      reasoning: true,
    },
    { id: "some/no-tools-model", name: "Tiny Instruct", vision: false, tools: false },
    {
      id: "other/maybe",
      name: "Maybe Tools 7B",
      vision: false,
      tools: null,
      reasoning: false,
    },
  ],
};

/** Prompt-AI providers, their models and app settings (the browser preview keeps them in memory). */
export const llm = inTauri
  ? { providers: llmProviders, models: llmModels, settings: settingsGet, set: settingSet }
  : {
      providers: async () => [
        mockProvider("claude-code", "Claude Code", "sonnet"),
        mockProvider("openrouter", "OpenRouter", "deepseek/deepseek-v4.1-flash"),
      ],
      models: async (id: string) => MOCK_MODELS[id] ?? [],
      settings: async () => ({ ...mockSettings }),
      set: async (k: string, v: string) => {
        mockSettings[k] = v;
        return null;
      },
    };
