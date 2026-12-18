/**
 * Export: format (PNG, JPEG, WebP, PSD), quality, size, what to export (whole image, selection, active
 * layer), transparency, and where to (a new library image with its layers kept, or the Downloads
 * folder). The pixels come from the same compositor as the preview.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { Button, Checkbox, Dialog, Segmented, Slider, toast } from "../../../components";
import { getState } from "../../../data/store";
import { inTauri } from "../../../shell/window-controls";
import { selBounds, isEmpty } from "../selection/selection";
import { ctx2d } from "../pixels";
import { useEd } from "../store";
import type { Ctx } from "../actions";
import { renderLayers } from "../actions";
import { DOC_MAX, type Layer } from "../document";
import type { Lost } from "../psd";
import { WHITE } from "../colors";

export type ExportFormat = "png" | "jpg" | "webp" | "psd";
export type ExportScope = "image" | "selection" | "layer";

export interface ExportOpts {
  format: ExportFormat;
  quality: number;
  /** Percent of the exported area's size. */
  scale: number;
  scope: ExportScope;
  transparent: boolean;
}

/** Output size of `w`×`h` at `scale` percent, kept within the canvas limit. */
export function exportSize(w: number, h: number, scale: number) {
  const k = Math.min(scale / 100, DOC_MAX / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** Renders what `o` asks for as a canvas (not PSD). */
export function renderExport(c: Ctx, o: ExportOpts): HTMLCanvasElement {
  const s = c.store.s;
  let src: HTMLCanvasElement;
  let r = { x: 0, y: 0, w: s.doc.width, h: s.doc.height };
  if (o.scope === "layer" && c.store.activeLayer()) {
    const l = c.store.activeLayer() as Layer;
    const solo: Layer = { ...l, opacity: 1, blend: "normal", clip: false, visible: true };
    src = renderLayers(c, [solo]);
  } else src = c.comp.exportCanvas(s.doc);
  if (o.scope === "selection" && s.sel && !isEmpty(s.sel)) r = selBounds(s.sel) ?? r;
  const { w, h } = exportSize(r.w, r.h, o.scale);
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const ctx = ctx2d(out);
  if (!o.transparent || o.format === "jpg") {
    ctx.fillStyle = WHITE;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, w, h);
  src.width = src.height = 0;
  return out;
}

const MIME: Record<Exclude<ExportFormat, "psd">, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  // WebKit cannot encode WebP: a PNG goes to the core, which re-encodes it.
  webp: "image/png",
};

export async function exportBlob(c: Ctx, o: ExportOpts): Promise<{ blob: Blob; lost: Set<Lost> }> {
  if (o.format === "psd") {
    const { exportPsd } = await import("../psd");
    const { bytes, lost } = exportPsd(c, c.store.s.doc);
    return { blob: new Blob([bytes], { type: "image/vnd.adobe.photoshop" }), lost };
  }
  const fmt = o.format;
  const canvas = renderExport(c, o);
  const blob = await new Promise<Blob>((ok, fail) =>
    canvas.toBlob((b) => (b ? ok(b) : fail(new Error("encode"))), MIME[fmt], o.quality / 100),
  );
  canvas.width = canvas.height = 0;
  return { blob, lost: new Set() };
}

export function ExportDialog({
  c,
  open,
  onClose,
  name,
  toLibrary,
}: {
  c: Ctx;
  open: boolean;
  onClose: () => void;
  /** File name stem for Downloads. */
  name: string;
  /** Saves a rendered image as a new library asset (the editor's save path). */
  toLibrary: (blob: Blob, webp: boolean) => Promise<void>;
}) {
  const { t } = useTranslation();
  const sel = useEd(c.store, (s) => s.sel);
  const doc = useEd(c.store, (s) => s.doc);
  const active = c.store.activeLayer();
  const [o, setO] = useState<ExportOpts>({
    format: "png",
    quality: 92,
    scale: 100,
    scope: "image",
    transparent: true,
  });
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<ExportOpts>) => setO((x) => ({ ...x, ...p }));
  const psd = o.format === "psd";
  const hasSel = !!sel && !isEmpty(sel);
  const area =
    o.scope === "selection" && hasSel && sel
      ? (selBounds(sel) ?? { w: doc.width, h: doc.height })
      : { w: doc.width, h: doc.height };
  const size = exportSize(area.w, area.h, o.scale);

  const run = async (where: "library" | "downloads") => {
    const live = getState().scenario === "live" && inTauri;
    if (!live) {
      toast({ tone: "info", title: t("editorExport.title"), description: t("prototype.notWired") });
      return;
    }
    setBusy(true);
    try {
      const { blob, lost } = await exportBlob(c, o);
      if (where === "library") await toLibrary(blob, o.format === "webp");
      else {
        const path = await invoke<string>(
          "editor_export_file",
          new Uint8Array(await blob.arrayBuffer()),
          {
            headers: { "x-ext": o.format, "x-name": encodeURIComponent(name) },
          },
        );
        toast({ tone: "ok", title: t("editorExport.saved"), description: path });
      }
      if (lost.size)
        toast({
          tone: "info",
          title: t("editorExport.psdLost"),
          description: [...lost].map((k) => t(`editorExport.lost.${k}`)).join(" · "),
        });
      onClose();
    } catch (e) {
      toast({ tone: "err", title: t("editor.saveFailed"), description: String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(x) => !x && onClose()}
      title={t("editorExport.title")}
      footer={
        <>
          <Button variant="ghost" disabled={busy || psd} onClick={() => void run("library")}>
            {t("editorExport.toLibrary")}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={busy}
            onClick={() => void run("downloads")}
          >
            {t("editorExport.toDownloads")}
          </Button>
        </>
      }
    >
      <div className="edp-export">
        <Segmented
          aria-label={t("editorExport.format")}
          value={o.format}
          onValueChange={(v) => set({ format: v as ExportFormat })}
          options={(["png", "jpg", "webp", "psd"] as const).map((f) => ({
            value: f,
            label: t(`editorExport.formats.${f}`),
          }))}
        />
        {psd ? (
          <p className="t-meta fg-2">{t("editorExport.psdHint")}</p>
        ) : (
          <>
            <Segmented
              aria-label={t("editorExport.scope")}
              value={o.scope}
              onValueChange={(v) => set({ scope: v as ExportScope })}
              options={[
                { value: "image", label: t("editorExport.scopes.image") },
                {
                  value: "selection",
                  label: t("editorExport.scopes.selection"),
                  disabled: !hasSel,
                },
                {
                  value: "layer",
                  label: t("editorExport.scopes.layer"),
                  disabled: !active || active.kind === "adjustment",
                },
              ]}
            />
            <div className="ed-slider">
              <span className="t-meta fg-2">{t("editorExport.size")}</span>
              <Slider
                aria-label={t("editorExport.size")}
                value={o.scale}
                min={5}
                max={200}
                step={5}
                onValueChange={(scale) => set({ scale })}
                format={(v) => `${v}%`}
              />
            </div>
            <p className="t-mono fg-2">{t("editor.size", { w: size.w, h: size.h })}</p>
            {o.format === "jpg" ? (
              <div className="ed-slider">
                <span className="t-meta fg-2">{t("editorExport.quality")}</span>
                <Slider
                  aria-label={t("editorExport.quality")}
                  value={o.quality}
                  min={40}
                  max={100}
                  onValueChange={(quality) => set({ quality })}
                  format={(v) => `${v}`}
                />
              </div>
            ) : (
              <Checkbox
                label={t("editorExport.transparent")}
                checked={o.transparent}
                onCheckedChange={(transparent) => set({ transparent })}
              />
            )}
            {o.format === "webp" && <p className="t-meta fg-3">{t("editorExport.webpHint")}</p>}
          </>
        )}
      </div>
    </Dialog>
  );
}
