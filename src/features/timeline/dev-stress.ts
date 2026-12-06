/**
 * Debug builds only: `ECRU_STRESS=<assets> ECRU_STRESS_SECS=<n>` loads the stress fixture and drives the
 * timeline itself (fit, zoom in, pan, fit again) inside the real Tauri window, logging the rendered node
 * count to the app log every 10 s. Memory is measured from outside (scripts/stress-tauri.sh).
 */
import { invoke } from "@tauri-apps/api/core";
import { actions } from "../../data/store";
import { navigate } from "../../shell/routes";
import { studioView } from "../studio/view";

interface DevStress {
  assets: number;
  secs: number;
}

const counts = () => ({
  nodes: document.querySelectorAll(".react-flow__node").length,
  edges: document.querySelectorAll(".react-flow__edge").length,
  imgs: document.querySelectorAll(".tl-view img").length,
  dom: document.getElementsByTagName("*").length,
  clusters: Number(document.querySelector(".tl-lod")?.getAttribute("data-points") ?? 0),
  tiles: document.querySelectorAll(".tile").length,
  thumbs: document.querySelectorAll(".lib-scroll img").length,
});

export async function runDevStress() {
  const opts = await invoke<DevStress | null>("dev_stress").catch(() => null);
  if (!opts) return;
  actions.setScenario(opts.assets > 2000 ? "stress5000" : "stress");
  await new Promise((r) => setTimeout(r, 2000));
  const log = (line: string) => invoke("dev_log", { line }).catch(() => undefined);
  const start = Date.now();
  let step = 0;
  let next = 0;
  void log(`stress start ${JSON.stringify({ ...opts, ...counts() })}`);
  const timer = setInterval(() => {
    const t = (Date.now() - start) / 1000;
    if (t > opts.secs) {
      clearInterval(timer);
      studioView.fit();
      setTimeout(() => void log(`stress end ${JSON.stringify(counts())}`), 500);
      return;
    }
    // 16 s cycle. Timeline (8 s): fully zoomed out, card level in a moving spot, pan across, back out.
    // Library (8 s, Phase 9): scroll the virtualized grid, every other round as masonry.
    const cycle = step % 160;
    if (cycle >= 80) {
      step++;
      if (cycle === 80) {
        if ((step / 160) % 2 >= 1) localStorage.setItem("ecru.library.view", "masonry");
        else localStorage.setItem("ecru.library.view", "grid");
        navigate("library");
      }
      const el = document.querySelector<HTMLElement>(".lib-scroll");
      if (el) el.scrollTop = ((cycle - 80) * 997) % Math.max(1, el.scrollHeight - el.clientHeight);
      if (cycle === 159) navigate("studio");
      if (t >= next) {
        next += 10;
        void log(`stress t=${Math.round(t)} ${JSON.stringify({ phase: cycle, ...counts() })}`);
      }
      return;
    }
    const phase = step++ % 80;
    if (phase === 0) studioView.fit();
    else if (phase === 20 || (phase > 20 && phase < 60)) {
      const zoom = phase < 40 ? 0.3 : 0.7;
      studioView.setViewport({
        x: -((step * 211) % 40000) * zoom - (phase - 20) * 40,
        y: -((step * 7) % 600) * zoom,
        zoom,
      });
    }
    if (t >= next) {
      next += 10;
      void log(`stress t=${Math.round(t)} ${JSON.stringify({ phase, ...counts() })}`);
    }
  }, 100);
}

/**
 * Debug builds only: `ECRU_SMOKE=1` with the mock provider running (scripts/mock-provider.mjs) and its
 * key in the profile drives the live path in the real window: catalog → Composer → preflight → submit →
 * job event → timeline card → thumbnail over media://. Results go to the app log (scripts/smoke-tauri.sh).
 */
