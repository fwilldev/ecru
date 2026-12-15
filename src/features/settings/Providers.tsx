import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Compass,
  ExternalLink,
  FolderOpen,
  KeyRound,
  PlugZap,
  RefreshCw,
  Search,
  SearchX,
} from "lucide-react";
import {
  Badge,
  Button,
  ContentLabel,
  EmptyState,
  Field,
  Input,
  Kbd,
  ModelSelect,
  Section,
  TextModelPicker,
  Skeleton,
  Switch,
  Tabs,
  cx,
  toast,
} from "../../components";
import {
  CLAUDE_CODE_ENABLED,
  intelSourceOpen,
  keyDelete,
  keySet,
  llmModels,
  llmProviders,
  providerBalance,
  providerOpen,
  providersFolderOpen,
  providersRescan,
  settingSet,
  settingsGet,
  type CatalogState,
  type LlmModel,
  type LlmProvider,
  type ProviderInfo,
} from "../../core";
import { loadCatalog, type Catalog } from "../../catalog/load";
import { formatUsd } from "../../catalog/price";
import type { CatalogModel, Modality } from "../../catalog/types";
import { defaultModelKey } from "../../data/defaults";
import { offerKey } from "../../data/catalog";
import { modelChoices } from "../composer/options";
import { SETTING_BLUR_ALL, actions, blurAllOf, live } from "../../data/store";
import { inTauri } from "../../shell/window-controls";
import {
  isRecommended,
  openOnboarding,
  providerMatches,
  recommendedFirst,
  useOnboarding,
} from "../onboarding/state";
import { useShortcut } from "../../shortcuts/registry";
import { isLocal, localStatus, type LocalStatus } from "./local-status";
import { CreateAccount } from "./PartnerLinks";

/** Comfort settings, both off by default (blur: `SETTING_BLUR_ALL`). Nothing is gated. */
export const SETTING_HIDE_EXPLICIT = "catalog.hideExplicit";

const fail = (title: string) => (err: unknown) =>
  toast({ tone: "err", title, description: String(err) });

/**
 * "Set up" tab: a key is saved, a local server or tool answers, ChatGPT is signed in, or Claude Code
 * is switched on. `probe` is the local check (undefined while it runs).
 */
export function isSetUp(
  p: ProviderInfo,
  ctx: { probe?: LocalStatus; llm: LlmProvider[]; settings: Record<string, string> },
): boolean {
  if (p.errors.length) return false;
  if (p.auth === "key") return p.keys.some((k) => k.set && !k.optional);
  if (p.auth === "oauth") return !!ctx.llm.find((l) => l.id === p.id)?.keySet;
  if (p.llm?.api === "claude-code") return ctx.settings[CLAUDE_CODE_ENABLED] === "true";
  if (isLocal(p)) return ctx.probe === "ready";
  return p.auth === "none";
}

/** Local checks for every local package, re-run when the list changes (a rescan, a key change). */
function useLocalProbes(providers: ProviderInfo[] | undefined) {
  const [probes, setProbes] = useState<Map<ProviderInfo, LocalStatus>>(new Map());
  useEffect(() => {
    let alive = true;
    for (const p of providers ?? []) {
      if (!isLocal(p) || p.errors.length) continue;
      void localStatus(p).then((status) => alive && setProbes((m) => new Map(m).set(p, status)));
    }
    return () => {
      alive = false;
    };
  }, [providers]);
  return probes;
}

