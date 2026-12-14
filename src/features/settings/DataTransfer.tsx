/** Settings › Data: export everything as one `.ecru` file, import one on top of this library, backups. */
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { Download, FolderOpen, History, Trash2, Upload } from "lucide-react";
import { Badge, Button, Dialog, Section, Switch, toast } from "../../components";
import {
  dataBackupDelete,
  dataBackupRestore,
  dataBackupsList,
  dataExport,
  dataExportEstimate,
  dataExportReveal,
  dataImportAnalyze,
  dataImportApply,
  dataImportDiscard,
  dataImportUpload,
  dataTransferCancel,
  onDataProgress,
  type DataBackup,
  type DataEstimate,
  type DataExportOptions,
  type DataExportResult,
  type DataImportPlan,
  type DataImportSummary,
  type DataKindCount,
  type DataProgress,
  type DataRename,
  type DataWarning,
} from "../../core";
import { actions } from "../../data/store";
import { formatBytes } from "../../loras/loras";
import { isCancelled, isNewerFile, kindRows, share } from "./data-transfer";

const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** Shared by export and import: the core runs one at a time and reports on one event. */
function useProgress(): DataProgress | null {
  const [p, setP] = useState<DataProgress | null>(null);
  useEffect(() => {
    const off = onDataProgress(setP);
    return () => void off.then((f) => f());
  }, []);
  return p;
}

function revealKey(): "data.revealMac" | "data.revealWin" | "data.reveal" {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  return ua.includes("Mac")
    ? "data.revealMac"
    : ua.includes("Win")
      ? "data.revealWin"
      : "data.reveal";
}

