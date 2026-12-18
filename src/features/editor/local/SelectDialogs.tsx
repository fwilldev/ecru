/**
 * Select › Refine edge and Select › Depth range: dialogs that preview on the live selection (no
 * history step) and commit one step on Apply; Cancel restores the selection they started from.
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Checkbox, Dialog, Segmented, Slider, toast } from "../../../components";
import type { Ctx } from "../actions";
import * as act from "../actions";
import { allSel, isEmpty, selBounds, type Sel } from "../selection/selection";
import { addMaskedLayer, renderCrop, resizeCoverage } from "../ai/run";
import { cropCoverage } from "../ai/region";
import { ctx2d } from "../pixels";
import { embedKey } from "../tools/objectSelect";
import * as local from "./infer";
import { decontaminate, depthRange, refineSel } from "./refine";
import { DownloadButton } from "./ModelDownload";
import { useLocalModels } from "./models";

function Row({
  label,
  value,
  min,
  max,
  unit = "",
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  unit?: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="ed-slider">
      <span className="t-meta fg-2">{label}</span>
      <Slider
        aria-label={label}
        value={value}
        min={min}
        max={max}
        onValueChange={onChange}
        format={(v) => `${v}${unit}`}
      />
    </div>
  );
}

/** Keeps the selection the dialog opened with and previews `next` on the stage. */
function usePreview(c: Ctx, open: boolean) {
  const start = useRef<Sel | null>(null);
  useEffect(() => {
    if (open) start.current = c.store.s.sel;
  }, [open, c]);
  return {
    start: () => start.current,
    show: (sel: Sel | null) => c.store.set({ sel }),
    cancel: () => c.store.set({ sel: start.current }),
  };
}

export function RefineEdgeDialog({
  c,
  open,
  onClose,
  selectionOnly,
}: {
  c: Ctx;
  open: boolean;
  onClose: () => void;
  /** The Composer's mask mode: no layer output. */
  selectionOnly: boolean;
}) {
  const { t } = useTranslation();
  const [smooth, setSmooth] = useState(0);
  const [feather, setFeather] = useState(0);
  const [shift, setShift] = useState(0);
  const [output, setOutput] = useState<"selection" | "layer">("selection");
  const [clean, setClean] = useState(true);
  const pv = usePreview(c, open);

  useEffect(() => {
    const base = pv.start();
    if (!open || !base) return;
    const id = window.setTimeout(() => pv.show(refineSel(base, { smooth, feather, shift })), 60);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, smooth, feather, shift]);

  const close = () => {
    pv.cancel();
    onClose();
  };
  const apply = () => {
    const base = pv.start();
    if (!base) return close();
    const sel = refineSel(base, { smooth, feather, shift });
    if (output === "selection" || selectionOnly) {
      c.store.set({ sel: base });
      c.store.commitSel(sel, "refineEdge");
      return onClose();
    }
    const b = selBounds(sel);
    if (!b) return close();
    const crop = renderCrop(c, c.store.s.doc, b, false);
    const cov = cropCoverage(sel, b);
    if (clean) {
      const x = ctx2d(crop);
      const img = x.getImageData(0, 0, b.w, b.h);
      const clean = new Uint8ClampedArray(decontaminate(img.data, cov, b.w, b.h));
      x.putImageData(new ImageData(clean, b.w, b.h), 0, 0);
    }
    c.store.set({ sel: base });
    const top = c.store.s.doc.layers[c.store.s.doc.layers.length - 1]?.id ?? null;
    c.store.set({ active: top });
    addMaskedLayer(c, crop, cov, b, c.name("layer"), "refineEdge");
    onClose();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && close()}
      title={t("editorLocal.refineEdge")}
      description={t("editorLocal.refineEdgeHint")}
      footer={
        <Button variant="primary" onClick={apply}>
          {t("editorPro.apply")}
        </Button>
      }
    >
      <Row
        label={t("editorLocal.smooth")}
        value={smooth}
        min={0}
        max={20}
        unit=" px"
        onChange={setSmooth}
      />
      <Row
        label={t("editorLocal.feather")}
        value={feather}
        min={0}
        max={60}
        unit=" px"
        onChange={setFeather}
      />
      <Row
        label={t("editorLocal.shiftEdge")}
        value={shift}
        min={-40}
        max={40}
        unit=" px"
        onChange={setShift}
      />
      {!selectionOnly && (
        <Segmented
          aria-label={t("editorLocal.output")}
          value={output}
          onValueChange={(v) => setOutput(v as typeof output)}
          options={[
            { value: "selection", label: t("editorLocal.outputSelection") },
            { value: "layer", label: t("editorLocal.outputLayer") },
          ]}
        />
      )}
      {output === "layer" && !selectionOnly && (
        <Checkbox
          label={t("editorLocal.decontaminate")}
          checked={clean}
          onCheckedChange={setClean}
        />
      )}
    </Dialog>
  );
}