export function ProvidersSection() {
  const { t } = useTranslation();
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [busy, setBusy] = useState(inTauri);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [llm, setLlm] = useState<LlmProvider[]>([]);
  const [tab, setTab] = useState<string | null>(null);
  const probes = useLocalProbes(catalog?.providers);

  /** After a key change (or a rescan) catalogs that need the key must load again. */
  const load = (rescan: boolean) => {
    setBusy(true);
    (rescan ? providersRescan() : Promise.resolve())
      .then(() => loadCatalog(true))
      .then(setCatalog, fail(t("providers.loadFailed")))
      .finally(() => {
        setBusy(false);
        llmProviders().then(setLlm, () => undefined);
        // Keys and packages decide which models the Composer offers; the cache is fresh by now.
        void live.loadCatalog(false);
      });
  };

  useEffect(() => {
    if (!inTauri) return;
    settingsGet().then(setSettings, () => undefined);
    llmProviders().then(setLlm, () => undefined);
    loadCatalog(false)
      .then(setCatalog, fail(t("providers.loadFailed")))
      .finally(() => setBusy(false));
  }, [t]);

  return (
    <>
      <Section
        label={t("settings.providers")}
        aux={
          <Button
            size="sm"
            variant="ghost"
            icon={<RefreshCw />}
            loading={busy}
            disabled={!inTauri}
            onClick={() => load(true)}
          >
            {t("providers.refresh")}
          </Button>
        }
      >
        <div className="settings-row" data-setting-id="providers.onboarding">
          <div>
            <p className="t-strong">{t("onboarding.reopenTitle")}</p>
            <p className="fg-2">{t("onboarding.reopenBody")}</p>
          </div>
          <Button icon={<Compass />} disabled={!inTauri} onClick={() => openOnboarding("welcome")}>
            {t("onboarding.reopen")}
          </Button>
        </div>
        {!catalog && busy ? (
          <div className="pv-list" aria-busy aria-label={t("providers.loading")}>
            {[0, 1, 2].map((i) => (
              <div key={i} className="pv-card">
                <Skeleton text width="30%" />
                <Skeleton text width="55%" />
                <Skeleton text width="45%" />
              </div>
            ))}
          </div>
        ) : !catalog?.providers.length ? (
          <EmptyState
            compact
            icon={<PlugZap />}
            title={t("settings.noProvidersTitle")}
            body={t(inTauri ? "settings.noProvidersBody" : "settings.desktopOnly")}
          />
        ) : (
          <ProviderTabs
            providers={recommendedFirst(catalog.providers)}
            setUp={(p) => isSetUp(p, { probe: probes.get(p), llm, settings })}
            tab={tab}
            onTab={setTab}
          >
            {(shown) => (
              <div
                data-setting-id="providers.keys"
                className={cx("pv-list stagger", busy && "is-busy")}
                aria-busy={busy || undefined}
              >
                {shown.map((p) => (
                  <ProviderCard
                    key={p.id}
                    p={p}
                    probe={probes.get(p)}
                    state={catalog.states.find((s) => s.provider === p.id)}
                    models={catalog.models.filter((m) => m.provider === p.id)}
                    settings={settings}
                    onDefault={(modality, model) => {
                      setSettings((v) => ({ ...v, [defaultModelKey(p.id, modality)]: model }));
                      actions
                        .setDefaultModel(p.id, modality, model)
                        .catch(fail(t("providers.settingFailed")));
                    }}
                    onChanged={() => load(false)}
                  />
                ))}
              </div>
            )}
          </ProviderTabs>
        )}
        <div className="settings-row pv-folder" data-setting-id="providers.folder">
          <div>
            <p className="t-strong">{t("settings.providersFolder")}</p>
            <p className="fg-2">{t("settings.providersFolderBody")}</p>
          </div>
          <Button
            icon={<FolderOpen />}
            disabled={!inTauri}
            onClick={() => providersFolderOpen().catch(fail(t("settings.folderFailed")))}
          >
            {t("settings.openProvidersFolder")}
          </Button>
        </div>
      </Section>
    </>
  );
}

/**
 * "All providers" and "Set up (n)", each with its own search. The first tab is decided once when the
 * list appears ("Set up" if anything is), so a local check finishing later never switches the tab.
 */
function ProviderTabs({
  providers,
  setUp,
  tab,
  onTab,
  children,
}: {
  providers: ProviderInfo[];
  setUp: (p: ProviderInfo) => boolean;
  tab: string | null;
  onTab: (tab: string) => void;
  children: (shown: ProviderInfo[]) => ReactNode;
}) {
  const { t } = useTranslation();
  const ready = providers.filter(setUp);
  const [initial] = useState(() => (ready.length ? "setup" : "all"));
  return (
    <Tabs
      value={tab ?? initial}
      onValueChange={onTab}
      tabs={[
        {
          value: "all",
          label: t("providers.tabAll"),
          content: (
            <ProviderSearch providers={providers} shortcut>
              {children}
            </ProviderSearch>
          ),
        },
        {
          value: "setup",
          label: t("providers.tabSetUp", { count: ready.length }),
          content: ready.length ? (
            <ProviderSearch providers={ready} shortcut>
              {children}
            </ProviderSearch>
          ) : (
            <EmptyState
              compact
              icon={<KeyRound />}
              title={t("providers.noneSetUpTitle")}
              body={t("providers.noneSetUpBody")}
              actions={
                <Button size="sm" variant="ghost" onClick={() => onTab("all")}>
                  {t("providers.showAll")}
                </Button>
              }
            />
          ),
        },
      ]}
    />
  );
}

