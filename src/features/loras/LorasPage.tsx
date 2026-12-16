import { useEffect, useRef, useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { FolderOpen, GraduationCap, Layers, Link2, Plus, Upload, Wand2 } from "lucide-react";
import {
  Badge,
  Button,
  Checkbox,
  Combobox,
  Dialog,
  EmptyState,
  Field,
  Input,
  PanelHeader,
  ScrollArea,
  Select,
  Slider,
  Tabs,
  Textarea,
  cx,
  toast,
} from "../../components";
import {
  enginesList,
  loraAddPrivate,
  loraAddRef,
  loraAddUrl,
  loraDelete,
  loraImport,
  loraReveal,
  loraUpdate,
  type Lora,
  type LoraEdit,
  type NewLora,
} from "../../core";
import { actions, catalogOf, live, loraImporters, lorasOf, useStudio } from "../../data/store";
import { PROVIDERS } from "../../data/catalog";
import { formatBytes, knownFamilies } from "../../loras/loras";
import { inTauri } from "../../shell/window-controls";
import { DeleteButton } from "../references/ReferencesPage";
import { AssetPicker, Thumb } from "../references/common";
import { LoraThumb } from "../composer/LoraSection";
import { LoraDrafts } from "./LoraDrafts";
import { PodLeftovers, TrainingList } from "./TrainingList";
import { openLoraWizard } from "../references/tab";

const fail = (title: string) => (err: unknown) =>
  toast({ tone: "err", title, description: String(err instanceof Error ? err.message : err) });

const words = (s: string) =>
  s
    .split(",")
    .map((w) => w.trim())
    .filter(Boolean);

/** A dragged file from Finder/Explorer that looks like LoRA weights. */
const isWeights = (f: File) => f.name.toLowerCase().endsWith(".safetensors");

export function LorasPage() {
  const { t } = useTranslation();
  const loras = useStudio(lorasOf);
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState<"url" | "file" | "provider" | null>(null);
  const [training, setTraining] = useState(false);
  const [over, setOver] = useState(false);
  const [importing, setImporting] = useState<{ name: string; share: number } | null>(null);
  const current = loras.find((l) => l.id === selected) ?? loras[0];

  useEffect(() => {
    void live.loadLoras();
    void live.loadTrainings();
    // Browser preview: a sample character, trainers and runs (src/loras/mock.ts).
    if (!inTauri) void import("../../loras/mock").then((m) => m.installPreview());
  }, []);

  /** Drop or pick: imports right away with the file name; family and trigger words are edited after. */
  const importFile = (f: File, meta?: NewLora) => {
    if (!inTauri) {
      toast({ tone: "info", title: t("references.desktopOnly") });
      return Promise.resolve();
    }
    if (!isWeights(f)) {
      toast({ tone: "warn", title: t("loras.notWeights") });
      return Promise.resolve();
    }
    setImporting({ name: f.name, share: 0 });
    return loraImport(f, meta ?? { baseFamily: "", triggerWords: [], defaultScale: 1 }, (share) =>
      setImporting({ name: f.name, share }),
    )
      .then(
        (l) => {
          setSelected(l.id);
          toast({ tone: "ok", title: t("loras.added"), description: l.name });
          return live.loadLoras();
        },
        fail(t("loras.addFailed")),
      )
      .finally(() => setImporting(null));
  };

  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const f = Array.from(e.dataTransfer.files).find(isWeights) ?? e.dataTransfer.files[0];
    if (f) void importFile(f);
  };

  return (
    <div
      className={cx("page loras-page", over && "is-over")}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setOver(false);
      }}
      onDrop={drop}
    >
      <PanelHeader
        title={t("nav.loras")}
        actions={
          <>
            <Button size="sm" icon={<GraduationCap />} onClick={() => setTraining(true)}>
              {t("loras.train")}
            </Button>
            <Button size="sm" icon={<Upload />} onClick={() => setAdding("file")}>
              {t("loras.addFile")}
            </Button>
            <Button size="sm" variant="primary" icon={<Plus />} onClick={() => setAdding("url")}>
              {t("loras.add")}
            </Button>
          </>
        }
      />
      {importing && (
        <div className="lora-progress t-mono t-meta" role="status">
          {t("loras.importing", { name: importing.name, pct: Math.round(importing.share * 100) })}
          <span style={{ transform: `scaleX(${importing.share})` }} />
        </div>
      )}
      {loras.length === 0 ? (
        <div className="page-body">
          <EmptyState
            icon={<Layers />}
            title={t("loras.emptyTitle")}
            body={t("loras.emptyBody")}
            actions={
              <>
                <Button variant="primary" icon={<Link2 />} onClick={() => setAdding("url")}>
                  {t("loras.addUrl")}
                </Button>
                <Button icon={<Upload />} onClick={() => setAdding("file")}>
                  {t("loras.addFile")}
                </Button>
              </>
            }
          />
          <PodLeftovers />
          <LoraDrafts />
          <TrainingList compact />
        </div>
      ) : (
        <div className="loras-split">
          <ScrollArea className="loras-list">
            <PodLeftovers />
            <LoraDrafts />
            <TrainingList compact />
            <div className="trainings lora-library">
              <p className="t-label">{t("loras.library")}</p>
              <ul className="ref-list" aria-label={t("nav.loras")}>
                {loras.map((l) => (
                  <li key={l.id}>
                    <button
                      type="button"
                      className={cx("lora-row", current?.id === l.id && "is-active")}
                      aria-current={current?.id === l.id}
                      onClick={() => setSelected(l.id)}
                    >
                      <LoraThumb lora={l} size={40} />
                      <span className="lora-row-text">
                        <span className="t-strong">{l.name}</span>
                        <span className="t-mono t-meta fg-3">
                          {t(l.triggerWords.length ? "loras.rowMetaWords" : "loras.rowMeta", {
                            family: l.baseFamily || t("composer.noFamily"),
                            source: t(`loras.source.${l.sourceKind}`),
                            words: l.triggerWords.join(", "),
                          })}
                        </span>
                      </span>
                      {l.characterId && <Badge>{t("loras.character")}</Badge>}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
            <p className="t-meta fg-3 loras-drop-hint">{t("loras.dropHint")}</p>
          </ScrollArea>
          {current && <LoraDetail key={current.id} lora={current} />}
        </div>
      )}
      {adding && (
        <AddLoraDialog
          initial={adding}
          onClose={() => setAdding(null)}
          onFile={(f, meta) => {
            setAdding(null);
            void importFile(f, meta);
          }}
          onAdded={(l) => {
            setAdding(null);
            setSelected(l.id);
          }}
        />
      )}
      {training && <NewLoraDialog onClose={() => setTraining(false)} />}
    </div>
  );
}

/** "New LoRA": a character LoRA starts from a character, so the dialog asks which one first. */
function NewLoraDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const characters = useStudio((s) => s.characters);
  const [id, setId] = useState(characters[0]?.id ?? "");
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("loras.trainTitle")}
      description={t("loras.trainBody")}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button
            variant="primary"
            icon={<GraduationCap />}
            disabled={!id}
            onClick={() => {
              onClose();
              openLoraWizard(id);
            }}
          >
            {t("loras.trainStart")}
          </Button>
        </>
      }
    >
      {characters.length === 0 ? (
        <p className="t-meta fg-2">{t("loras.trainNoCharacter")}</p>
      ) : (
        <Field label={t("composer.character")}>
          {(fid) => (
            <Select
              id={fid}
              value={id}
              onValueChange={setId}
              options={characters.map((c) => ({ value: c.id, label: c.name }))}
            />
          )}
        </Field>
      )}
    </Dialog>
  );
}

