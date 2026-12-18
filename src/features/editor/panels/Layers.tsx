import { useEffect, useRef, useState, type DragEvent, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronRight,
  CornerLeftDown,
  Copy,
  Eye,
  EyeOff,
  Folder,
  ImagePlus,
  Lock,
  LockOpen,
  MoreHorizontal,
  Plus,
  Shapes,
  SlidersHorizontal,
  SquareDashed,
  Trash2,
  Type,
  Upload,
  Sparkles,
} from "lucide-react";
import {
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
  Select,
  Slider,
  cx,
} from "../../../components";
import type { TKey } from "../../../i18n";
import { BLEND_MODES, type BlendMode } from "../compositor/blend";
import { ADJUSTMENT_TYPES } from "../adjustments";
import { findLayer, flatten, locate, moveLayer, updateLayer, type Layer } from "../document";
import { useEd } from "../store";
import type { Ctx } from "../actions";
import * as act from "../actions";
import { maskId } from "../pixels";

const KIND_ICON = {
  raster: null,
  generative: <Sparkles />,
  adjustment: <SlidersHorizontal />,
  text: <Type />,
  shape: <Shapes />,
  group: <Folder />,
} as const;

/** A small live picture of a layer's (or mask's) pixels. */
function Thumb({ c, k, tick }: { c: Ctx; k: string; tick: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const src = c.pixels.canvas(k);
    const el = ref.current;
    if (!el || !src) return;
    const s = 28 / Math.max(src.width, src.height);
    el.width = Math.max(1, Math.round(src.width * s));
    el.height = Math.max(1, Math.round(src.height * s));
    const g = el.getContext("2d");
    g?.clearRect(0, 0, el.width, el.height);
    g?.drawImage(src, 0, 0, el.width, el.height);
  }, [c, k, tick]);
  return <canvas ref={ref} className="edp-thumb" aria-hidden />;
}