export async function runDevSmoke() {
  const on = await invoke<boolean>("dev_smoke").catch(() => false);
  if (!on) return;
  const { actions, getState, catalogOf, live } = await import("../../data/store");
  const log = (line: string) => invoke("dev_log", { line }).catch(() => undefined);
  const until = async (what: string, ok: () => boolean, ms = 30_000) => {
    const end = Date.now() + ms;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  };
  try {
    await until("catalog", () => catalogOf(getState()).some((m) => m.provider === "mock"));
    await until("library", () => getState().library === "ready");
    const before = getState().assets.length;
    await actions.createProject("Smoke");
    actions.setModality("image");
    actions.setTask("t2i");
    const model = catalogOf(getState()).find((m) => m.model === "mock/still-fast");
    if (!model) throw new Error("mock/still-fast missing");
    actions.setModel(model.name);
    actions.composer({ prompt: "a red paper lantern, smoke test", count: 2 });
    void log(`smoke composer ${getState().composer.offer}`);
    actions.generate();
    await until(
      "two placeholders",
      () => getState().assets.filter((a) => a.status === "running").length >= 1,
      10_000,
    );
    void log(`smoke submitted ${JSON.stringify({ preflight: getState().preflight })}`);
    await until(
      "two results",
      () => getState().assets.filter((a) => a.status === "done").length >= before + 2,
      60_000,
    );
    await new Promise((r) => setTimeout(r, 1500));
    const imgs = [...document.querySelectorAll<HTMLImageElement>(".tl-view img")];
    const loaded = imgs.filter((i) => i.complete && i.naturalWidth > 0).length;
    const done = getState().assets.filter((a) => a.status === "done");
    void log(
      `smoke done ${JSON.stringify({
        assets: done.length,
        project: getState().project,
        ids: done.map((a) => a.id),
        costs: done.map((a) => a.cost),
        cards: document.querySelectorAll(".react-flow__node").length,
        imgs: imgs.length,
        loaded,
        src: imgs[0]?.src,
      })}`,
    );
    await live.loadLibrary(true);
    void log(`smoke reload ${JSON.stringify({ assets: getState().assets.length })}`);
    const character = await smokePhase5(
      done.map((a) => a.id),
      log,
      until,
    );
    if (getState().catalog.some((m) => m.provider === "nanogpt")) await smokePhase6(log, until);
    await smokePhase7(
      done.map((a) => a.id),
      character,
      log,
      until,
    );
    await smokePhase9(
      done.map((a) => a.id),
      log,
      until,
    );
    await smokePhase8(log, until);
    void log("smoke ok");
  } catch (e) {
    void log(`smoke failed ${String(e)}`);
  }
}

/**
 * Phase 5 in the real window: presets seeded into the router, prompt AI streamed over a Tauri channel
 * from a keyless OpenAI-compatible server (the mock's /llm/v1), Describe with a library image, and a
 * character saved as a router reference that fills the Composer's slots.
 */
async function smokePhase5(
  ids: string[],
  log: (line: string) => Promise<unknown>,
  until: (what: string, ok: () => boolean, ms?: number) => Promise<void>,
): Promise<string> {
  const { actions, getState, live, slotsOf, currentModel } = await import("../../data/store");
  const core = await import("../../core");
  const ai = await import("../../prompt-ai/state");
  await live.loadPresets();
  await until("presets", () => getState().presets.length >= 20, 10_000);
  void log(`smoke presets ${getState().presets.length}`);
  await core.llmEndpointAdd("Smoke LLM", "http://127.0.0.1:8799/llm/v1");
  await ai.loadAi();
  const ep = ai.aiState().providers.find((p) => p.name === "Smoke LLM");
  if (!ep) throw new Error("custom endpoint missing");
  const models = await ai.loadModels(ep.id);
  for (const task of ["enhance", "describe"] as const) await ai.setChoice(task, ep.id, "mock-llm");
  const run = (action: "enhance" | "describe", imageAssetId?: string) =>
    new Promise<string>((resolve, reject) => {
      let parts = 0;
      ai.runAi(
        action,
        { prompt: "a lantern", modality: "image", imageAssetId },
        {
          onText: () => parts++,
          onDone: (t) => resolve(`${t} (${parts} deltas)`),
          onError: (e) => reject(new Error(e)),
        },
      );
    });
  void log(`smoke llm models ${models.map((m) => m.id).join(",")}`);
  void log(`smoke enhance ${await run("enhance")}`);
  void log(`smoke describe ${await run("describe", ids[0])}`);
  const saved = await core.characterSave({
    id: null,
    name: "Smoke Character",
    description: "an adult test character",
    images: [
      { view: "face", assetId: ids[0] ?? "" },
      { view: "body", assetId: ids[1] ?? "" },
    ],
  });
  await live.loadReferences();
  const ref = getState().references.find((r) => r.name === "Smoke Character");
  actions.setModality("image");
  actions.setTask("t2i");
  actions.useCharacter(saved.id);
  const c = getState().composer;
  void log(
    `smoke character ${JSON.stringify({
      roles: ref?.assets.map((a) => a.role),
      task: c.task,
      slots: slotsOf(currentModel(getState()), c.task).length,
      filled: c.slots.filter(Boolean),
    })}`,
  );
  return saved.id;
}

/**
 * Phase 6 in the real window, only when the profile holds a NanoGPT key (a placeholder is enough):
 * NanoGPT models from the public lists in the Composer's picker with provider, price and content
 * label, the free quote for the chosen input, and a video offer. Nothing is generated.
 */
