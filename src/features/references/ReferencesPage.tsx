import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pencil, Plus, Trash2, UserRoundPlus, UserSquare, Wand2, X } from "lucide-react";
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  Field,
  IconButton,
  Input,
  PanelHeader,
  ScrollArea,
  Select,
  Tabs,
  Textarea,
  toast,
} from "../../components";
import {
  referenceDelete,
  referenceSave,
  snippetDelete,
  snippetSave,
  type Reference,
  type ReferenceKind,
} from "../../core";
import { PresetImage } from "../../presets/PresetImage";
import { actions, live, presetsOf, useStudio } from "../../data/store";
import type { TKey } from "../../i18n";
import {
  CATEGORIES,
  groupPresets,
  presetName,
  type Preset,
  type PresetCategory,
} from "../../presets/presets";
import { inTauri } from "../../shell/window-controls";
import { CharacterDetail, CharactersTab } from "./Characters";
import { CharacterStudio } from "./CharacterStudio";
import { MotionStudio } from "./Motion";
import { migrateLegacyDraft, newDraftKey } from "../../characters/draft";
import { LoraWizard } from "./LoraWizard";
import { AddImages, Thumb } from "./common";
import { VIEW_KEY, takeTab, type RefTab } from "./tab";

const KINDS: ReferenceKind[] = [
  "character",
  "style",
  "product",
  "environment",
  "composition",
  "brand",
];

const fail = (title: string) => (err: unknown) =>
  toast({ tone: "err", title, description: String(err) });

type View =
  | { kind: "tabs" }
  | { kind: "studio"; id?: string; draft?: string }
  | { kind: "character"; id: string }
  | { kind: "lora"; id: string }
  | { kind: "motion"; id: string };

// Leaving the page (or the app) and coming back reopens what was open, e.g. a character in progress.
function lastView(): View {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(VIEW_KEY) ?? "") as View;
    return ["tabs", "studio", "character", "lora", "motion"].includes(v.kind) &&
      !(v.kind === "studio" && !v.id && !v.draft)
      ? v
      : { kind: "tabs" };
  } catch {
    return { kind: "tabs" };
  }
}

export function ReferencesPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<RefTab>(() => takeTab() ?? "characters");
  // An explicit tab request (e.g. Presets from the Composer) wins over the remembered view.
  const [view, setViewState] = useState<View>(() =>
    tab === "characters" ? lastView() : { kind: "tabs" },
  );
  const setView = (v: View) => {
    globalThis.localStorage?.setItem(VIEW_KEY, JSON.stringify(v));
    setViewState(v);
  };
  const newCharacter = () => setView({ kind: "studio", draft: newDraftKey() });
  const [editing, setEditing] = useState<Reference | "new" | null>(null);
  const [presetEdit, setPresetEdit] = useState<Preset | "new" | null>(null);
  const characters = useStudio((s) => s.characters);

  useEffect(() => {
    void live.loadReferences();
    void live.loadPresets();
    migrateLegacyDraft();
    // Browser preview: a sample character, trainers and runs (src/loras/mock.ts).
    if (!inTauri) void import("../../loras/mock").then((m) => m.installPreview());
  }, []);

  if (view.kind === "studio")
    return (
      <CharacterStudio
        // Remount once the character has loaded (after a restart), so its fields fill the studio.
        key={`${view.id ?? view.draft}:${characters.some((c) => c.id === view.id)}`}
        draftKey={view.id ?? view.draft ?? ""}
        character={characters.find((c) => c.id === view.id)}
        onClose={() => setView(view.id ? { kind: "character", id: view.id } : { kind: "tabs" })}
        onSaved={(id) => setView({ kind: "character", id })}
      />
    );
  if (view.kind === "character")
    return (
      <CharacterDetail
        id={view.id}
        onBack={() => setView({ kind: "tabs" })}
        onTrain={() => setView({ kind: "lora", id: view.id })}
        onEdit={() => setView({ kind: "studio", id: view.id })}
        onMotion={() => setView({ kind: "motion", id: view.id })}
      />
    );
  if (view.kind === "motion")
    return (
      <MotionStudio
        characterId={view.id}
        onBack={() => setView({ kind: "character", id: view.id })}
      />
    );
  const trainee = view.kind === "lora" ? characters.find((c) => c.id === view.id) : undefined;
  if (view.kind === "lora" && trainee)
    return (
      <LoraWizard
        character={trainee}
        onBack={() => setView({ kind: "character", id: trainee.id })}
      />
    );

  const action =
    tab === "characters" ? (
      <Button variant="primary" size="sm" icon={<UserRoundPlus />} onClick={newCharacter}>
        {t("characters.new")}
      </Button>
    ) : tab === "references" ? (
      <Button variant="primary" size="sm" icon={<Plus />} onClick={() => setEditing("new")}>
        {t("references.new")}
      </Button>
    ) : (
      <Button variant="primary" size="sm" icon={<Plus />} onClick={() => setPresetEdit("new")}>
        {t("presets.new")}
      </Button>
    );

  return (
    <div className="page">
      <PanelHeader title={t("nav.references")} actions={action} />
      <ScrollArea className="page-body">
        <div className="refs-col">
          <Tabs
            value={tab}
            onValueChange={(v) => setTab(v as RefTab)}
            tabs={[
              {
                value: "characters",
                label: t("references.tabs.characters"),
                content: (
                  <CharactersTab
                    onNew={newCharacter}
                    onOpenDraft={(draft) => setView({ kind: "studio", draft })}
                    onOpen={(id) => setView({ kind: "character", id })}
                  />
                ),
              },
              {
                value: "references",
                label: t("references.tabs.references"),
                content: <ReferencesTab onEdit={setEditing} />,
              },
              {
                value: "presets",
                label: t("references.tabs.presets"),
                content: <PresetsTab onEdit={setPresetEdit} />,
              },
            ]}
          />
        </div>
      </ScrollArea>
      {editing && <ReferenceEditor value={editing} onClose={() => setEditing(null)} />}
      {presetEdit && <PresetEditor value={presetEdit} onClose={() => setPresetEdit(null)} />}
    </div>
  );
}