let depthCache: { key: string; plane: local.Plane } | null = null;

/** Depth of the composite at document size (255 = near), cached per document state. */
export async function depthOf(c: Ctx): Promise<Uint8Array> {
  const key = embedKey(c);
  const { width: W, height: H } = c.store.s.doc;
  if (depthCache?.key !== key) {
    const full = c.comp.exportCanvas(c.store.s.doc);
    const img = local.rgbaOf(full, local.SEND.depth);
    full.width = full.height = 0;
    depthCache = { key, plane: await local.depth(img) };
  }
  const p = depthCache.plane;
  return resizeCoverage(p.data, p.w, p.h, W, H);
}

export function DepthRangeDialog({
  c,
  open,
  onClose,
}: {
  c: Ctx;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const installed = useLocalModels((s) => !!s.list.find((m) => m.purpose === "depth")?.installed);
  const [depth, setDepth] = useState<Uint8Array | null>(null);
  const [failed, setFailed] = useState(false);
  const busy = !depth && !failed;
  const [near, setNear] = useState(100);
  const [far, setFar] = useState(60);
  const [soft, setSoft] = useState(10);
  const pv = usePreview(c, open);
  const layer = c.store.activeLayer();

  // The dialog remounts per opening (keyed), so the depth is computed once per opening.
  useEffect(() => {
    if (!open || !installed || depth || failed) return;
    depthOf(c).then(setDepth, (e: unknown) => {
      setFailed(true);
      toast({ tone: "err", title: t("editorLocal.depthFailed"), description: String(e) });
    });
  }, [open, installed, depth, failed, c, t]);

  const selOf = (d: Uint8Array): Sel => {
    const { width: w, height: h } = c.store.s.doc;
    return { w, h, data: depthRange(d, (far * 255) / 100, (near * 255) / 100, (soft * 255) / 100) };
  };
  useEffect(() => {
    if (!open || !depth) return;
    const id = window.setTimeout(() => pv.show(selOf(depth)), 60);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, depth, near, far, soft]);

  const close = () => {
    pv.cancel();
    onClose();
  };
  const select = () => {
    if (!depth) return;
    const sel = selOf(depth);
    c.store.set({ sel: pv.start() });
    c.store.commitSel(isEmpty(sel) ? null : sel, "depthRange");
    onClose();
  };
  const asMask = () => {
    if (!depth) return;
    const sel = selOf(depth);
    c.store.set({ sel: isEmpty(sel) ? allSel(sel.w, sel.h) : sel });
    act.addMask(c);
    onClose();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && close()}
      title={t("editorLocal.depthRange")}
      description={t("editorLocal.depthRangeHint")}
      footer={
        installed && (
          <>
            <Button
              variant="ghost"
              disabled={!depth || !layer || !!layer.mask || layer.kind === "adjustment"}
              title={t("editorLocal.depthMaskHint")}
              onClick={asMask}
            >
              {t("editorLocal.depthMask")}
            </Button>
            <Button variant="primary" disabled={!depth} onClick={select}>
              {t("editorLocal.select")}
            </Button>
          </>
        )
      }
    >
      {!installed ? (
        <div className="edp-row">
          <span className="t-meta fg-2">{t("editorLocal.depthNeedsModel")}</span>
          <DownloadButton id="depth-anything-v2-small" />
        </div>
      ) : busy ? (
        <p className="t-meta fg-2" role="status">
          {t("editorLocal.analysing")}
        </p>
      ) : (
        <>
          <Row
            label={t("editorLocal.near")}
            value={near}
            min={0}
            max={100}
            unit="%"
            onChange={setNear}
          />
          <Row
            label={t("editorLocal.far")}
            value={far}
            min={0}
            max={100}
            unit="%"
            onChange={setFar}
          />
          <Row
            label={t("editorLocal.softness")}
            value={soft}
            min={0}
            max={50}
            unit="%"
            onChange={setSoft}
          />
        </>
      )}
    </Dialog>
  );
}