async function smokePhase6(
  log: (line: string) => Promise<unknown>,
  until: (what: string, ok: () => boolean, ms?: number) => Promise<void>,
) {
  const { actions, getState, live, jobEstimate } = await import("../../data/store");
  const { offerKey } = await import("../../data/catalog");
  const nano = getState().catalog.filter((m) => m.provider === "nanogpt");
  const count = (modality: string) => nano.filter((m) => m.modality === modality).length;
  void log(
    `smoke nanogpt models ${JSON.stringify({ image: count("image"), video: count("video") })}`,
  );
  for (const [modality, task, id] of [
    ["image", "edit", "minimax-h3/image-edit"],
    ["video", "t2v", "video:wan-25"],
  ] as const) {
    const m = nano.find((x) => x.model === id);
    if (!m) throw new Error(`${id} missing`);
    actions.setModality(modality);
    actions.setTask(task);
    actions.setModel(m.name);
    actions.setOffer(offerKey(m));
    actions.composer({ prompt: "a red paper lantern, smoke test" });
    await live.refreshPrice();
    await until("quote", () => getState().quote !== null, 15_000).catch(() => undefined);
    document.querySelector<HTMLElement>('[aria-label="Choose a model"]')?.click();
    await new Promise((r) => setTimeout(r, 800));
    const items = document.querySelectorAll(".cmd-list .menu-item").length;
    const provs = [...document.querySelectorAll(".prov")].map((e) => e.textContent);
    void log(
      `smoke nanogpt ${modality} ${JSON.stringify({
        offer: getState().composer.offer,
        estimate: jobEstimate(getState()),
        quote: getState().quote?.usd ?? null,
        content: m.content,
        pickerItems: items,
        providers: provs,
      })}`,
    );
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    (document.activeElement as HTMLElement | null)?.blur();
    await new Promise((r) => setTimeout(r, 300));
  }
}

/**
 * Phase 7 in the real window: the LORAS page, a local .safetensors added in chunks and a link added
 * (HEAD check), a mock job whose LoRA the core uploads through the router (the mock refuses unresolved
 * paths), the Inspector's LoRA record, a mock training that lands in the library for the character,
 * and, when the profile holds a SpicyAPI key, the Composer's LoRA section on a SpicyAPI `-lora` model
 * with the free quote. Nothing is paid.
 */
