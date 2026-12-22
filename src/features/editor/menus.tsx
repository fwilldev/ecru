/**
 * What the editor's menus show: lists of command ids (`commands.ts`) for the menu bar, the stage, the
 * Layers panel and mask thumbnails, and the one renderer behind them. Entries that cannot run now
 * are disabled, not missing.
 */
import { useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuTrigger,
  MenuCheckboxItem,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  Popover,
} from "../../components";
import type { TKey } from "../../i18n";
import { COMMANDS, canRun, commandKey, commandLabel, runCommand, type CommandId } from "./commands";
import type { Ctx } from "./actions";
import { CROP_ASPECTS } from "./aspects";
import type { Layer } from "./document";
import { layersAt } from "./layerOps";
import { useEd, type EdState, type ToolId } from "./store";
import { BrushOptions } from "./panels/Tools";
import { brushKey } from "./tools/keys";
import { cssToDoc } from "./tools/view";

export type Entry =
  | CommandId
  | "-"
  | { label: TKey }
  | { sub: TKey; items: Entry[] }
  /** The layers under the pointer, by name. */
  | { layers: true };

const TRANSFORM: Entry = {
  sub: "editorMenu.transform",
  items: [
    "freeTransform",
    "distort",
    "perspective",
    "-",
    "rotateLeft",
    "rotateRight",
    "rotateHalf",
    "-",
    "flipH",
    "flipV",
  ],
};
const ALIGN: Entry[] = ["textLeft", "textCenter", "textRight"];

export const SELECTION_MENU: Entry[] = [
  "deselect",
  "reselect",
  "invertSelection",
  "-",
  "feather",
  "refineEdge",
  { sub: "editorMenu.modify", items: ["border", "smooth", "grow", "shrink"] },
  "saveAsMask",
  "-",
  "layerViaCopy",
  "layerViaCut",
  "fillDialog",
  "-",
  "copy",
  "cut",
  "paste",
  "freeTransform",
  "-",
  "generativeFill",
  "removeArea",
  "editWithAi",
];

export const CANVAS_MENU: Entry[] = [
  "selectAll",
  "reselect",
  "selectSubject",
  "colorRange",
  "paste",
  "-",
  { layers: true },
  "-",
  "fit",
  "actualSize",
  { sub: "editorView.menu", items: ["rulers", "grid", "guides", "snap"] },
  "-",
  "generativeExpand",
  "removeBackground",
];

const LAYER_COMMANDS: Entry[] = [
  "duplicate",
  "deleteLayer",
  "group",
  "mergeDown",
  "rasterize",
  "clip",
  "addMask",
  TRANSFORM,
  "-",
  "forward",
  "backward",
  "toFront",
  "toBack",
  "lock",
  "-",
  "harmonize",
];

export const MOVE_MENU: Entry[] = [{ layers: true }, "-", ...LAYER_COMMANDS];
const MOVE_SELECTED: Entry[] = ["deselect", "layerViaCopy", "layerViaCut", "-"];

export const TEXT_MENU: Entry[] = [
  "textCut",
  "textCopy",
  "textPaste",
  "textSelectAll",
  "-",
  "editText",
  "rasterize",
  "convertText",
  "-",
  ...ALIGN,
];
const TEXT_LAYER: Entry[] = ["editText", "convertText", "-"];

export const CROP_MENU: Entry[] = [
  "cropApply",
  "cropCancel",
  "cropReset",
  "-",
  { label: "editor.aspect" },
  // Not from commands.ts: that module may still be loading (import cycle through the workspace).
  ...CROP_ASPECTS.map((a) => `crop_${a}` as const),
];

export const LAYER_MENU: Entry[] = [
  "rename",
  ...LAYER_COMMANDS,
  "-",
  "layerViaCopy",
  "selectionFromAlpha",
  "ungroup",
  "mergeVisible",
  "flatten",
];

/** The "…" button under the list. */
export const LAYER_MORE_MENU: Entry[] = [
  "clip",
  "mergeDown",
  "rasterize",
  "group",
  "ungroup",
  "forward",
  "backward",
  "-",
  "mergeVisible",
  "flatten",
];

export const LAYERS_EMPTY_MENU: Entry[] = [
  "newLayer",
  "group",
  "layerViaCopy",
  "paste",
  "-",
  "mergeVisible",
  "flatten",
];

export const MASK_MENU: Entry[] = [
  "maskEnabled",
  "applyMask",
  "invertMask",
  "selectionFromMask",
  "-",
  "deleteMask",
];

/* Menu bar */

export const EDIT_MENU: Entry[] = [
  "undo",
  "redo",
  "-",
  "cut",
  "copy",
  "copyMerged",
  "paste",
  "-",
  "fillDialog",
  "fillFg",
  "fillBg",
  "-",
  "freeTransform",
  "distort",
  "perspective",
  "rotateLeft",
  "rotateRight",
  "rotateHalf",
  "flipH",
  "flipV",
];

