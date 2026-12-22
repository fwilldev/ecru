/** Choosing inputs for a tool: library, this computer, drag and drop, paste. */
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowDown,
  ArrowUp,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Images,
  Plus,
  Search,
  Upload,
  X,
} from "lucide-react";
import { Button, Dialog, IconButton, Input, cx } from "../../components";
import { ASSET_MIME, mediaOf, type Asset } from "../../data/assets";
import { actions, findAsset, useBlurred, useStudio } from "../../data/store";
import { Reveal } from "../library/Reveal";
import { accepts, type InputKind } from "./tools";

export const fits = (kind: InputKind) => (a: Asset) => a.status === "done" && accepts(kind, a);

const ACCEPT: Record<InputKind, string> = {
  image: "image/*",
  video: "video/*",
  audio: "video/*",
  sound: "video/*",
  visual: "image/*,video/*",
};
const fileFits = (kind: InputKind, f: File) =>
  ACCEPT[kind].split(",").some((m) => f.type.startsWith(m.slice(0, -1)));

/** Imports the files a tool input takes; resolves to their asset ids. */
export async function importFor(kind: InputKind, files: Iterable<File>): Promise<string[]> {
  const ids: string[] = [];
  for (const f of files) {
    if (!fileFits(kind, f)) continue;
    const id = await actions.importAsset(f, "tools");
    const a = findAsset(id);
    if (a && accepts(kind, a)) ids.push(a.id);
  }
  return ids;
}

/** Drop target for library assets and files; `over` while something it may take hovers. */
export function useDrop(kind: InputKind, onPick: (ids: string[]) => void) {
  const [over, setOver] = useState(false);
  const drop = (e: DragEvent) => {
    setOver(false);
    const { types, files } = e.dataTransfer;
    if (!types.includes(ASSET_MIME) && !files.length) return;
    e.preventDefault();
    e.stopPropagation();
    const a = findAsset(e.dataTransfer.getData(ASSET_MIME));
    if (a) {
      if (fits(kind)(a)) onPick([a.id]);
      return;
    }
    void importFor(kind, [...files]).then((ids) => ids.length && onPick(ids));
  };
  return {
    over,
    handlers: {
      onDragOver: (e: DragEvent) => {
        if (!e.dataTransfer.types.some((x) => x === ASSET_MIME || x === "Files")) return;
        e.preventDefault();
        setOver(true);
      },
      onDragLeave: () => setOver(false),
      onDrop: drop,
    },
  };
}

/** `inButton`: inside a picker cell, which is a button itself; blurred without an eye button. */
export function Thumb({ a, inButton }: { a: Asset; inButton?: boolean }) {
  const { thumb } = mediaOf(a);
  const hidden = useBlurred(a.id);
  return (
    <div className={cx("tool-thumb", hidden && "is-blurred")}>
      {!inButton && <Reveal id={a.id} />}
      {thumb ? <img src={thumb} alt="" draggable={false} /> : <Film aria-hidden />}
    </div>
  );
}