async function smokePhase7(
  ids: string[],
  character: string,
  log: (line: string) => Promise<unknown>,
  until: (what: string, ok: () => boolean, ms?: number) => Promise<void>,
) {
  const store = await import("../../data/store");
  const { actions, getState, live, catalogOf } = store;
  const core = await import("../../core");
  const { navigate } = await import("../../shell/routes");
  const { offerKey } = await import("../../data/catalog");
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  navigate("loras");
  await wait(800);
  void log(
    `smoke loras page ${JSON.stringify({
      empty: !!document.querySelector(".loras-page .empty"),
      add: [...document.querySelectorAll(".loras-page button")]
        .map((b) => b.textContent)
        .filter(Boolean)
        .slice(0, 3),
    })}`,
  );
  const head = new TextEncoder().encode('{"__metadata__":{"format":"pt"}}');
  const bytes = new Uint8Array(8 + head.length + 4096);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(head.length), true);
  bytes.set(head, 8);
  const file = new File([bytes], "smoke-grain.safetensors", { type: "application/octet-stream" });
  let chunks = 0;
  const local = await core.loraImport(
    file,
    { baseFamily: "mock-still", triggerWords: ["smokegrain"], defaultScale: 0.7 },
    () => chunks++,
  );
  const link = await core.loraAddUrl(
    "https://huggingface.co/goofyai/3D_Render_for_Flux/blob/main/3D_render_flux.safetensors",
    { baseFamily: "flux.1", triggerWords: ["3D render"], defaultScale: 1 },
  );
  const bad = await core
    .loraImport(new File([new Uint8Array(16)], "x.ckpt"), {
      baseFamily: "",
      triggerWords: [],
      defaultScale: 1,
    })
    .then(
      () => "accepted",
      (e: unknown) => String(e),
    );
  await live.loadLoras();
  await wait(600);
  void log(
    `smoke loras added ${JSON.stringify({
      rows: document.querySelectorAll(".lora-row").length,
      detail: document.querySelector(".lora-detail .t-panel")?.textContent,
      chunks,
      local: {
        kind: local.sourceKind,
        size: local.fileSize,
        file: local.filePath?.endsWith(".safetensors"),
      },
      link: { url: link.url, size: link.fileSize, name: link.name },
      ckpt: bad,
    })}`,
  );

  navigate("studio");
  actions.setModality("image");
  actions.setTask("t2i");
  const mock = catalogOf(getState()).find((m) => m.model === "mock/still-lora");
  if (!mock) throw new Error("mock/still-lora missing");
  actions.setModel(mock.name);
  actions.composer({ prompt: "a red paper lantern, smoke test", count: 1 });
  actions.addLora(local.id);
  actions.addLora(link.id);
  const c = getState().composer;
  void log(
    `smoke composer lora ${JSON.stringify({
      loras: c.loras.map((l) => l.name),
      prompt: c.prompt,
      refusedFlux: !c.loras.some((l) => l.id === link.id),
    })}`,
  );
  const before = getState().assets.filter((a) => a.status === "done").length;
  actions.generate();
  await until(
    "lora job",
    () => getState().assets.filter((a) => a.status === "done").length > before,
    60_000,
  );
  const made = getState()
    .assets.filter((a) => a.status === "done")
    .at(-1);
  await live.loadLoras();
  void log(
    `smoke lora job ${JSON.stringify({
      model: made?.model,
      loras: made?.loras,
      input: made?.input.loras,
      usage: getState().loraUsage[local.id]?.length ?? 0,
    })}`,
  );

  await live.loadTrainings();
  const trainer = getState().trainers.find((t) => t.provider === "mock");
  if (!trainer) throw new Error("mock trainer missing");
  const t = await core.trainingStart({
    characterId: character,
    provider: "mock",
    trainer: trainer.spec.id,
    name: "Smoke Character LoRA",
    triggerWord: "smokechar_ecru",
    steps: null,
    images: ids.map((assetId) => ({ assetId, caption: "standing, studio light" })),
    confirmedUsd: 0.5,
  });
  await until(
    "training",
    () =>
      ["succeeded", "failed"].includes(
        getState().trainings.find((x) => x.id === t.id)?.state ?? "",
      ),
    60_000,
  );
  const done = getState().trainings.find((x) => x.id === t.id);
  const trained = getState().loras.find((l) => l.id === done?.loraId);
  const wrongPrice = await core
    .trainingStart({
      ...t,
      characterId: character,
      trainer: trainer.spec.id,
      steps: null,
      images: ids.map((assetId) => ({ assetId, caption: "" })),
      confirmedUsd: 0.4,
    })
    .then(
      () => "started",
      (e: unknown) => String(e),
    );
  void log(
    `smoke training ${JSON.stringify({
      state: done?.state,
      error: done?.error,
      lora: trained && {
        character: trained.characterId === character,
        family: trained.baseFamily,
        words: trained.triggerWords,
      },
      wrongPrice,
    })}`,
  );

  // The trained LoRA is usable right away: uploaded through the router like any local file.
  if (trained) {
    actions.composer({ loras: [], prompt: "a portrait, smoke test" });
    actions.addLora(trained.id);
    const n = getState().assets.filter((a) => a.status === "done").length;
    actions.generate();
    await until(
      "trained lora job",
      () => getState().assets.filter((a) => a.status === "done").length > n,
      60_000,
    );
    const out = getState()
      .assets.filter((a) => a.status === "done")
      .at(-1);
    void log(
      `smoke trained lora job ${JSON.stringify({ loras: out?.loras.map((l) => l.name), input: out?.input.loras, prompt: out?.prompt })}`,
    );
  }

  // The character LoRA wizard renders from the character page (References › character › Train LoRA).
  navigate("references");
  await wait(800);
  document.querySelector<HTMLElement>(".char-card")?.click();
  await wait(600);
  [...document.querySelectorAll<HTMLButtonElement>("button")]
    .find((b) => b.textContent?.trim() === "Train LoRA")
    ?.click();
  await wait(800);
  void log(
    `smoke lora wizard ${JSON.stringify({
      open: !!document.querySelector(".lora-wizard"),
      sections: [...document.querySelectorAll(".lora-wizard .section-label, .lora-wizard .t-label")]
        .map((e) => e.textContent)
        .slice(0, 12),
      dataset: document.querySelectorAll(".dataset-item").length,
      trigger: document.querySelector<HTMLInputElement>(
        '.lora-wizard input[aria-label="Trigger word"]',
      )?.value,
      trainings: document.querySelectorAll(".lora-wizard .training-row").length,
      characterLoras: getState().loras.filter((l) => l.characterId === character).length,
    })}`,
  );
  navigate("studio");
  await wait(300);

  const spicy = catalogOf(getState()).find(
    (m) =>
      m.provider === "spicyapi" &&
      m.model === "black-forest-labs/flux-1-schnell-lora/text-to-image",
  );
  if (!spicy) {
    void log("smoke spicyapi lora skipped (no key in the profile)");
    return;
  }
  actions.resetComposer();
  actions.setModality("image");
  actions.setTask("t2i");
  actions.setModel(spicy.name);
  actions.setOffer(offerKey(spicy));
  actions.composer({ prompt: "a red paper lantern on a wooden table" });
  actions.addLora(local.id);
  actions.addLora(link.id);
  actions.setLoraScale(link.id, 9);
  await wait(500);
  await live.refreshPrice();
  await until("quote", () => getState().quote !== null, 15_000).catch(() => undefined);
  const slider = document.querySelector<HTMLElement>(".lora [role=slider]");
  document.querySelector<HTMLElement>('.section button[aria-label="Add LoRA"]')?.click();
  await wait(500);
  const options = [...document.querySelectorAll(".lora-pick [role=option]")].map((o) => ({
    text: o.querySelector(".menu-text")?.textContent,
    disabled: (o as HTMLButtonElement).disabled,
  }));
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  void log(
    `smoke spicyapi lora ${JSON.stringify({
      offer: getState().composer.offer,
      section: !!document.querySelector(".lora"),
      loras: getState().composer.loras.map((l) => l.name),
      prompt: getState().composer.prompt,
      sliderMax: slider?.getAttribute("aria-valuemax"),
      scale: getState().composer.loras[0]?.scale,
      input: store.composedInput(getState(), spicy).loras,
      family: spicy.lora?.baseFamilies,
      max: spicy.lora?.max,
      estimate: store.jobEstimate(getState()),
      quote: getState().quote?.usd ?? null,
      options,
    })}`,
  );
}

