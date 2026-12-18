/**
 * Download controls for local models: the inline button the editor shows where a missing model would
 * run, and Settings › Local › Editor models (sizes, licences, storage folder, delete).
 */
import { useTranslation } from "react-i18next";
import { Download, Trash2, X } from "lucide-react";
import { Badge, Button, IconButton, Section, toast } from "../../../components";
import { formatBytes } from "../../../loras/loras";
import { Fraction } from "../../activity/common";
import {
  cancelDownload,
  deleteModel,
  downloadModel,
  modelsState,
  useLocalModels,
  type LocalModel,
} from "./models";

/** Download with progress and cancel; renders nothing once installed. */
export function DownloadButton({ id, onDone }: { id: string; onDone?: () => void }) {
  const { t } = useTranslation();
  const m = useLocalModels((s) => s.list.find((x) => x.id === id));
  const done = useLocalModels((s) => s.progress[id]);
  const error = useLocalModels((s) => s.errors[id]);
  if (!m || m.installed) return null;
  if (done !== undefined)
    return (
      <span className="edp-dl" role="status">
        <span className="t-mono fg-2">
          {t("editorLocal.downloading", { pct: Math.floor((done / m.bytes) * 100) })}
        </span>
        <Fraction value={done / m.bytes} />
        <IconButton
          label={t("common.cancel")}
          icon={<X />}
          onClick={() => void cancelDownload(id)}
        />
      </span>
    );
  return (
    <span className="edp-dl">
      {error && <span className="t-meta edp-warn">{t("editorLocal.downloadFailed")}</span>}
      <Button
        size="sm"
        variant="primary"
        icon={<Download />}
        title={t("editorLocal.downloadHint", { licence: m.licence })}
        onClick={() =>
          void downloadModel(id).then((ok) => {
            const err = modelsState().errors[id];
            if (ok) onDone?.();
            else if (err)
              toast({ tone: "err", title: t("editorLocal.downloadFailed"), description: err });
          })
        }
      >
        {t("editorLocal.download", { name: m.name, size: formatBytes(m.bytes) })}
      </Button>
    </span>
  );
}

function ModelRow({ m }: { m: LocalModel }) {
  const { t } = useTranslation();
  return (
    <div className="settings-row edp-model-row">
      <div>
        <p className="t-strong">
          {m.name} <span className="t-meta fg-3">{t(`editorLocal.purpose.${m.purpose}`)}</span>
          {m.default && (
            <>
              {" "}
              <Badge>{t("editorLocal.default")}</Badge>
            </>
          )}
        </p>
        <p className="t-meta fg-2">
          {t("editorLocal.meta", { size: formatBytes(m.bytes), licence: m.licence })}
        </p>
        <p className="t-meta fg-3">{m.notice}</p>
      </div>
      {m.installed ? (
        <Button
          size="sm"
          variant="ghost"
          icon={<Trash2 />}
          onClick={() =>
            void deleteModel(m.id).catch((e: unknown) =>
              toast({ tone: "err", title: t("editorLocal.deleteFailed"), description: String(e) }),
            )
          }
        >
          {t("editorLocal.delete")}
        </Button>
      ) : (
        <DownloadButton id={m.id} />
      )}
    </div>
  );
}

/** Settings › Local: the editor's downloadable models. */
export function LocalModelsSection() {
  const { t } = useTranslation();
  const list = useLocalModels((s) => s.list);
  const dir = useLocalModels((s) => s.dir);
  const used = list.filter((m) => m.installed).reduce((n, m) => n + m.bytes, 0);
  return (
    <Section label={t("editorLocal.settingsTitle")}>
      <p className="fg-2 settings-intro" data-setting-id="local.editorModels">
        {t("editorLocal.settingsIntro")}
      </p>
      <p className="t-meta fg-3">
        {dir
          ? t("editorLocal.storage", { dir, size: formatBytes(used) })
          : t("editorLocal.storageUsed", { size: formatBytes(used) })}
      </p>
      {list.map((m) => (
        <ModelRow key={m.id} m={m} />
      ))}
    </Section>
  );
}
