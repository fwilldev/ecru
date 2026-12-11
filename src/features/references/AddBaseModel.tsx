import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScanSearch } from "lucide-react";
import { Button, Dialog, Field, Input, Select } from "../../components";
import {
  baseModelDetect,
  baseModelSave,
  enginesList,
  type BaseModel,
  type DetectedBase,
} from "../../core";
import { formatBytes } from "../../loras/loras";

/**
 * Adds a trainable base model: a Civitai checkpoint (page link, AIR URN or version id), a Hugging Face
 * repo or file, a download URL or a local file. Ecru reads the Civitai version record (its base model
 * maps to an architecture) or the Hub record and one safetensors header (never the weights), proposes
 * the architecture, and the user confirms or picks another one.
 */
export function AddBaseModel({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (m: BaseModel) => void;
}) {
  const { t } = useTranslation();
  const [source, setSource] = useState("");
  const [found, setFound] = useState<DetectedBase | null>(null);
  const [arch, setArch] = useState("");
  const [name, setName] = useState("");
  const [file, setFile] = useState("");
  const [busy, setBusy] = useState<"detect" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [archs, setArchs] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    enginesList().then(
      (e) => setArchs(e.architectures),
      () => undefined,
    );
  }, []);

  const detect = () => {
    setBusy("detect");
    setError(null);
    baseModelDetect(source)
      .then(
        (d) => {
          setFound(d);
          setName(d.name);
          setArch(d.candidates[0]?.arch ?? "");
          setFile(d.files[0]?.name ?? "");
        },
        (e: unknown) => {
          setFound(null);
          setError(String(e));
        },
      )
      .finally(() => setBusy(null));
  };
  const picked = found?.files.find((f) => f.name === file);
  const chosen =
    found && picked && found.source.kind === "civitai"
      ? { ...found.source, file: picked.name, url: picked.url }
      : found?.source;
  const save = () => {
    if (!found || !arch || !chosen) return;
    setBusy("save");
    baseModelSave({
      id: "",
      name,
      source: chosen,
      civitaiBase: found.civitaiBase,
      arch,
      variant: found.candidates.find((c) => c.arch === arch)?.variant ?? null,
      baseFamily: "",
      gated: found.gated,
      license: found.license,
      bytes: picked?.bytes ?? found.bytes,
      suggested: false,
    })
      .then(onSaved, (e: unknown) => setError(String(e)))
      .finally(() => setBusy(null));
  };
  const top = found?.candidates[0];

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("baseModels.addTitle")}
      description={t("baseModels.addBody")}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button
            variant="primary"
            loading={busy === "save"}
            disabled={!found || !arch || !name.trim() || !!busy}
            onClick={save}
          >
            {t("baseModels.save")}
          </Button>
        </>
      }
    >
      <div className="local-fields">
        <Field label={t("baseModels.source")} hint={t("baseModels.sourceHint")}>
          {(id) => (
            <div className="wizard-base">
              <Input
                id={id}
                mono
                value={source}
                placeholder="https://civitai.com/models/…"
                onChange={(e) => setSource(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && source.trim() && detect()}
              />
              <Button
                size="sm"
                icon={<ScanSearch />}
                loading={busy === "detect"}
                disabled={!source.trim() || !!busy}
                onClick={detect}
              >
                {t("baseModels.detect")}
              </Button>
            </div>
          )}
        </Field>
        {error && <p className="t-meta err-text">{error}</p>}
        {found && (
          <>
            <p className="t-meta fg-2">
              {top
                ? t("baseModels.detected", { arch: top.name, why: top.reasons.join(", ") })
                : t("baseModels.undetected")}
            </p>
            <Field label={t("baseModels.arch")}>
              {(id) => (
                <Select
                  id={id}
                  value={arch}
                  placeholder={t("baseModels.pickArch")}
                  onValueChange={setArch}
                  options={[
                    ...found.candidates.map((c) => ({ value: c.arch, label: c.name })),
                    ...archs
                      .filter((a) => !found.candidates.some((c) => c.arch === a.id))
                      .map((a) => ({ value: a.id, label: a.name })),
                  ]}
                />
              )}
            </Field>
            {found.files.length > 1 && (
              <Field label={t("baseModels.file")}>
                {(id) => (
                  <Select
                    id={id}
                    value={file}
                    onValueChange={setFile}
                    options={found.files.map((f) => ({
                      value: f.name,
                      label: t("baseModels.fileOption", {
                        name: f.name,
                        size: f.bytes ? formatBytes(f.bytes) : "—",
                        label: f.label || (f.primary ? t("baseModels.primary") : ""),
                      }),
                    }))}
                  />
                )}
              </Field>
            )}
            <Field label={t("baseModels.name")}>
              {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} />}
            </Field>
            <p className="t-mono t-meta fg-3">
              {[
                found.gated ? t("baseModels.isGated") : t("baseModels.notGated"),
                found.license ? t("baseModels.license", { license: found.license }) : null,
                found.civitaiBase ? t("baseModels.civitaiBase", { base: found.civitaiBase }) : null,
                (picked?.bytes ?? found.bytes)
                  ? formatBytes(picked?.bytes ?? found.bytes ?? 0)
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {found.notes.map((n) => (
              <p key={n} className="t-meta fg-3">
                {n}
              </p>
            ))}
          </>
        )}
      </div>
    </Dialog>
  );
}
