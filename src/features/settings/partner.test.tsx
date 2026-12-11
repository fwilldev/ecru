// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import type { ProviderInfo } from "../../core";
import { CreateAccount } from "./PartnerLinks";

vi.mock("../../shell/window-controls", () => ({ inTauri: true }));
vi.mock("../../core", () => ({ providerOpen: vi.fn(async () => null) }));

afterEach(cleanup);

const p = (signup: ProviderInfo["signup"]) => ({ id: "acme", signup }) as ProviderInfo;

describe("CreateAccount", () => {
  it("labels a partner link with the disclosure", () => {
    render(<CreateAccount p={p({ url: "https://acme.test/?ref=x", affiliate: true })} />);
    expect(screen.getByText("Partner link")).toBeTruthy();
    expect(screen.getByText(/We earn a commission, at no extra cost to you/)).toBeTruthy();
  });

  it("shows a plain link without label", () => {
    render(<CreateAccount p={p({ url: "https://acme.test/", affiliate: false })} />);
    expect(screen.getByRole("button", { name: "Create account" })).toBeTruthy();
    expect(screen.queryByText("Partner link")).toBeNull();
  });

  it("renders nothing without a sign-up link", () => {
    const { container } = render(<CreateAccount p={p(null)} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("partner links appear only in Settings and onboarding", () => {
  // Every source file of the frontend, keyed by its path relative to src/.
  const sources = Object.entries(
    import.meta.glob<string>(["/src/**/*.{ts,tsx}", "!/src/**/*.test.*"], {
      query: "?raw",
      import: "default",
      eager: true,
    }),
  ).map(([path, text]) => [path.replace(/^\/src\//, ""), text] as const);

  it("only Settings › Providers and onboarding render CreateAccount", () => {
    const users = sources
      .filter(([, text]) => /\bCreateAccount\b/.test(text))
      .map(([path]) => path)
      .sort();
    expect(users).toEqual([
      "features/onboarding/Onboarding.tsx",
      "features/settings/PartnerLinks.tsx",
      // Settings › Providers › Text providers.
      "features/settings/PromptAi.tsx",
      "features/settings/Providers.tsx",
    ]);
  });

  it("no other component opens a sign-up link", () => {
    const openers = sources
      .filter(([, text]) => /providerOpen\([^)]*["']signup["']/.test(text))
      .map(([path]) => path);
    expect(openers).toEqual(["features/settings/PartnerLinks.tsx"]);
  });
});
