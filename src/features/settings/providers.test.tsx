// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import { TooltipProvider } from "../../components";
import { keySet, providerOpen, providersList, type ProviderInfo } from "../../core";
import { live } from "../../data/store";
import { ContentSettings, ProvidersSection, isSetUp } from "./Providers";
import { isLocal, localStatus } from "./local-status";

const spicy: ProviderInfo = {
  id: "spicyapi",
  name: "SpicyAPI",
  origin: "builtin",
  path: "/p/spicyapi",
  docs: "https://docs.test",
  terms: "https://terms.test",
  capabilities: ["image"],
  auth: "key",
  keys: [{ name: "SPICYAPI_API_KEY", set: false }],
  signup: { url: "https://signup.test", affiliate: false },
  routerSpec: { state: "package" },
  catalog: "declarative",
  quote: null,
  balance: false,
  overrides: [],
  content: null,
  llm: {
    api: "openai",
    base_url: "https://api.test/v1",
    models: { url: "https://api.test/v1/models" },
    default_model: "vision/cheap",
  },
  errors: [],
};
const broken: ProviderInfo = {
  ...spicy,
  id: "mine",
  name: "Mine",
  origin: "user",
  keys: [{ name: "MINE_API_KEY", set: true }],
  signup: null,
  llm: null,
  routerSpec: { state: "invalid", error: "router.toml: bad" },
  errors: ["router.toml: bad"],
};

const nano: ProviderInfo = {
  ...spicy,
  id: "nanogpt",
  name: "NanoGPT",
  keys: [{ name: "NANOGPT_API_KEY", set: true }],
  balance: true,
  llm: null,
};

const comfy: ProviderInfo = {
  ...spicy,
  id: "comfyui-local",
  name: "ComfyUI (local)",
  auth: "none",
  keys: [],
  signup: null,
  llm: null,
  local: { api: "comfyui", urlEnv: "COMFYUI_URL", defaultUrl: "http://127.0.0.1:8188" },
};
const lmstudio: ProviderInfo = {
  ...spicy,
  id: "lmstudio",
  name: "LM Studio (local)",
  capabilities: ["text"],
  auth: "none",
  keys: [],
  signup: null,
  routerSpec: { state: "none" },
  llm: {
    api: "openai",
    base_url: "http://localhost:1234/v1",
    models: { url: "http://localhost:1234/v1/models" },
    default_model: "local",
  },
};
const ollama: ProviderInfo = {
  ...lmstudio,
  id: "ollama",
  name: "Ollama (local)",
  llm: {
    api: "openai",
    base_url: "http://127.0.0.1:11434/v1",
    models: { url: "http://127.0.0.1:11434/v1/models" },
    default_model: "llama",
  },
};

vi.mock("../../shell/window-controls", () => ({ inTauri: true }));
// The real store starts the live data layer on import when inTauri is true.
vi.mock("../../data/store", () => ({
  SETTING_BLUR_ALL: "library.blurAll",
  blurAllOf: () => false,
  actions: { setContentSetting: vi.fn(async () => undefined) },
  live: { loadCatalog: vi.fn(async () => undefined) },
}));
vi.mock("../../core", () => ({
  providersList: vi.fn(async () => [spicy, broken, nano]),
  providersRescan: vi.fn(async () => []),
  catalogList: vi.fn(async () => [
    {
      provider: "spicyapi",
      kind: "declarative",
      entries: [],
      fetchedAt: null,
      stale: true,
      error: "needs a key",
    },
  ]),
  catalogStore: vi.fn(),
  providerFetch: vi.fn(),
  providerBalance: vi.fn(async (id: string) => (id === "nanogpt" ? 4.2 : null)),
  providerOpen: vi.fn(async () => null),
  keySet: vi.fn(async () => null),
  keyDelete: vi.fn(async () => null),
  settingsGet: vi.fn(async () => ({ "catalog.hideExplicit": "true" })),
  settingSet: vi.fn(async () => null),
  localList: vi.fn(async () => [{ provider: "comfyui-local", url: "http://127.0.0.1:8188" }]),
  localTest: vi.fn(async () => {
    throw new Error("connection refused");
  }),
  localCheck: vi.fn(async () => "ok"),
  llmProviders: vi.fn(async () => []),
  llmModels: vi.fn(async (id: string) => {
    if (id === "ollama") return [{ id: "llama", name: "llama" }];
    throw new Error("LM Studio is not running");
  }),
}));

