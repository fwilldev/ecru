import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight, Check, Cpu, HardDrive, Server, X } from "lucide-react";
import { Dialog as D } from "radix-ui";
import {
  Badge,
  Button,
  Checkbox,
  ContentLabel,
  IconButton,
  Select,
  Tag,
  cx,
  toast,
} from "../../components";
import {
  ffmpegStatus,
  localList,
  localTest,
  providerKeyCheck,
  providersList,
  settingSet,
  settingsGet,
  type FfmpegStatus,
  type KeyCheckResult,
  type LocalInfo,
  type ProviderInfo,
} from "../../core";
import { formatUsd } from "../../catalog/price";
import { actions, live } from "../../data/store";
import { TASKS } from "../../prompt-ai/prompts";
import {
  RECOMMENDED_MODEL,
  aiState,
  choiceFor,
  loadAi,
  loadModels,
  setChoice,
  suggestedModel,
  useAi,
} from "../../prompt-ai/state";
import { navigate } from "../../shell/routes";
import { inTauri } from "../../shell/window-controls";
import { CreateAccount } from "../settings/PartnerLinks";
import { TermsDialog } from "../about/Terms";
import { ChatGptAccount, ClaudeCodeCard } from "../settings/Subscriptions";
import { ContentSettings, KeyRow, ProviderSearch } from "../settings/Providers";
import {
  STEPS,
  SETTING_ONBOARDING_DONE,
  closeOnboarding,
  firstRun,
  goToStep,
  isRecommended,
  nextStep,
  onboardingOrder,
  openOnboarding,
  prevStep,
  useOnboarding,
  type Step,
} from "./state";
import { Welcome } from "./Welcome";
import "./onboarding.css";

const markDone = () => settingSet(SETTING_ONBOARDING_DONE, "true").catch(() => undefined);

/** Decides on mount whether this is a first start (no setting, no stored key). */
export function useFirstRun() {
  useEffect(() => {
    if (!inTauri) return;
    Promise.all([settingsGet(), providersList()]).then(
      ([settings, providers]) => {
        const decision = firstRun(settings, providers);
        if (decision === "markDone") void markDone();
        if (decision === "show") openOnboarding("welcome");
      },
      () => undefined,
    );
  }, []);
}