function Bar({ value, label }: { value: number; label: string }) {
  const { t } = useTranslation();
  return (
    <div className="data-progress">
      <span
        className="data-bar"
        role="progressbar"
        aria-label={label}
        aria-valuenow={Math.round(value * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <span style={{ transform: `scaleX(${value})` }} />
      </span>
      <span className="t-meta fg-2 t-mono">
        {t("data.percent", { value: Math.round(value * 100) })}
      </span>
    </div>
  );
}

export function DataSection() {
  const { t } = useTranslation();
  const progress = useProgress();
  const [backupsKey, setBackupsKey] = useState(0);
  return (
    <>
      <p className="fg-2 data-hint">{t("data.hint")}</p>
      <ExportCard progress={progress?.phase === "export" ? progress : null} />
      <ImportCard
        progress={progress?.phase === "import" ? progress : null}
        onImported={() => setBackupsKey((k) => k + 1)}
      />
      <BackupsCard key={backupsKey} />
    </>
  );
}

function ExportCard({ progress }: { progress: DataProgress | null }) {
  const { t } = useTranslation();
  const [opts, setOpts] = useState<DataExportOptions>({ videos: true, loras: false, chats: true });
  const [estimate, setEstimate] = useState<DataEstimate | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DataExportResult | null>(null);

  useEffect(() => {
    dataExportEstimate().then(setEstimate, () => undefined);
  }, []);

  const total = estimate
    ? estimate.images.bytes +
      estimate.fonts.bytes +
      (opts.videos ? estimate.videos.bytes : 0) +
      (opts.loras ? estimate.loras.bytes : 0)
    : null;

  const run = () => {
    setBusy(true);
    setResult(null);
    dataExport(opts)
      .then(setResult, (e: unknown) => {
        if (isCancelled(e)) toast({ title: t("data.export.cancelled") });
        else toast({ tone: "err", title: t("data.export.failed"), description: String(e) });
      })
      .finally(() => setBusy(false));
  };
  const reveal = (path: string) =>
    dataExportReveal(path).catch((e: unknown) =>
      toast({ tone: "err", title: t("data.export.failed"), description: String(e) }),
    );

  const option = (key: keyof DataExportOptions, label: string, aux: string | null) => (
    <div className="settings-row">
      <div>
        <p className="t-strong">{label}</p>
        {aux && <p className="fg-2 t-meta">{aux}</p>}
      </div>
      <Switch
        checked={opts[key]}
        disabled={busy}
        onCheckedChange={(v) => setOpts((o) => ({ ...o, [key]: v }))}
        label={<span className="visually-hidden">{label}</span>}
      />
    </div>
  );

  return (
    <Section label={t("data.export.title")}>
      <div className="settings-row" data-setting-id="data.export">
        <div>
          <p className="t-strong">{t("data.export.what")}</p>
          <p className="fg-2">{t("data.export.body")}</p>
          <p className="fg-2 t-meta">{t("data.keysNote")}</p>
        </div>
      </div>
      {option(
        "videos",
        t("data.export.videos"),
        estimate
          ? t("data.export.countSize", {
              count: estimate.videos.count,
              size: formatBytes(estimate.videos.bytes),
            })
          : null,
      )}
      {option(
        "loras",
        t("data.export.loras"),
        estimate
          ? t("data.export.countSize", {
              count: estimate.loras.count,
              size: formatBytes(estimate.loras.bytes),
            })
          : null,
      )}
      {option(
        "chats",
        t("data.export.chats"),
        estimate ? t("data.export.chatCount", { count: estimate.chats }) : null,
      )}
      <div className="settings-row">
        <p className="fg-2">
          {total === null
            ? t("data.export.estimating")
            : t("data.export.estimate", { size: formatBytes(total) })}
        </p>
        {busy ? (
          <Button variant="ghost" onClick={() => void dataTransferCancel()}>
            {t("common.cancel")}
          </Button>
        ) : (
          <Button variant="primary" icon={<Download />} onClick={run}>
            {t("data.export.button")}
          </Button>
        )}
      </div>
      {busy && <Bar value={share(progress)} label={t("data.export.progress")} />}
      {result && (
        <div className="settings-row" role="status">
          <div>
            <p className="t-strong">{t("data.export.done", { size: formatBytes(result.bytes) })}</p>
            <p className="fg-2 t-mono t-meta data-path">{result.path}</p>
          </div>
          <Button icon={<FolderOpen />} onClick={() => void reveal(result.path)}>
            {t(revealKey())}
          </Button>
        </div>
      )}
    </Section>
  );
}

type ImportState =
  | { step: "idle" }
  | { step: "upload"; share: number }
  | { step: "analyze" }
  | { step: "preview"; token: string; plan: DataImportPlan }
  | { step: "apply"; token: string; plan: DataImportPlan }
  | { step: "done"; summary: DataImportSummary };

function ImportCard({
  progress,
  onImported,
}: {
  progress: DataProgress | null;
  onImported: () => void;
}) {
  const { t } = useTranslation();
  const [st, setSt] = useState<ImportState>({ step: "idle" });
  const [settings, setSettings] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const fail = (e: unknown) => {
    setSt({ step: "idle" });
    toast({
      tone: "err",
      title: t(isNewerFile(e) ? "data.import.newer" : "data.import.failed"),
      description: isNewerFile(e) ? undefined : String(e),
    });
  };

  const pick = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setSettings(false);
    setSt({ step: "upload", share: 0 });
    try {
      const token = await dataImportUpload(file, (s) => setSt({ step: "upload", share: s }));
      setSt({ step: "analyze" });
      const plan = await dataImportAnalyze(token).catch((err: unknown) => {
        void dataImportDiscard(token);
        throw err;
      });
      setSt({ step: "preview", token, plan });
    } catch (err) {
      fail(err);
    }
  };

  const discard = (token: string) => {
    void dataImportDiscard(token).catch(() => undefined);
    setSt({ step: "idle" });
  };

  const apply = (token: string, plan: DataImportPlan) => {
    setSt({ step: "apply", token, plan });
    dataImportApply(token, settings).then((summary) => {
      setSt({ step: "done", summary });
      onImported();
      actions.reload();
    }, fail);
  };

  return (
    <Section label={t("data.import.title")}>
      <div className="settings-row" data-setting-id="data.import">
        <div>
          <p className="t-strong">{t("data.import.what")}</p>
          <p className="fg-2">{t("data.import.body")}</p>
        </div>
        <Button
          icon={<Upload />}
          loading={st.step === "upload" || st.step === "analyze"}
          disabled={st.step === "apply" || st.step === "preview"}
          onClick={() => input.current?.click()}
        >
          {t("data.import.button")}
        </Button>
        <input
          ref={input}
          type="file"
          accept=".ecru"
          className="visually-hidden"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => void pick(e)}
        />
      </div>
      {st.step === "upload" && <Bar value={st.share} label={t("data.import.reading")} />}
      {st.step === "analyze" && <p className="fg-2 t-meta">{t("data.import.analyzing")}</p>}
      {(st.step === "preview" || st.step === "apply") && (
        <div className="data-plan">
          <p className="fg-2">
            {t("data.import.from", {
              device: st.plan.manifest.device || "?",
              date: date.format(new Date(st.plan.manifest.createdAt)),
              version: st.plan.manifest.appVersion,
            })}
          </p>
          <KindTable kinds={st.plan.kinds} settings={settings} />
          <Renames renames={st.plan.renames} />
          <Warnings warnings={st.plan.warnings} />
          {st.plan.hasSettings && (
            <div className="settings-row">
              <div>
                <p className="t-strong">{t("data.import.settings")}</p>
                <p className="fg-2 t-meta">{t("data.import.settingsBody")}</p>
              </div>
              <Switch
                checked={settings}
                disabled={st.step === "apply"}
                onCheckedChange={setSettings}
                label={<span className="visually-hidden">{t("data.import.settings")}</span>}
              />
            </div>
          )}
          <p className="fg-2 t-meta">
            {t("data.import.copy", { size: formatBytes(st.plan.bytes) })}
          </p>
          {st.step === "apply" ? (
            <>
              <Bar value={share(progress)} label={t("data.import.progress")} />
              <div className="settings-row">
                <p className="fg-2 t-meta">{t("data.import.cancelNote")}</p>
                <Button variant="ghost" onClick={() => void dataTransferCancel()}>
                  {t("common.cancel")}
                </Button>
              </div>
            </>
          ) : (
            <div className="data-actions">
              <Button variant="ghost" onClick={() => discard(st.token)}>
                {t("common.cancel")}
              </Button>
              <Button variant="primary" onClick={() => apply(st.token, st.plan)}>
                {t("data.import.apply")}
              </Button>
            </div>
          )}
        </div>
      )}
      {st.step === "done" && (
        <div className="data-plan" role="status">
          <p className="t-strong">
            {t(st.summary.cancelled ? "data.import.stopped" : "data.import.finished")}
          </p>
          <KindTable kinds={st.summary.kinds} settings={settings} />
          <Renames renames={st.summary.renames} />
          <Warnings warnings={st.summary.warnings} />
          {st.summary.backup && <p className="fg-2 t-meta">{t("data.import.backupNote")}</p>}
          <div className="data-actions">
            <Button onClick={() => setSt({ step: "idle" })}>{t("common.close")}</Button>
          </div>
        </div>
      )}
    </Section>
  );
}