/**
 * Phase 8 in the real window against the mock ComfyUI (scripts/mock-comfyui.mjs on 8796): Settings ›
 * Local connects (the router restarts with COMFYUI_URL), the templates appear as "Local · ComfyUI"
 * models, a T2I job with a LoRA the server lists runs and lands in the timeline, and with the server
 * unreachable the local models disappear without a catalog error.
 */
async function smokePhase8(
  log: (line: string) => Promise<unknown>,
  until: (what: string, ok: () => boolean, ms?: number) => Promise<void>,
) {
  const { actions, getState, live, catalogOf } = await import("../../data/store");
  const core = await import("../../core");
  const { navigate } = await import("../../shell/routes");
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const healthy = async () => {
    await wait(500);
    for (let i = 0; i < 100 && (await core.routerStatus()).state !== "healthy"; i++)
      await wait(200);
  };
  const local = () => catalogOf(getState()).filter((m) => m.provider === "comfyui-local");

  navigate("settings");
  await wait(800);
  const rows = document.querySelectorAll(".local-server").length;
  const restarted = await core.localSet("comfyui-local", "http://127.0.0.1:8796", "");
  const test = await core.localTest("comfyui-local");
  await live.loadCatalog(false);
  await until("local templates", () => local().length > 0);
  await healthy();
  void log(
    `smoke local connect ${JSON.stringify({
      rows,
      restarted,
      version: test.version,
      gpu: test.devices[0]?.name,
      models: test.models,
      templates: local().map((m) => m.model),
    })}`,
  );

  const head = new TextEncoder().encode('{"__metadata__":{"format":"pt"}}');
  const bytes = new Uint8Array(8 + head.length);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(head.length), true);
  bytes.set(head, 8);
  const lora = await core.loraImport(
    new File([bytes], "mock-style.safetensors"),
    { baseFamily: "sd1.5", triggerWords: ["mockstyle"], defaultScale: 0.8 },
    () => undefined,
  );
  await live.loadLoras();
  navigate("studio");
  actions.setModality("image");
  actions.setTask("t2i");
  const sd = local().find((m) => m.model === "sd15-t2i");
  if (!sd) throw new Error("sd15-t2i missing");
  actions.setModel(sd.name);
  actions.composer({ prompt: "a paper boat, local smoke test", count: 1 });
  actions.addLora(lora.id);
  await wait(800);
  const card = document.querySelector(".model-card");
  void log(
    `smoke local composer ${JSON.stringify({
      model: getState().composer.offer,
      loras: getState().composer.loras.map((l) => l.name),
      price: card?.querySelector(".prov .t-mono")?.textContent,
      blocker: document.querySelector(".preflight.is-blocked")?.textContent ?? null,
    })}`,
  );
  const before = getState().assets.filter((a) => a.status === "done").length;
  actions.generate();
  await until(
    "local job",
    () => getState().assets.filter((a) => a.status === "done").length > before,
    90_000,
  );
  await wait(1500);
  const made = getState()
    .assets.filter((a) => a.status === "done")
    .at(-1);
  void log(
    `smoke local job ${JSON.stringify({
      provider: made?.provider,
      model: made?.model,
      prompt: made?.prompt,
      ckpt: made?.input.ckpt_name,
      seed: typeof made?.seed === "number",
      loras: made?.loras,
      cost: made?.cost,
      card: !!document.querySelector(`.react-flow__node[data-id="${made?.id ?? ""}"]`),
    })}`,
  );

  await smokePhase8b(log, until);

  await core.localSet("comfyui-local", "http://127.0.0.1:9", "");
  await live.loadCatalog(false);
  await healthy();
  void log(
    `smoke local offline ${JSON.stringify({
      models: local().length,
      catalogError: getState().catalogError,
      hasProvider: getState().hasProvider,
      composer: getState().composer.offer,
    })}`,
  );
  if (local().length || getState().catalogError?.includes("ComfyUI"))
    throw new Error("local models still offered");
}