/** Base families from every loaded source: catalogs, trainers, engine architectures, the library. */
function useFamilies() {
  const catalog = useStudio(catalogOf);
  const trainers = useStudio((s) => s.trainers);
  const loras = useStudio(lorasOf);
  const [archs, setArchs] = useState<string[]>([]);
  useEffect(() => {
    if (!inTauri) return;
    enginesList().then(
      (e) => setArchs(e.architectures.map((a) => a.baseFamily)),
      () => undefined,
    );
  }, []);
  return knownFamilies(catalog, [
    ...trainers.map((x) => x.spec.base_family),
    ...archs,
    ...loras.map((l) => l.baseFamily),
  ]);
}

function MetaFields({
  meta,
  onChange,
}: {
  meta: { name: string; family: string; triggers: string; scale: number };
  onChange: (m: Partial<{ name: string; family: string; triggers: string; scale: number }>) => void;
}) {
  const { t } = useTranslation();
  const families = useFamilies();
  return (
    <>
      <Field label={t("loras.name")}>
        {(id) => (
          <Input
            id={id}
            value={meta.name}
            placeholder={t("loras.namePlaceholder")}
            onChange={(e) => onChange({ name: e.target.value })}
          />
        )}
      </Field>
      <Field label={t("loras.baseFamily")} hint={t("loras.baseFamilyHint")}>
        {(id) => (
          <Combobox
            id={id}
            mono
            value={meta.family}
            placeholder="flux.1"
            options={families}
            onValueChange={(family) => onChange({ family })}
          />
        )}
      </Field>
      <Field label={t("loras.triggerWords")} hint={t("loras.triggerHint")}>
        {(id) => (
          <Input
            id={id}
            value={meta.triggers}
            placeholder={t("loras.triggerPlaceholder")}
            onChange={(e) => onChange({ triggers: e.target.value })}
          />
        )}
      </Field>
      <Field label={t("loras.defaultScale")}>
        {(id) => (
          <Slider
            id={id}
            aria-label={t("loras.defaultScale")}
            value={meta.scale}
            min={0}
            max={2}
            step={0.05}
            format={(v) => v.toFixed(2)}
            onValueChange={(scale) => onChange({ scale })}
          />
        )}
      </Field>
    </>
  );
}