function useFacts(a: Asset | undefined) {
  const { t } = useTranslation();
  if (!a) return "";
  return [
    a.width && a.height ? t("tools.size", { w: a.width, h: a.height }) : "",
    a.duration ? t("timeline.seconds", { n: a.duration.toFixed(1) }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** File input behind a button. */
function useFiles(kind: InputKind, multiple: boolean, onPick: (ids: string[]) => void) {
  const ref = useRef<HTMLInputElement>(null);
  const node = (
    <input
      ref={ref}
      type="file"
      hidden
      multiple={multiple}
      accept={ACCEPT[kind]}
      onChange={(e) => {
        const files = [...(e.target.files ?? [])];
        e.target.value = "";
        void importFor(kind, files).then((ids) => ids.length && onPick(ids));
      }}
    />
  );
  return { open: () => ref.current?.click(), node };
}

/** One input of a tool: the chosen asset, or where to get one. */
export function AssetPick({
  kind,
  id,
  onChange,
}: {
  kind: InputKind;
  id: string | null;
  onChange: (id: string | null) => void;
}) {
  const { t } = useTranslation();
  const a = useStudio((s) => s.assets.find((x) => x.id === id));
  const facts = useFacts(a);
  const [open, setOpen] = useState(false);
  const take = (ids: string[]) => onChange(ids[0] ?? null);
  const { over, handlers } = useDrop(kind, take);
  const files = useFiles(kind, false, take);
  return (
    <div className={cx("asset-pick", a && "is-filled", over && "is-over")} {...handlers}>
      {a ? (
        <>
          <Thumb a={a} />
          <span className="asset-pick-name">
            <span>{a.modelName}</span>
            <span className="t-mono fg-3">{facts}</span>
          </span>
        </>
      ) : (
        <span className="asset-pick-hint t-meta fg-3">{t(`tools.pick.${kind}`)}</span>
      )}
      <IconButton
        size="sm"
        label={t("tools.fromLibrary")}
        icon={<Images />}
        onClick={() => setOpen(true)}
      />
      <IconButton
        size="sm"
        label={t("tools.fromComputer")}
        icon={<FolderOpen />}
        onClick={files.open}
      />
      {a && (
        <IconButton
          size="sm"
          label={t("tools.clear")}
          icon={<X />}
          onClick={() => onChange(null)}
        />
      )}
      {files.node}
      <AssetPicker
        open={open}
        onOpenChange={setOpen}
        kind={kind}
        onPick={(x) => {
          onChange(x);
          setOpen(false);
        }}
      />
    </div>
  );
}

/** Ordered clips. */
export function AssetList({
  kind,
  ids,
  onChange,
}: {
  kind: InputKind;
  ids: string[];
  onChange: (ids: string[]) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const add = (more: string[]) => onChange([...ids, ...more]);
  const { over, handlers } = useDrop(kind, add);
  const files = useFiles(kind, true, add);
  const swap = (i: number, j: number) => {
    const next = [...ids];
    [next[i], next[j]] = [next[j] ?? "", next[i] ?? ""];
    onChange(next);
  };
  return (
    <div className={cx("asset-list", over && "is-over")} {...handlers}>
      {ids.map((id, i) => (
        <ListRow
          key={`${id}-${i}`}
          id={id}
          n={i + 1}
          onUp={i > 0 ? () => swap(i, i - 1) : undefined}
          onDown={i < ids.length - 1 ? () => swap(i, i + 1) : undefined}
          onRemove={() => onChange(ids.filter((_, k) => k !== i))}
        />
      ))}
      <div className="asset-pick">
        <span className="asset-pick-hint t-meta fg-3">{t("tools.addClip")}</span>
        <IconButton
          size="sm"
          label={t("tools.fromLibrary")}
          icon={<Images />}
          onClick={() => setOpen(true)}
        />
        <IconButton
          size="sm"
          label={t("tools.fromComputer")}
          icon={<FolderOpen />}
          onClick={files.open}
        />
      </div>
      {files.node}
      <AssetPicker
        open={open}
        onOpenChange={setOpen}
        kind={kind}
        onPick={(x) => {
          add([x]);
          setOpen(false);
        }}
      />
    </div>
  );
}

function ListRow({
  id,
  n,
  onUp,
  onDown,
  onRemove,
}: {
  id: string;
  n: number;
  onUp?: () => void;
  onDown?: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const a = useStudio((s) => s.assets.find((x) => x.id === id));
  const facts = useFacts(a);
  return (
    <div className="asset-pick is-filled">
      <span className="asset-no t-mono">{n}</span>
      {a && <Thumb a={a} />}
      <span className="asset-pick-name">
        <span>{a?.modelName ?? id}</span>
        <span className="t-mono fg-3">{facts}</span>
      </span>
      <IconButton
        size="sm"
        label={t("tools.up")}
        icon={<ArrowUp />}
        disabled={!onUp}
        onClick={onUp}
      />
      <IconButton
        size="sm"
        label={t("tools.down")}
        icon={<ArrowDown />}
        disabled={!onDown}
        onClick={onDown}
      />
      <IconButton size="sm" label={t("tools.clear")} icon={<X />} onClick={onRemove} />
    </div>
  );
}

/** The empty stage: a large drop zone that also takes pasted files. */
export function DropStage({
  kind,
  multiple = false,
  onPick,
}: {
  kind: InputKind;
  multiple?: boolean;
  onPick: (ids: string[]) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { over, handlers } = useDrop(kind, onPick);
  const files = useFiles(kind, multiple, onPick);
  usePasteFiles(kind, onPick);
  return (
    <div className={cx("stage-drop", over && "is-over")} {...handlers}>
      <span className="stage-drop-mark brackets" aria-hidden>
        {kind === "image" ? <ImageIcon /> : multiple ? <Plus /> : <Film />}
      </span>
      <p className="t-strong">{t(`tools.drop.${kind}`)}</p>
      <p className="t-meta fg-2">{t("tools.dropHint")}</p>
      <div className="tool-row">
        <Button icon={<Images />} onClick={() => setOpen(true)}>
          {t("tools.fromLibrary")}
        </Button>
        <Button icon={<Upload />} onClick={files.open}>
          {t("tools.fromComputer")}
        </Button>
      </div>
      {files.node}
      <AssetPicker
        open={open}
        onOpenChange={setOpen}
        kind={kind}
        onPick={(x) => {
          onPick([x]);
          setOpen(false);
        }}
      />
    </div>
  );
}

/** Files pasted anywhere on the tool's page. */
export function usePasteFiles(kind: InputKind, onPick: (ids: string[]) => void) {
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (!files.length) return;
      e.preventDefault();
      void importFor(kind, files).then((ids) => ids.length && onPick(ids));
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  });
}

const PICKER_MAX = 120;

export function AssetPicker({
  open,
  onOpenChange,
  kind,
  onPick,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  kind: InputKind;
  onPick: (id: string) => void;
}) {
  return (
    <PickerDialog kind={kind} open={open} onOpenChange={onOpenChange}>
      {open && <PickerGrid kind={kind} onPick={onPick} />}
    </PickerDialog>
  );
}

function PickerDialog({
  kind,
  children,
  ...rest
}: {
  kind: InputKind;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Dialog {...rest} title={t("tools.choose")} description={t(`tools.pick.${kind}`)} wide>
      {children}
    </Dialog>
  );
}

function PickerGrid({ kind, onPick }: { kind: InputKind; onPick: (id: string) => void }) {
  const { t } = useTranslation();
  const assets = useStudio((s) => s.assets);
  const [q, setQ] = useState("");
  const list = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return assets
      .filter(fits(kind))
      .filter((a) => {
        const hay = `${a.prompt} ${a.modelName} ${a.tags.join(" ")} ${a.id}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, PICKER_MAX);
  }, [assets, kind, q]);
  return (
    <>
      <Input
        autoFocus
        icon={<Search aria-hidden />}
        aria-label={t("library.search")}
        placeholder={t("library.search")}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <div className="picker-grid">
        {list.map((a) => (
          <button key={a.id} type="button" className="picker-cell" onClick={() => onPick(a.id)}>
            <Thumb a={a} inButton />
            <span className="t-meta">{a.modelName}</span>
          </button>
        ))}
      </div>
      {!list.length && <p className="t-meta fg-3">{t("tools.nothingFits")}</p>}
    </>
  );
}
