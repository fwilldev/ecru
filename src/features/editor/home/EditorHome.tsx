/**
 * The Editor page (main navigation): continue a draft or a saved document, open an image (library,
 * this computer, drop, paste), open a PSD, or start a blank canvas. Opening one enters the editor
 * workspace; closing it comes back here.
 */
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  CircleHelp,
  Copy,
  FileImage,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Plus,
  Trash2,
  Upload,
} from "lucide-react";
import {
  Button,
  Dialog,
  EmptyState,
  IconButton,
  Input,
  PanelHeader,
  Section,
  Select,
  cx,
  toast,
} from "../../../components";
import { actions, findAsset, useStudio } from "../../../data/store";
import { AssetPicker, thumbOf } from "../../references/common";
import {
  canAdjust,
  openBlank,
  openDraft,
  openEditor,
  openPsd,
  refreshDrafts,
  useEditorDocs,
} from "../Editor";
import { blobGet, docCopy, docDelete, THUMB_FILE, type DocRow } from "../storage";
import { DOC_MAX } from "../document";
import { AlphaBadge, AlphaLine } from "../AlphaNotice";
import { INK, WHITE } from "../colors";
import { ModelGuide } from "../ai/ModelGuide";
import i18n from "../../../i18n";
import "./home.css";

export const CANVAS_PRESETS = [
  { id: "square", w: 2048, h: 2048 },
  { id: "post", w: 1080, h: 1350 },
  { id: "landscape", w: 1920, h: 1080 },
  { id: "story", w: 1080, h: 1920 },
  { id: "uhd", w: 3840, h: 2160 },
  { id: "a4", w: 2480, h: 3508 },
  { id: "custom", w: 0, h: 0 },
] as const;
type PresetId = (typeof CANVAS_PRESETS)[number]["id"];

const isPsd = (f: File) => /\.psd$/i.test(f.name) || f.type === "image/vnd.adobe.photoshop";

async function openFile(f: File) {
  const t = i18n.t.bind(i18n);
  try {
    if (isPsd(f)) {
      const lost = await openPsd(f);
      if (lost.size) toast({ tone: "info", title: t("editorHome.psdLost") });
      return;
    }
    if (!f.type.startsWith("image/")) return;
    const id = await actions.importAsset(f, "editor");
    if (id) await openEditor(id);
  } catch (e) {
    toast({ tone: "err", title: t("editorHome.openFailed"), description: String(e) });
  }
}

export function EditorPage() {
  const { t } = useTranslation();
  const docs = useEditorDocs();
  const [picking, setPicking] = useState(false);
  const [guide, setGuide] = useState(false);
  const [over, setOver] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const live = useStudio((s) => s.scenario === "live");

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    for (const f of Array.from(e.dataTransfer.files)) void openFile(f);
  };
  const onPaste = (e: ClipboardEvent) => {
    const f = e.clipboardData.files[0];
    if (f) {
      e.preventDefault();
      void openFile(f);
    }
  };

  return (
    <div
      className={cx("page edh", over && "is-over")}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
      onPaste={onPaste}
      tabIndex={-1}
    >
      <PanelHeader
        title={
          <span className="edh-title">
            {t("nav.editor")}
            <AlphaBadge />
          </span>
        }
        meta={t("editorHome.meta")}
        actions={
          <Button size="sm" variant="ghost" icon={<CircleHelp />} onClick={() => setGuide(true)}>
            {t("editorAi.guide.open")}
          </Button>
        }
      />
      <ModelGuide open={guide} onClose={() => setGuide(false)} />
      <div className="edh-body">
        <AlphaLine />
        <div className="edh-start">
          <section className="edh-card" aria-labelledby="edh-open">
            <ImageIcon aria-hidden className="edh-icon" />
            <h3 id="edh-open" className="t-strong">
              {t("editorHome.openTitle")}
            </h3>
            <p className="t-meta fg-2">{t("editorHome.openBody")}</p>
            <div className="edh-actions">
              <Button size="sm" icon={<FolderOpen />} onClick={() => setPicking(true)}>
                {t("editorHome.fromLibrary")}
              </Button>
              <Button size="sm" icon={<Upload />} onClick={() => file.current?.click()}>
                {t("editorHome.fromComputer")}
              </Button>
            </div>
          </section>
          <BlankCard />
          <section className="edh-card" aria-labelledby="edh-psd">
            <Layers aria-hidden className="edh-icon" />
            <h3 id="edh-psd" className="t-strong">
              {t("editorHome.psdTitle")}
            </h3>
            <p className="t-meta fg-2">{t("editorHome.psdBody")}</p>
            <div className="edh-actions">
              <Button size="sm" icon={<FileImage />} onClick={() => file.current?.click()}>
                {t("editorHome.openPsd")}
              </Button>
            </div>
          </section>
        </div>
        <Section label={t("editorHome.continue")}>
          {docs.length ? (
            <div className="edh-grid">
              {docs.map((d) => (
                <DocCard key={d.id} row={d} />
              ))}
            </div>
          ) : (
            <EmptyState
              compact
              icon={<Layers />}
              title={t("editorHome.emptyTitle")}
              body={t(live ? "editorHome.emptyBody" : "editorHome.emptyBodyPreview")}
            />
          )}
        </Section>
      </div>
      <input
        ref={file}
        type="file"
        hidden
        accept="image/*,.psd"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void openFile(f);
        }}
      />
      <AssetPicker
        open={picking}
        onOpenChange={setPicking}
        onPick={(ids) => {
          setPicking(false);
          const id = ids[0];
          if (id && canAdjust(id)) void openEditor(id);
        }}
      />
    </div>
  );
}