function KindTable({
  kinds,
  settings,
}: {
  kinds: Record<string, DataKindCount>;
  settings: boolean;
}) {
  const { t } = useTranslation();
  const rows = kindRows(kinds, settings);
  if (!rows.length) return <p className="fg-2">{t("data.import.nothing")}</p>;
  const cell = (n: number) => <td className="t-mono">{n || "–"}</td>;
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th scope="col">{t("data.col.kind")}</th>
          <th scope="col">{t("data.col.new")}</th>
          <th scope="col">{t("data.col.present")}</th>
          <th scope="col">{t("data.col.updated")}</th>
          <th scope="col">{t("data.col.renamed")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.kind}>
            <th scope="row">{t(`data.kind.${r.kind}`)}</th>
            {cell(r.new)}
            {cell(r.present)}
            {cell(r.updated)}
            {cell(r.renamed)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Renames({ renames }: { renames: DataRename[] }) {
  const { t } = useTranslation();
  if (!renames.length) return null;
  return (
    <div>
      <p className="t-strong">{t("data.import.renamed")}</p>
      <ul className="data-list">
        {renames.map((r) => (
          <li key={`${r.kind}:${r.from}:${r.to}`}>
            {t(`data.renameKind.${r.kind}`, { from: r.from, to: r.to })}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Warnings({ warnings }: { warnings: DataWarning[] }) {
  const { t } = useTranslation();
  if (!warnings.length) return null;
  return (
    <ul className="data-list is-plain">
      {warnings.map((w) => (
        <li key={w.code}>
          <Badge tone="warn">{t(`data.warning.${w.code}`, { count: w.count })}</Badge>
        </li>
      ))}
    </ul>
  );
}

function BackupsCard() {
  const { t } = useTranslation();
  const [list, setList] = useState<DataBackup[]>([]);
  const [restore, setRestore] = useState<DataBackup | null>(null);
  const load = () => dataBackupsList().then(setList, () => undefined);
  useEffect(() => {
    void load();
  }, []);
  const fail = (e: unknown) =>
    toast({ tone: "err", title: t("data.backups.failed"), description: String(e) });
  const remove = (b: DataBackup) => dataBackupDelete(b.name).then(load, fail);

  return (
    <Section label={t("data.backups.title")}>
      <div className="settings-row" data-setting-id="data.backups">
        <div>
          <p className="t-strong">{t("data.backups.what")}</p>
          <p className="fg-2">{t("data.backups.body")}</p>
        </div>
      </div>
      {list.length === 0 ? (
        <p className="fg-3 t-meta">{t("data.backups.none")}</p>
      ) : (
        list.map((b) => (
          <div className="settings-row" key={b.name}>
            <div>
              <p>{t("data.backups.item", { date: date.format(new Date(b.createdAt)) })}</p>
              <p className="fg-3 t-meta">{formatBytes(b.bytes)}</p>
            </div>
            <div className="data-actions">
              <Button size="sm" icon={<History />} onClick={() => setRestore(b)}>
                {t("data.backups.restore")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<Trash2 />}
                aria-label={t("data.backups.delete")}
                onClick={() => void remove(b)}
              >
                {t("data.backups.delete")}
              </Button>
            </div>
          </div>
        ))
      )}
      {restore && (
        <Dialog
          open
          onOpenChange={(o) => !o && setRestore(null)}
          title={t("data.backups.confirmTitle")}
          description={t("data.backups.confirmBody", {
            date: date.format(new Date(restore.createdAt)),
          })}
          footer={
            <>
              <Button variant="ghost" data-autofocus onClick={() => setRestore(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="danger"
                onClick={() => void dataBackupRestore(restore.name).catch(fail)}
              >
                {t("data.backups.confirm")}
              </Button>
            </>
          }
        />
      )}
    </Section>
  );
}
