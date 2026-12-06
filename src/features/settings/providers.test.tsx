// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import { TooltipProvider } from "../../components";
import { keySet, providerOpen, type ProviderInfo } from "../../core";
import { ProvidersSection } from "./Providers";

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

vi.mock("../../shell/window-controls", () => ({ inTauri: true }));
// The real store starts the live data layer on import when inTauri is true.
vi.mock("../../data/store", () => ({
  actions: { reload: vi.fn(), setContentSetting: vi.fn(async () => undefined) },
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
}));

afterEach(cleanup);

describe("Settings › Providers", () => {
  it("lists packages with status, key entry and a sign-up link without key", async () => {
    render(
      <TooltipProvider>
        <ProvidersSection />
      </TooltipProvider>,
    );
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

    const mine = within(screen.getByRole("article", { name: "Mine" }));
    expect(mine.getByText("Invalid")).toBeTruthy();
    expect(mine.getAllByText("router.toml: bad").length).toBe(1);
    expect(mine.queryByRole("button", { name: "Create account" })).toBeNull();
    expect(mine.getByRole("button", { name: "Remove" })).toBeTruthy();

    // Balance only for packages that declare one and have a key; never for SpicyAPI without key.
    const nanoCard = within(screen.getByRole("article", { name: "NanoGPT" }));
    expect(await nanoCard.findByText("$4.20")).toBeTruthy();
    expect(card.queryByText("Balance")).toBeNull();

    // Hide explicit models (stored true), then Show partner links (default on).
    const [hide, partner] = await screen.findAllByRole("switch", { name: "On" });
    expect(hide?.getAttribute("aria-checked")).toBe("true");
    expect(partner?.getAttribute("aria-checked")).toBe("true");
  });
});
