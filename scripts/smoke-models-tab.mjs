// Screenshots of the 2026-12-15 batch in WebKit, nothing paid: browser preview for jobs and Models,
// a mocked Tauri `invoke` (fixed answers, not the real core) for Settings and the Composer picker.
// Usage: `pnpm exec vite --port 5641`, then
// `node scripts/smoke-models-tab.mjs http://localhost:5641 docs/phase-reports/models-tab`;
// `... docs/phase-reports/model-data model-data` runs only the model-data shots (content-filter
// levels, Arena attribution, models.dev descriptions).
/* global window, getComputedStyle */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { webkit } from "playwright";

const [base = "http://localhost:5641", out = ".", only] = process.argv.slice(2);
const root = join(import.meta.dirname, "..");
const b = await webkit.launch();
const errors = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok" : "FAIL"}: ${what}`);
  if (!ok) process.exitCode = 1;
};

/* Model data: content-filter levels, Arena scores, models.dev descriptions (browser preview) */

const search = (p, q) => p.getByLabel("Search models, makers, providers").fill(q);
const openCard = async (p, name) => {
  await p.locator(`.models-row[aria-label="${name}"]`).first().click();
  await p.locator(".model-sheet").waitFor();
  await p.waitForTimeout(300);
};

for (const width of only === "model-data" ? [1400, 960] : []) {
  const p = await b.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 2 });
  p.on("pageerror", (e) => errors.push(e.message));
  const shot = (name) => p.screenshot({ path: `${out}/${name}-${width}.png` });
  await p.goto(`${base}/#/models`);
  await p.locator(".models-row[aria-label]").first().waitFor({ timeout: 20000 });
  await p.waitForTimeout(800);
  await shot("content-table");
  check((await p.locator(".models-row .models-level").count()) > 5, "level badges in the table");
  check(
    (await p.getByText("Arena score · arena.ai · CC BY 4.0").count()) > 0,
    "Arena attribution under the table",
  );
  check(
    (await p.getByText(/Information without guarantee/).count()) === 1,
    "no-guarantee line in the footer",
  );
  await p.locator(".models-levels").getByRole("button", { name: "Open" }).click();
  await p.waitForTimeout(400);
  await shot("content-filter-open");
  const levels = await p.locator(".models-row[aria-label] .models-level").allInnerTexts();
  check(levels.length > 0 && levels.every((l) => /open/i.test(l)), "the Open chip keeps open rows");
  await p.locator(".models-levels").getByRole("button", { name: "Open" }).click();

  await search(p, "seedream 5.5");
  await p.waitForTimeout(300);
  await openCard(p, "Seedream 5.5");
  await shot("card-seedream");
  const sheet = p.locator(".model-sheet");
  check(
    (await sheet.locator(".model-sheet-content .models-level").innerText()) === "OPEN",
    "Seedream 5.5 is open",
  );
  check(/Arena score/.test(await sheet.innerText()), "card names the Arena score");
  check(
    /(provider filter|no extra filter)/.test(await sheet.innerText()),
    "per-provider filter note",
  );
  check(
    /Information without guarantee/.test(await sheet.innerText()) &&
      /own assessment, without guarantee/.test(await sheet.innerText()),
    "card disclaimers",
  );
  await p.keyboard.press("Escape");

  await search(p, "nano banana 3");
  await p.waitForTimeout(300);
  await openCard(p, "Nano Banana 3");
  check(
    (await sheet.locator(".model-sheet-content .models-level").innerText()) === "STRICT",
    "Nano Banana 3 is strict",
  );
  await shot("card-nano-banana-3");
  await p.keyboard.press("Escape");
  await search(p, "");

  await p.getByRole("radio", { name: /^Text/ }).click();
  await p
    .locator(".models-table.is-text .models-row[aria-label]")
    .first()
    .waitFor({ timeout: 20000 });
  await search(p, "deepseek v4.1 flash");
  await p.waitForTimeout(400);
  await openCard(p, "DeepSeek V4.1 Flash");
  await shot("card-deepseek");
  check(
    (await sheet.locator(".model-sheet-content .models-level").innerText()) === "STRICT",
    "DeepSeek V4.1 Flash base is strict",
  );
  const open = await sheet.locator(".is-variants .models-level").allInnerTexts();
  check(open.length > 0 && open.every((l) => l === "OPEN"), "its uncensored variants are open");
  await sheet.locator(".is-variants").scrollIntoViewIfNeeded();
  await p.waitForTimeout(200);
  await shot("card-deepseek-variants");
  await p.keyboard.press("Escape");

  await search(p, "glm 5");
  await p.waitForTimeout(400);
  const glm = p.locator(".models-table.is-text .models-row[aria-label]").first();
  await openCard(p, await glm.getAttribute("aria-label"));
  await shot("card-models-dev");
  check(
    (await sheet.getByText("(from models.dev)").count()) === 1,
    "text card marks a models.dev description",
  );
  await p.keyboard.press("Escape");
  await p.close();
}