/**
 * Phase 8b in the real window: percent progress of a ComfyUI job from the websocket (mock streams
 * steps), the missing-model note with download links (Wan 2.2 14B on the mock lacks its experts), an
 * inpaint job with a mask painted in the Composer's mask editor, and a LoRA training on the mock
 * RunPod (a user package in the profile points the runpod package at scripts/mock-runpod.mjs).
 */
async function smokePhase8b(
  log: (line: string) => Promise<unknown>,
  until: (what: string, ok: () => boolean, ms?: number) => Promise<void>,
) {
  const store = await import("../../data/store");
  const { actions, getState, catalogOf, live } = store;
  const core = await import("../../core");
  const { navigate } = await import("../../shell/routes");
  const { podEstimate } = await import("../../characters/dataset");
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const local = (id: string) =>
    catalogOf(getState()).find((m) => m.provider === "comfyui-local" && m.model === id);
  const done = () => getState().assets.filter((a) => a.status === "done");

  // 1. Percent progress on the card while ComfyUI samples (40 steps × the mock's step time).
  navigate("studio");
  const sd = local("sd15-t2i");
  if (!sd) throw new Error("sd15-t2i missing");
  actions.setModality("image");
  actions.setTask("t2i");
  actions.setModel(sd.name);
  actions.composer({
    prompt: "a lighthouse, progress smoke test",
    count: 1,
    loras: [],
    values: { ...getState().composer.values, steps: 40 },
  });
  const before = done().length;
  actions.generate();
  const fractions: number[] = [];
  const texts = new Set<string>();
  const end = Date.now() + 90_000;
  while (done().length <= before && Date.now() < end) {
    const run = getState().assets.find((a) => a.status === "running");
    if (run && getState().selected !== run.id) actions.select(run.id, true);
    if (run?.progress !== undefined) fractions.push(run.progress);
    for (const el of document.querySelectorAll(
      ".card-th-running:not(.is-indeterminate) .card-pct, .insp-placeholder .card-pct, .insp-placeholder .t-mono",
    ))
      if (el.textContent) texts.add(el.textContent);
    await wait(150);
  }
  void log(
    `smoke progress ${JSON.stringify({
      seen: fractions.length,
      max: Math.max(0, ...fractions),
      rising: fractions.every((f, i) => i === 0 || f >= (fractions[i - 1] ?? 0)),
      shown: [...texts].filter((x) => /%|step/.test(x)).slice(0, 6),
    })}`,
  );
  if (!fractions.some((f) => f > 0 && f < 1)) throw new Error("no percent progress");

  // 2. Missing model files with their download page (no automatic download, the link is not opened).
  const wan = local("wan22-14b-i2v");
  if (!wan) throw new Error("wan22-14b-i2v missing");
  actions.setModality("video");
  actions.setTask("i2v");
  actions.setModel(wan.name);
  await wait(600);
  const rows = [...document.querySelectorAll(".local-downloads li")];
  void log(
    `smoke missing models ${JSON.stringify({
      files: rows.map((r) => r.querySelector(".t-mono")?.textContent),
      meta: rows[0]?.querySelector(".t-meta")?.textContent,
      buttons: rows.filter((r) => r.querySelector("button")?.textContent === "Open download page")
        .length,
      blocker: store.blockerOf(getState()),
    })}`,
  );
  if (rows.length !== 2) throw new Error("missing-model note not shown");

  // 3. Inpaint: a picture, a mask painted in the editor, the job through ComfyUI.
  const inpaint = local("checkpoint-inpaint");
  if (!inpaint) throw new Error("checkpoint-inpaint missing");
  actions.setModality("image");
  actions.setTask("edit");
  actions.setModel(inpaint.name);
  const pic = done().find((a) => a.kind === "image" && a.provider === "mock");
  if (!pic) throw new Error("no picture for inpaint");
  actions.setSlot(0, pic.id);
  actions.composer({ prompt: "a red door, inpaint smoke test" });
  await wait(500);
  const blockedBefore = store.blockerOf(getState());
  document.querySelector<HTMLButtonElement>('.slot button[aria-label="Paint the mask"]')?.click();
  await until("mask canvas", () => !!document.querySelector(".mask-canvas"), 10_000);
  const canvas = document.querySelector<HTMLCanvasElement>(".mask-canvas");
  if (!canvas) throw new Error("no mask canvas");
  const r = canvas.getBoundingClientRect();
  const at = (fx: number, fy: number) => ({
    clientX: r.left + r.width * fx,
    clientY: r.top + r.height * fy,
    pointerId: 1,
    bubbles: true,
  });
  canvas.dispatchEvent(new PointerEvent("pointerdown", at(0.3, 0.3)));
  for (let i = 1; i <= 10; i++)
    canvas.dispatchEvent(new PointerEvent("pointermove", at(0.3 + i * 0.04, 0.3 + i * 0.03)));
  canvas.dispatchEvent(new PointerEvent("pointerup", at(0.7, 0.6)));
  await wait(200);
  [...document.querySelectorAll<HTMLButtonElement>(".dialog button")]
    .find((b) => b.textContent?.trim() === "Use mask")
    ?.click();
  await until("mask in its slot", () => !!getState().composer.slots[1], 15_000);
  const maskAsset = getState().assets.find((a) => a.id === getState().composer.slots[1]);
  const input = store.composedInput(getState(), inpaint) as Record<
    string,
    { inputs: Record<string, unknown> }
  >;
  const beforeInpaint = done().length;
  actions.generate();
  await until("inpaint job", () => done().length > beforeInpaint, 90_000);
  const made = done().at(-1);
  void log(
    `smoke inpaint ${JSON.stringify({
      blockedBefore,
      mask: { mime: maskAsset?.file.format, w: maskAsset?.width, h: maskAsset?.height },
      picture: { w: pic.width, h: pic.height },
      graph: { image: input["10"]?.inputs.image, mask: input["11"]?.inputs.image },
      job: { provider: made?.provider, model: made?.model, prompt: made?.prompt },
    })}`,
  );

  // 4. RunPod (mock): live GPU prices, a confirmed run with progress, the LoRA, the pod deleted.
  const trainers = await core.trainersList();
  const pod = trainers.find((x) => x.provider === "runpod" && x.spec.id === "ai-toolkit:sdxl");
  if (!pod?.keySet) throw new Error("runpod trainer not ready");
  const bases = await core.baseModelsList();
  const sdxlBase = bases.find((b) => b.id === "sdxl-base");
  if (!sdxlBase) throw new Error("no SDXL starter base model");
  const offers = await core.podOffers("runpod", "ai-toolkit:sdxl");
  const gpu = offers.gpus.find((g) => g.id === offers.defaultGpu);
  if (!gpu) throw new Error("no default GPU");
  const est = podEstimate(pod.spec, gpu, "COMMUNITY", 500);
  if (!est) throw new Error("no estimate");
  const pics = done()
    .filter((a) => a.kind === "image")
    .slice(0, 4);
  while (pics.length < 4 && pics[0]) pics.push(pics[0]);
  const run = await core.trainingStart({
    characterId: null,
    provider: "runpod",
    trainer: "ai-toolkit:sdxl",
    name: "RunPod smoke LoRA",
    triggerWord: "slow",
    steps: 500,
    images: pics.map((a) => ({ assetId: a.id, caption: "a picture" })),
    confirmedUsd: est.usd,
    pod: { gpu: gpu.id, cloud: "COMMUNITY", maxUsd: 1.5 },
    baseModel: sdxlBase.id,
  });
  navigate("loras");
  const lines = new Set<string>();
  let row = run;
  const stop = Date.now() + 120_000;
  while (Date.now() < stop) {
    await live.loadTrainings();
    row = getState().trainings.find((t) => t.id === run.id) ?? row;
    for (const p of document.querySelectorAll(".training-progress p")) {
      if (p.textContent) lines.add(p.textContent);
    }
    if (["succeeded", "failed", "cancelled"].includes(row.state)) break;
    await wait(400);
  }
  await live.loadLoras();
  void log(
    `smoke runpod ${JSON.stringify({
      gpu: gpu.name,
      live: gpu.live,
      perHour: gpu.usdPerHr.COMMUNITY,
      estimate: est.usd,
      state: row.state,
      error: row.error,
      podTerminated: row.request.podTerminated,
      costUsd: row.request.costUsd,
      progress: [...lines].slice(0, 6),
      lora: getState().loras.some((l) => l.id === row.loraId),
      base: row.request.baseModel ? sdxlBase.name : null,
      trainers: trainers.filter((x) => x.spec.engine).length,
      starters: bases.filter((b) => b.suggested).length,
    })}`,
  );
  if (row.state !== "succeeded" || row.request.podTerminated !== true)
    throw new Error("runpod training did not finish cleanly");
  navigate("studio");
}

