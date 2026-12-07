import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Columns2,
  Crop as CropIcon,
  Eye,
  FlipHorizontal2,
  FlipVertical2,
  ListRestart,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  SlidersHorizontal,
  Undo2,
  X,
} from "lucide-react";
import {
  Button,
  Dialog,
  EmptyState,
  IconButton,
  Section,
  Select,
  Skeleton,
  Slider,
  cx,
  markFinished,
  toast,
} from "../../components";
import type { TKey } from "../../i18n";
import { mediaOf } from "../../data/assets";
import { toAsset } from "../../data/live";
import { actions, findAsset, getState, useStudio } from "../../data/store";
import { useShortcut } from "../../shortcuts/registry";
import {
  aspectRatioN,
  dragCrop,
  fitAspect,
  flipCrop,
  orientedSize,
  outputSize,
  turnCrop,
  type Handle,
} from "./geometry";
import { edit, history, redo, seal, undo, type History } from "./history";
import { PRESETS, activePreset, presetAdjust } from "./presets";
import {
  ADJUST,
  ASPECTS,
  FULL_CROP,
  clampAdjust,
  defaultAdjust,
  defaultRecipe,
  isDefaultRecipe,
  type AdjustDef,
  type AdjustGroup,
  type AspectId,
  type Recipe,
} from "./recipe";
import { Renderer, WORK_MAX, exportImage, loadSource, renderThumbs } from "./renderer";
import { EDIT_FIELD, exportType, saveEdit, storedRecipe } from "./save";
import "./editor.css";

/* Open state lives here, not in the studio store: the editor is a self-contained overlay. */
interface Session {
  /** The image whose pixels are edited (the original when an edit is reopened). */
  sourceId: string;
  recipe: Recipe;
  reopened: boolean;
}

let session: Session | null = null;
const listeners = new Set<() => void>();
const setSession = (s: Session | null) => {
  session = s;
  for (const l of listeners) l();
};
const useSession = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => session,
  );

export const canAdjust = (id: string | null) => {
  const a = findAsset(id);
  return !!a && a.kind === "image" && a.status === "done";
};

/** Opens the editor; an earlier edit reopens on its original with the stored recipe. */
export async function openEditor(id: string) {
  const a = findAsset(id);
  if (!a || !canAdjust(id)) return;
  const source = a.refs.find((r) => r.field === EDIT_FIELD)?.assetId;
  const recipe = getState().scenario === "live" ? await storedRecipe(id).catch(() => null) : null;
  if (recipe && source && canAdjust(source)) {
    setSession({ sourceId: source, recipe, reopened: true });
  } else {
    setSession({ sourceId: id, recipe: defaultRecipe(), reopened: false });
  }
}

/** Mounted once in the app: the `E` shortcut and the overlay. */
export function EditorHost() {
  const s = useSession();
  const selected = useStudio((st) => st.selected);
  const adjustable = useStudio(() => canAdjust(selected));
  useShortcut("asset.adjust", () => selected && void openEditor(selected), !s && adjustable);
  return s ? <Editor key={s.sourceId} session={s} /> : null;
}

const GROUPS: AdjustGroup[] = ["light", "color", "detail", "effects"];
const THUMB = 96;

type Loaded =
  | { state: "loading" }
  | { state: "error"; message: string }
  | {
      state: "ready";
      bitmap: ImageBitmap;
      original: [number, number];
      thumbs: string[];
    };

