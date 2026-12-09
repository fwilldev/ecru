import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink, LoaderCircle, LogIn, LogOut } from "lucide-react";
import { Badge, Button, Input, Switch, toast } from "../../components";
import {
  CLAUDE_CODE_ENABLED,
  CLAUDE_CODE_PATH,
  claudeCodeStatus,
  oauthCancel,
  oauthManageOpen,
  oauthSignIn,
  oauthSignOut,
  oauthStatus,
  providerOpen,
  settingSet,
  settingsGet,
  type ClaudeCodeStatus,
  type OAuthStatus,
} from "../../core";
import { loadAi } from "../../prompt-ai/state";
import { inTauri } from "../../shell/window-controls";

const fail = (title: string) => (e: unknown) =>
  toast({ tone: "err", title, description: String(e) });

/**
 * "Continue with ChatGPT" (Sign in with ChatGPT, https://developers.openai.com/siwc/ui-ux-guidelines).
 * Every state is shown in the row (not only as a toast): not connected, waiting for the browser,
 * connected with or without plan use, and the last error from the core. Tokens stay in the core.
 */
export function ChatGptAccount({ id, onSignedIn }: { id: string; onSignedIn?: () => void }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<OAuthStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [welcome, setWelcome] = useState(false);

  const reload = useCallback(
    () =>
      inTauri ? oauthStatus(id).then(setStatus, fail(t("subscriptions.loadFailed"))) : undefined,
    [id, t],
  );
  useEffect(() => {
    void reload();
    // The user comes back from the browser: the sign-in may have finished meanwhile.
    const onVisible = () => document.visibilityState === "visible" && void reload();
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [reload]);
  // A sign-in started by another mount of this row (Settings vs onboarding) finishes without us.
  const otherPending = !busy && !!status?.pending;
  useEffect(() => {
    if (!otherPending) return;
    const timer = window.setInterval(() => void reload(), 1500);
    return () => window.clearInterval(timer);
  }, [otherPending, reload]);

  const signIn = (consent: boolean) => {
    setBusy(true);
    setWelcome(false);
    setStatus((s) => s && { ...s, pending: true, error: undefined });
    oauthSignIn(id, consent)
      .then((s) => {
        setWelcome(s.plan);
        if (s.plan) onSignedIn?.();
        return loadAi();
      })
      .catch(() => undefined)
      .finally(() => {
        setBusy(false);
        // The core keeps the outcome (account, plan, or the redacted error): read it back.
        void reload();
      });
  };
  const signOut = () =>
    oauthSignOut(id)
      .then((s) => {
        setStatus(s);
        setWelcome(false);
        if (s.revoked === false) toast({ tone: "warn", title: t("subscriptions.notRevoked") });
        return loadAi();
      })
      .catch(fail(t("subscriptions.signOutFailed")));

  const pending = busy || !!status?.pending;
  const error = !pending ? status?.error : undefined;

  return (
    <div className="ai-provider">
      <div className="settings-row">
        <div>
          <p className="t-strong">{t("subscriptions.chatgpt.title")}</p>
          <p className="fg-3 t-meta">{t("subscriptions.chatgpt.body")}</p>
          {status?.signedIn && (
            <p className="t-meta">
              {t("subscriptions.signedInAs", {
                account: status.email ?? t("subscriptions.account"),
              })}
            </p>
          )}
          {status?.signedIn && !status.plan && !pending && (
            <p className="t-meta err-text">{t("subscriptions.chatgpt.planOff")}</p>
          )}
          {welcome && status?.plan && <p className="t-meta">{t("subscriptions.chatgpt.using")}</p>}
          {pending && (
            <p className="t-meta" role="status">
              <LoaderCircle className="spin" aria-hidden /> {t("subscriptions.chatgpt.waiting")}
            </p>
          )}
          {error && (
            <p className="t-meta err-text" role="alert">
              {t("subscriptions.chatgpt.failed", { reason: error })}
            </p>
          )}
        </div>
        <div className="ai-provider-actions">
          {status?.signedIn && !pending && (
            <Badge tone={status.plan ? "ok" : "warn"}>
              {status.plan
                ? t("subscriptions.chatgpt.usingBadge")
                : t("subscriptions.chatgpt.planOffBadge")}
            </Badge>
          )}
          {pending ? (
            <Button size="sm" onClick={() => void oauthCancel(id)}>
              {t("subscriptions.cancel")}
            </Button>
          ) : !status?.signedIn ? (
            <Button
              size="sm"
              variant="primary"
              icon={<LogIn />}
              disabled={!inTauri}
              onClick={() => signIn(false)}
            >
              {error ? t("subscriptions.tryAgain") : t("subscriptions.chatgpt.continue")}
            </Button>
          ) : (
            <>
              {!status.plan && (
                <Button size="sm" variant="primary" onClick={() => signIn(true)}>
                  {t("subscriptions.chatgpt.enablePlan")}
                </Button>
              )}
              <Button size="sm" icon={<LogOut />} onClick={() => void signOut()}>
                {t("subscriptions.signOut")}
              </Button>
            </>
          )}
          <Button
            size="sm"
            variant="ghost"
            icon={<ExternalLink />}
            disabled={!inTauri}
            onClick={() => void oauthManageOpen(id).catch(fail(t("subscriptions.openFailed")))}
          >
            {t("subscriptions.chatgpt.manage")}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Claude Code (local): off by default; the notice shows while it is off and next to the switch. */
export function ClaudeCodeCard() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<ClaudeCodeStatus | null>(null);
  const load = useCallback(() => {
    if (inTauri) void claudeCodeStatus().then(setStatus, fail(t("subscriptions.loadFailed")));
  }, [t]);
  useEffect(load, [load]);

  const toggle = (on: boolean) =>
    settingSet(CLAUDE_CODE_ENABLED, on ? "1" : "0")
      .then(() => Promise.all([loadAi(), load()]))
      .catch(fail(t("subscriptions.saveFailed")));

  return (
    <div className="ai-provider">
      <div className="settings-row">
        <div>
          <p className="t-strong">{t("subscriptions.claude.title")}</p>
          <p className="fg-3 t-meta">{t("subscriptions.claude.notice")}</p>
          {status?.enabled && !status.installed && (
            <p className="t-meta err-text">{t("subscriptions.claude.notInstalled")}</p>
          )}
          {status?.enabled && status.installed && !status.loggedIn && (
            <p className="t-meta err-text">{t("subscriptions.claude.loggedOut")}</p>
          )}
          {status?.enabled && status.loggedIn && (
            <p className="t-meta">
              {status.plan
                ? t("subscriptions.claude.ready", { plan: status.plan })
                : t("subscriptions.claude.readyNoPlan")}
            </p>
          )}
        </div>
        <div className="ai-provider-actions">
          <Button
            size="sm"
            variant="ghost"
            icon={<ExternalLink />}
            disabled={!inTauri}
            onClick={() =>
              void providerOpen("claude-code", "terms").catch(fail(t("subscriptions.openFailed")))
            }
          >
            {t("subscriptions.claude.terms")}
          </Button>
          <Switch
            label={t("subscriptions.claude.enable")}
            checked={status?.enabled ?? false}
            disabled={!inTauri}
            onCheckedChange={(on) => void toggle(on)}
          />
        </div>
      </div>
    </div>
  );
}

/** Settings › Local: where the `claude` binary is (empty: PATH and the usual install folders). */
export function ClaudeCodePath() {
  const { t } = useTranslation();
  const [path, setPath] = useState("");
  const [status, setStatus] = useState<ClaudeCodeStatus | null>(null);
  useEffect(() => {
    if (!inTauri) return;
    void settingsGet().then((s) => setPath(s[CLAUDE_CODE_PATH] ?? ""));
    void claudeCodeStatus().then(setStatus, () => undefined);
  }, []);
  const save = () =>
    settingSet(CLAUDE_CODE_PATH, path.trim())
      .then(claudeCodeStatus)
      .then(setStatus, fail(t("subscriptions.saveFailed")));
  return (
    <div className="ai-add">
      <div className="t-label ai-sub">{t("subscriptions.claude.pathTitle")}</div>
      <p className="fg-3 t-meta">{t("subscriptions.claude.pathHint")}</p>
      <div className="ai-add-row">
        <Input
          mono
          aria-label={t("subscriptions.claude.pathTitle")}
          placeholder={status?.path ?? t("subscriptions.claude.pathPlaceholder")}
          value={path}
          onChange={(e) => setPath(e.target.value)}
        />
        <Button disabled={!inTauri} onClick={() => void save()}>
          {t("subscriptions.save")}
        </Button>
      </div>
      {status && (
        <p className="t-meta fg-3">
          {status.installed
            ? t("subscriptions.claude.found", { path: status.path ?? "" })
            : t("subscriptions.claude.notFound")}
        </p>
      )}
    </div>
  );
}
