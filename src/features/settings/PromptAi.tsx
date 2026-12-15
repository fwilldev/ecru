import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { CopyCheck, Eye, Plus, RefreshCw, RotateCcw, Save, Server, Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  Field,
  IconButton,
  Input,
  Section,
  Select,
  Switch,
  Textarea,
  toast,
} from "../../components";
import {
  llmEndpointAdd,
  llmEndpointDelete,
  llmVisionSet,
  providersList,
  settingSet,
  settingsGet,
  type LlmProvider,
  type ProviderInfo,
} from "../../core";
import type { TKey } from "../../i18n";
import { DEFAULT_PROMPTS, PROMPT_IDS, TASKS, type PromptTask } from "../../prompt-ai/prompts";
import {
  SETTING_CHAT_TITLE_AI,
  aiState,
  applyToAllTasks,
  loadAi,
  loadModels,
  setOverride,
  useAi,
} from "../../prompt-ai/state";
import { inTauri } from "../../shell/window-controls";
import { TaskChoice } from "../prompt-ai/TaskChoice";
import { ChatGptAccount, ClaudeCodeCard } from "./Subscriptions";
import { isRecommended } from "../onboarding/state";
import { CreateAccount } from "./PartnerLinks";

const fail = (title: string) => (err: unknown) =>
  toast({ tone: "err", title, description: String(err) });

function useLoadAi() {
  const { t } = useTranslation();
  useEffect(() => {
    if (inTauri) void loadAi().catch(fail(t("promptAi.loadFailed")));
  }, [t]);
}

/** Settings › Providers: text providers, subscriptions and custom endpoints. */
export function TextProvidersSection() {
  const { t } = useTranslation();
  const providers = useAi((s) => s.providers);
  useLoadAi();
  // Package info (sign-up link, partner program) for the Recommended badge and Create account.
  const [infos, setInfos] = useState<ProviderInfo[]>([]);
  useEffect(() => {
    if (inTauri) providersList().then(setInfos, () => undefined);
  }, []);
  const info = (id: string) => infos.find((x) => x.id === id);
  const rank = (p: LlmProvider) => {
    const i = info(p.id);
    return i && isRecommended(i, "text") ? 0 : 1;
  };

  return (
    <Section label={t("promptAi.providers")}>
      <p className="fg-2 settings-intro">{t("promptAi.intro")}</p>
      {!providers.length ? (
        <EmptyState
          compact
          icon={<Server />}
          title={t("promptAi.noProvidersTitle")}
          body={t(inTauri ? "promptAi.noProvidersBody" : "settings.desktopOnly")}
        />
      ) : (
        <>
          <div className="ai-providers" data-setting-id="providers.text">
            {providers
              .filter((p) => p.api === "openai")
              .sort((a, b) => rank(a) - rank(b))
              .map((p) => (
                <ProviderRow key={p.id} p={p} info={info(p.id)} />
              ))}
          </div>
          {providers.some((p) => p.auth === "oauth" || p.api === "claude-code") && (
            <>
              <div className="t-label ai-sub">{t("subscriptions.title")}</div>
              <div className="ai-providers">
                {providers
                  .filter((p) => p.auth === "oauth")
                  .map((p) => (
                    <ChatGptAccount key={p.id} id={p.id} />
                  ))}
                {providers.some((p) => p.api === "claude-code") && <ClaudeCodeCard />}
              </div>
            </>
          )}
        </>
      )}
      <AddEndpoint />
    </Section>
  );
}

