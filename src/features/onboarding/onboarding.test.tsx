// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import { TooltipProvider } from "../../components";
import {
  providerKeyCheck,
  providerOpen,
  settingSet,
  type CatalogState,
  type ProviderInfo,
} from "../../core";
import { loadCatalog, type CoreApi } from "../../catalog/load";
import { cheapestFirst } from "../../catalog/price";
import { live } from "../../data/store";
import { Onboarding } from "./Onboarding";
import {
  STEPS,
  SETTING_ONBOARDING_DONE,
  firstRun,
  isRecommended,
  nextStep,
  onboardingOrder,
  openOnboarding,
  providerMatches,
  recommendedFirst,
  prevStep,
} from "./state";

const provider = (id: string, extra: Partial<ProviderInfo> = {}): ProviderInfo => ({
  id,
  name: id,
  origin: "builtin",
  path: `/p/${id}`,
  docs: null,
  terms: null,
  capabilities: ["image"],
  auth: "key",
  keys: [{ name: `${id.toUpperCase()}_API_KEY`, set: false }],
  signup: { url: `https://${id}.test/`, affiliate: false },
  routerSpec: { state: "package" },
  catalog: "declarative",
  quote: null,
  balance: false,
  overrides: [],
  content: null,
  llm: null,
  errors: [],
  ...extra,
});

const PACKAGES = [
  provider("runpod", { name: "RunPod", capabilities: ["image"] }),
  provider("openrouter", { name: "OpenRouter", required: true }),
  provider("atlascloud", { name: "Atlas Cloud" }),
  provider("spicyapi", { name: "SpicyAPI", required: true, content: "permissive" }),
  provider("nanogpt", { name: "NanoGPT", required: true }),
  provider("comfyui-local", { name: "ComfyUI", auth: "none", keys: [] }),
  provider("mock", { name: "Mock", devOnly: true }),
  provider("broken", { name: "Broken", errors: ["bad"] }),
];

/** Every combination of affiliate flags gives the same result. */
const flips = (ps: ProviderInfo[]) =>
  [0, 1, 2, 3].map((seed) =>
    ps.map((p, i) => ({
      ...p,
      signup: p.signup && { ...p.signup, affiliate: (i + seed) % 2 === 0 },
    })),
  );

describe("first-run state machine", () => {
  it("shows on a fresh profile, skips once done, marks done for users with keys", () => {
    expect(firstRun({}, PACKAGES)).toBe("show");
    expect(firstRun({ [SETTING_ONBOARDING_DONE]: "true" }, PACKAGES)).toBe("skip");
    const withKey = [provider("nanogpt", { keys: [{ name: "NANOGPT_API_KEY", set: true }] })];
    expect(firstRun({}, withKey)).toBe("markDone");
    const optionalOnly = [
      provider("runpod", { keys: [{ name: "HF_TOKEN", set: true, optional: true }] }),
    ];
    expect(firstRun({}, optionalOnly)).toBe("show");
  });

  it("walks the steps in order", () => {
    expect(STEPS[0]).toBe("welcome");
    expect(nextStep("welcome")).toBe("providers");
    expect(prevStep("providers")).toBe("welcome");
    expect(nextStep("done")).toBeNull();
    expect(prevStep("welcome")).toBeNull();
  });
});

describe("provider search", () => {
  it("matches name, id, capability and tags case-insensitively, keeping order", () => {
    const ids = (q: string) => PACKAGES.filter((p) => providerMatches(p, q)).map((p) => p.id);
    expect(ids("")).toHaveLength(PACKAGES.length);
    expect(ids("  SPICY ")).toEqual(["spicyapi"]);
    expect(ids("atlas cloud")).toEqual(["atlascloud"]);
    expect(ids("permissive")).toEqual(["spicyapi"]);
    expect(providerMatches(provider("x", { capabilities: ["video"] }), "Video")).toBe(true);
    expect(providerMatches(provider("x", { lora: { upload: true } }), "lora")).toBe(true);
    expect(
      providerMatches(provider("x", { local: { api: "comfyui", urlEnv: "U" } }), "local"),
    ).toBe(true);
    expect(ids("nothing-like-this")).toEqual([]);
  });
});

