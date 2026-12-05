import { useState, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { FileJson, Save } from "lucide-react";
import { Button, Dialog, Field, Input, Segmented, Select, toast } from "../../components";
import { workflowSave } from "../../core";
import {
  ROLES,
  candidates,
  manifestOf,
  suggest,
  type Role,
  type Suggestion,
} from "../../catalog/workflow-import";
import { workflowFormat, type Graph } from "../../catalog/workflow";

const NONE = "none";

/** Import a ComfyUI workflow (API format), map its inputs, save it as a template. */
export function WorkflowImport({
  provider,
  onClose,
  onSaved,
}: {
  provider: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [graph, setGraph] = useState<Graph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [family, setFamily] = useState("");
  const [modality, setModality] = useState<"image" | "video">("image");
  const [mapping, setMapping] = useState<Suggestion["mapping"]>({});
  const [lora, setLora] = useState<Suggestion["lora"]>(null);
  const [busy, setBusy] = useState(false);

  const pick = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    void file.text().then((text) => {
      let v: unknown;
      try {
        v = JSON.parse(text);
      } catch {
        setError(t("import.notJson"));
        return;
      }
      const format = workflowFormat(v);
      if (format !== "api") {
        setGraph(null);
        setError(t(format === "ui" ? "import.uiFormat" : "import.invalid"));
        return;
      }
      const g = v as Graph;
      const s = suggest(g);
      setGraph(g);
      setError(s.hasOutput ? null : t("import.noOutput"));
      setName(file.name.replace(/\.json$/i, ""));
      setModality(s.modality);
      setMapping(s.mapping);
      setLora(s.lora);
    });
  };

  const options = graph
    ? [
        { value: NONE, label: t("import.unused") },
        ...candidates(graph).map((c) => ({
          value: c.target,
          label: t("import.candidate", {
            node: c.node,
            cls: c.classType,
            input: c.input,
            value: String(c.value).slice(0, 32),
          }),
        })),
      ]
    : [];
  const loaders = graph
    ? Object.entries(graph).filter(([, n]) => /^(CheckpointLoader|UNETLoader$)/.test(n.class_type))
    : [];
  const loraValue = lora ? lora.model[0] : NONE;

  const save = () => {
    if (!graph) return;
    setBusy(true);
    workflowSave(provider, manifestOf({ name, family, modality, mapping, lora }), graph)
      .then(
        (id) => {
          toast({ tone: "ok", title: t("import.saved"), description: id });
          onSaved();
        },
        (e: unknown) => setError(String(e)),
      )
      .finally(() => setBusy(false));
  };

  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title={t("import.title")}
      description={t("import.body")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            icon={<Save />}
            loading={busy}
            disabled={!graph || !name.trim() || !mapping.prompt}
            onClick={save}
          >
            {t("import.save")}
          </Button>
        </>
      }
    >
      <div className="import-form">
        <label className="import-file">
          <FileJson aria-hidden />
          <span>{t("import.pick")}</span>
          <input type="file" accept=".json,application/json" onChange={pick} />
        </label>
        {error && <p className="t-meta err-text">{error}</p>}
        {graph && (
          <>
            <div className="import-grid">
              <Field label={t("import.name")}>
                {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} />}
              </Field>
              <Field label={t("import.family")} hint={t("import.familyHint")}>
                {(id) => (
                  <Input
                    id={id}
                    mono
                    value={family}
                    placeholder="sdxl"
                    onChange={(e) => setFamily(e.target.value)}
                  />
                )}
              </Field>
            </div>
            <Segmented
              value={modality}
              onValueChange={(v) => setModality(v as "image" | "video")}
              options={[
                { value: "image", label: t("import.image") },
                { value: "video", label: t("import.video") },
              ]}
            />
            <div className="import-map">
              {ROLES.map((role: Role) => (
                <Field key={role} label={t(`import.role.${role}`)}>
                  {(id) => (
                    <Select
                      id={id}
                      compact
                      value={mapping[role] ?? NONE}
                      options={options}
                      onValueChange={(v) =>
                        setMapping((m) =>
                          Object.fromEntries(
                            Object.entries({ ...m, [role]: v }).filter(([, x]) => x !== NONE),
                          ),
                        )
                      }
                    />
                  )}
                </Field>
              ))}
              <Field label={t("import.lora")} hint={t("import.loraHint")}>
                {(id) => (
                  <Select
                    id={id}
                    compact
                    value={loraValue}
                    options={[
                      { value: NONE, label: t("import.noLora") },
                      ...loaders.map(([nid, n]) => ({
                        value: nid,
                        label: t("import.loader", { node: nid, cls: n.class_type }),
                      })),
                    ]}
                    onValueChange={(v) => {
                      const n = graph[v];
                      if (!n) return setLora(null);
                      setLora(
                        n.class_type.startsWith("CheckpointLoader")
                          ? { model: [v, 0], clip: [v, 1] }
                          : { model: [v, 0] },
                      );
                    }}
                  />
                )}
              </Field>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
