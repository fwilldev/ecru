import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Cpu, PlugZap, Save, Trash2, Upload } from "lucide-react";
import { Badge, Button, EmptyState, Field, Input, Section, toast } from "../../components";
import {
  keyDelete,
  keySet,
  localCheck,
  localList,
  localLoraFolders,
  localSet,
  localTest,
  localToolSet,
  localVramDetect,
  type LocalInfo,
  type LoraFolder,
  type LocalTest,
} from "../../core";
import { live } from "../../data/store";
import { loadAi, useAi } from "../../prompt-ai/state";
import { inTauri } from "../../shell/window-controls";
import { ProviderRow } from "./PromptAi";
import { ClaudeCodePath } from "./Subscriptions";
import { WorkflowImport } from "./WorkflowImport";
import { loraFolderAdvice } from "./lora-folders";

const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);
const fail = (title: string) => (e: unknown) =>
  toast({ tone: "err", title, description: String(e) });

/**
 * Settings › Local: ComfyUI servers (URL, optional token, LoRA folder, connection test) from the
 * packages that declare `local`, plus the local prompt AI servers of the existing text packages.
 */
export function LocalSection() {
  const { t } = useTranslation();
  const [rows, setRows] = useState<LocalInfo[] | null>(null);
  const llm = useAi((s) => s.providers).filter((p) => p.local);

  const reload = () =>
    localList().then(setRows, (e: unknown) =>
      toast({ tone: "err", title: t("local.loadFailed"), description: String(e) }),
    );
  useEffect(() => {
    if (!inTauri) return;
    void reload();
    void loadAi().catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Section label={t("settings.local")}>
      <p className="fg-2 settings-intro" data-setting-id="local.servers">
        {t("local.intro")}
      </p>
      {!inTauri || (rows && !rows.length) ? (
        <EmptyState
          compact
          icon={<Cpu />}
          title={t("local.noServersTitle")}
          body={t(inTauri ? "local.noServersBody" : "settings.desktopOnly")}
        />
      ) : (
        rows?.map((r) =>
          r.api === "command" ? (
            <ToolForm key={r.provider} row={r} onSaved={reload} />
          ) : (
            <ServerForm key={r.provider} row={r} onSaved={reload} />
          ),
        )
      )}
      {llm.length > 0 && (
        <>
          <div className="t-label ai-sub" data-setting-id="local.promptAi">
            {t("local.promptAi")}
          </div>
          <p className="fg-3 t-meta">{t("local.promptAiHint")}</p>
          <div className="ai-providers">
            {llm.map((p) => (
              <ProviderRow key={p.id} p={p} />
            ))}
          </div>
        </>
      )}
      <ClaudeCodePath />
    </Section>
  );
}

function ServerForm({ row, onSaved }: { row: LocalInfo; onSaved: () => Promise<void> }) {
  const { t } = useTranslation();
  const [url, setUrl] = useState(row.url);
  const [dir, setDir] = useState(row.lorasDir);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [result, setResult] = useState<LocalTest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [folders, setFolders] = useState<LoraFolder[]>([]);
  const dirty = url !== row.url || dir !== row.lorasDir || token !== "";
  const advice = loraFolderAdvice(dir, folders, row.dataDir);
  const own = advice?.kind === "own";

  const readFolders = (u = url) =>
    localLoraFolders(row.provider, u || undefined).then(setFolders, () => setFolders([]));
  useEffect(() => {
    if (inTauri && row.url) void readFolders(row.url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.url]);

  const test = (u = url) => {
    setBusy("test");
    return localTest(row.provider, u || undefined)
      .then(
        (r) => {
          setResult(r);
          setError(null);
          void readFolders(u);
        },
        (e: unknown) => {
          setResult(null);
          setError(String(e));
        },
      )
      .finally(() => setBusy(null));
  };

  const save = async (d = dir) => {
    setBusy("save");
    try {
      if (token && row.token) await keySet(row.token, token);
      const restarted = await localSet(row.provider, url, d);
      setToken("");
      await onSaved();
      toast({
        tone: "ok",
        title: t("local.saved"),
        description: restarted ? t("local.restarted") : undefined,
      });
      setBusy(null);
      if (url) await test(url);
      await live.loadCatalog(false);
    } catch (e) {
      toast({ tone: "err", title: t("local.saveFailed"), description: String(e) });
      setBusy(null);
    }
  };

  const status = !row.url ? (
    <Badge>{t("local.notSet")}</Badge>
  ) : error ? (
    <Badge tone="err">{t("local.unreachable")}</Badge>
  ) : result ? (
    <Badge tone="ok">{t("local.connected", { version: result.version ?? "?" })}</Badge>
  ) : (
    <Badge>{t("local.notTested")}</Badge>
  );
  const missing = Object.entries(result?.missing ?? {});

  return (
    <div className="local-server">
      <div className="settings-row">
        <div>
          <p className="t-strong">{row.name}</p>
          <p className="fg-3 t-meta">{t("local.templates", { count: row.templates })}</p>
        </div>
        {status}
      </div>
      <div className="local-fields">
        <Field label={t("local.url")} hint={t("local.urlHint")}>
          {(id) => (
            <Input
              id={id}
              mono
              value={url}
              placeholder={row.defaultUrl ?? ""}
              onChange={(e) => setUrl(e.target.value)}
            />
          )}
        </Field>
        {row.token && (
          <Field
            label={t("local.token")}
            aux={row.tokenSet ? t("local.tokenStored") : undefined}
            hint={t("local.tokenHint")}
          >
            {(id) => (
              <Input
                id={id}
                type="password"
                autoComplete="off"
                value={token}
                placeholder={row.tokenSet ? "••••••••" : t("local.tokenNone")}
                onChange={(e) => setToken(e.target.value)}
              />
            )}
          </Field>
        )}
        <Field
          label={t("local.lorasDir")}
          hint={t("local.lorasDirHint")}
          error={own ? t("local.lorasDirOwn") : undefined}
        >
          {(id) => (
            <Input
              id={id}
              mono
              value={dir}
              placeholder={t("local.lorasDirPlaceholder")}
              onChange={(e) => setDir(e.target.value)}
            />
          )}
        </Field>
      </div>
      {advice && (!own || advice.path) && (
        <div className="local-lora-hint">
          {!own && (
            <p className={`t-meta ${advice.kind === "unread" ? "warn-text" : "fg-3"}`}>
              {advice.kind === "unread"
                ? t("local.lorasDirUnread", { paths: advice.paths.join(", ") })
                : t("local.lorasDirFound", { path: advice.path })}
            </p>
          )}
          {advice.path && (
            <Button
              size="sm"
              disabled={!!busy}
              onClick={() => {
                setDir(advice.path ?? "");
                void save(advice.path ?? "");
              }}
            >
              {t("local.lorasDirUse", { path: advice.path })}
            </Button>
          )}
        </div>
      )}
      {error && <p className="t-meta err-text">{error}</p>}
      {result && (
        <dl className="local-result t-meta">
          <div>
            <dt className="fg-3">{t("local.gpu")}</dt>
            <dd>
              {result.devices.length
                ? result.devices
                    .map((d) =>
                      d.vramTotal
                        ? t("local.vram", {
                            name: d.name,
                            free: gb(d.vramFree),
                            total: gb(d.vramTotal),
                          })
                        : d.name,
                    )
                    .join(" · ")
                : t("local.noGpu")}
            </dd>
          </div>
          <div>
            <dt className="fg-3">{t("local.models")}</dt>
            <dd>{t("local.modelCounts", result.models)}</dd>
          </div>
          {missing.length > 0 && (
            <div>
              <dt className="fg-3">{t("local.missingNodes")}</dt>
              <dd>
                {missing
                  .map(([id, nodes]) => t("local.missingFor", { id, nodes: nodes.join(", ") }))
                  .join(" · ")}
              </dd>
            </div>
          )}
        </dl>
      )}
      {row.warnings.map((w) => (
        <p key={w} className="t-meta warn-text">
          {w}
        </p>
      ))}
      <div className="local-actions">
        <Button
          size="sm"
          icon={<PlugZap />}
          loading={busy === "test"}
          disabled={!url || !!busy}
          onClick={() => void test()}
        >
          {t("local.test")}
        </Button>
        <Button
          size="sm"
          variant="primary"
          icon={<Save />}
          loading={busy === "save"}
          disabled={!dirty || own || !!busy}
          onClick={() => void save()}
        >
          {t("local.save")}
        </Button>
        <Button size="sm" variant="ghost" icon={<Upload />} onClick={() => setImporting(true)}>
          {t("local.import")}
        </Button>
        {row.tokenSet && (
          <Button
            size="sm"
            variant="ghost"
            icon={<Trash2 />}
            onClick={() =>
              keyDelete(row.token ?? "")
                .then(onSaved)
                .catch((e: unknown) =>
                  toast({ tone: "err", title: t("local.saveFailed"), description: String(e) }),
                )
            }
          >
            {t("local.tokenRemove")}
          </Button>
        )}
      </div>
      {importing && (
        <WorkflowImport
          provider={row.provider}
          onClose={() => setImporting(false)}
          onSaved={() => {
            setImporting(false);
            void onSaved();
            void live.loadCatalog(false);
          }}
        />
      )}
    </div>
  );
}

/** A local trainer (ai-toolkit): its folder and the Python of its environment. */
function ToolForm({ row, onSaved }: { row: LocalInfo; onSaved: () => Promise<void> }) {
  const { t } = useTranslation();
  const [dir, setDir] = useState(row.dir);
  const [program, setProgram] = useState(row.program);
  const [vram, setVram] = useState(row.vramGb ? String(row.vramGb) : "");
  const [gpu, setGpu] = useState<string | null>(null);
  const [busy, setBusy] = useState<"check" | "save" | "detect" | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const vramGb = Number.parseInt(vram, 10) || null;
  const dirty = dir !== row.dir || program !== row.program || vramGb !== row.vramGb;
  const detect = () => {
    setBusy("detect");
    localVramDetect()
      .then(
        (g) => {
          if (g) setVram(String(g.vramGb));
          setGpu(g ? g.name : t("local.vramNoGpu"));
        },
        fail(t("local.vramNoGpu")),
      )
      .finally(() => setBusy(null));
  };

  const check = () => {
    setBusy("check");
    return localCheck(row.provider, dir, program)
      .then(
        (v) => {
          setVersion(v);
          setError(null);
        },
        (e: unknown) => {
          setVersion(null);
          setError(String(e));
        },
      )
      .finally(() => setBusy(null));
  };
  const save = () => {
    setBusy("save");
    localToolSet(row.provider, dir, program, vramGb)
      .then(onSaved)
      .then(
        () => toast({ tone: "ok", title: t("local.saved") }),
        (e: unknown) =>
          toast({ tone: "err", title: t("local.saveFailed"), description: String(e) }),
      )
      .finally(() => setBusy(null));
  };

  return (
    <div className="local-server">
      <div className="settings-row">
        <div>
          <p className="t-strong">{row.name}</p>
          <p className="fg-3 t-meta">{t("local.trainers", { count: row.trainers })}</p>
        </div>
        {error ? (
          <Badge tone="err">{t("local.toolBroken")}</Badge>
        ) : version ? (
          <Badge tone="ok">{version}</Badge>
        ) : (
          <Badge>{t(row.dir ? "local.notTested" : "local.notSet")}</Badge>
        )}
      </div>
      <p className="fg-3 t-meta">{t("local.toolHint")}</p>
      <div className="local-fields">
        <Field label={t("local.toolDir")} hint={t("local.toolDirHint")}>
          {(id) => (
            <Input
              id={id}
              mono
              value={dir}
              placeholder={t("local.toolDirPlaceholder")}
              onChange={(e) => setDir(e.target.value)}
            />
          )}
        </Field>
        <Field label={t("local.program")} hint={t("local.programHint")}>
          {(id) => (
            <Input
              id={id}
              mono
              value={program}
              placeholder={row.defaultProgram ?? "python"}
              onChange={(e) => setProgram(e.target.value)}
            />
          )}
        </Field>
        <Field label={t("local.vram")} hint={gpu ?? t("local.vramHint")}>
          {(id) => (
            <div className="local-vram">
              <Input
                id={id}
                mono
                type="number"
                min={1}
                value={vram}
                placeholder={t("local.vramPlaceholder")}
                onChange={(e) => setVram(e.target.value)}
              />
              <Button
                size="sm"
                icon={<Cpu />}
                loading={busy === "detect"}
                disabled={!!busy}
                onClick={detect}
              >
                {t("local.vramDetect")}
              </Button>
            </div>
          )}
        </Field>
      </div>
      {error && <p className="t-meta err-text">{error}</p>}
      <div className="local-actions">
        <Button
          size="sm"
          icon={<PlugZap />}
          loading={busy === "check"}
          disabled={!dir || !!busy}
          onClick={() => void check()}
        >
          {t("local.check")}
        </Button>
        <Button
          size="sm"
          variant="primary"
          icon={<Save />}
          loading={busy === "save"}
          disabled={!dirty || !!busy}
          onClick={save}
        >
          {t("local.save")}
        </Button>
      </div>
    </div>
  );
}