function Editor({ session: s }: { session: Session }) {
  const { t } = useTranslation();
  const asset = findAsset(s.sourceId);
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<Renderer | null>(null);
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [h, setH] = useState<History<Recipe>>(() => history(s.recipe));
  const [mode, setMode] = useState<"adjust" | "crop">("adjust");
  const [compare, setCompare] = useState(false);
  const [split, setSplit] = useState<number | null>(null);
  const [box, setBox] = useState<[number, number]>([0, 0]);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const recipe = h.present;

  const close = () => setSession(null);
  const cancel = () => (h.past.length ? setConfirm(true) : close());

  useEffect(() => root.current?.focus(), []);

  // Load the source once: GL context, texture, preset thumbnails.
  useEffect(() => {
    if (!asset || !canvas.current) return;
    const el = canvas.current;
    let gone = false;
    let r: Renderer | null = null;
    void (async () => {
      try {
        r = new Renderer(el);
      } catch {
        if (!gone) setLoaded({ state: "error", message: t("editor.noWebgl") });
        return;
      }
      renderer.current = r;
      try {
        const max = Math.min(WORK_MAX, r.maxTexture);
        const { bitmap, original } = await loadSource(mediaOf(asset).full, max);
        if (gone) return bitmap.close();
        r.setSource(bitmap);
        const k = THUMB / Math.max(bitmap.width, bitmap.height);
        const small = await createImageBitmap(bitmap, {
          resizeWidth: Math.max(1, Math.round(bitmap.width * k)),
          resizeHeight: Math.max(1, Math.round(bitmap.height * k)),
          premultiplyAlpha: "none",
        });
        const thumbs = renderThumbs(
          small,
          PRESETS.map((p) => ({ ...defaultRecipe(), adjust: presetAdjust(p) })),
          THUMB,
        );
        small.close();
        if (gone) return bitmap.close();
        setLoaded({ state: "ready", bitmap, original, thumbs });
      } catch (e) {
        if (!gone) setLoaded({ state: "error", message: String(e) });
      }
    })();
    return () => {
      gone = true;
      r?.dispose();
      renderer.current = null;
    };
    // The asset is fixed for the editor's lifetime (keyed by source id).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(
    () => () => {
      if (loaded.state === "ready") loaded.bitmap.close();
    },
    [loaded],
  );

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setBox([e.contentRect.width, e.contentRect.height]);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const ready = loaded.state === "ready";
  const srcW = ready ? loaded.bitmap.width : 1;
  const srcH = ready ? loaded.bitmap.height : 1;
  const [ow, oh] = orientedSize(srcW, srcH, recipe.geometry.rotate);
  const shownCrop = mode === "crop" ? FULL_CROP : recipe.geometry.crop;
  const [outW, outH] = outputSize(srcW, srcH, { ...recipe.geometry, crop: shownCrop });
  const fit = Math.min(box[0] / outW, box[1] / outH);
  const cssW = Math.max(1, Math.floor(outW * fit));
  const cssH = Math.max(1, Math.floor(outH * fit));

  useEffect(() => {
    const r = renderer.current;
    if (!ready || !r || !box[0]) return;
    const dpr = window.devicePixelRatio || 1;
    const id = requestAnimationFrame(() =>
      r.draw(recipe, {
        width: Math.round(cssW * dpr),
        height: Math.round(cssH * dpr),
        split: compare ? 1 : (split ?? 0),
        crop: shownCrop,
      }),
    );
    return () => cancelAnimationFrame(id);
  }, [ready, recipe, cssW, cssH, compare, split, shownCrop, box]);

  const change = useCallback((next: Recipe, key: string | null = null) => {
    setH((prev) => edit(prev, next, key));
  }, []);
  const commit = useCallback(() => setH(seal), []);

  const setAdjust = (d: AdjustDef, v: number, key: string | null) =>
    change({ ...recipe, adjust: { ...recipe.adjust, [d.key]: clampAdjust(d.key, v) } }, key);

  const geom = (patch: Partial<Recipe["geometry"]>) =>
    change({ ...recipe, geometry: { ...recipe.geometry, ...patch } });

  const rotate = (dir: 1 | -1) => {
    const g = recipe.geometry;
    const next = ((g.rotate + dir * 90 + 360) % 360) as Recipe["geometry"]["rotate"];
    const [nw, nh] = orientedSize(srcW, srcH, next);
    geom({ rotate: next, crop: fitAspect(turnCrop(g.crop, dir), aspectRatioN(g.aspect, nw, nh)) });
  };

  const setAspect = (aspect: AspectId) =>
    geom({
      aspect,
      crop: fitAspect(
        aspect === "free" ? recipe.geometry.crop : FULL_CROP,
        aspectRatioN(aspect, ow, oh),
      ),
    });

  const reset = () => change(defaultRecipe());

  const save = async () => {
    if (!ready || !asset) return;
    if (getState().scenario !== "live") {
      toast({ tone: "info", title: t("editor.save"), description: t("prototype.notWired") });
      return;
    }
    setSaving(true);
    try {
      const blob = await exportImage(loaded.bitmap, recipe, exportType(asset.file.format));
      const project = getState().project;
      const item = await saveEdit(blob, {
        sourceId: asset.id,
        recipe,
        project,
        name: t("editor.assetName", { name: asset.modelName }),
      });
      const made = toAsset(item, [], project);
      markFinished([made.id]);
      actions.addAssets([made]);
      toast({ tone: "ok", title: t("editor.saved") });
      close();
    } catch (e) {
      toast({ tone: "err", title: t("editor.saveFailed"), description: String(e) });
      setSaving(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The editor is modal: app shortcuts below it (timeline, Inspector) must not fire.
    e.stopPropagation();
    const mod = e.metaKey || e.ctrlKey;
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      setH(e.shiftKey ? redo : undo);
    } else if (mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      setH(redo);
    } else if (mod && e.key === "Enter") {
      e.preventDefault();
      void save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (mode === "crop") setMode("adjust");
      else cancel();
    } else if (e.key === "\\" && !typing && !e.repeat) {
      setCompare(true);
    }
  };

  const dragSplit = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget.parentElement;
    if (!el) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = el.getBoundingClientRect();
    const move = (ev: PointerEvent) =>
      setSplit(Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width)));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  if (!asset) return null;
  const notice =
    ready && Math.max(...loaded.original) > Math.max(srcW, srcH)
      ? t("editor.downscaled", {
          w: srcW,
          h: srcH,
          ow: loaded.original[0],
          oh: loaded.original[1],
        })
      : null;
  const preset = activePreset(recipe.adjust);
  const hold = {
    onPointerDown: () => setCompare(true),
    onPointerUp: () => setCompare(false),
    onPointerLeave: () => setCompare(false),
  };

  return (
    <div
      ref={root}
      className="editor"
      role="dialog"
      aria-modal
      aria-label={t("editor.title")}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onKeyUp={(e) => e.key === "\\" && setCompare(false)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setCompare(false)}
    >
      <div className="ed-head">
        <h2 className="t-panel">{t("editor.title")}</h2>
        <span className="t-mono fg-3 ed-size">
          {t("editor.size", {
            w: outputSize(srcW, srcH, recipe.geometry)[0],
            h: outputSize(srcW, srcH, recipe.geometry)[1],
          })}
        </span>
        <span className="ed-sep" />
        <IconButton
          label={t("editor.crop")}
          icon={<CropIcon />}
          active={mode === "crop"}
          disabled={!ready}
          onClick={() => setMode((m) => (m === "crop" ? "adjust" : "crop"))}
        />
        <IconButton
          label={t("editor.rotateLeft")}
          icon={<RotateCcw />}
          disabled={!ready}
          onClick={() => rotate(-1)}
        />
        <IconButton
          label={t("editor.rotateRight")}
          icon={<RotateCw />}
          disabled={!ready}
          onClick={() => rotate(1)}
        />
        <IconButton
          label={t("editor.flipH")}
          icon={<FlipHorizontal2 />}
          disabled={!ready}
          onClick={() =>
            geom({ flipH: !recipe.geometry.flipH, crop: flipCrop(recipe.geometry.crop, "h") })
          }
        />
        <IconButton
          label={t("editor.flipV")}
          icon={<FlipVertical2 />}
          disabled={!ready}
          onClick={() =>
            geom({ flipV: !recipe.geometry.flipV, crop: flipCrop(recipe.geometry.crop, "v") })
          }
        />
        <span className="ed-sep" />
        <IconButton
          label={t("editor.undo")}
          icon={<Undo2 />}
          disabled={!h.past.length}
          onClick={() => setH(undo)}
        />
        <IconButton
          label={t("editor.redo")}
          icon={<Redo2 />}
          disabled={!h.future.length}
          onClick={() => setH(redo)}
        />
        <span className="ed-sep" />
        <IconButton
          label={t("editor.compare")}
          icon={<Eye />}
          active={compare}
          disabled={!ready || mode === "crop"}
          {...hold}
        />
        <IconButton
          label={t("editor.split")}
          icon={<Columns2 />}
          active={split !== null}
          disabled={!ready || mode === "crop"}
          onClick={() => setSplit((v) => (v === null ? 0.5 : null))}
        />
        <IconButton
          label={t("editor.resetAll")}
          icon={<ListRestart />}
          disabled={isDefaultRecipe(recipe)}
          onClick={reset}
        />
        <span className="ed-grow" />
        <Button variant="ghost" icon={<X />} onClick={cancel}>
          {t("common.cancel")}
        </Button>
        <Button
          variant="primary"
          icon={<Save />}
          loading={saving}
          disabled={!ready || saving}
          keys="mod+enter"
          onClick={() => void save()}
        >
          {t("editor.save")}
        </Button>
      </div>

      <div className="ed-stage" ref={stage}>
        {loaded.state === "error" ? (
          <EmptyState
            compact
            error
            icon={<SlidersHorizontal />}
            title={t("editor.loadFailed")}
            body={loaded.message}
          />
        ) : (
          <div
            className={cx("ed-canvas", !ready && "is-loading")}
            style={{ width: cssW, height: cssH }}
          >
            <canvas
              ref={canvas}
              style={{ width: cssW, height: cssH }}
              aria-label={t("editor.preview")}
            />
            {!ready && <Skeleton width={cssW || 320} height={cssH || 240} />}
            {ready && mode === "crop" && (
              <CropBox
                crop={recipe.geometry.crop}
                rn={aspectRatioN(recipe.geometry.aspect, ow, oh)}
                onChange={(crop) =>
                  change({ ...recipe, geometry: { ...recipe.geometry, crop } }, "crop")
                }
                onCommit={commit}
              />
            )}
            {ready && mode === "adjust" && split !== null && !compare && (
              <div className="ed-split" style={{ left: `${split * 100}%` }}>
                <div
                  className="ed-split-grip"
                  role="slider"
                  aria-label={t("editor.split")}
                  aria-valuenow={Math.round(split * 100)}
                  onPointerDown={dragSplit}
                />
                <span className="ed-split-label t-label">{t("editor.before")}</span>
              </div>
            )}
            {compare && <span className="ed-badge t-label">{t("editor.before")}</span>}
          </div>
        )}
      </div>

      <aside className="ed-panel">
        {notice && <p className="ed-notice t-meta">{notice}</p>}
        {s.reopened && <p className="ed-notice t-meta">{t("editor.reopened")}</p>}
        {mode === "crop" ? (
          <Section label={t("editor.crop")}>
            <div className="ed-field">
              <span className="t-meta fg-2">{t("editor.aspect")}</span>
              <Select
                value={recipe.geometry.aspect}
                onValueChange={(v) => setAspect(v as AspectId)}
                options={ASPECTS.map((a) => ({
                  value: a,
                  label: t(`editor.aspects.${a.replace(":", "x")}` as TKey),
                }))}
                aria-label={t("editor.aspect")}
              />
            </div>
            <SliderRow
              label={t("editor.straighten")}
              value={recipe.geometry.straighten}
              min={-45}
              max={45}
              step={0.1}
              format={(v) => `${v.toFixed(1)}°`}
              onChange={(v, live) =>
                change(
                  { ...recipe, geometry: { ...recipe.geometry, straighten: v } },
                  live ? "straighten" : null,
                )
              }
              onCommit={commit}
              onReset={() => geom({ straighten: 0 })}
            />
            <div className="ed-actions">
              <Button
                variant="ghost"
                onClick={() => geom({ crop: { ...FULL_CROP }, aspect: "free", straighten: 0 })}
              >
                {t("editor.resetCrop")}
              </Button>
              <Button onClick={() => setMode("adjust")}>{t("editor.doneCrop")}</Button>
            </div>
          </Section>
        ) : (
          <>
            <Section label={t("editor.presetsTitle")}>
              <div className="ed-presets">
                {PRESETS.map((p, i) => (
                  <button
                    key={p.id}
                    type="button"
                    className={cx("ed-preset", preset === p.id && "is-on")}
                    aria-pressed={preset === p.id}
                    disabled={!ready}
                    onClick={() => change({ ...recipe, adjust: presetAdjust(p) })}
                  >
                    {ready && loaded.thumbs[i] ? (
                      <img src={loaded.thumbs[i]} alt="" />
                    ) : (
                      <Skeleton width={THUMB} height={THUMB * 0.66} />
                    )}
                    <span className="t-meta">{t(`editor.presets.${p.id}` as TKey)}</span>
                  </button>
                ))}
              </div>
            </Section>
            {GROUPS.map((g) => (
              <Section
                key={g}
                label={t(`editor.groups.${g}`)}
                aux={
                  <button
                    type="button"
                    className="ed-link t-meta"
                    disabled={ADJUST.filter((d) => d.group === g).every(
                      (d) => recipe.adjust[d.key] === d.default,
                    )}
                    onClick={() => {
                      const def = defaultAdjust();
                      const adjust = { ...recipe.adjust };
                      for (const d of ADJUST) if (d.group === g) adjust[d.key] = def[d.key];
                      change({ ...recipe, adjust });
                    }}
                  >
                    {t("editor.reset")}
                  </button>
                }
              >
                {ADJUST.filter((d) => d.group === g).map((d) => (
                  <SliderRow
                    key={d.key}
                    label={t(`editor.adjust.${d.key}`)}
                    value={recipe.adjust[d.key]}
                    min={d.min}
                    max={d.max}
                    step={d.step}
                    disabled={!ready}
                    format={
                      d.key === "exposure"
                        ? (v) => `${v > 0 ? "+" : ""}${v.toFixed(2)}`
                        : (v) => `${v > 0 && d.min < 0 ? "+" : ""}${v}`
                    }
                    onChange={(v, live) => setAdjust(d, v, live ? d.key : null)}
                    onCommit={commit}
                    onReset={() => setAdjust(d, d.default, null)}
                  />
                ))}
              </Section>
            ))}
          </>
        )}
      </aside>

      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t("editor.discardTitle")}
        description={t("editor.discardBody")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(false)}>
              {t("editor.keepEditing")}
            </Button>
            <Button variant="danger" onClick={close}>
              {t("editor.discard")}
            </Button>
          </>
        }
      />
    </div>
  );
}

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  disabled,
  format,
  onChange,
  onCommit,
  onReset,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  disabled?: boolean;
  format: (v: number) => string;
  /** `live`: part of a drag that collapses into one undo step until `onCommit`. */
  onChange: (v: number, live: boolean) => void;
  onCommit: () => void;
  onReset: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="ed-slider" onDoubleClick={onReset} title={t("editor.resetHint")}>
      <span className="t-meta fg-2">{label}</span>
      <Slider
        value={value}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        aria-label={label}
        format={format}
        onValueChange={(v) => onChange(v, true)}
        onValueCommit={onCommit}
      />
    </div>
  );
}