/** Settings › Prompts: the model per task and the system prompts. */
export function PromptsSection() {
  const { t } = useTranslation();
  const providers = useAi((s) => s.providers);
  useLoadAi();

  return (
    <Section label={t("settings.promptAi")}>
      <div className="t-label ai-sub">{t("promptAi.perTask")}</div>
      {!providers.length ? (
        <EmptyState
          compact
          icon={<Server />}
          title={t("promptAi.noProvidersTitle")}
          body={t(inTauri ? "promptAi.noProvidersBody" : "settings.desktopOnly")}
        />
      ) : (
        <div className="ai-tasks" data-setting-id="prompts.tasks">
          {TASKS.map((task) => (
            <div
              key={task}
              className="ai-task-row"
              data-setting-id={task === "tags" ? "prompts.autoTag" : undefined}
            >
              <div>
                <p className="t-strong">{t(`promptAi.task.${task}`)}</p>
                <p className="fg-3 t-meta">{t(`promptAi.taskHint.${task}`)}</p>
                {task === "chat-title" && <ChatTitleSwitch />}
              </div>
              <div className="ai-task-pick">
                <TaskChoice task={task} />
                <IconButton
                  size="sm"
                  label={t("promptAi.useForAll")}
                  icon={<CopyCheck />}
                  disabled={!inTauri}
                  onClick={() => void copyToAll(task, t)}
                />
              </div>
            </div>
          ))}
        </div>
      )}
      <PromptEditor />
    </Section>
  );
}

/** Copies a row's provider and model to every task; the toast offers Undo. */
async function copyToAll(task: PromptTask, t: TFunction) {
  try {
    const r = await applyToAllTasks(task);
    if (!r) return;
    const model =
      aiState().models[r.choice.providerId]?.find((m) => m.id === r.choice.model)?.name ??
      r.choice.model;
    toast({
      tone: "ok",
      title: r.skipped.length
        ? t("promptAi.usedForAllSkipped", {
            model,
            tasks: r.skipped.map((x) => t(`promptAi.task.${x}` as TKey)).join(", "),
          })
        : t("promptAi.usedForAll", { model }),
      action: {
        label: t("promptAi.undo"),
        run: () => void r.undo().catch(fail(t("promptAi.saveFailed"))),
      },
    });
  } catch (e) {
    fail(t("promptAi.saveFailed"))(e);
  }
}

/** "Off" for AI chat titles; app.db `chat.titleAi`, on unless set to "false". */
function ChatTitleSwitch() {
  const { t } = useTranslation();
  const [on, setOn] = useState(true);
  useEffect(() => {
    if (inTauri)
      settingsGet().then(
        (s) => setOn(s[SETTING_CHAT_TITLE_AI] !== "false"),
        () => undefined,
      );
  }, []);
  return (
    <div className="ai-task-switch">
      <Switch
        label={t("promptAi.chatTitleOn")}
        checked={on}
        disabled={!inTauri}
        onCheckedChange={(v) => {
          setOn(v);
          settingSet(SETTING_CHAT_TITLE_AI, String(v)).catch(fail(t("promptAi.saveFailed")));
        }}
      />
    </div>
  );
}

