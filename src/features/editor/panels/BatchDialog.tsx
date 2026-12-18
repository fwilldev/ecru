/**
 * Batch: the open document's top-level adjustment layers (LUTs included) applied to other images.
 * Each image gets its own document (its own source as background plus copies of the adjustment
 * layers), rendered by a separate compositor and saved like any editor result: a new asset with an
 * `edit` thread, reopenable as layers. Masks of the adjustment layers are not carried over (they
 * belong to this canvas).
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Loader2, Plus, X } from "lucide-react";
import {
  Button,
  Checkbox,
  Dialog,
  IconButton,
  Segmented,
  markFinished,
  toast,
} from "../../../components";
import { actions, findAsset, getState } from "../../../data/store";
import { toAsset } from "../../../data/live";
import { AssetPicker, fullOf, thumbOf } from "../../references/common";
import { Compositor } from "../compositor/compositor";
import {
  cloneLayer,
  newDocument,
  newId,
  serializeDocument,
  type AdjustmentLayer,
  type EditorDocument,
} from "../document";
import { Pixels } from "../pixels";
import { loadSource } from "../renderer";
import { saveEdit } from "../save";
import { blobGet, blobPut, docPut, docSaved } from "../storage";
import type { Ctx } from "../actions";
import { DOC_MAX } from "../document";

type State = "pending" | "running" | "done" | "failed";

/** A new document on `asset` with copies of `adjust` (fresh ids, no masks) above its background. */
export function batchDocument(
  asset: string,
  w: number,
  h: number,
  adjust: AdjustmentLayer[],
): EditorDocument {
  const doc = newDocument(asset, w, h);
  const copies = adjust.map((l) => {
    const copy = cloneLayer(l, "") as AdjustmentLayer;
    delete copy.mask;
    return { ...copy, name: l.name };
  });
  return { ...doc, layers: [...doc.layers, ...copies] };
}

async function runOne(
  from: string,
  asset: string,
  adjust: AdjustmentLayer[],
  format: "image/png" | "image/jpeg",
  name: string,
) {
  const comp = new Compositor(document.createElement("canvas"));
  try {
    const src = fullOf(asset) ?? `media://asset/${asset}`;
    const { bitmap } = await loadSource(src, Math.min(DOC_MAX, comp.maxTexture));
    const [w, h] = [bitmap.width, bitmap.height];
    bitmap.close();
    const docId = newId();
    const doc = batchDocument(asset, w, h, adjust);
    for (const l of adjust)
      if (l.adjust.type === "lut" && l.adjust.ref && "file" in l.adjust.ref)
        await blobPut(docId, l.adjust.ref.file, await blobGet(from, l.adjust.ref.file));
    const pixels = new Pixels(comp, docId);
    await pixels.sync(doc);
    const canvas = comp.exportCanvas(doc);
    const blob = await new Promise<Blob>((ok, fail) =>
      canvas.toBlob((b) => (b ? ok(b) : fail(new Error("encode"))), format, 0.95),
    );
    canvas.width = canvas.height = 0;
    if (getState().scenario !== "live") return;
    await docPut(docId, asset, serializeDocument(doc));
    const project = getState().project;
    const item = await saveEdit(blob, { sourceId: asset, recipe: null, doc: docId, project, name });
    await docSaved(docId, item.id);
    const made = toAsset(item, [], project);
    markFinished([made.id]);
    actions.addAssets([made]);
  } finally {
    comp.dispose();
  }
}

export function BatchDialog({ c, open, onClose }: { c: Ctx; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const adjust = c.store.s.doc.layers.filter((l): l is AdjustmentLayer => l.kind === "adjustment");
  const [off, setOff] = useState<string[]>([]);
  const [ids, setIds] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  const [format, setFormat] = useState<"image/png" | "image/jpeg">("image/jpeg");
  const [states, setStates] = useState<Record<string, State>>({});
  const running = Object.values(states).includes("running");
  const chosen = adjust.filter((l) => !off.includes(l.id));

  const run = async () => {
    const live = getState().scenario === "live";
    let failed = 0;
    for (const id of ids) {
      setStates((s) => ({ ...s, [id]: "running" }));
      try {
        await runOne(
          c.store.s.docId,
          id,
          chosen,
          format,
          t("editorBatch.assetName", { name: findAsset(id)?.modelName ?? "" }),
        );
        setStates((s) => ({ ...s, [id]: "done" }));
      } catch (e) {
        failed++;
        setStates((s) => ({ ...s, [id]: "failed" }));
        toast({ tone: "err", title: t("editorBatch.failed"), description: String(e) });
      }
    }
    toast({
      tone: failed ? "err" : live ? "ok" : "info",
      title: t("editorBatch.finished", { count: ids.length - failed }),
      description: live ? undefined : t("prototype.notWired"),
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && !running && onClose()}
      title={t("editorBatch.title")}
      description={t("editorBatch.body")}
      footer={
        <Button
          variant="primary"
          loading={running}
          disabled={running || !ids.length || !chosen.length}
          onClick={() => void run()}
        >
          {t("editorBatch.run", { count: ids.length })}
        </Button>
      }
    >
      <div className="edp-batch">
        <span className="t-label">{t("editorBatch.layers")}</span>
        {adjust.length ? (
          adjust.map((l) => (
            <Checkbox
              key={l.id}
              label={l.name || t(`editorPro.adjustment.${l.adjust.type}`)}
              checked={!off.includes(l.id)}
              onCheckedChange={(v) =>
                setOff((o) => (v ? o.filter((x) => x !== l.id) : [...o, l.id]))
              }
            />
          ))
        ) : (
          <p className="t-meta fg-3">{t("editorBatch.noLayers")}</p>
        )}
        {adjust.some((l) => l.mask) && (
          <p className="t-meta fg-3">{t("editorBatch.masksDropped")}</p>
        )}
        <span className="t-label">{t("editorBatch.images")}</span>
        <div className="edp-batch-list">
          {ids.map((id) => (
            <div key={id} className="edp-batch-item">
              {thumbOf(id) ? <img src={thumbOf(id)} alt="" /> : <span />}
              <span className="t-meta">{findAsset(id)?.modelName ?? id}</span>
              {states[id] === "running" && (
                <Loader2 className="spin" aria-label={t("editorBatch.running")} />
              )}
              {states[id] === "done" && <Check aria-label={t("editorBatch.done")} />}
              {states[id] === "failed" && <X aria-label={t("editorBatch.failed")} />}
              {!states[id] && (
                <IconButton
                  size="sm"
                  label={t("editorBatch.remove")}
                  icon={<X />}
                  onClick={() => setIds((x) => x.filter((y) => y !== id))}
                />
              )}
            </div>
          ))}
        </div>
        <div className="edp-row">
          <Button
            size="sm"
            variant="ghost"
            icon={<Plus />}
            disabled={running}
            onClick={() => setPicking(true)}
          >
            {t("editorBatch.add")}
          </Button>
          <Segmented
            aria-label={t("editorExport.format")}
            value={format}
            onValueChange={(v) => setFormat(v as typeof format)}
            options={[
              { value: "image/jpeg", label: t("editorExport.formats.jpg") },
              { value: "image/png", label: t("editorExport.formats.png") },
            ]}
          />
        </div>
      </div>
      <AssetPicker
        open={picking}
        onOpenChange={setPicking}
        onPick={(picked) => {
          setPicking(false);
          setIds((x) => [...x, ...picked.filter((p) => !x.includes(p))]);
        }}
      />
    </Dialog>
  );
}