describe("partner status: recommended providers first, model order untouched", () => {
  it("lists recommended providers first, then required ones, then alphabetically", () => {
    const want = ["nanogpt", "openrouter", "spicyapi", "atlascloud", "runpod"];
    expect(onboardingOrder(PACKAGES).map((p) => p.id)).toEqual(want);
    const partner = (ids: string[]) =>
      PACKAGES.map((p) => ({
        ...p,
        signup: p.signup && { ...p.signup, affiliate: ids.includes(p.id) },
      }));
    expect(onboardingOrder(partner(["runpod"])).map((p) => p.id)).toEqual([
      "runpod",
      "nanogpt",
      "openrouter",
      "spicyapi",
      "atlascloud",
    ]);
    // Any future id in config/affiliates.yaml counts the same way.
    expect(onboardingOrder(partner(["runpod", "atlascloud", "spicyapi"])).map((p) => p.id)).toEqual(
      ["spicyapi", "atlascloud", "runpod", "nanogpt", "openrouter"],
    );
    expect(recommendedFirst(partner(["runpod"])).map((p) => p.id)).toEqual([
      "runpod",
      ...PACKAGES.filter((p) => p.id !== "runpod").map((p) => p.id),
    ]);
  });

  it("limits Recommended to the scopes in recommend_in (text-only partners stay out of media lists)", () => {
    const textOnly = PACKAGES.map((p) => ({
      ...p,
      signup: p.signup && {
        ...p.signup,
        affiliate: p.id === "runpod",
        recommendIn: ["text" as const],
      },
    }));
    const runpod = textOnly.find((p) => p.id === "runpod") as ProviderInfo;
    expect(isRecommended(runpod, "text")).toBe(true);
    expect(isRecommended(runpod, "media")).toBe(false);
    expect(onboardingOrder(textOnly).map((p) => p.id)[0]).toBe("nanogpt");
    expect(recommendedFirst(textOnly, "text")[0]?.id).toBe("runpod");
  });

  it("keeps model order, prices and the cheapest offer independent of affiliate flags", async () => {
    const entry = (id: string, usd: number) => ({
      id,
      name: "Same model",
      modality: "image" as const,
      tasks: ["text-to-image"],
      schema: { properties: { prompt: { type: "string" } } },
      pricing: [{ price: usd, unit: "per_image" }],
    });
    const states: CatalogState[] = ["a", "b", "c"].map((p, i) => ({
      provider: p,
      kind: "declarative",
      entries: [entry(`${p}/m`, [0.04, 0.01, 0.02][i] ?? 0)],
      fetchedAt: 1,
      stale: false,
      error: null,
    }));
    const api = (providers: ProviderInfo[]): CoreApi => ({
      providersList: vi.fn(async () => providers),
      catalogList: vi.fn(async () => states),
      catalogStore: vi.fn(async () => null),
      providerFetch: vi.fn(async () => ({ status: 503, body: "" })),
    });
    const base = ["a", "b", "c"].map((id) => provider(id));
    const ranked = async (ps: ProviderInfo[]) => {
      const { models } = await loadCatalog(false, api(ps));
      return cheapestFirst(models).map((m) => [m.provider, m.priceHint?.usd]);
    };
    const want = await ranked(base);
    expect(want).toEqual([
      ["b", 0.01],
      ["c", 0.02],
      ["a", 0.04],
    ]);
    for (const ps of flips(base)) expect(await ranked(ps)).toEqual(want);
    // The catalog never carries partner data the picker could sort by.
    const { models } = await loadCatalog(false, api(flips(base)[0] ?? base));
    expect(JSON.stringify(models)).not.toMatch(/affiliate|signup/);
  });
});