/* Browser preview */

for (const width of only ? [] : [1400, 960]) {
  const p = await b.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 2 });
  p.on("pageerror", (e) => errors.push(e.message));
  const shot = (name) => p.screenshot({ path: `${out}/${name}-${width}.png` });

  if (width === 1400) {
    await p.goto(`${base}/#/studio`);
    await p.waitForTimeout(2500); // splash
    await p.locator(".tb-jobs").click();
    await p.locator(".jobs-pop").waitFor();
    await p.waitForTimeout(400);
    await p.locator(".jobs-pop").screenshot({ path: `${out}/jobs-1-running-failed-cancelled.png` });
    check(
      (await p.locator(".jobs-row").count()) === 4,
      "four jobs: two running, failed, cancelled",
    );
    await p.getByRole("button", { name: "Retry" }).first().hover();
    await p.waitForTimeout(500);
    await p.screenshot({ path: `${out}/jobs-2-hover.png`, clip: await clipOf(p, ".jobs-pop", 60) });
    await p.getByRole("button", { name: "Clear" }).click();
    await p.waitForTimeout(400);
    await p.locator(".jobs-pop").screenshot({ path: `${out}/jobs-3-after-clear.png` });
    check((await p.locator(".jobs-row").count()) === 2, "Clear leaves the running jobs");
    await p.keyboard.press("Escape");
  }

  await p.goto(`${base}/#/models`);
  await p.locator(".models-row[aria-label]").first().waitFor({ timeout: 20000 });
  await p.waitForTimeout(800);
  await shot("models-image");
  check(
    (await p.locator(".models-row[aria-label] .models-pick").count()) >= 3,
    "the three picks carry Recommended",
  );
  // Favorite Nano Banana 3 for the picker shots (browser preview: localStorage).
  const nano = p.locator('.models-row[aria-label="Nano Banana 3"]');
  if (width === 1400) await nano.locator(".models-star").click();
  await nano.click();
  await p.locator(".model-sheet").waitFor();
  await p.waitForTimeout(300);
  await shot("models-card");
  await p.keyboard.press("Escape");
  await p.getByRole("radio", { name: /^Text/ }).click();
  await p
    .locator(".models-table.is-text .models-row[aria-label]")
    .first()
    .waitFor({ timeout: 20000 });
  await p.waitForTimeout(500);
  await shot("models-text");
  await p.getByLabel("Search models, makers, providers").fill("deepseek v4");
  await p.waitForTimeout(400);
  await shot("models-text-deepseek");
  const flash = p.locator('.models-row[aria-label="DeepSeek V4.1 Flash"]');
  check((await flash.count()) === 1, "one DeepSeek V4.1 Flash row");
  check(/\+\d+ variants/.test(await flash.innerText()), "the row counts its variants");
  await flash.click();
  await p.locator(".model-sheet-offers.is-variants").waitFor();
  await p.waitForTimeout(300);
  await shot("models-text-deepseek-card");
  check(
    (await p.getByText("1017 · Abliterated · by Lyber").count()) > 0,
    "variant labels from facets",
  );
  await p.keyboard.press("Escape");
  await p.getByLabel("Search models, makers, providers").fill("");
  if (width === 1400) {
    await p.getByRole("radio", { name: /^Video/ }).click();
    await p.waitForTimeout(500);
    await shot("models-video");
    await p.getByRole("radio", { name: /^Image/ }).click();
    await p.getByText("Only available to me").click();
    await p.waitForTimeout(300);
    await shot("models-only-available");
  }
  await p.close();
}

