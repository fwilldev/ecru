import { useRef, useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { Check, ImagePlus, Upload } from "lucide-react";
import { Button, Dialog, cx, toast } from "../../components";
import { assetImport, mediaUrl } from "../../core";
import { mediaOf } from "../../data/assets";
import { findAsset, getState, useStudio } from "../../data/store";
import { inTauri } from "../../shell/window-controls";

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

/** Imports dropped or picked image files into the library; returns the new asset ids. */
export async function importFiles(files: FileList | File[]): Promise<string[]> {
  const ids: string[] = [];
  for (const f of Array.from(files)) {
    if (!f.type.startsWith("image/")) continue;
    const item = await assetImport(f);
    if (item.asset) ids.push(item.asset.id);
  }
  return ids;
}

/** Drop zone + file picker + "From library" picker for reference images. */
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
    if (e.dataTransfer.files.length) take(e.dataTransfer.files);
  };

  return (
    <div
      className={cx("ref-drop", over && "is-over")}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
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
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onPick: (ids: string[]) => void;
}) {
  const { t } = useTranslation();
  const assets = useStudio((s) => s.assets);
  const images = assets
    .filter((a) => a.kind === "image" && a.status === "done")
    .slice(-200)
    .reverse();
  const [sel, setSel] = useState<string[]>([]);
  return (
    <Dialog
      wide
      open={open}
      onOpenChange={(v) => {
        if (!v) setSel([]);
        onOpenChange(v);
      }}
      title={t("references.pickTitle")}
      description={t("references.pickBody")}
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
        <p className="fg-3">{t("references.noImages")}</p>
      ) : (
        <div className="ref-picker">
          {images.map((a) => {
            const on = sel.includes(a.id);
            return (
              <button
                key={a.id}
                type="button"
                className={cx("ref-pick", on && "is-on")}
                aria-pressed={on}
                aria-label={a.prompt || a.id}
                onClick={() => setSel(on ? sel.filter((x) => x !== a.id) : [...sel, a.id])}
              >
                <img src={mediaOf(a).thumb} alt="" loading="lazy" />
                {on && <Check aria-hidden />}
              </button>
            );
          })}
        </div>
      )}
    </Dialog>
  );
}