export function LayersPanel({
  c,
  onImport,
}: {
  c: Ctx;
  onImport: (from: "library" | "file") => void;
}) {
  const { t } = useTranslation();
  const store = c.store;
  const doc = useEd(store, (s) => s.doc);
  const picked = useEd(store, (s) => s.picked);
  const active = useEd(store, (s) => s.active);
  const target = useEd(store, (s) => s.target);
  const tick = useEd(store, (s) => s.pixelTick);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; where: "above" | "below" | "into" } | null>(null);
  const dragId = useRef<string | null>(null);
  const l = findLayer(doc.layers, active);
  const rows = flatten(doc.layers);

  const patch = (id: string, fn: (l: Layer) => Layer, label: string, key: string | null = null) =>
    store.commit(updateLayer(store.s.doc, id, fn), label, key);

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    const id = dragId.current;
    dragId.current = null;
    setDrop(null);
    if (!id || !drop || drop.id === id) return;
    const at = locate(store.s.doc.layers, drop.id);
    if (!at) return;
    const target = findLayer(store.s.doc.layers, drop.id);
    let next = store.s.doc;
    if (drop.where === "into" && target?.kind === "group")
      next = moveLayer(next, id, target.id, target.children.length);
    else
      next = moveLayer(
        next,
        id,
        at.parent?.id ?? null,
        at.index + (drop.where === "above" ? 1 : 0),
      );
    if (next !== store.s.doc) store.commit(next, "reorder");
  };

  const over = (e: DragEvent, row: Layer) => {
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    const where = row.kind === "group" && y > 0.3 && y < 0.7 ? "into" : y < 0.5 ? "above" : "below";
    if (drop?.id !== row.id || drop.where !== where) setDrop({ id: row.id, where });
  };

  const click = (e: MouseEvent, id: string) =>
    store.pick(id, e.metaKey || e.ctrlKey || e.shiftKey ? "toggle" : "only");

  return (
    <section className="edp-layers" aria-label={t("editorPro.layers")}>
      {l && (
        <div className="edp-layer-props">
          <Select
            compact
            aria-label={t("editorPro.blend")}
            value={l.blend}
            onValueChange={(v) => patch(l.id, (x) => ({ ...x, blend: v as BlendMode }), "blend")}
            options={BLEND_MODES.map((m) => ({
              value: m,
              label: t(`editorPro.blendMode.${m}` as TKey),
            }))}
          />
          <div className="edp-opacity">
            <span className="t-meta fg-2">{t("editorPro.opacity")}</span>
            <Slider
              aria-label={t("editorPro.opacity")}
              value={Math.round(l.opacity * 100)}
              min={0}
              max={100}
              format={(v) => `${v}%`}
              onValueChange={(v) =>
                patch(l.id, (x) => ({ ...x, opacity: v / 100 }), "opacity", `opacity:${l.id}`)
              }
              onValueCommit={() => store.seal()}
            />
          </div>
        </div>
      )}
      <ul
        className="edp-layer-list"
        role="listbox"
        aria-label={t("editorPro.layers")}
        aria-multiselectable
        onDragLeave={() => setDrop(null)}
      >
        {rows.map(({ layer: x, depth }) => (
          <li
            key={x.id}
            role="option"
            aria-selected={picked.includes(x.id)}
            className={cx(
              "edp-layer",
              picked.includes(x.id) && "is-picked",
              x.id === active && "is-active",
              !x.visible && "is-hidden",
              drop?.id === x.id && `is-drop-${drop.where}`,
            )}
            style={{ paddingLeft: 6 + depth * 14 }}
            draggable={renaming !== x.id}
            onDragStart={(e) => {
              dragId.current = x.id;
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", x.id);
            }}
            onDragOver={(e) => over(e, x)}
            onDrop={onDrop}
            onClick={(e) => click(e, x.id)}
          >
            <button
              type="button"
              className="edp-icon-btn"
              aria-label={t(x.visible ? "editorPro.hide" : "editorPro.show")}
              onClick={(e) => {
                e.stopPropagation();
                patch(x.id, (y) => ({ ...y, visible: !y.visible }), "visibility");
              }}
            >
              {x.visible ? <Eye /> : <EyeOff />}
            </button>
            {x.kind === "group" ? (
              <button
                type="button"
                className="edp-icon-btn"
                aria-label={t(x.collapsed ? "editorPro.expand" : "editorPro.collapse")}
                onClick={(e) => {
                  e.stopPropagation();
                  store.set({
                    doc: updateLayer(store.s.doc, x.id, (y) =>
                      y.kind === "group" ? { ...y, collapsed: !y.collapsed } : y,
                    ),
                  });
                }}
              >
                {x.collapsed ? <ChevronRight /> : <ChevronDown />}
              </button>
            ) : null}
            {x.clip && <CornerLeftDown className="edp-clip" aria-label={t("editorPro.clipped")} />}
            <span
              className={cx(
                "edp-layer-thumb",
                x.id === active && target === "content" && "is-target",
              )}
              onClick={(e) => {
                e.stopPropagation();
                store.pick(x.id);
              }}
            >
              {x.kind === "raster" ||
              x.kind === "generative" ||
              x.kind === "text" ||
              x.kind === "shape" ? (
                <Thumb c={c} k={x.id} tick={tick} />
              ) : (
                KIND_ICON[x.kind]
              )}
            </span>
            {x.mask && (
              <span
                role="button"
                tabIndex={-1}
                aria-label={t("editorPro.editMask")}
                className={cx(
                  "edp-layer-thumb is-mask",
                  x.id === active && target === "mask" && "is-target",
                  !x.mask.enabled && "is-off",
                )}
                onClick={(e) => {
                  e.stopPropagation();
                  store.set({ picked: [x.id], active: x.id, target: "mask" });
                }}
              >
                <Thumb c={c} k={maskId(x.id)} tick={tick} />
              </span>
            )}
            {renaming === x.id ? (
              <input
                className="edp-rename"
                autoFocus
                defaultValue={x.name}
                aria-label={t("editorPro.rename")}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") e.currentTarget.blur();
                  if (e.key === "Escape") setRenaming(null);
                }}
                onBlur={(e) => {
                  const name = e.currentTarget.value.trim();
                  setRenaming(null);
                  if (name && name !== x.name) patch(x.id, (y) => ({ ...y, name }), "rename");
                }}
              />
            ) : (
              <span
                className="edp-layer-name"
                onDoubleClick={() => setRenaming(x.id)}
                title={x.name}
              >
                {x.name || t(`editorPro.kind.${x.kind}` as TKey)}
              </span>
            )}
            <button
              type="button"
              className={cx("edp-icon-btn", !x.locked && "is-quiet")}
              aria-label={t(x.locked ? "editorPro.unlock" : "editorPro.lock")}
              onClick={(e) => {
                e.stopPropagation();
                patch(x.id, (y) => ({ ...y, locked: !y.locked }), "lock");
              }}
            >
              {x.locked ? <Lock /> : <LockOpen />}
            </button>
          </li>
        ))}
      </ul>
      <div className="edp-layer-actions">
        <Menu>
          <MenuTrigger asChild>
            <IconButton size="sm" label={t("editorPro.addLayer")} icon={<Plus />} />
          </MenuTrigger>
          <MenuContent>
            <MenuItem icon={<Plus />} onSelect={() => act.addEmptyRaster(c)}>
              {t("editorPro.newLayer")}
            </MenuItem>
            <MenuItem
              icon={<Type />}
              onSelect={() =>
                act.addText(
                  c,
                  store.s.doc.width / 2,
                  store.s.doc.height / 2,
                  t("editorPro.defaultText"),
                )
              }
            >
              {t("editorPro.newText")}
            </MenuItem>
            <MenuItem
              icon={<Shapes />}
              onSelect={() => {
                const { width: W, height: H } = store.s.doc;
                act.addShape(c, { x: W * 0.3, y: H * 0.3, w: W * 0.4, h: H * 0.4 }, "rect");
              }}
            >
              {t("editorPro.newShape")}
            </MenuItem>
            <MenuItem icon={<Folder />} onSelect={() => act.addGroup(c)}>
              {t("editorPro.newGroup")}
            </MenuItem>
            <MenuItem icon={<ImagePlus />} onSelect={() => onImport("library")}>
              {t("editorPro.fromLibrary")}
            </MenuItem>
            <MenuItem icon={<Upload />} onSelect={() => onImport("file")}>
              {t("editorPro.fromFile")}
            </MenuItem>
            <MenuSeparator />
            <MenuLabel>{t("editorPro.adjustmentLayer")}</MenuLabel>
            {ADJUSTMENT_TYPES.map((a) => (
              <MenuItem
                key={a}
                icon={<SlidersHorizontal />}
                onSelect={() => act.addAdjustment(c, a)}
              >
                {t(`editorPro.adjustment.${a}` as TKey)}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
        <IconButton
          size="sm"
          label={t("editorPro.addMask")}
          icon={<SquareDashed />}
          disabled={!l || !!l.mask}
          onClick={() => act.addMask(c)}
        />
        <IconButton
          size="sm"
          label={t("editorPro.duplicate")}
          icon={<Copy />}
          disabled={!picked.length}
          onClick={() => act.duplicatePicked(c)}
        />
        <IconButton
          size="sm"
          label={t("editorPro.delete")}
          icon={<Trash2 />}
          disabled={!picked.length}
          onClick={() => act.deletePicked(c)}
        />
        <Menu>
          <MenuTrigger asChild>
            <IconButton size="sm" label={t("editorPro.more")} icon={<MoreHorizontal />} />
          </MenuTrigger>
          <MenuContent>
            <MenuItem
              disabled={!l}
              onSelect={() => l && patch(l.id, (x) => ({ ...x, clip: !x.clip }), "clip")}
            >
              {t(l?.clip ? "editorPro.unclip" : "editorPro.clip")}
            </MenuItem>
            <MenuItem disabled={!act.canMergeDown(doc, active)} onSelect={() => act.mergeDown(c)}>
              {t("editorPro.mergeDown")}
            </MenuItem>
            <MenuItem disabled={!act.canRasterize(l)} onSelect={() => act.rasterizeActive(c)}>
              {t("editorPro.rasterize")}
            </MenuItem>
            <MenuItem onSelect={() => act.addGroup(c)}>{t("editorPro.groupLayers")}</MenuItem>
            <MenuItem disabled={l?.kind !== "group"} onSelect={() => act.ungroupActive(c)}>
              {t("editorPro.ungroup")}
            </MenuItem>
            <MenuSeparator />
            <MenuItem onSelect={() => act.flattenAll(c)}>{t("editorPro.flatten")}</MenuItem>
          </MenuContent>
        </Menu>
      </div>
    </section>
  );
}
