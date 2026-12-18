import { useRef, useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronLeft, ChevronRight, ImagePlus, Maximize2, Upload, X } from "lucide-react";
import { Dialog as D } from "radix-ui";
import {
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  Dialog,
  IconButton,
  cx,
  toast,
} from "../../components";
import { RecreateActions } from "../prompt-ai/EditPrompt";
import { assetImport, mediaUrl } from "../../core";
import { activityLog } from "../../data/activity-log";
import { ASSETS_MIME, ASSET_MIME, mediaOf } from "../../data/assets";
import { findAsset, getState, useStudio } from "../../data/store";
import { inTauri } from "../../shell/window-controls";
import { ZoomImage } from "../inspector/ZoomImage";
import { AssetContextMenu } from "../inspector/AssetMenu";

/** Thumbnail URL of any library asset, also ones outside the current project. */
export function thumbOf(id: string): string | undefined {
  if (getState().scenario === "live") return mediaUrl("preview", id);
  const a = findAsset(id);
  return a ? mediaOf(a).thumb : undefined;
}

/** Full-resolution URL, for the lightbox. */
export function fullOf(id: string): string | undefined {
  if (getState().scenario === "live") return mediaUrl("asset", id);
  const a = findAsset(id);
  return a ? mediaOf(a).full : undefined;
}

export function Thumb({
  id,
  label,
  className,
}: {
  id: string;
  label?: string;
  className?: string;
}) {
  const src = thumbOf(id);
  return (
    <figure className={cx("ref-thumb", className)}>
      {src ? <img src={src} alt="" loading="lazy" /> : <span className="ref-thumb-missing" />}
      {label && <figcaption className="t-label">{label}</figcaption>}
    </figure>
  );
}

/** Imports dropped or picked image files into the library (one activity); returns the new asset ids. */
export async function importFiles(files: FileList | File[]): Promise<string[]> {
  const images = Array.from(files).filter((f) => f.type.startsWith("image/"));
  if (!images.length) return [];
  const ids: string[] = [];
  const act = await activityLog.begin({
    kind: "import",
    source: "library",
    title: images.length === 1 ? images[0]?.name : null,
    count: images.length,
    project: getState().project,
  });
  try {
    for (const [i, f] of images.entries()) {
      if (act)
        activityLog.step({
          id: act,
          key: "import",
          params: { n: i + 1, total: images.length },
          state: "running",
          fraction: i / images.length,
          detail: f.name,
        });
      const item = await assetImport(f);
      if (item.asset) ids.push(item.asset.id);
    }
    if (act) activityLog.finish({ id: act, state: "done", outputs: ids });
  } catch (e) {
    if (act)
      activityLog.finish({
        id: act,
        state: "failed",
        error: activityLog.message(e),
        errorStep: "import",
        outputs: ids,
      });
    throw e;
  }
  return ids;
}

/** All ids of an asset drag: the library's multi-selection list, else the single id. */
function draggedIds(dt: DataTransfer, single: string): string[] {
  try {
    const list: unknown = JSON.parse(dt.getData(ASSETS_MIME) || "[]");
    if (Array.isArray(list) && list.length) return list.filter((x) => typeof x === "string");
  } catch {
    // Malformed list: fall back to the single id.
  }
  return [single];
}

/** Drop zone (files, or assets dragged from the library or timeline) + file picker + "From library" picker. */
export function AddImages({ onAdd }: { onAdd: (ids: string[]) => void }) {
  const { t } = useTranslation();
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const take = (files: FileList | File[]) => {
    if (!inTauri) {
      toast({ tone: "info", title: t("references.desktopOnly") });
      return;
    }
    setBusy(true);
    importFiles(files)
      .then(onAdd, (e: unknown) =>
        toast({ tone: "err", title: t("references.importFailed"), description: String(e) }),
      )
      .finally(() => setBusy(false));
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const asset = e.dataTransfer.getData(ASSET_MIME);
    if (asset) onAdd(draggedIds(e.dataTransfer, asset));
    else if (e.dataTransfer.files.length) take(e.dataTransfer.files);
  };

  return (
    <div
      className={cx("ref-drop", over && "is-over")}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files") || e.dataTransfer.types.includes(ASSET_MIME)) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
    >
      <Upload aria-hidden />
      <span className="t-meta fg-2">{t("references.dropHint")}</span>
      <div className="ref-drop-actions">
        <Button size="sm" icon={<Upload />} loading={busy} onClick={() => file.current?.click()}>
          {t("references.pickFiles")}
        </Button>
        <input
          ref={file}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files?.length) take(e.target.files);
            e.target.value = "";
          }}
        />
        <Button size="sm" icon={<ImagePlus />} onClick={() => setPicking(true)}>
          {t("references.fromLibrary")}
        </Button>
      </div>
      <AssetPicker
        open={picking}
        onOpenChange={setPicking}
        onPick={(ids) => {
          setPicking(false);
          onAdd(ids);
        }}
      />
    </div>
  );
}