/* Mocked Tauri invoke */

if (only) {
  check(errors.length === 0, `no page errors ${errors.join(" | ")}`);
  await b.close();
  process.exit();
}

const snapshot = (id) =>
  JSON.parse(readFileSync(join(root, `providers/${id}/fixtures/snapshots/entries.json`), "utf8"));
const provider = (id, name, keySet, extra = {}) => ({
  id,
  name,
  origin: "builtin",
  path: `/providers/${id}`,
  docs: `https://${id}.test/docs`,
  terms: null,
  capabilities: ["image", "video"],
  auth: "key",
  keys: [{ name: `${id.toUpperCase()}_API_KEY`, set: keySet }],
  signup: { url: `https://${id}.test/`, affiliate: false },
  routerSpec: { state: "package" },
  catalog: "declarative",
  quote: null,
  balance: false,
  overrides: [],
  content: "filtered",
  llm: null,
  errors: [],
  ...extra,
});
const mock = {
  providers: [
    provider("gemini", "Google Gemini", true),
    provider("deepinfra", "DeepInfra", true),
    provider("fal", "fal.ai", false),
    provider("novita", "Novita AI", false, {
      signup: { url: "https://novita.ai/?ref=x", affiliate: true, recommendIn: ["text"] },
    }),
    provider("nanogpt", "NanoGPT", false, {
      signup: { url: "https://nano-gpt.com/r/x", affiliate: true, recommendIn: ["media", "text"] },
    }),
  ],
  catalogs: ["gemini", "deepinfra"].map((id) => ({
    provider: id,
    kind: "declarative",
    entries: snapshot(id).entries,
    fetchedAt: 1797000000,
    stale: false,
    error: null,
  })),
  llmProviders: [
    {
      id: "openrouter",
      name: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      defaultModel: "deepseek/deepseek-v4.1-flash",
      keyEnv: "OPENROUTER_API_KEY",
      keySet: true,
      local: false,
      custom: false,
      api: "openai",
      auth: "key",
    },
    {
      id: "novita",
      name: "Novita AI",
      baseUrl: "https://api.novita.ai/v3/openai",
      defaultModel: "deepseek/deepseek-v4.1-flash",
      keyEnv: "NOVITA_API_KEY",
      keySet: false,
      local: false,
      custom: false,
      api: "openai",
      auth: "key",
    },
  ],
  llmModels: [
    { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", vision: true, tools: true },
    { id: "anthropic/claude-haiku-5.5", name: "Claude Haiku 5.5", vision: true, tools: true },
    { id: "mistralai/mistral-small", name: "Mistral Small", vision: false, tools: true },
  ],
  token: "ecru-demo-token-0000",
  arrays: [
    ...readFileSync(join(root, "src/core.ts"), "utf8").matchAll(/invoke<[^(]*\[\]>\("(\w+)"/g),
  ].map((m) => m[1]),
};

function mockTauri(m) {
  let id = 0;
  const any = (port) =>
    `Connect to Ecru's MCP server\n\n- URL: http://127.0.0.1:${port}/mcp\n- Transport: Streamable HTTP (JSON responses, no SSE)\n- Auth header: Authorization: Bearer ${m.token}\n\n(browser mock of the core's text)\n\nClaude Code:\nclaude mcp add --transport http ecru http://127.0.0.1:${port}/mcp --header "Authorization: Bearer ${m.token}"\n\nCodex (reads the token from an environment variable):\nexport ECRU_MCP_TOKEN=${m.token}\ncodex mcp add ecru --url http://127.0.0.1:${port}/mcp --bearer-token-env-var ECRU_MCP_TOKEN\n`;
  const answers = {
    router_status: { state: "healthy", port: 41234, version: "0.1.0", error: null },
    providers_list: m.providers,
    catalog_list: m.catalogs,
    settings_get: { "onboarding.done": "true" },
    llm_providers: m.llmProviders,
    llm_tasks_get: [],
    prompt_overrides_get: {},
    llm_models: m.llmModels,
    model_favorites: [{ kind: "media", key: "nano banana 3" }],
    mcp_status: {
      config: { enabled: true, port: 7457, confirm: true },
      running: true,
      error: null,
      clients: [],
      calls: [],
    },
    mcp_token: m.token,
    mcp_client_config: any(7457),
    local_list: [],
  };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    transformCallback: () => ++id,
    invoke: async (cmd) => {
      if (cmd === "plugin:event|listen") return ++id;
      if (cmd in answers) return answers[cmd];
      return m.arrays.includes(cmd) ? [] : null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
}

const p = await b.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 });
p.on("pageerror", (e) => errors.push(`tauri-mock: ${e.message}`));
await p.addInitScript(mockTauri, mock);

await p.goto(`${base}/#/settings/providers`);
await p.getByRole("tab", { name: /Set up \(\d\)/ }).waitFor({ timeout: 20000 });
await p.waitForTimeout(2500);
await p.screenshot({ path: `${out}/providers-1-set-up-tab.png` });
check(
  (await p.getByRole("tab", { name: /Set up/ }).getAttribute("aria-selected")) === "true",
  "Set up opens first",
);
check(
  !(await p
    .locator('article[aria-label="Novita AI"]')
    .isVisible()
    .catch(() => false)),
  "Novita is not in Set up",
);
await p.getByRole("tab", { name: "All providers" }).click();
await p.waitForTimeout(400);
await p.screenshot({ path: `${out}/providers-2-all-tab.png` });
const novita = p.locator('article[aria-label="Novita AI"]');
check((await novita.getByText("Recommended").count()) === 0, "no Recommended on Novita (media)");
await p.locator(".settings-nav-item").nth(2).hover();
await p.waitForTimeout(200);
check(
  (await p
    .locator(".settings-nav-item")
    .first()
    .evaluate((e) => getComputedStyle(e).cursor)) === "pointer",
  "pointer cursor on the side nav",
);

await p.goto(`${base}/#/settings/prompts`);
await p.locator(".ai-task-row").first().waitFor({ timeout: 10000 });
await p.waitForTimeout(600);
await p.screenshot({ path: `${out}/prompt-ai-1-rows.png` });
await p.locator(".ai-task-row").first().getByRole("button", { name: "Use for all tasks" }).click();
await p.waitForTimeout(600);
await p.screenshot({ path: `${out}/prompt-ai-2-used-for-all.png` });

await p.goto(`${base}/#/settings/providers`);
await p.waitForTimeout(800);
const textNovita = p.locator(".ai-provider", { hasText: "Novita AI" });
await textNovita.scrollIntoViewIfNeeded().catch(() => undefined);
await p.waitForTimeout(300);
await p.screenshot({ path: `${out}/providers-3-text-novita-recommended.png` });
check((await textNovita.getByText("Recommended").count()) === 1, "Novita keeps Recommended (text)");

await p.goto(`${base}/#/settings/integrations`);
await p.locator(".mcp-agent").waitFor({ timeout: 10000 });
await p.locator(".mcp-agent").scrollIntoViewIfNeeded();
await p.waitForTimeout(400);
await p.screenshot({ path: `${out}/mcp-any-agent.png` });
check(
  !(await p.locator(".mcp-agent-text textarea").inputValue()).includes(mock.token),
  "token masked on screen",
);

await p.goto(`${base}/#/studio`);
await p.locator(".model-main").first().waitFor({ timeout: 20000 });
await p.waitForTimeout(1200);
await p.locator(".model-main").first().click();
await p.locator(".model-pop").waitFor();
await p.waitForTimeout(500);
await p.screenshot({ path: `${out}/picker-favorites-recommended.png` });
check(
  (await p.locator(".model-pop [cmdk-group-heading]").first().textContent()) === "Favorites",
  "Favorites lead the picker",
);
await p.close();

check(errors.length === 0, `no page errors ${errors.join(" | ")}`);
await b.close();

async function clipOf(page, selector, pad) {
  const r = await page.locator(selector).boundingBox();
  return { x: r.x - pad, y: r.y - pad, width: r.width + pad * 2, height: r.height + pad * 2 };
}