/**
 * Search field above a provider list. Filtering keeps the caller's order, and cards keep their key,
 * so open details stay open while they match. `shortcut`: `/` or Cmd/Ctrl+F focuses the field.
 */
export function ProviderSearch({
  providers,
  shortcut,
  children,
}: {
  providers: ProviderInfo[];
  shortcut?: boolean;
  children: (shown: ProviderInfo[]) => ReactNode;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const onboarding = useOnboarding().open;
  useShortcut("providers.search", () => input.current?.focus(), !!shortcut && !onboarding);
  const shown = providers.filter((p) => providerMatches(p, query));
  const clear = () => {
    setQuery("");
    input.current?.focus();
  };
  return (
    <>
      <div className="pv-search">
        <Input
          ref={input}
          type="search"
          icon={<Search aria-hidden />}
          aria-label={t("providers.search")}
          placeholder={t("providers.searchPlaceholder")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // Only consume Escape when there is something to clear, so other Escape handlers still run.
            if (e.key !== "Escape" || !query) return;
            e.preventDefault();
            setQuery("");
          }}
          trailing={shortcut && !query ? <Kbd shortcut="providers.search" /> : undefined}
        />
        <span className="t-mono fg-3" aria-live="polite">
          {t("providers.searchCount", { shown: shown.length, total: providers.length })}
        </span>
      </div>
      {shown.length ? (
        children(shown)
      ) : (
        <EmptyState
          compact
          icon={<SearchX />}
          title={t("providers.noMatchTitle", { query: query.trim() })}
          body={t("providers.noMatchBody")}
          actions={
            <Button size="sm" variant="ghost" onClick={clear}>
              {t("providers.clearSearch")}
            </Button>
          }
        />
      )}
    </>
  );
}