/**
 * Phase 9 in the real window: library search, bulk tag, review and ZIP export through the router; a
 * chain against the mock (text to image → image to video → last frame to video → concat); an ffmpeg
 * tool (last frame); "Continue clip" into the Composer; Library and Tools pages render.
 */
async function smokePhase9(
  ids: string[],
  log: (line: string) => Promise<unknown>,
  until: (what: string, ok: () => boolean, ms?: number) => Promise<void>,
) {
  const { actions, getState, live, catalogOf } = await import("../../data/store");
  const core = await import("../../core");
  const { navigate } = await import("../../shell/routes");
  const { buildSteps, starterChain } = await import("../tools/chain");
  const { filterAssets, EMPTY_FILTER } = await import("../library/filter");
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  await actions.tagMany(ids, ["smoke-p9"], []);
  const found = await core.assetsSearch("smoke-p9", null);
  const filtered = filterAssets(
    getState().assets,
    { ...EMPTY_FILTER, tags: ["smoke-p9"] },
    "newest",
  );
  await actions.review(ids.slice(0, 1), { status: "approved", rating: 4 });
  const zip = await core.assetsExportZip(ids);
  navigate("library");
  await until("library tiles", () => document.querySelectorAll(".tile").length > 0, 10_000);
  const reviewBtn = [...document.querySelectorAll<HTMLButtonElement>(".lib-head button")].find(
    (b) => b.textContent?.includes("Review"),
  );
  reviewBtn?.click();
  await until("review overlay", () => !!document.querySelector(".review"), 5_000);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "5", bubbles: true }));
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await wait(500);
  await live.loadLibrary(true);
  const first = getState().assets.find((a) => a.id === ids[0]);
  void log(
    `smoke library ${JSON.stringify({
      search: found.length,
      tagged: filtered.length,
      review: first?.reviewStatus,
      rating: first?.rating,
      zip: zip.split(/[\\/]/).pop(),
    })}`,
  );

  const catalog = catalogOf(getState()).filter((m) => m.provider === "mock");
  const built = buildSteps(starterChain(catalog, "a paper lantern sways, smoke"), catalog);
  if ("error" in built) throw new Error(`chain: ${built.error} at ${built.at}`);
  const run = await core.chainStart(
    { name: "Smoke chain", steps: built.steps },
    getState().project,
  );
  let last = run;
  for (let i = 0; i < 600 && last.state === "running"; i++) {
    await wait(200);
    last = (await core.chainRuns()).find((r) => r.id === run.id) ?? last;
  }
  void log(
    `smoke chain ${JSON.stringify({
      state: last.state,
      steps: last.states.map((s) => `${s.state}:${s.assetIds.length}:${s.costUsd ?? "-"}`),
      frames: last.states.filter((s) => s.frameId).length,
      error: last.states.find((s) => s.error)?.error,
    })}`,
  );
  if (last.state !== "done") throw new Error(`chain ${last.state}`);
  await live.loadLibrary(true);
  const video = last.states[1]?.assetIds[0];
  if (!video) throw new Error("chain made no video");
  const frame = await actions.runMediaTool("extract_frame", { asset_id: video, at: "last" });
  await actions.continueClip(video);
  await until("continue clip", () => getState().composer.slots.some(Boolean), 10_000);
  const c = getState().composer;
  navigate("tools");
  await until("tools page", () => !!document.querySelector(".tool-page"), 5_000);
  void log(
    `smoke tools ${JSON.stringify({
      frame: frame.kind,
      frameThreads: frame.refs.map((r) => r.assetId === video),
      continue: { modality: c.modality, task: c.task, slots: c.slots.filter(Boolean).length },
      toolNav: document.querySelectorAll(".tool-nav").length,
    })}`,
  );
  navigate("studio");
}