afterEach(cleanup);

describe("Settings › Providers", () => {
  it("lists packages with status, key entry and a sign-up link without key", async () => {
    render(
      <TooltipProvider>
        <ProvidersSection />
        <ContentSettings />
      </TooltipProvider>,
    );
    // NanoGPT has a key, so the list opens on "Set up".
    await screen.findByRole("article", { name: "NanoGPT" });
    fireEvent.mouseDown(screen.getByRole("tab", { name: "All providers" }));
    const card = within(await screen.findByRole("article", { name: "SpicyAPI" }));
    expect(card.getByText("Needs key")).toBeTruthy();
    expect(card.getByText("Loads once a key is saved")).toBeTruthy();
    expect(card.getByText("vision/cheap suggested (from a later update)")).toBeTruthy();

    fireEvent.click(card.getByRole("button", { name: "Create account" }));
    expect(providerOpen).toHaveBeenCalledWith("spicyapi", "signup");

    fireEvent.change(card.getByLabelText("Key SPICYAPI_API_KEY"), {
      target: { value: " sk-spicy-test " },
    });
    fireEvent.click(card.getByRole("button", { name: "Save" }));
    expect(keySet).toHaveBeenCalledWith("SPICYAPI_API_KEY", "sk-spicy-test");
    // A1: the Studio store reloads its catalog after the key change, no restart needed.
    await waitFor(() => expect(live.loadCatalog).toHaveBeenCalled());

    const mine = within(screen.getByRole("article", { name: "Mine" }));
    expect(mine.getByText("Invalid")).toBeTruthy();
    expect(mine.getAllByText("router.toml: bad").length).toBe(1);
    expect(mine.queryByRole("button", { name: "Create account" })).toBeNull();
    expect(mine.getByRole("button", { name: "Remove" })).toBeTruthy();

    // Balance only for packages that declare one and have a key; never for SpicyAPI without key.
    const nanoCard = within(screen.getByRole("article", { name: "NanoGPT" }));
    expect(await nanoCard.findByText("$4.20")).toBeTruthy();
    expect(card.queryByText("Balance")).toBeNull();

    // Hide explicit models (stored true); partner links have no switch any more (always on).
    const [hide] = await screen.findAllByRole("switch", { name: "On" });
    expect(hide?.getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByText("Show partner links")).toBeNull();
  });
});

describe("Settings › Providers recommended (B2)", () => {
  it("lists providers with a partner link first with a Recommended badge", async () => {
    const partner = { ...nano, signup: { url: "https://nano.test/?ref=x", affiliate: true } };
    vi.mocked(providersList).mockResolvedValueOnce([spicy, partner]);
    render(
      <TooltipProvider>
        <ProvidersSection />
      </TooltipProvider>,
    );
    await screen.findByRole("article", { name: "NanoGPT" });
    fireEvent.mouseDown(screen.getByRole("tab", { name: "All providers" }));
    await screen.findByRole("article", { name: "SpicyAPI" });
    const cards = screen.getAllByRole("article");
    expect(cards.map((c) => c.getAttribute("aria-label"))).toEqual(["NanoGPT", "SpicyAPI"]);
    expect(within(cards[0] as HTMLElement).getByText("Recommended")).toBeTruthy();
    expect(within(cards[1] as HTMLElement).queryByText("Recommended")).toBeNull();
  });
});