function AddLoraDialog({
  initial,
  onClose,
  onFile,
  onAdded,
}: {
  initial: "url" | "file" | "provider";
  onClose: () => void;
  onFile: (f: File, meta: NewLora) => void;
  onAdded: (l: Lora) => void;
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState(initial);
  const [url, setUrl] = useState("");
  const [gated, setGated] = useState(false);
  const [token, setToken] = useState("");
  const [via, setVia] = useState("local");
  const [file, setFile] = useState<File | null>(null);
  const [provider, setProvider] = useState("spicyapi");
  const [ref, setRef] = useState("");
  const [meta, setMeta] = useState({ name: "", family: "", triggers: "", scale: 1 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const providers = [...new Set(useStudio(catalogOf).map((m) => m.provider))];
  const newMeta = (): NewLora => ({
    name: meta.name.trim() || undefined,
    baseFamily: meta.family.trim(),
    triggerWords: words(meta.triggers),
    defaultScale: meta.scale,
  });

  const submit = () => {
    setError(null);
    if (tab === "file") {
      if (file) onFile(file, newMeta());
      return;
    }
    if (!inTauri) {
      toast({ tone: "info", title: t("references.desktopOnly") });
      return;
    }
    setBusy(true);
    const p =
      tab === "url"
        ? gated
          ? loraAddPrivate(url, token, via === "local" ? null : via, newMeta())
          : loraAddUrl(url, newMeta())
        : loraAddRef(provider, ref, newMeta());
    p.then(async (l) => {
      await live.loadLoras();
      toast({ tone: "ok", title: t("loras.added"), description: l.name });
      onAdded(l);
    })
      .catch((e: unknown) => setError(String(e instanceof Error ? e.message : e)))
      .finally(() => {
        setBusy(false);
        // The token is for this one request only.
        setToken("");
      });
  };

  const ready =
    tab === "url"
      ? !!url.trim() && (!gated || !!token.trim() || /[?&]token=/.test(url))
      : tab === "file"
        ? !!file
        : !!ref.trim();
  const importers = loraImporters();
  const fields = <MetaFields meta={meta} onChange={(m) => setMeta({ ...meta, ...m })} />;

  return (
    <Dialog
      wide
      open
      onOpenChange={(v) => !v && onClose()}
      title={t("loras.addTitle")}
      description={t("loras.addBody")}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="primary" loading={busy} disabled={!ready || busy} onClick={submit}>
            {t("loras.addAction")}
          </Button>
        </>
      }
    >
      <Tabs
        value={tab}
        onValueChange={(v) => setTab(v as typeof tab)}
        tabs={[
          {
            value: "url",
            label: t("loras.tabUrl"),
            content: (
              <div className="lora-form">
                <Field label={t("loras.url")} hint={t("loras.urlHint")} error={error ?? undefined}>
                  {(id) => (
                    <Input
                      id={id}
                      mono
                      value={url}
                      invalid={!!error}
                      placeholder="https://huggingface.co/…/resolve/main/…safetensors"
                      onChange={(e) => setUrl(e.target.value)}
                    />
                  )}
                </Field>
                <Checkbox checked={gated} onCheckedChange={setGated} label={t("loras.private")} />
                {gated && (
                  <>
                    <Field label={t("loras.token")} hint={t("loras.tokenHint")}>
                      {(id) => (
                        <Input
                          id={id}
                          mono
                          type="password"
                          autoComplete="off"
                          spellCheck={false}
                          value={token}
                          onChange={(e) => setToken(e.target.value)}
                        />
                      )}
                    </Field>
                    <Field
                      label={t("loras.via")}
                      hint={t(via === "local" ? "loras.viaLocalHint" : "loras.viaProviderHint")}
                    >
                      {() => (
                        <Select
                          aria-label={t("loras.via")}
                          value={via}
                          onValueChange={setVia}
                          options={[
                            { value: "local", label: t("loras.viaLocal") },
                            ...importers.map((p) => ({
                              value: p.id,
                              label: t("loras.viaProvider", { name: p.name }),
                            })),
                          ]}
                        />
                      )}
                    </Field>
                  </>
                )}
                {fields}
              </div>
            ),
          },
          {
            value: "file",
            label: t("loras.tabFile"),
            content: (
              <div className="lora-form">
                <div
                  className="ref-drop"
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes("Files")) e.preventDefault();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const f = e.dataTransfer.files[0];
                    if (f) setFile(f);
                  }}
                >
                  <Upload aria-hidden />
                  <span className="t-meta fg-2">
                    {file
                      ? t("loras.fileChosen", { name: file.name, size: formatBytes(file.size) })
                      : t("loras.fileHint")}
                  </span>
                  <Button size="sm" icon={<Upload />} onClick={() => picker.current?.click()}>
                    {t("loras.pickFile")}
                  </Button>
                  <input
                    ref={picker}
                    type="file"
                    hidden
                    accept=".safetensors"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) setFile(f);
                      e.target.value = "";
                    }}
                  />
                </div>
                {file && !isWeights(file) && (
                  <p className="err-text t-meta">{t("loras.notWeights")}</p>
                )}
                <p className="t-meta fg-3">{t("loras.fileStorage")}</p>
                {fields}
              </div>
            ),
          },
          {
            value: "provider",
            label: t("loras.tabProvider"),
            content: (
              <div className="lora-form">
                <Field label={t("loras.provider")}>
                  {() => (
                    <Select
                      aria-label={t("loras.provider")}
                      value={provider}
                      onValueChange={setProvider}
                      options={providers.map((p) => ({ value: p, label: PROVIDERS[p] ?? p }))}
                    />
                  )}
                </Field>
                <Field
                  label={t("loras.providerRef")}
                  hint={t("loras.providerRefHint")}
                  error={error ?? undefined}
                >
                  {(id) => (
                    <Input
                      id={id}
                      mono
                      value={ref}
                      onChange={(e) => setRef(e.target.value)}
                      placeholder="spicy://f/fil_…"
                    />
                  )}
                </Field>
                {fields}
              </div>
            ),
          },
        ]}
      />
    </Dialog>
  );
}