function ReferencesTab({ onEdit }: { onEdit: (r: Reference | "new") => void }) {
  const { t } = useTranslation();
  const characters = useStudio((s) => s.characters);
  const refs = useStudio((s) => s.references).filter(
    (r) => !characters.some((c) => c.refName === r.name),
  );
  if (!refs.length)
    return (
      <EmptyState
        icon={<UserSquare />}
        title={t("references.emptyTitle")}
        body={t(inTauri ? "references.emptyBody" : "references.desktopOnly")}
        actions={
          <Button icon={<Plus />} onClick={() => onEdit("new")}>
            {t("references.new")}
          </Button>
        }
      />
    );
  return (
    <ul className="ref-list">
      {refs.map((r) => (
        <li key={r.id} className="ref-row">
          <div className="ref-strip">
            {r.assets.slice(0, 4).map((a) => (
              <Thumb key={a.id} id={a.id} />
            ))}
          </div>
          <div className="ref-info">
            <p className="t-strong">
              {r.name} <Badge>{t(`references.kind.${r.kind}`)}</Badge>
            </p>
            <p className="fg-2 t-meta ref-desc">{r.description || t("references.noDescription")}</p>
            <p className="t-mono fg-3 t-meta">
              {t("references.imageCount", { count: r.assets.length })}
            </p>
          </div>
          <div className="ref-actions">
            <Button
              size="sm"
              icon={<Wand2 />}
              disabled={!r.assets.length}
              onClick={() => actions.useReference(r.assets.map((a) => a.id))}
            >
              {t("references.use")}
            </Button>
            <IconButton
              size="sm"
              label={t("references.edit")}
              icon={<Pencil />}
              onClick={() => onEdit(r)}
            />
            <DeleteButton
              label={t("references.delete")}
              confirm={t("references.deleteConfirm", { name: r.name })}
              onConfirm={() =>
                referenceDelete(r.name)
                  .then(() => live.loadReferences())
                  .catch(fail(t("references.saveFailed")))
              }
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function DeleteButton({
  label,
  confirm,
  onConfirm,
}: {
  label: string;
  confirm: string;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={<IconButton size="sm" label={label} icon={<Trash2 />} />}
      title={label}
      description={confirm}
      footer={
        <>
          <Button onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
          <Button
            variant="danger"
            onClick={() => {
              setOpen(false);
              onConfirm();
            }}
          >
            {t("references.deleteAction")}
          </Button>
        </>
      }
    />
  );
}

function ReferenceEditor({ value, onClose }: { value: Reference | "new"; onClose: () => void }) {
  const { t } = useTranslation();
  const isNew = value === "new";
  const [name, setName] = useState(isNew ? "" : value.name);
  const [kind, setKind] = useState<ReferenceKind>(isNew ? "style" : value.kind);
  const [description, setDescription] = useState(isNew ? "" : value.description);
  const [images, setImages] = useState<{ assetId: string; role: string | null }[]>(
    isNew ? [] : value.assets.map((a) => ({ assetId: a.id, role: a.role })),
  );
  const [busy, setBusy] = useState(false);

  const save = () => {
    setBusy(true);
    referenceSave(name.trim(), kind, description, images)
      .then(
        async () => {
          await live.loadReferences();
          toast({ tone: "ok", title: t("references.saved", { name: name.trim() }) });
          onClose();
        },
        fail(t("references.saveFailed")),
      )
      .finally(() => setBusy(false));
  };

  return (
    <Dialog
      wide
      open
      onOpenChange={(v) => !v && onClose()}
      title={t(isNew ? "references.new" : "references.edit")}
      description={t("references.editorBody")}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!inTauri || !name.trim() || !images.length}
            onClick={save}
          >
            {t("references.save")}
          </Button>
        </>
      }
    >
      <div className="ref-form">
        <Field label={t("references.name")} hint={t("references.nameHint")}>
          {(id) => (
            <Input
              id={id}
              value={name}
              disabled={!isNew}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <Field label={t("references.kindLabel")}>
          {(id) => (
            <Select
              id={id}
              value={kind}
              onValueChange={(v) => setKind(v as ReferenceKind)}
              options={KINDS.map((k) => ({ value: k, label: t(`references.kind.${k}`) }))}
            />
          )}
        </Field>
        <Field label={t("references.description")} hint={t("references.descriptionHint")}>
          {(id) => (
            <Textarea
              id={id}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          )}
        </Field>
        <div className="t-label">{t("references.images")}</div>
        {images.length > 0 && (
          <div className="ref-images">
            {images.map((img, i) => (
              <div key={img.assetId} className="ref-image">
                <Thumb id={img.assetId} label={i === 0 ? t("references.main") : undefined} />
                <Input
                  aria-label={t("references.role")}
                  placeholder={t("references.role")}
                  value={img.role ?? ""}
                  onChange={(e) =>
                    setImages(
                      images.map((x, k) => (k === i ? { ...x, role: e.target.value || null } : x)),
                    )
                  }
                />
                <IconButton
                  size="sm"
                  label={t("references.removeImage")}
                  icon={<X />}
                  onClick={() => setImages(images.filter((_, k) => k !== i))}
                />
              </div>
            ))}
          </div>
        )}
        <AddImages
          onAdd={(ids) =>
            setImages([
              ...images,
              ...ids
                .filter((id) => !images.some((x) => x.assetId === id))
                .map((assetId) => ({ assetId, role: null })),
            ])
          }
        />
      </div>
    </Dialog>
  );
}

function PresetsTab({ onEdit }: { onEdit: (p: Preset | "new") => void }) {
  const { t } = useTranslation();
  const groups = groupPresets(useStudio(presetsOf));
  return (
    <div className="preset-admin">
      <p className="fg-2 t-meta">{t("presets.body")}</p>
      {CATEGORIES.map((c) => (
        <div key={c} className="preset-admin-group">
          <div className="t-label">{t(`presets.${c}`)}</div>
          {groups[c].length === 0 ? (
            <p className="fg-3 t-meta">{t("presets.noneInGroup")}</p>
          ) : (
            <ul className="preset-cards">
              {groups[c].map((p) => (
                <li key={p.name} className="preset-card preset-play">
                  <PresetImage preset={p} />
                  <div className="preset-card-body">
                    <div className="preset-card-head">
                      <span className="t-strong">{p.label}</span>
                      <IconButton
                        size="sm"
                        label={t("presets.edit")}
                        icon={<Pencil />}
                        onClick={() => onEdit(p)}
                      />
                      <DeleteButton
                        label={t("presets.delete")}
                        confirm={t("presets.deleteConfirm", { name: p.label })}
                        onConfirm={() =>
                          snippetDelete(p.name)
                            .then(() => live.loadPresets())
                            .catch(fail(t("presets.saveFailed")))
                        }
                      />
                    </div>
                    <p className="fg-2 t-meta" title={p.text}>
                      {p.text}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}

function PresetEditor({ value, onClose }: { value: Preset | "new"; onClose: () => void }) {
  const { t } = useTranslation();
  const isNew = value === "new";
  const [category, setCategory] = useState<PresetCategory>(
    isNew ? "style" : ((value.name.split("_")[0] as PresetCategory) ?? "style"),
  );
  const [label, setLabel] = useState(isNew ? "" : value.label);
  const [text, setText] = useState(isNew ? "" : value.text);
  const name = isNew ? presetName(category, label) : value.name;
  const save = () =>
    snippetSave(name, text.trim(), label.trim())
      .then(async () => {
        await live.loadPresets();
        onClose();
      })
      .catch(fail(t("presets.saveFailed")));
  return (
    <Dialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={t(isNew ? "presets.new" : "presets.edit")}
      description={t("presets.editorBody")}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button
            variant="primary"
            disabled={!inTauri || !label.trim() || !text.trim()}
            onClick={save}
          >
            {t("presets.save")}
          </Button>
        </>
      }
    >
      <div className="ref-form">
        <Field label={t("presets.category")}>
          {(id) => (
            <Select
              id={id}
              value={category}
              disabled={!isNew}
              onValueChange={(v) => setCategory(v as PresetCategory)}
              options={CATEGORIES.map((c) => ({ value: c, label: t(`presets.${c}` as TKey) }))}
            />
          )}
        </Field>
        <Field label={t("presets.label")} aux={name}>
          {(id) => <Input id={id} value={label} onChange={(e) => setLabel(e.target.value)} />}
        </Field>
        <Field label={t("presets.text")} hint={t("presets.textHint")}>
          {(id) => <Textarea id={id} value={text} onChange={(e) => setText(e.target.value)} />}
        </Field>
      </div>
    </Dialog>
  );
}