export const IMAGE_MENU: Entry[] = [
  { label: "editorPro.menu.adjustments" },
  "basic",
  "levels",
  "curves",
  "hsl",
  "balance",
  "bw",
  "desaturate",
  "lut",
  "invertColors",
  "posterize",
  "threshold",
  "-",
  "canvasLeft",
  "canvasRight",
  "canvasFlipH",
  "canvasFlipV",
  "-",
  "cropTool",
  "flatten",
  "-",
  "export",
  "batch",
];

export const LAYER_BAR_MENU: Entry[] = [
  "newLayer",
  "layerViaCopy",
  "layerViaCut",
  "duplicate",
  "deleteLayer",
  "-",
  "group",
  "ungroup",
  "clip",
  "lock",
  "rasterize",
  "-",
  "addMask",
  "applyMask",
  "deleteMask",
  "-",
  "toFront",
  "forward",
  "backward",
  "toBack",
  "-",
  "mergeDown",
  "mergeVisible",
  "flatten",
];

export const SELECT_MENU: Entry[] = [
  "selectAll",
  "deselect",
  "reselect",
  "invertSelection",
  "-",
  "grow",
  "shrink",
  "border",
  "feather",
  "smooth",
  "colorRange",
  "refineEdge",
  "-",
  "selectObject",
  "selectSubject",
  "selectParts",
  "depthRange",
  "-",
  "saveAsMask",
  "selectionFromMask",
  "selectionFromAlpha",
  "-",
  "showTint",
];

export const VIEW_MENU: Entry[] = [
  "zoomIn",
  "zoomOut",
  "fit",
  "actualSize",
  "-",
  "rulers",
  "guides",
  "grid",
  "snap",
  "clearGuides",
  "-",
  "panels",
];

export const MENUS = {
  SELECTION_MENU,
  CANVAS_MENU,
  MOVE_MENU,
  MOVE_SELECTED,
  TEXT_MENU,
  TEXT_LAYER,
  CROP_MENU,
  LAYER_MENU,
  LAYER_MORE_MENU,
  LAYERS_EMPTY_MENU,
  MASK_MENU,
  EDIT_MENU,
  IMAGE_MENU,
  LAYER_BAR_MENU,
  SELECT_MENU,
  VIEW_MENU,
};

const KITS = {
  bar: { Item: MenuItem, Check: MenuCheckboxItem, Sep: MenuSeparator, Label: MenuLabel },
  context: {
    Item: ContextMenuItem,
    Check: ContextMenuCheckboxItem,
    Sep: ContextMenuSeparator,
    Label: ContextMenuLabel,
  },
};

/** Without entries the mode does not have, and without separators that then separate nothing. */
export function shownEntries(items: Entry[], mode: EdState["mode"], layers: number): Entry[] {
  const kept = items
    .map((e) =>
      typeof e === "object" && "sub" in e
        ? { ...e, items: shownEntries(e.items, mode, layers) }
        : e,
    )
    .filter((e) => {
      if (e === "-") return true;
      if (typeof e === "string") return mode === "full" || COMMANDS[e].mask;
      if ("sub" in e) return e.items.length > 0;
      return "layers" in e ? mode === "full" && layers > 0 : true;
    });
  const out = kept.filter((e, i) => e !== "-" || (i > 0 && kept[i - 1] !== "-"));
  return out.at(-1) === "-" ? out.slice(0, -1) : out;
}

/** Entries of a dropdown (`bar`) or context menu. Mounted while open, so it reads the state once. */
export function MenuEntries({
  c,
  items,
  kit = "context",
  under = [],
}: {
  c: Ctx;
  items: Entry[];
  kit?: keyof typeof KITS;
  under?: Layer[];
}): ReactNode {
  const { t } = useTranslation();
  // A checked entry or a running text can change under an open menu.
  useEd(c.store, (s) => s);
  const { Item, Check, Sep, Label } = KITS[kit];
  return shownEntries(items, c.store.s.mode, under.length).map((e, i) => {
    if (e === "-") return <Sep key={i} />;
    if (typeof e === "string") {
      const cmd = COMMANDS[e];
      const props = {
        disabled: !canRun(e, c),
        shortcut: commandKey(e),
        onSelect: () => void runCommand(e, c),
        "data-command": e,
      };
      const label = t(commandLabel(e) as TKey);
      return cmd.on ? (
        <Check key={i} checked={cmd.on(c)} {...props}>
          {label}
        </Check>
      ) : (
        <Item key={i} danger={cmd.danger} {...props}>
          {label}
        </Item>
      );
    }
    if ("label" in e) return <Label key={i}>{t(e.label)}</Label>;
    if ("sub" in e)
      return (
        <ContextMenuSub key={i} label={t(e.sub)}>
          <MenuEntries c={c} items={e.items} kit={kit} under={under} />
        </ContextMenuSub>
      );
    return under.map((l) => (
      <Check
        key={l.id}
        checked={l.id === c.store.s.active}
        onSelect={() => c.store.pick(l.id)}
        data-layer={l.id}
      >
        {l.name || t(`editorPro.kind.${l.kind}` as TKey)}
      </Check>
    ));
  });
}

