/**
 * Debug builds only: `ECRU_STRESS=<assets> ECRU_STRESS_SECS=<n>` loads the stress fixture and drives the
 * timeline itself (fit, zoom in, pan, fit again) inside the real Tauri window, logging the rendered node
 * count to the app log every 10 s. Memory is measured from outside (scripts/stress-tauri.sh).
 */
import { invoke } from "@tauri-apps/api/core";
import { actions } from "../../data/store";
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
    // 8 s cycle: fully zoomed out, card level in a moving spot, pan across, back out.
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