function LoraDetail({ lora }: { lora: Lora }) {
  const { t } = useTranslation();
  const characters = useStudio((s) => s.characters);
  const usage = useStudio((s) => s.loraUsage)[lora.id] ?? [];
  const assets = useStudio((s) => s.assets);
  const made = assets.filter((a) => a.loras.some((l) => l.id === lora.id)).slice(-12);
  const [edit, setEdit] = useState({
    name: lora.name,
    family: lora.baseFamily,
    triggers: lora.triggerWords.join(", "),
    scale: lora.defaultScale,
    notes: lora.notes,
    preview: lora.previewAssetId,
    character: lora.characterId,
  });
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const live_ = useStudio((s) => s.scenario === "live");
  const dirty =
    edit.name !== lora.name ||
    edit.family !== lora.baseFamily ||
    edit.triggers !== lora.triggerWords.join(", ") ||
    edit.scale !== lora.defaultScale ||
    edit.notes !== lora.notes ||
    edit.preview !== lora.previewAssetId ||
    edit.character !== lora.characterId;

  const save = () => {
    const body: LoraEdit = {
      name: edit.name,
      baseFamily: edit.family,
      triggerWords: words(edit.triggers),
      defaultScale: edit.scale,
      previewAssetId: edit.preview,
      notes: edit.notes,
      characterId: edit.character,
    };
    setSaving(true);
    loraUpdate(lora.id, body)
      .then(() => live.loadLoras(), fail(t("loras.saveFailed")))
      .finally(() => setSaving(false));
  };

  return (
    <ScrollArea className="lora-detail">
      <div className="lora-detail-body">
        <div className="lora-detail-head">
          <button
            type="button"
            className="lora-preview"
            aria-label={t("loras.pickPreview")}
            onClick={() => setPicking(true)}
          >
            {edit.preview ? <Thumb id={edit.preview} /> : <LoraThumb lora={undefined} size={96} />}
          </button>
          <div>
            <p className="t-panel">{lora.name}</p>
            <p className="t-mono t-meta fg-3 lora-source">
              {lora.sourceKind === "localFile"
                ? t("loras.sourceFile", {
                    name: lora.fileName ?? "",
                    size: lora.fileSize ? formatBytes(lora.fileSize) : "",
                  })
                : lora.sourceKind === "providerRef"
                  ? t("loras.sourceRef", {
                      provider: PROVIDERS[lora.provider ?? ""] ?? lora.provider ?? "",
                      ref: lora.providerRef ?? "",
                    })
                  : (lora.url ?? "")}
            </p>
            <p className="t-meta fg-2">{t("loras.usedIn", { count: usage.length })}</p>
          </div>
        </div>
        <MetaFields meta={edit} onChange={(m) => setEdit({ ...edit, ...m })} />
        {characters.length > 0 && (
          <Field label={t("loras.character")}>
            {() => (
              <Select
                aria-label={t("loras.character")}
                value={edit.character ?? "none"}
                onValueChange={(v) => setEdit({ ...edit, character: v === "none" ? null : v })}
                options={[
                  { value: "none", label: t("loras.noCharacter") },
                  ...characters.map((c) => ({ value: c.id, label: c.name })),
                ]}
              />
            )}
          </Field>
        )}
        <Field label={t("loras.notes")}>
          {(id) => (
            <Textarea
              id={id}
              value={edit.notes}
              rows={3}
              onChange={(e) => setEdit({ ...edit, notes: e.target.value })}
            />
          )}
        </Field>
        <div className="lora-actions">
          <Button variant="primary" loading={saving} disabled={!dirty || saving} onClick={save}>
            {t("loras.save")}
          </Button>
          <Button icon={<Wand2 />} onClick={() => actions.useLora(lora.id)}>
            {t("loras.useInComposer")}
          </Button>
          {lora.filePath && (
            <Button
              icon={<FolderOpen />}
              onClick={() => void loraReveal(lora.id).catch(fail(t("loras.revealFailed")))}
            >
              {t("loras.reveal")}
            </Button>
          )}
          <DeleteButton
            label={t("loras.delete")}
            confirm={t("loras.deleteConfirm", { name: lora.name })}
            onConfirm={() =>
              void (live_ ? loraDelete(lora.id) : Promise.resolve(null))
                .then(() => live.loadLoras())
                .catch(fail(t("loras.deleteFailed")))
            }
          />
        </div>
        {made.length > 0 && (
          <div className="lora-made">
            <p className="t-label">{t("loras.made")}</p>
            <div className="lora-made-grid">
              {made.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  aria-label={a.prompt || a.id}
                  onClick={() => {
                    actions.select(a.id, true);
                    actions.useLora(lora.id);
                  }}
                >
                  <Thumb id={a.id} />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      <AssetPicker
        open={picking}
        onOpenChange={setPicking}
        onPick={(ids) => {
          setPicking(false);
          setEdit({ ...edit, preview: ids[0] ?? null });
        }}
      />
    </ScrollArea>
  );
}