export function ProviderRow({ p, info }: { p: LlmProvider; info?: ProviderInfo }) {
  const { t } = useTranslation();
  const models = useAi((s) => s.models[p.id]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const test = () => {
    setBusy(true);
    loadModels(p.id, true)
      .then(
        (m) => {
          setError(null);
          toast({ tone: "ok", title: t("promptAi.testOk", { name: p.name, count: m.length }) });
        },
        (e: unknown) => setError(String(e)),
      )
      .finally(() => setBusy(false));
  };

  const status = !p.keySet ? (
    <Badge tone="warn">{t("promptAi.needsKey")}</Badge>
  ) : error ? (
    <Badge tone="err">{t("promptAi.unreachable")}</Badge>
  ) : models ? (
    <Badge tone="ok">{t("promptAi.modelCount", { count: models.length })}</Badge>
  ) : (
    <Badge>{t(p.local ? "promptAi.local" : "promptAi.notTested")}</Badge>
  );

  return (
    <div className="ai-provider">
      <div className="settings-row">
        <div>
          <p className="t-strong">
            {p.name} {p.custom && <span className="fg-3 t-meta">{t("promptAi.custom")}</span>}
            {info && isRecommended(info, "text") && (
              <Badge tone="info">{t("providers.recommended")}</Badge>
            )}
          </p>
          <p className="t-mono fg-3 t-meta">{p.baseUrl}</p>
          {error && <p className="t-meta err-text">{error}</p>}
          {!p.keySet && (
            <p className="t-meta fg-3">{t("promptAi.keyHint", { env: p.keyEnv ?? "" })}</p>
          )}
          {!p.keySet && info && <CreateAccount p={info} />}
        </div>
        <div className="ai-provider-actions">
          {status}
          <Button size="sm" icon={<RefreshCw />} loading={busy} disabled={!p.keySet} onClick={test}>
            {t("promptAi.test")}
          </Button>
          {models && models.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>
              {t(open ? "promptAi.hideModels" : "promptAi.showModels")}
            </Button>
          )}
          {p.custom && (
            <IconButton
              size="sm"
              label={t("promptAi.remove")}
              icon={<Trash2 />}
              onClick={() =>
                llmEndpointDelete(p.id)
                  .then(() => loadAi())
                  .catch(fail(t("promptAi.saveFailed")))
              }
            />
          )}
        </div>
      </div>
      {open && models && (
        <ul className="ai-model-list">
          {models.map((m) => (
            <li key={m.id}>
              <span className="t-mono t-meta">{m.id}</span>
              <Checkbox
                label={t("promptAi.readsImages")}
                checked={m.vision === true}
                onCheckedChange={(v) =>
                  llmVisionSet(p.id, m.id, v)
                    .then(() => loadModels(p.id))
                    .catch(fail(t("promptAi.saveFailed")))
                }
              />
              {m.vision && <Eye aria-hidden className="fg-3" />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AddEndpoint() {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const add = () =>
    llmEndpointAdd(name, url)
      .then(() => {
        setName("");
        setUrl("");
        return loadAi();
      })
      .catch(fail(t("promptAi.saveFailed")));
  return (
    <div className="ai-add" data-setting-id="providers.endpoint">
      <div className="t-label ai-sub">{t("promptAi.customEndpoint")}</div>
      <p className="fg-3 t-meta">{t("promptAi.customHint")}</p>
      <div className="ai-add-row">
        <Input
          aria-label={t("promptAi.endpointName")}
          placeholder={t("promptAi.endpointName")}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Input
          mono
          aria-label={t("promptAi.endpointUrl")}
          placeholder={t("promptAi.endpointUrlPlaceholder")}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <Button icon={<Plus />} disabled={!inTauri || !name.trim() || !url.trim()} onClick={add}>
          {t("promptAi.add")}
        </Button>
      </div>
    </div>
  );
}

function PromptEditor() {
  const { t } = useTranslation();
  const overrides = useAi((s) => s.overrides);
  const [id, setId] = useState(PROMPT_IDS[0] ?? "");
  const [draft, setDraft] = useState<{ id: string; text: string } | null>(null);
  const current = overrides[id] ?? DEFAULT_PROMPTS[id] ?? "";
  const text = draft?.id === id ? draft.text : current;
  const setText = (v: string) => setDraft({ id, text: v });
  const edited = id in overrides;

  return (
    <div className="ai-prompts" data-setting-id="prompts.system">
      <div className="t-label ai-sub">{t("promptAi.systemPrompts")}</div>
      <Field
        label={t("promptAi.prompt")}
        aux={edited ? t("promptAi.edited") : t("promptAi.default")}
        hint={
          id.startsWith("character.")
            ? t("promptAi.adultNote")
            : id === "chat-title"
              ? undefined
              : t("promptAi.englishNote")
        }
      >
        {(fid) => (
          <>
            <Select
              id={fid}
              value={id}
              onValueChange={setId}
              options={PROMPT_IDS.map((p) => ({
                value: p,
                label: t(`promptAi.promptName.${p.replace(".", "_")}` as TKey),
              }))}
            />
            <Textarea
              className="ai-prompt-text"
              aria-label={t("promptAi.prompt")}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </>
        )}
      </Field>
      <div className="ai-prompt-actions">
        <Button
          size="sm"
          variant="primary"
          icon={<Save />}
          disabled={!inTauri || text === current || !text.trim()}
          onClick={() =>
            setOverride(id, text).then(
              () => {
                setDraft(null);
                toast({ tone: "ok", title: t("promptAi.saved") });
              },
              fail(t("promptAi.saveFailed")),
            )
          }
        >
          {t("promptAi.save")}
        </Button>
        <Button
          size="sm"
          icon={<RotateCcw />}
          disabled={!inTauri || !edited}
          onClick={() =>
            setOverride(id, null).then(() => setDraft(null), fail(t("promptAi.saveFailed")))
          }
        >
          {t("promptAi.reset")}
        </Button>
      </div>
    </div>
  );
}