function ProviderCard({
  p,
  probe = "checking",
  state,
  models,
  settings,
  onDefault,
  onChanged,
}: {
  p: ProviderInfo;
  probe?: LocalStatus | "checking";
  state?: CatalogState;
  models: CatalogModel[];
  settings: Record<string, string>;
  onDefault: (modality: Modality, model: string) => void;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const hasKey = p.keys.some((k) => k.set && !k.optional);
  const needsKey = p.auth === "key" && !hasKey;
  const local = isLocal(p);
  const status = p.errors.length
    ? { tone: "err" as const, label: t("providers.status.invalid") }
    : needsKey
      ? { tone: "warn" as const, label: t("providers.status.needsKey") }
      : local && probe !== "ready"
        ? {
            tone: probe === "checking" || probe === "notSet" ? undefined : ("warn" as const),
            label: t(`providers.status.${probe}`),
          }
        : { tone: "ok" as const, label: t("providers.status.ready") };
  const open = (link: "docs" | "terms") =>
    providerOpen(p.id, link).catch(fail(t("providers.openFailed")));

  return (
    <article className="pv-card" aria-label={p.name}>
      <header className="settings-row">
        <div>
          <p className="t-strong">{p.name}</p>
          <p className="t-mono fg-3">
            {p.id}
            {p.origin === "user" && ` · ${t("providers.userPackage")}`}
          </p>
        </div>
        <div className="pv-badges">
          {isRecommended(p, "media") && <Badge tone="info">{t("providers.recommended")}</Badge>}
          <Badge tone={status.tone}>{status.label}</Badge>
        </div>
      </header>

      {p.errors.length > 0 && (
        <ul className="pv-errors t-mono">
          {p.errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}

      {p.keys.map((k) => (
        <KeyRow
          key={k.name}
          name={k.name}
          set={k.set}
          optional={k.optional}
          onChanged={onChanged}
        />
      ))}
      {p.auth === "account" && <p className="fg-2">{t("providers.accountSoon")}</p>}
      {(p.auth === "oauth" || p.llm?.api === "claude-code") && (
        <p className="fg-2">{t("providers.signInInPromptAi")}</p>
      )}

      <dl className="pv-facts">
        <dt className="t-label">{t("providers.routerSpec")}</dt>
        <dd>
          {p.routerSpec.state === "invalid"
            ? t("providers.spec.invalid")
            : t(`providers.spec.${p.routerSpec.state}`)}
        </dd>
        <dt className="t-label">{t("providers.catalog")}</dt>
        <dd>
          <CatalogStatus p={p} state={state} count={models.length} />
        </dd>
        {p.balance && hasKey && (
          <>
            <dt className="t-label">{t("providers.balance")}</dt>
            <dd>
              <Balance id={p.id} />
            </dd>
          </>
        )}
        {p.llm && (
          <>
            <dt className="t-label">{t("providers.promptAi")}</dt>
            <dd>{t("providers.promptAiModel", { model: p.llm.default_model })}</dd>
          </>
        )}
      </dl>

      <DefaultModels p={p} models={models} settings={settings} onDefault={onDefault} />
      {p.llm && !needsKey && (
        <ChatModel
          key={settings[chatModelKey(p.id)] ?? ""}
          p={p}
          saved={settings[chatModelKey(p.id)] ?? ""}
        />
      )}

      <div className="pv-actions">
        {needsKey && <CreateAccount p={p} />}
        {p.docs && (
          <Button size="sm" variant="ghost" icon={<ExternalLink />} onClick={() => open("docs")}>
            {t("providers.docs")}
          </Button>
        )}
        {p.terms && (
          <Button size="sm" variant="ghost" icon={<ExternalLink />} onClick={() => open("terms")}>
            {t("providers.terms")}
          </Button>
        )}
      </div>

      {models.length > 0 && (
        <details className="pv-models">
          <summary className="t-label">
            {t("providers.showModels", { count: models.length })}
          </summary>
          <ul>
            {models.map((m) => (
              <li key={m.model}>
                <span className="t-strong">{m.name}</span>
                <span className="t-mono fg-3">{m.model}</span>
                <ContentLabel level={m.content} />
                <span className="t-mono fg-2">
                  {m.priceHint
                    ? t(`price.${m.priceHint.unit}`, { price: formatUsd(m.priceHint.usd) })
                    : t("providers.noPrice")}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}

/** Settings key of a provider's default text model for the chat (missing/empty = the package's suggestion). */
export const chatModelKey = (provider: string) => `chat.model.${provider}`;

/** "Default text model" of a provider with an `llm.yaml`: the live list, models without tool calling disabled. */
function ChatModel({ p, saved }: { p: ProviderInfo; saved: string }) {
  const { t } = useTranslation();
  const [models, setModels] = useState<LlmModel[]>([]);
  const [value, setValue] = useState(saved);
  useEffect(() => {
    if (inTauri) llmModels(p.id).then(setModels, () => undefined);
  }, [p.id]);
  if (!p.llm || !models.length) return null;
  const fallback = p.llm.chat_default_model ?? p.llm.default_model;
  return (
    <div className="pv-defaults">
      <Field label={t("intel.chatModel")} hint={t("intel.chatModelHint")}>
        {(id) => (
          <TextModelPicker
            onCapsSource={() => void intelSourceOpen("models.dev").catch(() => undefined)}
            id={id}
            needsTools
            aria-label={t("intel.chatModel")}
            providers={[{ id: p.id, name: p.name, auth: p.auth, local: !!p.local }]}
            models={{ [p.id]: models }}
            value={{ providerId: p.id, model: value }}
            noneLabel={t("intel.chatModelSuggested", { model: fallback })}
            onChange={({ model }) => {
              setValue(model);
              settingSet(chatModelKey(p.id), model).catch(fail(t("providers.settingFailed")));
            }}
          />
        )}
      </Field>
    </div>
  );
}

/** Default model per modality the provider offers; the Composer's reset switches to it. */
function DefaultModels({
  p,
  models,
  settings,
  onDefault,
}: {
  p: ProviderInfo;
  models: CatalogModel[];
  settings: Record<string, string>;
  onDefault: (modality: Modality, model: string) => void;
}) {
  const { t } = useTranslation();
  const modalities = MODALITIES.filter((mod) => models.some((m) => m.modality === mod));
  if (!modalities.length) return null;
  return (
    <div className="pv-defaults">
      {modalities.map((mod) => (
        <Field
          key={mod}
          label={t(`providers.defaultModel.${mod}`)}
          hint={t("providers.defaultHint")}
        >
          {(id) => {
            const list = models.filter((m) => m.modality === mod);
            const saved = settings[defaultModelKey(p.id, mod)];
            const chosen = list.find((m) => m.model === saved);
            return (
              <ModelSelect
                id={id}
                aria-label={t(`providers.defaultModel.${mod}`)}
                models={modelChoices(list, t, mod === "image" ? "t2i" : "t2v")}
                value={chosen ? offerKey(chosen) : undefined}
                noneLabel={t("providers.noDefault")}
                onValueChange={(v) =>
                  onDefault(mod, list.find((m) => offerKey(m) === v)?.model ?? "")
                }
                onEloSource={() => void intelSourceOpen().catch(() => undefined)}
              />
            );
          }}
        </Field>
      ))}
    </div>
  );
}

const MODALITIES = ["image", "video"] as const;

/** provider.yaml `balance`, fetched by the core with the key; the Composer warns against it. */
function Balance({ id }: { id: string }) {
  const { t } = useTranslation();
  const [usd, setUsd] = useState<number | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    providerBalance(id).then(setUsd, (e: unknown) => setError(String(e)));
  }, [id]);
  if (error) return <span className="fg-3">{t("providers.balanceFailed", { error })}</span>;
  if (usd === undefined) return <span className="fg-3">{t("providers.balanceLoading")}</span>;
  return <span className="t-mono">{usd === null ? "—" : formatUsd(usd)}</span>;
}

function CatalogStatus({
  p,
  state,
  count,
}: {
  p: ProviderInfo;
  state?: CatalogState;
  count: number;
}) {
  const { t } = useTranslation();
  if (p.catalog === "none" || !state) return <>{t("providers.noCatalog")}</>;
  const when = state.fetchedAt
    ? new Date(state.fetchedAt * 1000).toLocaleString()
    : t("providers.fromPackage");
  if (state.error === "needs a key" && !count) return <>{t("providers.catalogNeedsKey")}</>;
  if (state.error)
    return (
      <span className="tone-warn">
        {count
          ? t("providers.catalogStale", { count, when, error: state.error })
          : t("providers.catalogFailed", { error: state.error })}
      </span>
    );
  return <>{t("providers.catalogLoaded", { count, when })}</>;
}

export function KeyRow({
  name,
  set,
  optional,
  onChanged,
}: {
  name: string;
  set: boolean;
  optional?: boolean;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const run = (action: Promise<unknown>, done: string) => {
    setBusy(true);
    action
      .then(
        () => {
          setValue("");
          toast({ tone: "ok", title: done });
          onChanged();
        },
        fail(t("providers.keyFailed")),
      )
      .finally(() => setBusy(false));
  };
  return (
    <div className="pv-key">
      <KeyRound aria-hidden />
      <span className="t-mono">{name}</span>
      {optional && !set && <span className="t-meta fg-3">{t("providers.keyOptional")}</span>}
      {set ? (
        <>
          <Badge tone="ok">{t("providers.keySaved")}</Badge>
          <Button
            size="sm"
            variant="danger"
            loading={busy}
            onClick={() => run(keyDelete(name), t("providers.keyRemoved"))}
          >
            {t("providers.removeKey")}
          </Button>
        </>
      ) : (
        <form
          className="pv-key-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (value.trim()) run(keySet(name, value.trim()), t("providers.keyStored"));
          }}
        >
          <Input
            mono
            type="password"
            autoComplete="off"
            aria-label={t("providers.keyLabel", { name })}
            placeholder={t("providers.keyPlaceholder")}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <Button size="sm" type="submit" loading={busy} disabled={!value.trim()}>
            {t("providers.saveKey")}
          </Button>
        </form>
      )}
    </div>
  );
}

export function ContentSettings() {
  const { t } = useTranslation();
  const [values, setValues] = useState<Record<string, string>>({});
  useEffect(() => {
    if (inTauri) settingsGet().then(setValues, () => undefined);
  }, []);
  const toggle = (key: string, on: boolean) => {
    setValues((v) => ({ ...v, [key]: String(on) }));
    void actions.setContentSetting(key === SETTING_HIDE_EXPLICIT ? "hideExplicit" : "blurAll", on);
    settingSet(key, String(on)).catch(fail(t("providers.settingFailed")));
  };
  return (
    <Section label={t("settings.content")}>
      {([SETTING_HIDE_EXPLICIT, SETTING_BLUR_ALL] as const).map((key) => {
        const on = key === SETTING_BLUR_ALL ? blurAllOf(values) : values[key] === "true";
        return (
          <div
            key={key}
            className="settings-row"
            data-setting-id={key === SETTING_BLUR_ALL ? "content.blurAll" : "content.hideExplicit"}
          >
            <div>
              <p className="t-strong">{t(`settings.contentToggle.${key}.title`)}</p>
              <p className="fg-2">{t(`settings.contentToggle.${key}.body`)}</p>
            </div>
            <Switch
              checked={on}
              disabled={!inTauri}
              onCheckedChange={(v) => toggle(key, v)}
              label={t(on ? "common.on" : "common.off")}
            />
          </div>
        );
      })}
      <p className="fg-3">{t("settings.contentNote")}</p>
    </Section>
  );
}