export function Onboarding() {
  const { t } = useTranslation();
  const { open, step } = useOnboarding();
  const [prefill, setPrefill] = useState(true);
  const index = STEPS.indexOf(step);

  const skip = () => {
    closeOnboarding();
    void markDone();
    // Keys or local servers may have changed; the Studio must not keep its "no provider" state.
    void live.loadCatalog(false);
  };
  const finish = () => {
    skip();
    navigate("studio");
    if (prefill) actions.composer({ prompt: t("onboarding.done.examplePrompt") });
  };
  const next = nextStep(step);
  const prev = prevStep(step);

  return (
    <D.Root open={open} onOpenChange={(o) => !o && skip()}>
      <D.Portal>
        <D.Content
          className="onb"
          aria-describedby={undefined}
          onEscapeKeyDown={(e) => {
            // Escape in a filled search field clears it (ProviderSearch) instead of skipping setup.
            const el = e.target;
            if (el instanceof HTMLInputElement && el.type === "search" && el.value)
              e.preventDefault();
          }}
        >
          <nav className="onb-rail" aria-label={t("onboarding.steps")}>
            <p className="onb-mark t-label">{t("onboarding.brand")}</p>
            <ol>
              {STEPS.map((s, i) => (
                <li key={s}>
                  <button
                    type="button"
                    className={cx("onb-step", s === step && "is-active", i < index && "is-past")}
                    aria-current={s === step ? "step" : undefined}
                    onClick={() => goToStep(s)}
                  >
                    <span className="t-mono">{String(i + 1).padStart(2, "0")}</span>
                    {t(`onboarding.${s}.nav`)}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
          <div className="onb-main">
            <div className="onb-close">
              <IconButton label={t("onboarding.skip")} icon={<X />} size="sm" onClick={skip} />
            </div>
            <div className="onb-body" key={step}>
              {step === "welcome" ? (
                <Welcome />
              ) : (
                <>
                  <p className="t-label fg-3">
                    {t("onboarding.stepOf", { n: index + 1, total: STEPS.length })}
                  </p>
                  <D.Title className="t-big onb-title">{t(`onboarding.${step}.title`)}</D.Title>
                  <p className="onb-lead fg-2">{t(`onboarding.${step}.lead`)}</p>
                  <StepBody step={step} prefill={prefill} onPrefill={setPrefill} />
                </>
              )}
            </div>
            <footer className="onb-foot">
              <Button variant="ghost" onClick={skip}>
                {t(next ? "onboarding.skip" : "onboarding.close")}
              </Button>
              <div className="onb-foot-nav">
                {prev && (
                  <Button icon={<ArrowLeft />} onClick={() => goToStep(prev)}>
                    {t("onboarding.back")}
                  </Button>
                )}
                {next ? (
                  <Button variant="primary" icon={<ArrowRight />} onClick={() => goToStep(next)}>
                    {t("onboarding.next")}
                  </Button>
                ) : (
                  <Button variant="primary" icon={<Check />} onClick={finish}>
                    {t("onboarding.done.finish")}
                  </Button>
                )}
              </div>
            </footer>
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

function StepBody({
  step,
  prefill,
  onPrefill,
}: {
  step: Step;
  prefill: boolean;
  onPrefill: (v: boolean) => void;
}) {
  const { t } = useTranslation();
  switch (step) {
    case "welcome":
      return null;
    case "providers":
      return <ProvidersStep />;
    case "promptAi":
      return <PromptAiStep />;
    case "local":
      return <LocalStep />;
    case "content":
      return (
        <>
          <ul className="onb-facts">
            {(["filtered", "permissive", "explicit"] as const).map((level) => (
              <li key={level}>
                <ContentLabel level={level} />
                <p className="fg-2">{t(`onboarding.content.${level}`)}</p>
              </li>
            ))}
          </ul>
          <p className="fg-3">{t("onboarding.content.noGate")}</p>
          <ContentSettings />
        </>
      );
    case "done":
      return (
        <div className="onb-done">
          <Checkbox
            checked={prefill}
            onCheckedChange={(v) => onPrefill(v === true)}
            label={t("onboarding.done.prefill")}
          />
          <p className="t-mono fg-3">{t("onboarding.done.examplePrompt")}</p>
          <p className="fg-3">{t("onboarding.done.noAutoRun")}</p>
          <p className="fg-3 onb-terms">
            {t("onboarding.done.terms")}
            <TermsDialog
              trigger={
                <button type="button" className="text-link">
                  {t("terms.link")}
                </button>
              }
            />
          </p>
        </div>
      );
  }
}

function ProvidersStep() {
  const { t } = useTranslation();
  const [providers, setProviders] = useState<ProviderInfo[] | null>(null);
  const reload = () =>
    providersList().then(setProviders, (e: unknown) =>
      toast({ tone: "err", title: t("providers.loadFailed"), description: String(e) }),
    );
  useEffect(() => {
    if (inTauri) void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!inTauri) return <p className="fg-3">{t("settings.desktopOnly")}</p>;
  if (!providers) return null;
  return (
    <>
      <p className="fg-3 t-meta">{t("onboarding.providers.order")}</p>
      <ProviderSearch providers={onboardingOrder(providers)}>
        {(shown) => (
          <div className="onb-providers">
            {shown.map((p) => (
              <ProviderCard key={p.id} p={p} onChanged={reload} />
            ))}
          </div>
        )}
      </ProviderSearch>
    </>
  );
}

const CAPS = ["image", "video", "audio", "text"] as const;

function ProviderCard({ p, onChanged }: { p: ProviderInfo; onChanged: () => Promise<void> }) {
  const { t } = useTranslation();
  const [check, setCheck] = useState<KeyCheckResult | "running" | null>(null);
  const hasKey = p.keys.some((k) => k.set && !k.optional);
  const offers = [
    ...CAPS.filter((c) => p.capabilities.includes(c)).map((c) => t(`onboarding.cap.${c}`)),
    ...(p.training ? [t("onboarding.cap.training")] : []),
  ];

  const changed = async () => {
    await onChanged();
    void live.loadCatalog(true);
    setCheck("running");
    setCheck(
      await providerKeyCheck(p.id).catch((e: unknown) => ({
        result: "invalid" as const,
        error: String(e),
      })),
    );
  };

  return (
    <article className="onb-provider" aria-label={p.name}>
      <header className="settings-row">
        <div>
          <p className="t-strong">{p.name}</p>
          <p className="fg-3 t-meta">{offers.join(" · ")}</p>
        </div>
        <div className="pv-badges">
          {p.required && <Tag>{t("onboarding.providers.required")}</Tag>}
          {isRecommended(p, "media") && <Badge tone="info">{t("providers.recommended")}</Badge>}
          {hasKey && <Badge tone="ok">{t("providers.keySaved")}</Badge>}
        </div>
      </header>
      <p className="fg-2 t-meta">{t(`onboarding.providers.content.${p.content ?? "filtered"}`)}</p>
      {p.keys
        .filter((k) => !k.optional)
        .map((k) => (
          <KeyRow key={k.name} name={k.name} set={k.set} onChanged={() => void changed()} />
        ))}
      <KeyCheckLine check={check} supported={!!p.keyCheck} />
      {!hasKey && <CreateAccount p={p} />}
    </article>
  );
}

function KeyCheckLine({
  check,
  supported,
}: {
  check: KeyCheckResult | "running" | null;
  supported: boolean;
}) {
  const { t } = useTranslation();
  if (!check) return null;
  if (check === "running") return <p className="fg-3 t-meta">{t("onboarding.check.running")}</p>;
  if (check.result === "valid")
    return (
      <Badge tone="ok">
        {check.balanceUsd === null
          ? t("onboarding.check.valid")
          : t("onboarding.check.validBalance", { balance: formatUsd(check.balanceUsd) })}
      </Badge>
    );
  if (check.result === "invalid")
    return <Badge tone="err">{t("onboarding.check.invalid", { error: check.error })}</Badge>;
  return supported ? null : <p className="fg-3 t-meta">{t("onboarding.check.unsupported")}</p>;
}

/** Enhance, Shots and Characters share the model picked here; Describe keeps a vision model. */
const TEXT_TASKS = TASKS.filter((task) => task !== "describe");

/** Every task to the provider, each with its suggested model (DeepSeek V4.1 Flash when listed). */
async function chooseProvider(id: string) {
  const p = aiState().providers.find((x) => x.id === id);
  if (!p) return;
  const list = await loadModels(id).catch(() => undefined);
  await Promise.all(TASKS.map((task) => setChoice(task, id, suggestedModel(task, p, list))));
}

function PromptAiStep() {
  const { t } = useTranslation();
  const providers = useAi((s) => s.providers);
  const choices = useAi((s) => s.choices);
  const models = useAi((s) => s.models);
  const [probe, setProbe] = useState<Record<string, "ok" | "off">>({});
  const choice = choiceFor("enhance", { choices, providers, models });
  const current = choice?.providerId;
  const listed = current ? models[current] : undefined;

  const saveFailed = (e: unknown) =>
    toast({ tone: "err", title: t("promptAi.saveFailed"), description: String(e) });

  useEffect(() => {
    if (!inTauri) return;
    void loadAi()
      .then(() => {
        const s = aiState();
        // A key from step 2 preselects its provider (Settings' fallback); saved so every action uses it.
        const pick = s.choices.length ? null : choiceFor("enhance", s);
        return Promise.all([
          pick && chooseProvider(pick.providerId),
          ...s.providers
            .filter((p) => p.local)
            .map((p) =>
              loadModels(p.id, true).then(
                () => setProbe((x) => ({ ...x, [p.id]: "ok" })),
                () => setProbe((x) => ({ ...x, [p.id]: "off" })),
              ),
            ),
        ]);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (current && !listed) void loadModels(current).catch(() => undefined);
  }, [current, listed]);

  const usable = (p: (typeof providers)[number]) => p.keySet && (!p.local || probe[p.id] === "ok");
  const modelOptions = [
    ...(choice && !listed?.some((m) => m.id === choice.model)
      ? [{ value: choice.model, label: choice.model }]
      : []),
    ...(listed ?? []).map((m) => ({
      value: m.id,
      label: (
        <span className="ai-model-opt">
          {m.name}
          {m.id === RECOMMENDED_MODEL && <Tag>{t("promptAi.recommended")}</Tag>}
        </span>
      ),
    })),
  ];
  return (
    <>
      <div className="settings-row">
        <div>
          <p className="t-strong">{t("onboarding.promptAi.default")}</p>
          <p className="fg-3 t-meta">{t("onboarding.promptAi.defaultHint")}</p>
        </div>
        <Select
          compact
          aria-label={t("onboarding.promptAi.default")}
          value={current}
          placeholder={t("promptAi.noProviderShort")}
          options={providers.map((p) => ({
            value: p.id,
            disabled: !usable(p),
            label: usable(p)
              ? p.name
              : t(
                  p.local
                    ? "onboarding.promptAi.notRunning"
                    : p.auth === "key"
                      ? "onboarding.promptAi.needsKey"
                      : "onboarding.promptAi.needsSetup",
                  { name: p.name },
                ),
          }))}
          onValueChange={(id) => void chooseProvider(id).catch(saveFailed)}
        />
      </div>
      <div className="settings-row">
        <div>
          <p className="t-strong">{t("onboarding.promptAi.model")}</p>
          <p className="fg-3 t-meta">{t("onboarding.promptAi.modelHint")}</p>
        </div>
        <Select
          compact
          aria-label={t("onboarding.promptAi.model")}
          value={choice?.model || undefined}
          placeholder={t("promptAi.pickModel")}
          disabled={!choice}
          options={modelOptions}
          onValueChange={(model) =>
            current &&
            void Promise.all(TEXT_TASKS.map((task) => setChoice(task, current, model))).catch(
              saveFailed,
            )
          }
        />
      </div>
      <div className="t-label ai-sub">{t("onboarding.promptAi.subscriptions")}</div>
      <p className="fg-3 t-meta">{t("onboarding.promptAi.subscriptionsHint")}</p>
      {providers
        .filter((p) => p.auth === "oauth")
        .map((p) => (
          <ChatGptAccount
            key={p.id}
            id={p.id}
            onSignedIn={() => void chooseProvider(p.id).catch(saveFailed)}
          />
        ))}
      {providers.some((p) => p.api === "claude-code") && <ClaudeCodeCard />}
      <p className="fg-3 t-meta">{t("onboarding.promptAi.refusals")}</p>
      <div className="t-label ai-sub">{t("onboarding.promptAi.local")}</div>
      <ul className="onb-checks">
        {providers
          .filter((p) => p.local)
          .map((p) => (
            <DetectRow
              key={p.id}
              icon={<Server />}
              name={p.name}
              detail={p.baseUrl}
              state={probe[p.id] ?? "running"}
              hint={t("onboarding.promptAi.localHint")}
            />
          ))}
      </ul>
    </>
  );
}

function LocalStep() {
  const { t } = useTranslation();
  const [ffmpeg, setFfmpeg] = useState<FfmpegStatus | null>(null);
  const [servers, setServers] = useState<LocalInfo[]>([]);
  const [comfy, setComfy] = useState<Record<string, "ok" | "off">>({});
  useEffect(() => {
    if (!inTauri) return;
    ffmpegStatus().then(setFfmpeg, () => undefined);
    localList().then(
      (rows) => {
        const list = rows.filter((r) => r.api === "comfyui");
        setServers(list);
        for (const r of list)
          localTest(r.provider, r.url || r.defaultUrl || undefined).then(
            () => setComfy((s) => ({ ...s, [r.provider]: "ok" })),
            () => setComfy((s) => ({ ...s, [r.provider]: "off" })),
          );
      },
      () => undefined,
    );
  }, []);
  const found = !!(ffmpeg?.ffmpeg && ffmpeg.ffprobe);
  const os =
    ffmpeg?.platform === "macos" || ffmpeg?.platform === "windows" ? ffmpeg.platform : "linux";
  return (
    <ul className="onb-checks">
      <DetectRow
        icon={<HardDrive />}
        name={t("settings.ffmpeg")}
        detail={found ? t("ffmpeg.found", { version: ffmpeg?.ffmpeg?.version ?? "" }) : ""}
        state={ffmpeg ? (found ? "ok" : "off") : "running"}
        hint={t(`ffmpeg.hint.${os}`)}
      />
      {servers.map((r) => (
        <DetectRow
          key={r.provider}
          icon={<Cpu />}
          name={r.name}
          detail={r.url || r.defaultUrl || ""}
          state={comfy[r.provider] ?? "running"}
          hint={t("onboarding.local.comfyHint")}
        />
      ))}
    </ul>
  );
}

function DetectRow({
  icon,
  name,
  detail,
  state,
  hint,
}: {
  icon: ReactNode;
  name: string;
  detail: string;
  state: "ok" | "off" | "running";
  hint: string;
}) {
  const { t } = useTranslation();
  return (
    <li className="onb-check">
      {icon}
      <div>
        <p className="t-strong">{name}</p>
        {detail && <p className="t-mono fg-3 t-meta">{detail}</p>}
        {state === "off" && <p className="fg-2 t-meta">{hint}</p>}
      </div>
      {state === "running" ? (
        <span className="fg-3 t-meta">{t("onboarding.detecting")}</span>
      ) : (
        <Badge tone={state === "ok" ? "ok" : "warn"}>
          {t(state === "ok" ? "settings.detected" : "onboarding.notFound")}
        </Badge>
      )}
    </li>
  );
}