describe("Settings › Providers tabs", () => {
  it("opens on Set up when a provider is set up; search stays within the tab", async () => {
    render(
      <TooltipProvider>
        <ProvidersSection />
      </TooltipProvider>,
    );
    const setUp = await screen.findByRole("tab", { name: "Set up (1)" });
    expect(setUp.getAttribute("aria-selected")).toBe("true");
    await screen.findByRole("article", { name: "NanoGPT" });
    expect(screen.queryByRole("article", { name: "SpicyAPI" })).toBeNull();
    expect(screen.getByText("1 of 1")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search providers"), { target: { value: "spicy" } });
    expect(screen.queryByRole("article", { name: "SpicyAPI" })).toBeNull();
    expect(screen.getByText("0 of 1")).toBeTruthy();

    fireEvent.mouseDown(screen.getByRole("tab", { name: "All providers" }));
    expect(await screen.findByRole("article", { name: "SpicyAPI" })).toBeTruthy();
    expect(screen.getByText("3 of 3")).toBeTruthy();
  });

  it("opens on All when nothing is set up", async () => {
    vi.mocked(providersList).mockResolvedValueOnce([spicy, broken]);
    render(
      <TooltipProvider>
        <ProvidersSection />
      </TooltipProvider>,
    );
    await screen.findByRole("article", { name: "SpicyAPI" });
    expect(screen.getByRole("tab", { name: "All providers" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    // A key on an invalid package does not count as set up.
    expect(screen.getByRole("tab", { name: "Set up (0)" })).toBeTruthy();
  });

  it("counts key, sign-in, Claude Code and answering local servers as set up", () => {
    const ctx = { llm: [], settings: {} };
    expect(isSetUp(nano, ctx)).toBe(true);
    expect(isSetUp(spicy, ctx)).toBe(false);
    expect(isSetUp(broken, ctx)).toBe(false);
    expect(isSetUp(ollama, { ...ctx, probe: "ready" })).toBe(true);
    expect(isSetUp(ollama, { ...ctx, probe: "notRunning" })).toBe(false);
    const gpt = { ...spicy, id: "chatgpt", auth: "oauth" as const, keys: [] };
    expect(isSetUp(gpt, ctx)).toBe(false);
    expect(isSetUp(gpt, { ...ctx, llm: [{ id: "chatgpt", keySet: true } as never] })).toBe(true);
  });
});

describe("Settings › Providers loading and local status", () => {
  it("shows skeletons while the list loads instead of the empty state (A7)", async () => {
    let resolve: (v: ProviderInfo[]) => void = () => undefined;
    vi.mocked(providersList).mockImplementationOnce(
      () => new Promise<ProviderInfo[]>((r) => (resolve = r)),
    );
    render(
      <TooltipProvider>
        <ProvidersSection />
      </TooltipProvider>,
    );
    expect(screen.getByLabelText("Loading providers").getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByText("No provider set up")).toBeNull();
    resolve([spicy]);
    expect(await screen.findByRole("article", { name: "SpicyAPI" })).toBeTruthy();
    expect(screen.queryByLabelText("Loading providers")).toBeNull();
  });

  it("shows local providers as ready only when they answer (A6)", async () => {
    vi.mocked(providersList).mockResolvedValueOnce([comfy, lmstudio, ollama]);
    render(
      <TooltipProvider>
        <ProvidersSection />
      </TooltipProvider>,
    );
    const status = async (name: string, label: string) =>
      expect(
        await within(await screen.findByRole("article", { name })).findByText(label),
      ).toBeTruthy();
    await status("ComfyUI (local)", "Not running");
    await status("LM Studio (local)", "Not running");
    await status("Ollama (local)", "Ready");
  });
});

describe("localStatus", () => {
  const api = (over: Partial<Parameters<typeof localStatus>[1]> = {}) => ({
    llmModels: vi.fn(async () => []),
    localCheck: vi.fn(async () => "Python 3.12"),
    localList: vi.fn(async () => []),
    localTest: vi.fn(async () => ({}) as never),
    ...over,
  });
  const toolkit: ProviderInfo = {
    ...comfy,
    id: "local-ai-toolkit",
    local: { api: "command", urlEnv: "" },
  };

  it("tells apart not set up, not installed, not running and ready", async () => {
    expect(isLocal(spicy)).toBe(false);
    expect(isLocal(lmstudio) && isLocal(comfy)).toBe(true);
    expect(await localStatus(comfy, api())).toBe("notSet");
    const row = { provider: "local-ai-toolkit", dir: "/tk", program: "python" } as never;
    const fails = vi.fn(async () => {
      throw new Error("no run.py");
    });
    expect(await localStatus(toolkit, api({ localList: vi.fn(async () => [row]) }))).toBe("ready");
    expect(
      await localStatus(toolkit, api({ localList: vi.fn(async () => [row]), localCheck: fails })),
    ).toBe("notInstalled");
    expect(await localStatus(lmstudio, api({ llmModels: fails }))).toBe("notRunning");
  });
});