export function AssetPicker({
  open,
  onOpenChange,
  onPick,
  kind = "image",
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onPick: (ids: string[]) => void;
  kind?: "image" | "video";
}) {
  const { t } = useTranslation();
  const assets = useStudio((s) => s.assets);
  const images = assets
    .filter((a) => a.kind === kind && a.status === "done")
    .slice(-200)
    .reverse();
  const [sel, setSel] = useState<string[]>([]);
  // Right click › Preview: full size, arrows step through the picker's list, "Use this" selects.
  const [preview, setPreview] = useState<string | null>(null);
  const ids = images.map((a) => a.id);
  return (
    <>
      <Dialog
        wide
        open={open}
        onOpenChange={(v) => {
          if (!v) setSel([]);
          onOpenChange(v);
        }}
        title={t(kind === "video" ? "motion.pickVideoTitle" : "references.pickTitle")}
        description={t(kind === "video" ? "motion.pickVideoBody" : "references.pickBody")}
        footer={
          <Button
            variant="primary"
            disabled={!sel.length}
            onClick={() => {
              onPick(sel);
              setSel([]);
            }}
          >
            {t("references.addCount", { count: sel.length })}
          </Button>
        }
      >
        {images.length === 0 ? (
          <p className="fg-3">{t(kind === "video" ? "motion.noVideos" : "references.noImages")}</p>
        ) : (
          <div className="ref-picker">
            {images.map((a) => {
              const on = sel.includes(a.id);
              return (
                <ContextMenu key={a.id}>
                  <ContextMenuTrigger asChild>
                    <button
                      type="button"
                      className={cx("ref-pick", on && "is-on")}
                      aria-pressed={on}
                      aria-label={a.prompt || a.id}
                      onClick={() => setSel(on ? sel.filter((x) => x !== a.id) : [...sel, a.id])}
                    >
                      <img src={mediaOf(a).thumb} alt="" loading="lazy" />
                      {on && <Check aria-hidden />}
                    </button>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <ContextMenuItem icon={<Maximize2 />} onSelect={() => setPreview(a.id)}>
                      {t("references.preview")}
                    </ContextMenuItem>
                    <ContextMenuItem
                      icon={<Check />}
                      onSelect={() => setSel(on ? sel.filter((x) => x !== a.id) : [...sel, a.id])}
                    >
                      {t(on ? "references.unselect" : "references.select")}
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              );
            })}
          </div>
        )}
      </Dialog>
      {kind === "image" && (
        <Lightbox
          open={!!preview}
          list={ids}
          id={preview ?? ""}
          chosen={preview && sel.includes(preview) ? preview : undefined}
          onMove={setPreview}
          onPick={(id) => {
            if (!sel.includes(id)) setSel([...sel, id]);
          }}
          onClose={() => setPreview(null)}
        />
      )}
    </>
  );
}

/** Full-size view: arrows step through `list`, Esc closes; with `onPick`, "Use this" picks. */
export function Lightbox({
  open,
  list,
  id,
  chosen,
  onMove,
  onPick,
  onClose,
}: {
  open: boolean;
  list: string[];
  id: string;
  chosen?: string;
  onMove: (id: string) => void;
  onPick?: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const i = Math.max(0, list.indexOf(id));
  const move = (by: number) => {
    const next = list[(i + by + list.length) % list.length];
    if (next) onMove(next);
  };
  const src = id ? fullOf(id) : undefined;
  return (
    <D.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <D.Portal>
        <D.Overlay className="dialog-scrim" />
        <D.Content
          className="dialog cs-lightbox"
          aria-describedby={undefined}
          // Focus the dialog, not the close button: its tooltip would pop up at the window edge.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).focus();
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
              e.preventDefault();
              move(e.key === "ArrowRight" ? 1 : -1);
            }
          }}
        >
          <div className="dialog-head">
            <div>
              <D.Title className="t-panel">{t("characters.lightbox")}</D.Title>
              <span className="t-mono t-meta fg-3">
                {t("characters.lightboxCount", { i: i + 1, n: list.length })}
              </span>
            </div>
            <D.Close asChild>
              <IconButton label={t("common.close")} icon={<X />} size="sm" />
            </D.Close>
          </div>
          <div className="cs-lightbox-body">
            {src && (
              <AssetContextMenu id={id}>
                <ZoomImage key={id} src={src} />
              </AssetContextMenu>
            )}
          </div>
          <div className="dialog-foot">
            <IconButton
              label={t("characters.prevImage")}
              icon={<ChevronLeft />}
              disabled={list.length < 2}
              onClick={() => move(-1)}
            />
            <IconButton
              label={t("characters.nextImage")}
              icon={<ChevronRight />}
              disabled={list.length < 2}
              onClick={() => move(1)}
            />
            <span className="cs-lightbox-gap" />
            <RecreateActions id={id} onDone={onClose} />
            {onPick && (
              <Button
                variant="primary"
                icon={<Check />}
                disabled={chosen === id}
                onClick={() => onPick(id)}
              >
                {t(chosen === id ? "characters.chosen" : "characters.useThis")}
              </Button>
            )}
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