function BlankCard() {
  const { t } = useTranslation();
  const [preset, setPreset] = useState<PresetId>("square");
  const [w, setW] = useState(2048);
  const [h, setH] = useState(2048);
  const [bg, setBg] = useState<"transparent" | "white" | "color">("white");
  const [color, setColor] = useState(INK);
  const ok = w >= 1 && h >= 1 && w <= DOC_MAX && h <= DOC_MAX;
  const pick = (id: PresetId) => {
    setPreset(id);
    const p = CANVAS_PRESETS.find((x) => x.id === id);
    if (p && p.w) {
      setW(p.w);
      setH(p.h);
    }
  };
  return (
    <section className="edh-card" aria-labelledby="edh-blank">
      <Plus aria-hidden className="edh-icon" />
      <h3 id="edh-blank" className="t-strong">
        {t("editorHome.blankTitle")}
      </h3>
      <Select
        compact
        aria-label={t("editorHome.size")}
        value={preset}
        onValueChange={(v) => pick(v as PresetId)}
        options={CANVAS_PRESETS.map((p) => ({
          value: p.id,
          label: p.w
            ? t("editorHome.presetSize", { name: t(`editorHome.preset.${p.id}`), w: p.w, h: p.h })
            : t("editorHome.preset.custom"),
        }))}
      />
      {preset === "custom" && (
        <div className="edh-size">
          <Input
            type="number"
            aria-label={t("editorHome.width")}
            value={String(w)}
            min={1}
            max={DOC_MAX}
            onChange={(e) => setW(Math.round(Number(e.target.value)))}
          />
          <span className="t-mono fg-3">{t("editorHome.times")}</span>
          <Input
            type="number"
            aria-label={t("editorHome.height")}
            value={String(h)}
            min={1}
            max={DOC_MAX}
            onChange={(e) => setH(Math.round(Number(e.target.value)))}
          />
        </div>
      )}
      <div className="edh-bg">
        <Select
          compact
          aria-label={t("editorHome.background")}
          value={bg}
          onValueChange={(v) => setBg(v as typeof bg)}
          options={(["transparent", "white", "color"] as const).map((k) => ({
            value: k,
            label: t(`editorHome.bg.${k}`),
          }))}
        />
        {bg === "color" && (
          <label className="edp-color">
            <input
              type="color"
              aria-label={t("editorHome.bgColor")}
              value={color}
              onChange={(e) => setColor(e.target.value)}
            />
          </label>
        )}
      </div>
      {!ok && <p className="t-meta edp-warn">{t("editorHome.sizeLimit", { max: DOC_MAX })}</p>}
      <div className="edh-actions">
        <Button
          size="sm"
          variant="primary"
          disabled={!ok}
          onClick={() =>
            openBlank(w, h, bg === "transparent" ? null : bg === "white" ? WHITE : color)
          }
        >
          {t("editorHome.create")}
        </Button>
      </div>
    </section>
  );
}

/** Thumbnail of a stored document: its own (drafts), the saved asset's, or the source's. */
function useThumb(row: DocRow) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    void blobGet(row.id, THUMB_FILE)
      .then(
        (b) =>
          new Promise<string>((ok, fail) => {
            const r = new FileReader();
            r.onload = () => ok(String(r.result));
            r.onerror = () => fail(r.error);
            // The CSP has no blob: URLs; a data URL of the small JPEG is fine.
            r.readAsDataURL(new Blob([b], { type: "image/jpeg" }));
          }),
      )
      .then((u) => !gone && setUrl(u))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [row.id, row.updatedAt]);
  const asset = row.savedAssetId ?? row.sourceAssetId;
  return url ?? (asset && findAsset(asset) ? (thumbOf(asset) ?? null) : null);
}

function DocCard({ row }: { row: DocRow }) {
  const { t, i18n } = useTranslation();
  const thumb = useThumb(row);
  const [confirm, setConfirm] = useState(false);
  const source = row.sourceAssetId ? findAsset(row.sourceAssetId) : null;
  const name = source?.modelName || t("editorHome.untitled");
  const date = new Date(row.updatedAt).toLocaleString(i18n.language, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const open = () =>
    row.savedAssetId && canAdjust(row.savedAssetId)
      ? void openEditor(row.savedAssetId, { fresh: true })
      : openDraft(row);
  return (
    <article className="edh-doc">
      <button
        type="button"
        className="edh-thumb"
        onClick={open}
        aria-label={t("editorHome.openDoc", { name })}
      >
        {thumb ? <img src={thumb} alt="" /> : <Layers aria-hidden />}
      </button>
      <div className="edh-doc-meta">
        <span className="t-strong edh-name" title={name}>
          {name}
        </span>
        <span className="t-meta fg-3">
          {t("editorHome.status", {
            state: t(row.savedAssetId ? "editorHome.saved" : "editorHome.draft"),
            date,
          })}
        </span>
      </div>
      <div className="edh-doc-actions">
        <Button size="sm" variant="ghost" onClick={open}>
          {t("editorHome.open")}
        </Button>
        <IconButton
          size="sm"
          label={t("editorHome.duplicate")}
          icon={<Copy />}
          onClick={() =>
            void docCopy(row.id)
              .then(refreshDrafts)
              .catch((e: unknown) => toast({ tone: "err", title: String(e) }))
          }
        />
        <IconButton
          size="sm"
          label={t("editorHome.delete")}
          icon={<Trash2 />}
          onClick={() => setConfirm(true)}
        />
      </div>
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t("editorHome.deleteTitle")}
        description={t(
          row.savedAssetId ? "editorHome.deleteSavedBody" : "editorHome.deleteDraftBody",
        )}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirm(false);
                void docDelete(row.id).then(refreshDrafts);
              }}
            >
              {t("editorHome.delete")}
            </Button>
          </>
        }
      />
    </article>
  );
}