vi.mock("../../shell/window-controls", () => ({ inTauri: true }));
vi.mock("../../data/store", () => ({
  SETTING_BLUR_ALL: "library.blurAll",
  blurAllOf: () => false,
  actions: { composer: vi.fn(), setContentSetting: vi.fn(async () => undefined) },
  live: { loadCatalog: vi.fn(async () => undefined) },
}));
vi.mock("../../prompt-ai/state", async (orig) => ({
  ...(await orig<typeof import("../../prompt-ai/state")>()),
  aiState: () => ({ providers: [] }),
  loadAi: vi.fn(async () => undefined),
  loadModels: vi.fn(async () => []),
  setChoice: vi.fn(async () => undefined),
  useAi: (sel: (s: unknown) => unknown) => sel({ providers: [], choices: [], models: {} }),
}));
vi.mock("../../core", () => ({
  providersList: vi.fn(async () => [
    provider("runpod", {
      name: "RunPod",
      signup: { url: "https://runpod.io/?ref=x", affiliate: true },
    }),
    provider("spicyapi", { name: "SpicyAPI", required: true, keyCheck: true }),
  ]),
  catalogList: vi.fn(async () => []),
  catalogStore: vi.fn(async () => null),
  providerFetch: vi.fn(async () => ({ status: 503, body: "" })),
  providerOpen: vi.fn(async () => null),
  providerKeyCheck: vi.fn(async () => ({ result: "valid", balanceUsd: 3.5 })),
  keySet: vi.fn(async () => null),
  keyDelete: vi.fn(async () => null),
  settingsGet: vi.fn(async () => ({})),
  settingSet: vi.fn(async () => null),
  ffmpegStatus: vi.fn(async () => ({ ffmpeg: null, ffprobe: null, platform: "macos" })),
  localList: vi.fn(async () => []),
  localTest: vi.fn(async () => ({})),
  localCheck: vi.fn(async () => ""),
  llmModels: vi.fn(async () => []),
}));

afterEach(cleanup);

const mount = () =>
  render(
    <TooltipProvider>
      <Onboarding />
    </TooltipProvider>,
  );

describe("Onboarding", () => {
  it("is skippable from the first step and remembers it", async () => {
    mount();
    act(() => openOnboarding("welcome"));
    expect(await screen.findByText("An AI image and video generation studio.")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Ecru" })).toBeTruthy();
    const [skip] = screen.getAllByRole("button", { name: "Skip setup" }) as [HTMLElement];
    fireEvent.click(skip);
    await waitFor(() =>
      expect(screen.queryByText("An AI image and video generation studio.")).toBeNull(),
    );
    expect(settingSet).toHaveBeenCalledWith(SETTING_ONBOARDING_DONE, "true");
  });

  it("puts recommended providers first with a labelled partner link and checks a new key for free", async () => {
    mount();
    act(() => openOnboarding("welcome"));
    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    const cards = await screen.findAllByRole("article");
    const [runpodCard, spicyCard] = cards as [HTMLElement, HTMLElement];
    expect(cards.map((c) => c.getAttribute("aria-label"))).toEqual(["RunPod", "SpicyAPI"]);

    const runpod = within(runpodCard);
    expect(runpod.getByText("Recommended")).toBeTruthy();
    expect(within(spicyCard).queryByText("Recommended")).toBeNull();
    expect(screen.queryByText(/Untested/)).toBeNull();
    expect(runpod.getByText("Partner link")).toBeTruthy();
    expect(runpod.getByText(/commission, at no extra cost/)).toBeTruthy();
    fireEvent.click(runpod.getByRole("button", { name: "Create account" }));
    expect(providerOpen).toHaveBeenCalledWith("runpod", "signup");
    expect(within(spicyCard).queryByText("Partner link")).toBeNull();

    const spicy = within(spicyCard);
    fireEvent.change(spicy.getByLabelText(/SPICYAPI_API_KEY/), { target: { value: "sk-test" } });
    fireEvent.click(spicy.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Key works · balance/)).toBeTruthy();
    expect(providerKeyCheck).toHaveBeenCalledWith("spicyapi");
    // A1: the Studio picks up the new key right away (forced, so catalogs needing it load).
    expect(live.loadCatalog).toHaveBeenCalledWith(true);
  });

  it("explains content labels without the characters line (B4, B5)", async () => {
    mount();
    act(() => openOnboarding("content"));
    expect(await screen.findByText(/provider or inference service and in the model/)).toBeTruthy();
    expect(screen.getByText(/stays on this computer and belongs to you/)).toBeTruthy();
    expect(screen.getByText(/best effort and can be wrong/)).toBeTruthy();
    expect(screen.queryByText(/Characters are always adults/)).toBeNull();
  });

  it("navigates every step from the keyboard-reachable rail and finishes in the Studio", async () => {
    mount();
    act(() => openOnboarding("welcome"));
    for (const nav of ["Prompt AI", "Local tools", "Content", "Done"]) {
      fireEvent.click(await screen.findByRole("button", { name: new RegExp(nav) }));
    }
    expect(await screen.findByText("You're set")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open the Studio" }));
    await waitFor(() => expect(screen.queryByText("You're set")).toBeNull());
    expect(window.location.hash).toBe("#/studio");
    expect(live.loadCatalog).toHaveBeenCalledWith(false);
  });
});