const HANDLES: Handle[] = ["nw", "ne", "sw", "se"];

function CropBox({
  crop,
  rn,
  onChange,
  onCommit,
}: {
  crop: Recipe["geometry"]["crop"];
  rn: number | null;
  onChange: (c: Recipe["geometry"]["crop"]) => void;
  onCommit: () => void;
}) {
  const { t } = useTranslation();
  const start = (handle: Handle) => (e: ReactPointerEvent<HTMLElement>) => {
    e.stopPropagation();
    const frame = e.currentTarget.closest(".ed-canvas")?.getBoundingClientRect();
    if (!frame) return;
    const from = crop;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const move = (ev: PointerEvent) =>
      onChange(
        dragCrop(
          from,
          handle,
          (ev.clientX - x0) / frame.width,
          (ev.clientY - y0) / frame.height,
          rn,
        ),
      );
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      onCommit();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <div
      className="ed-crop"
      style={{
        left: `${crop.x * 100}%`,
        top: `${crop.y * 100}%`,
        width: `${crop.w * 100}%`,
        height: `${crop.h * 100}%`,
      }}
      onPointerDown={start("move")}
      aria-label={t("editor.crop")}
    >
      {HANDLES.map((hd) => (
        <span key={hd} className={`ed-crop-h ed-crop-${hd}`} onPointerDown={start(hd)} />
      ))}
    </div>
  );
}
