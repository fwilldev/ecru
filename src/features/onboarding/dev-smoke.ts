import { invoke } from "@tauri-apps/api/core";
import { providerKeyCheck, providersList, settingSet, settingsGet } from "../../core";
import { SETTING_PARTNER_LINKS } from "../settings/PartnerLinks";
import { SETTING_ONBOARDING_DONE, closeOnboarding, openOnboarding } from "./state";

/**
 * Debug builds only: `ECRU_SMOKE=onboarding` (scripts/smoke-onboarding.sh) drives onboarding in the
 * real window on a fresh profile and logs each check. The first run checks show, skip, re-open, the
 * partner link on and off, a key typed into the UI and a free key check; a second run on the same
 * profile checks that onboarding stays closed. Keys never pass through here: the script writes the
 * real key into the profile's file key store.
 */
export async function runOnboardingSmoke() {
  if (!(await invoke<boolean>("dev_smoke_onboarding").catch(() => false))) return;
  const log = (line: string) => invoke("dev_log", { line }).catch(() => undefined);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const until = async <T>(what: string, get: () => T | null | undefined | false, ms = 20_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = get();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
      await sleep(200);
    }
  };
  const dialog = () => document.querySelector<HTMLElement>(".onb");
  const card = (name: string) =>
    document.querySelector<HTMLElement>(`.onb-provider[aria-label="${name}"]`);
  const button = (root: ParentNode, text: string) =>
    [...root.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === text,
    );

  try {
    const second = (await settingsGet())[SETTING_ONBOARDING_DONE] === "true";
    if (second) {
      await sleep(6000);
      void log(`smoke onboarding second-start ${JSON.stringify({ open: !!dialog() })}`);
      void log(dialog() ? "smoke onboarding failed: reopened" : "smoke onboarding ok2");
      return;
    }

    await until("onboarding on first start", dialog);
    const title = dialog()?.querySelector("h2")?.textContent;
    void log(`smoke onboarding shown ${JSON.stringify({ title })}`);
    const skip = await until("skip", () => button(document, "Skip setup"));
    skip.click();
    await until("closed", () => !dialog());
    const done = (await settingsGet())[SETTING_ONBOARDING_DONE];
    void log(`smoke onboarding skipped ${JSON.stringify({ done })}`);

    openOnboarding("providers");
    const runpod = await until("RunPod card", () => card("RunPod (rented GPU)"));
    const order = [...document.querySelectorAll(".onb-provider")].map((c) =>
      c.getAttribute("aria-label"),
    );
    const partner = runpod.textContent?.includes("Partner link") ?? false;
    button(runpod, "Create account")?.click();
    void log(`smoke onboarding providers ${JSON.stringify({ order, partner })}`);
    await sleep(500);

    await settingSet(SETTING_PARTNER_LINKS, "false");
    closeOnboarding();
    await sleep(300);
    openOnboarding("providers");
    const plain = await until("RunPod card again", () => card("RunPod (rented GPU)"));
    const labelled = plain.textContent?.includes("Partner link") ?? true;
    button(plain, "Create account")?.click();
    void log(`smoke onboarding partner-off ${JSON.stringify({ labelled })}`);
    await sleep(500);
    await settingSet(SETTING_PARTNER_LINKS, "true");

    // A made-up key typed into the UI: stored, then the free check reports it invalid.
    const or = await until("OpenRouter card", () => card("OpenRouter"));
    const input = await until("key input", () => or.querySelector<HTMLInputElement>("input"));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      input,
      "sk-or-v1-smoke-invalid",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(100);
    button(or, "Save")?.click();
    const verdict = await until(
      "key check result",
      () =>
        [...or.querySelectorAll(".badge")]
          .map((b) => b.textContent ?? "")
          .find((t) => /Key works|Key check failed/.test(t)),
      30_000,
    );
    void log(`smoke onboarding typed-key ${JSON.stringify({ verdict })}`);

    // The script now puts a real key into the file key store; its free check must pass.
    void log("smoke onboarding await-key");
    // Without SMOKE_SPICYAPI_KEY_FILE the script stores nothing and this part is skipped.
    const end = Date.now() + 20_000;
    let ready = false;
    while (!ready && Date.now() < end) {
      const ps = await providersList();
      ready = !!ps.find((p) => p.id === "spicyapi")?.keys.some((k) => k.set);
      if (!ready) await sleep(500);
    }
    if (!ready) {
      closeOnboarding();
      void log("smoke onboarding real-key skipped");
      void log("smoke onboarding ok");
      return;
    }
    const check = await providerKeyCheck("spicyapi");
    void log(
      `smoke onboarding real-key ${JSON.stringify({
        result: check.result,
        balance: check.result === "valid" ? typeof check.balanceUsd : null,
      })}`,
    );
    closeOnboarding();
    void log(check.result === "valid" ? "smoke onboarding ok" : "smoke onboarding failed: check");
  } catch (e) {
    void log(`smoke onboarding failed: ${String(e)}`);
  }
}
