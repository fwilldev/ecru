// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import type { OAuthStatus } from "../../core";
import { ChatGptAccount } from "./Subscriptions";

const core = vi.hoisted(() => ({
  oauthStatus: vi.fn(),
  oauthSignIn: vi.fn(),
  oauthCancel: vi.fn(async () => null),
  oauthSignOut: vi.fn(),
  oauthManageOpen: vi.fn(async () => null),
}));
vi.mock("../../shell/window-controls", () => ({ inTauri: true }));
vi.mock("../../prompt-ai/state", () => ({ loadAi: vi.fn(async () => undefined) }));
vi.mock("../../core", () => core);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const st = (s: Partial<OAuthStatus> = {}): OAuthStatus => ({
  signedIn: false,
  email: null,
  plan: false,
  pending: false,
  ...s,
});

describe("ChatGptAccount", () => {
  it("not connected: only Continue", async () => {
    core.oauthStatus.mockResolvedValue(st());
    render(<ChatGptAccount id="chatgpt" />);
    expect(await screen.findByRole("button", { name: "Continue with ChatGPT" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("waits for the browser with Cancel, then shows the core's error inline with Try again", async () => {
    core.oauthStatus.mockResolvedValueOnce(st());
    let reject: (e: string) => void = () => undefined;
    core.oauthSignIn.mockReturnValue(new Promise((_, r) => (reject = r)));
    render(<ChatGptAccount id="chatgpt" />);
    fireEvent.click(await screen.findByRole("button", { name: "Continue with ChatGPT" }));
    expect(screen.getByRole("status").textContent).toMatch(/Waiting for the browser/);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(core.oauthCancel).toHaveBeenCalledWith("chatgpt");

    const reason = "the sign-in code was not accepted (HTTP 400 invalid_grant); sign in again";
    core.oauthStatus.mockResolvedValue(st({ error: reason }));
    await act(async () => reject(reason));
    expect((await screen.findByRole("alert")).textContent).toBe(`Sign-in failed: ${reason}`);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("signed in without plan use: account, badge and Enable (re-consent)", async () => {
    core.oauthStatus.mockResolvedValue(st({ signedIn: true, email: "a@b.test" }));
    core.oauthSignIn.mockResolvedValue(st({ signedIn: true, email: "a@b.test", plan: true }));
    render(<ChatGptAccount id="chatgpt" />);
    expect(await screen.findByText("Signed in as a@b.test")).toBeTruthy();
    expect(screen.getByText("Plan use not enabled")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Enable ChatGPT plan use" }));
    expect(core.oauthSignIn).toHaveBeenCalledWith("chatgpt", true);
    expect(screen.getByRole("button", { name: "Manage usage" })).toBeTruthy();
  });

  it("signed in with plan use: badge, Sign out, and the status is reread on focus", async () => {
    core.oauthStatus.mockResolvedValueOnce(st());
    core.oauthStatus.mockResolvedValue(st({ signedIn: true, email: "a@b.test", plan: true }));
    render(<ChatGptAccount id="chatgpt" />);
    await screen.findByRole("button", { name: "Continue with ChatGPT" });
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(await screen.findByText("Using your ChatGPT plan")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enable ChatGPT plan use" })).toBeNull();
  });

  it("a sign-in still pending in the core (row remounted) shows the waiting state and polls", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    core.oauthStatus.mockResolvedValueOnce(st({ pending: true }));
    core.oauthStatus.mockResolvedValue(st({ signedIn: true, plan: true }));
    render(<ChatGptAccount id="chatgpt" />);
    expect(await screen.findByRole("button", { name: "Cancel" })).toBeTruthy();
    await act(async () => void vi.advanceTimersByTime(1600));
    await waitFor(() => expect(screen.getByText("Using your ChatGPT plan")).toBeTruthy());
    vi.useRealTimers();
  });
});