/** The keys go back to the text being typed, else to the editor. */
export const focusEditor = () => {
  const root = document.querySelector<HTMLElement>(".edp");
  (root?.querySelector<HTMLElement>("[data-canvas-text]") ?? root)?.focus({ preventScroll: true });
};

/** A context menu's content; the focus returns to the editor, or its keys would be dead. */
export function EditorContext({ c, items, under }: { c: Ctx; items: Entry[]; under?: Layer[] }) {
  return (
    <ContextMenuContent
      className="edp-context"
      onCloseAutoFocus={(e) => {
        e.preventDefault();
        // A command may have opened a dialog or a field that has the focus now.
        if (!document.activeElement || document.activeElement === document.body) focusEditor();
      }}
    >
      <MenuEntries c={c} items={items} under={under} />
    </ContextMenuContent>
  );
}

const SELECT_TOOLS = new Set<ToolId>(["selbrush"]);

/** The menu for a right click on the canvas in the current state; "brush" is the brush popup. */
export function stageMenu(c: Ctx): Entry[] | "brush" {
  const s = c.store.s;
  const l = c.store.activeLayer();
  if (s.textEdit || (s.tool === "text" && l?.kind === "text")) return TEXT_MENU;
  if (s.tool === "crop") return CROP_MENU;
  if (brushKey(s.tool) && !SELECT_TOOLS.has(s.tool)) return "brush";
  if (s.tool === "selbrush") return s.sel ? SELECTION_MENU : "brush";
  if (s.tool === "move" && s.mode === "full")
    return [
      ...(s.sel ? MOVE_SELECTED : []),
      ...(l?.kind === "text" ? TEXT_LAYER : []),
      ...MOVE_MENU,
    ];
  return s.sel ? SELECTION_MENU : CANVAS_MENU;
}

/** The canvas with its context menu and the brush popup at the pointer. */
export function StageMenu({ c, children }: { c: Ctx; children: ReactNode }) {
  const [menu, setMenu] = useState<{ items: Entry[]; under: Layer[] }>({ items: [], under: [] });
  const [popup, setPopup] = useState<{ x: number; y: number } | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const open = (e: MouseEvent) => {
    if (e.defaultPrevented) return;
    const items = stageMenu(c);
    if (items === "brush") {
      e.preventDefault();
      setPopup({ x: e.clientX, y: e.clientY });
      return;
    }
    const r = host.current?.querySelector(".edp-stage")?.getBoundingClientRect();
    const { doc, view } = c.store.s;
    const p = r
      ? cssToDoc(
          view,
          { w: doc.width, h: doc.height },
          { w: r.width, h: r.height },
          e.clientX - r.x,
          e.clientY - r.y,
        )
      : ([0, 0] as const);
    setMenu({ items, under: layersAt(c, p[0], p[1]).slice(0, 8) });
  };
  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild onContextMenu={open}>
          <div ref={host} className="edp-stage-host">
            {children}
          </div>
        </ContextMenuTrigger>
        <EditorContext c={c} items={menu.items} under={menu.under} />
      </ContextMenu>
      {popup && <BrushPopup c={c} at={popup} onClose={() => setPopup(null)} />}
    </>
  );
}

function BrushPopup({
  c,
  at,
  onClose,
}: {
  c: Ctx;
  at: { x: number; y: number };
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const tool = useEd(c.store, (s) => s.tool);
  const sel = useEd(c.store, (s) => !!s.sel);
  const key = brushKey(tool);
  if (!key) return null;
  return (
    <Popover
      open
      onOpenChange={(o) => !o && onClose()}
      onClosed={focusEditor}
      className="edp-brush-popup"
      trigger={<span className="edp-popup-anchor" style={{ left: at.x, top: at.y }} aria-hidden />}
    >
      <div role="group" aria-label={t("editorMenu.brush")}>
        <BrushOptions store={c.store} which={key} compact />
        {sel && (
          <Button
            size="sm"
            variant="ghost"
            shortcut="editor.deselect"
            onClick={() => {
              void runCommand("deselect", c);
              onClose();
            }}
          >
            {t("editorCmd.deselect")}
          </Button>
        )}
      </div>
    </Popover>
  );
}
