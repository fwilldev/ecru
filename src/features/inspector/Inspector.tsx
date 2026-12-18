import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { openHires } from "../hires/state";
import type { TFunction } from "i18next";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  ClipboardCopy,
  Copy,
  Eraser,
  Eye,
  Film,
  FolderOpen,
  ImagePlus,
  LocateFixed,
  Maximize2,
  ZoomIn,
  Pause,
  Pencil,
  PenTool,
  Play,
  Repeat,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Star,
  StepBack,
  StepForward,
  Trash2,
  TriangleAlert,
  Undo2,
  Volume2,
  VolumeX,
  X,
  UserRoundPlus,
} from "lucide-react";
import { isRecreatable } from "../../data/recreate";
import { openAddToCharacter } from "../references/AddToCharacter";
import { formatUsd } from "../../catalog/price";
import {
  Badge,
  Button,
  ContentLabel,
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  Section,
  Tooltip,
  cx,
  toast,
} from "../../components";
import { AssetContextMenu, copyImage, revealAsset } from "./AssetMenu";
import { Reveal } from "../library/Reveal";
import { FromChat } from "../chat/FromChat";

/** The MCP client name the core records for jobs of chat plans. */
const CHAT_CLIENT = "Ecru chat";
import { mediaOf, type Asset } from "../../data/assets";
import { PROVIDERS } from "../../data/catalog";
import { actions, presetsOf, useBlurred, useProgress, useStudio } from "../../data/store";
import { useShortcut, type ShortcutId } from "../../shortcuts/registry";
import { parseTags } from "../library/filter";
import { openEditor, useEditorDraft } from "../editor/Editor";
import { ZoomImage } from "./ZoomImage";

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
const bytes = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} kB` : `${n} B`;

function copy(text: string, label: string) {
  void navigator.clipboard?.writeText(text);
  toast({ tone: "ok", title: label });
}

/** One action of the Inspector head: a button while the row has room, a menu item once it is folded. */
interface HeadAction {
  key: string;
  icon: ReactNode;
  label: string;
  shortcut?: ShortcutId;
  disabled?: boolean;
  run: () => void;
}

function headActions(a: Asset, t: TFunction, draft = false): HeadAction[] {
  const done = a.status === "done";
  const list: HeadAction[] = [
    {
      key: "studio",
      icon: <LocateFixed />,
      label: t("actions.openInStudio"),
      shortcut: "asset.openInStudio",
      disabled: !done,
      run: () => void actions.openInStudio(a.id),
    },
  ];
  if (isRecreatable(a))
    list.push(
      {
        key: "recreate",
        icon: <Shuffle />,
        label: t("actions.recreate"),
        run: () => actions.recreate(a.id),
      },
      {
        key: "editPrompt",
        icon: <Pencil />,
        label: t("actions.editPrompt"),
        run: () => actions.openEditPrompt(a.id),
      },
    );
  list.push({
    key: "ref",
    icon: <ImagePlus />,
    label: t("actions.useAsRef"),
    shortcut: "asset.useAsRef",
    disabled: !done,
    run: () => actions.useAsReference(a.id),
  });
  if (a.kind === "image")
    list.push({
      key: "character",
      icon: <UserRoundPlus />,
      label: t("characters.addToCharacter"),
      disabled: !done,
      run: () => openAddToCharacter([a.id]),
    });
  if (a.kind === "video")
    list.push(
      {
        key: "lastFrame",
        icon: <Film />,
        label: t("actions.extractLastFrame"),
        disabled: !done,
        run: () => actions.extractLastFrame(a.id),
      },
      {
        key: "continue",
        icon: <Clapperboard />,
        label: t("actions.continueClip"),
        disabled: !done,
        run: () => void actions.continueClip(a.id),
      },
    );
  else {
    const svg = a.kind === "svg";
    list.push(
      {
        key: "adjust",
        icon: <SlidersHorizontal />,
        label: t("actions.adjust"),
        shortcut: "asset.adjust",
        disabled: !done || svg,
        run: () => void openEditor(a.id, { fresh: draft }),
      },
      ...(draft
        ? [
            {
              key: "continueEditing",
              icon: <Undo2 />,
              label: t("editorPro.continueEditing"),
              disabled: !done,
              run: () => void openEditor(a.id),
            },
          ]
        : []),
      {
        key: "upscale",
        icon: <Maximize2 />,
        label: t("actions.upscale"),
        disabled: !done || svg,
        run: () => actions.upscale(a.id),
      },
      {
        key: "hires",
        icon: <ZoomIn />,
        label: t("actions.hires"),
        disabled: !done || svg,
        run: () => openHires(a.id),
      },
      {
        key: "bg",
        icon: <Eraser />,
        label: t("actions.removeBackground"),
        disabled: !done || svg,
        run: () => actions.openTool("bg_remove", [a.id]),
      },
      {
        key: "vector",
        icon: <PenTool />,
        label: t(svg ? "actions.editVector" : "actions.vectorize"),
        disabled: !done,
        run: () => actions.openTool(svg ? "svg" : "vectorize", [a.id]),
      },
    );
  }
  list.push({
    key: "similar",
    icon: <Sparkles />,
    label: t("actions.findSimilar"),
    disabled: !done,
    run: () => {
      actions.closeInspector();
      void actions.findSimilar(a.id);
    },
  });
  return list;
}

/**
 * The head's actions: buttons while they fit next to the title; the ones that don't fit move, from
 * the end, into a "More" menu ("Actions" once no button is left in the row). `useFitActions`
 * measures this against the content, which a media query can't see.
 */
function InspectorActions({ asset }: { asset: Asset }) {
  const { t } = useTranslation();
  const draft = !!useEditorDraft(asset.id);
  const list = headActions(asset, t, draft);
  const [row, shown] = useFitActions(`${asset.id}:${asset.status}:${asset.kind}:${list.length}`);
  return (
    <div ref={row} className="insp-actions">
      {list.map((x) => (
        <Button
          key={x.key}
          icon={x.icon}
          shortcut={x.shortcut}
          disabled={x.disabled}
          onClick={x.run}
        >
          {x.label}
        </Button>
      ))}
      <Menu>
        <MenuTrigger asChild>
          <Button className="insp-more">
            {t(shown === 0 ? "inspector.actions" : "inspector.more")}
            <ChevronDown className="insp-more-caret" />
          </Button>
        </MenuTrigger>
        <MenuContent align="end">
          {list.slice(shown).map((x) => (
            <MenuItem
              key={x.key}
              icon={x.icon}
              shortcut={x.shortcut}
              disabled={x.disabled}
              onSelect={x.run}
            >
              {x.label}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
    </div>
  );
}

/**
 * How many action buttons fit in the head: hides buttons from the end (with the menu button shown)
 * until the head no longer overflows. Works on the DOM directly so a resize never paints the overflow.
 */
function useFitActions(dep: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(Infinity);
  useLayoutEffect(() => {
    const row = ref.current;
    const head = row?.parentElement;
    if (!row || !head || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      const buttons = [...row.querySelectorAll<HTMLElement>(":scope > .btn:not(.insp-more)")];
      const more = row.querySelector<HTMLElement>(":scope > .insp-more");
      const over = () => head.scrollWidth > head.clientWidth;
      for (const b of buttons) b.hidden = false;
      if (more) more.hidden = true;
      let n = buttons.length;
      if (over()) {
        if (more) more.hidden = false;
        while (n > 0 && over()) {
          const b = buttons[--n];
          if (b) b.hidden = true;
        }
      }
      setShown(n);
    };
    const ro = new ResizeObserver(fit);
    ro.observe(head);
    fit();
    return () => ro.disconnect();
  }, [dep]);
  return [ref, shown] as const;
}

/** Large detail overlay; the parent decides prev/next order (timeline order or library order). */
export function Inspector({ list, onStep }: { list: Asset[]; onStep: (dir: -1 | 1) => void }) {
  const { t } = useTranslation();
  const selected = useStudio((s) => s.selected);
  const assets = useStudio((s) => s.assets);
  const a = assets.find((x) => x.id === selected);
  const blurred = useBlurred(a?.id ?? "");
  useShortcut("asset.close", actions.closeInspector);
  if (!a) return null;
  const index = list.findIndex((x) => x.id === a.id);
  const done = a.status === "done";

  return (
    <div
      className="inspector"
      role="dialog"
      aria-label={t("inspector.title", { model: a.modelName })}
    >
      <div className="insp-head">
        <IconButton
          label={t("inspector.prev")}
          shortcut="timeline.prev"
          icon={<ChevronLeft />}
          disabled={index <= 0}
          onClick={() => onStep(-1)}
        />
        <IconButton
          label={t("inspector.next")}
          shortcut="timeline.next"
          icon={<ChevronRight />}
          disabled={index >= list.length - 1}
          onClick={() => onStep(1)}
        />
        <h2 className="t-panel">{a.modelName}</h2>
        <span className="t-mono fg-3 insp-pos">
          {t("inspector.position", { n: index + 1, total: list.length, id: a.id })}
        </span>
        <InspectorActions asset={a} />
        {a.kind === "image" && (
          <IconButton
            label={t("actions.copyImage")}
            icon={<ClipboardCopy />}
            disabled={!done}
            onClick={() => copyImage(mediaOf(a).full)}
          />
        )}
        {a.media && (
          <IconButton
            label={t("actions.showInFolder")}
            icon={<FolderOpen />}
            disabled={!done}
            onClick={() => void revealAsset(a.id)}
          />
        )}
        <IconButton
          label={t("actions.deleteAsk")}
          icon={<Trash2 />}
          className="is-danger"
          onClick={() => actions.remove([a.id])}
        />
        <span className="tl-sep" />
        <IconButton
          label={t("common.close")}
          shortcut="asset.close"
          icon={<X />}
          onClick={actions.closeInspector}
        />
      </div>

      <div
        className="insp-media"
        onClick={(e) => e.target === e.currentTarget && actions.closeInspector()}
      >
        {blurred && a.status === "done" ? (
          <AssetContextMenu id={a.id}>
            <div className="insp-placeholder insp-blurred">
              {mediaOf(a).thumb && <img src={mediaOf(a).thumb} alt="" draggable={false} />}
              <Button size="sm" icon={<Eye />} onClick={() => actions.toggleReveal(a.id)}>
                {t("blur.reveal")}
              </Button>
            </div>
          </AssetContextMenu>
        ) : a.status === "running" ? (
          <div className="insp-placeholder">
            <span className="t-label">{t("timeline.running")}</span>
            {(a.progress !== undefined || !a.progressText) && <Progress asset={a} />}
            {a.progressText && <span className="t-mono fg-3">{a.progressText}</span>}
          </div>
        ) : a.status === "failed" ? (
          <div className="insp-placeholder is-failed">
            <TriangleAlert aria-hidden />
            <span className="t-label">{t("timeline.failed")}</span>
            <span className="t-meta">{a.error}</span>
          </div>
        ) : (
          <AssetContextMenu id={a.id}>
            {a.kind === "video" ? (
              <VideoStage key={a.id} asset={a} />
            ) : (
              <ImageStage key={a.id} asset={a} />
            )}
          </AssetContextMenu>
        )}
      </div>

      <DataPanel asset={a} assets={assets} />
    </div>
  );
}

function Progress({ asset }: { asset: Asset }) {
  const { t } = useTranslation();
  const p = useProgress(asset.id, asset.progress);
  return (
    <span className="card-pct t-mono">{t("timeline.percent", { n: Math.round(p * 100) })}</span>
  );
}

function ImageStage({ asset }: { asset: Asset }) {
  return (
    <ZoomImage
      src={mediaOf(asset).full}
      width={asset.width}
      height={asset.height}
      onBackdrop={actions.closeInspector}
    >
      <Reveal id={asset.id} />
    </ZoomImage>
  );
}

const SPEEDS = [0.25, 0.5, 1, 1.5, 2];

function VideoStage({ asset }: { asset: Asset }) {
  const { t } = useTranslation();
  const video = useRef<HTMLVideoElement>(null);
  const [time, setTime] = useState(0);
  const [dur, setDur] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [loop, setLoop] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [muted, setMuted] = useState(true);
  const fps = asset.fps ?? 24;
  const media = mediaOf(asset);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    let raf = 0;
    const loopFn = () => {
      setTime(v.currentTime);
      raf = requestAnimationFrame(loopFn);
    };
    raf = requestAnimationFrame(loopFn);
    return () => cancelAnimationFrame(raf);
  }, []);

  const toggle = () => {
    const v = video.current;
    if (!v) return;
    if (v.paused) void v.play();
    else v.pause();
  };
  const seek = (s: number) => {
    const v = video.current;
    if (!v) return;
    v.currentTime = Math.max(0, Math.min(dur || 0, s));
    setTime(v.currentTime);
  };
  const frame = (dir: -1 | 1) => {
    video.current?.pause();
    seek(time + dir / fps);
  };
  const scrub = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    seek(((e.clientX - r.left) / r.width) * dur);
  };
  const tc = (s: number) => {
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    const f = Math.floor((s % 1) * fps);
    return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}.${String(f).padStart(2, "0")}`;
  };
  const pct = dur ? (time / dur) * 100 : 0;

  return (
    <>
      <div
        className="stage"
        onClick={(e) => e.target === e.currentTarget && actions.closeInspector()}
      >
        <video
          ref={video}
          src={media.video}
          poster={asset.media ? media.thumb || undefined : media.full}
          autoPlay
          muted={muted}
          loop={loop}
          playsInline
          onClick={toggle}
          onLoadedMetadata={(e) => setDur(e.currentTarget.duration)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
        />
        <Reveal id={asset.id} />
      </div>
      <div className="player">
        <div
          className="filmstrip"
          style={{ backgroundImage: `url(${media.thumb})` }}
          role="slider"
          tabIndex={0}
          aria-label={t("inspector.scrub")}
          aria-valuemin={0}
          aria-valuemax={Math.round(dur * fps)}
          aria-valuenow={Math.round(time * fps)}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            scrub(e);
          }}
          onPointerMove={(e) => e.buttons === 1 && scrub(e)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              frame(e.key === "ArrowLeft" ? -1 : 1);
            }
          }}
        >
          <span className="scrub-range" style={{ width: `${pct}%` }} />
          <span className="playhead" style={{ left: `${pct}%` }} />
        </div>
        <div className="transport">
          <IconButton
            size="sm"
            label={t("inspector.prevFrame")}
            icon={<StepBack />}
            onClick={() => frame(-1)}
          />
          <IconButton
            size="sm"
            label={t(playing ? "inspector.pause" : "inspector.play")}
            icon={playing ? <Pause /> : <Play />}
            active={playing}
            onClick={toggle}
          />
          <IconButton
            size="sm"
            label={t("inspector.nextFrame")}
            icon={<StepForward />}
            onClick={() => frame(1)}
          />
          <span className="tc t-mono">
            {tc(time)} <span className="fg-3">{t("inspector.of", { total: tc(dur) })}</span>
          </span>
          <span className="t-mono fg-3">
            {t("inspector.frame", {
              n: String(Math.round(time * fps)).padStart(4, "0"),
              total: String(Math.round(dur * fps)).padStart(4, "0"),
              fps,
            })}
          </span>
          <span className="spacer" />
          <Button
            size="sm"
            variant="ghost"
            icon={<Repeat />}
            aria-pressed={loop}
            onClick={() => setLoop((l) => !l)}
          >
            {t("inspector.loop")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="t-mono"
            onClick={() => {
              const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length] ?? 1;
              setSpeed(next);
              if (video.current) video.current.playbackRate = next;
            }}
          >
            {t("inspector.speed", { n: speed })}
          </Button>
          <IconButton
            size="sm"
            label={t(muted ? "inspector.unmute" : "inspector.mute")}
            icon={muted ? <VolumeX /> : <Volume2 />}
            onClick={() => setMuted((m) => !m)}
          />
        </div>
      </div>
    </>
  );
}

function Kv({ rows }: { rows: [string, ReactNode, boolean?][] }) {
  return (
    <dl className="kv">
      {rows.map(([k, v, mono]) => (
        <div key={k} className="kv-row">
          <dt>{k}</dt>
          <dd className={cx(mono && "t-mono")}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function DataPanel({ asset: a, assets }: { asset: Asset; assets: Asset[] }) {
  const blurAll = useStudio((s) => s.blurAll);
  const revealed = useStudio((s) => s.revealed);
  const { t } = useTranslation();
  const presets = useStudio(presetsOf);
  const [note, setNote] = useState(a.notes ?? "");
  const [noteOf, setNoteOf] = useState(`${a.id}|${a.notes ?? ""}`);
  const [newTag, setNewTag] = useState("");
  if (noteOf !== `${a.id}|${a.notes ?? ""}`) {
    setNoteOf(`${a.id}|${a.notes ?? ""}`);
    setNote(a.notes ?? "");
  }
  const saveNote = () => {
    if (note !== (a.notes ?? "")) void actions.setAssetMeta(a.id, { notes: note });
  };
  const addTags = () => {
    const add = parseTags(newTag).filter((x) => !a.tags.includes(x));
    if (add.length) void actions.setAssetMeta(a.id, { tags: [...a.tags, ...add] });
    setNewTag("");
  };
  const params = Object.entries(a.input).filter(
    ([k, v]) =>
      k !== "prompt" &&
      (typeof v !== "string" || !v.startsWith("{{asset:")) &&
      typeof v !== "object",
  );
  const json = JSON.stringify(a.input, null, 2);
  const derived = assets.filter((x) => x.refs.some((r) => r.assetId === a.id));
  const presetLabel = (p: string) => presets.find((x) => x.name === p)?.label ?? p;
  const statusTone = a.status === "done" ? "ok" : a.status === "failed" ? "err" : "info";
  const frames = a.duration && a.fps ? Math.round(a.duration * a.fps) : 0;

  return (
    <aside className="insp-data">
      {a.prompt && (
        <Section
          label={t("inspector.prompt")}
          aux={
            <IconButton
              size="sm"
              label={t("inspector.copyPrompt")}
              icon={<Copy />}
              onClick={() => copy(a.prompt, t("inspector.copied"))}
            />
          }
        >
          <p className="prompt-text">{a.prompt}</p>
          <Kv
            rows={[
              ...(a.negative ? [[t("inspector.negative"), a.negative] as [string, ReactNode]] : []),
              [
                t("inspector.presets"),
                a.presets.length ? a.presets.map(presetLabel).join(" · ") : t("inspector.none"),
              ],
            ]}
          />
        </Section>
      )}
      <Section label={t("inspector.model")}>
        <Kv
          rows={[
            [
              t("inspector.model"),
              <>
                {a.modelName} <span className="t-mono fg-3">{a.model}</span>
              </>,
            ],
            [t("inspector.provider"), PROVIDERS[a.provider] ?? a.provider],
            [t("inspector.content"), <ContentLabel key="c" level={a.content} />],
            [
              t("inspector.loras"),
              a.loras.length
                ? a.loras.map((l) => `${l.name} ${l.scale.toFixed(2)}`).join(", ")
                : t("inspector.none"),
            ],
          ]}
        />
      </Section>
      <Section label={t("inspector.parameters")}>
        {params.length > 0 && <Kv rows={params.map(([k, v]) => [k, String(v), true])} />}
        <div className="code">
          <IconButton
            size="sm"
            className="code-copy"
            label={t("inspector.copyJson")}
            icon={<Copy />}
            onClick={() => copy(json, t("inspector.copied"))}
          />
          <pre>{json}</pre>
        </div>
      </Section>
      <Section label={t("inspector.references")}>
        {a.refs.length ? (
          <div className="ref-row">
            {a.refs.map((r) => {
              const src = assets.find((x) => x.id === r.assetId);
              return (
                // The eye toggle sits beside the button: a button cannot nest another.
                <div key={`${r.assetId}-${r.role}`} className="ref-cell">
                  <button
                    type="button"
                    className="ref"
                    disabled={!src}
                    onClick={() => actions.select(r.assetId, true)}
                  >
                    <span
                      className={cx("ref-im", blurAll && !revealed.has(r.assetId) && "is-blurred")}
                    >
                      {src && <img src={mediaOf(src).thumb} alt="" />}
                    </span>
                    <span className="t-label">{t(`roles.${r.role}`)}</span>
                    <span className="t-mono fg-3">{src ? r.assetId : t("inspector.deleted")}</span>
                  </button>
                  {src && <Reveal id={r.assetId} />}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="t-meta fg-3">{t("inspector.noRefs")}</p>
        )}
        <div className="derived">
          <span className="t-meta fg-3">{t("inspector.derived", { count: derived.length })}</span>
          {derived.map((d) => (
            <button
              key={d.id}
              type="button"
              className="chip"
              onClick={() => actions.select(d.id, true)}
            >
              {d.modelName}
            </button>
          ))}
        </div>
      </Section>
      <Section
        label={t("inspector.job")}
        aux={<Badge tone={statusTone}>{t(`inspector.status.${a.status}`)}</Badge>}
      >
        <Kv
          rows={[
            [t("inspector.jobId"), a.jobId, true],
            ...(a.via
              ? [
                  [
                    t("inspector.via"),
                    a.via === CHAT_CLIENT
                      ? t("chat.viaChat")
                      : t("inspector.viaMcp", { client: a.via }),
                  ] as [string, ReactNode],
                ]
              : []),
            [t("inspector.provider"), PROVIDERS[a.provider] ?? a.provider],
            [t("inspector.model"), a.model, true],
            [t("inspector.jobTime"), t("inspector.seconds", { n: a.jobSeconds }), true],
            [
              t("inspector.cost"),
              a.provider === "local"
                ? t("timeline.local")
                : a.costEstimated
                  ? t("inspector.costEstimated", { cost: formatUsd(a.cost) })
                  : formatUsd(a.cost),
              true,
            ],
            ...(a.jobSeconds
              ? [
                  [
                    t("inspector.started"),
                    dateTime.format(a.createdAt - a.jobSeconds * 1000),
                    true,
                  ] as [string, ReactNode, boolean],
                  [t("inspector.finished"), dateTime.format(a.createdAt), true] as [
                    string,
                    ReactNode,
                    boolean,
                  ],
                ]
              : [
                  [t("inspector.created"), dateTime.format(a.createdAt), true] as [
                    string,
                    ReactNode,
                    boolean,
                  ],
                ]),
            [t("inspector.seed"), a.seed ?? t("inspector.none"), true],
          ]}
        />
        <FromChat assetId={a.id} />
      </Section>
      <Section label={t("inspector.file")}>
        <Kv
          rows={[
            [
              t("inspector.resolution"),
              t("inspector.dimensions", { w: a.width, h: a.height }),
              true,
            ],
            ...(a.duration
              ? [
                  [
                    t("inspector.duration"),
                    t("inspector.durationFrames", { s: a.duration.toFixed(2), frames }),
                    true,
                  ] as [string, ReactNode, boolean],
                ]
              : []),
            [t("inspector.size"), bytes(a.file.size), true],
            [t("inspector.format"), a.file.format, true],
            [
              t("inspector.hash"),
              <Tooltip key="h" content={a.file.hash}>
                <span tabIndex={0}>
                  {t("inspector.hashShort", {
                    head: a.file.hash.slice(0, 11),
                    tail: a.file.hash.slice(-4),
                  })}
                </span>
              </Tooltip>,
              true,
            ],
            [
              t("inspector.path"),
              <span key="p" title={a.file.path}>
                {a.file.path}
              </span>,
              true,
            ],
          ]}
        />
      </Section>
      <Section label={t("inspector.organisation")}>
        <Kv
          rows={[
            [
              t("inspector.rating"),
              <span key="r" className="stars" role="radiogroup" aria-label={t("inspector.rating")}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    role="radio"
                    aria-checked={a.rating === n}
                    aria-label={t("inspector.stars", { count: n })}
                    className={cx(n <= a.rating && "is-on")}
                    onClick={() => actions.update(a.id, { rating: a.rating === n ? 0 : n })}
                  >
                    <Star aria-hidden />
                  </button>
                ))}
              </span>,
            ],
            [
              t("inspector.tags"),
              <span key="t" className="chips insp-tags">
                {a.tags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className="chip"
                    aria-label={t("inspector.removeTag", { tag })}
                    onClick={() =>
                      void actions.setAssetMeta(a.id, { tags: a.tags.filter((x) => x !== tag) })
                    }
                  >
                    {tag}
                    <X aria-hidden />
                  </button>
                ))}
                <input
                  className="input-native insp-tag-input"
                  aria-label={t("inspector.addTag")}
                  placeholder={t("inspector.addTag")}
                  value={newTag}
                  disabled={a.status !== "done"}
                  onChange={(e) => setNewTag(e.target.value)}
                  onBlur={addTags}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") addTags();
                  }}
                />
              </span>,
            ],
            [t("review.title"), t(`review.status.${a.reviewStatus ?? "draft"}`)],
            [t("inspector.collections"), a.collections.join(" · ") || t("inspector.none")],
          ]}
        />
        <textarea
          className="insp-note"
          placeholder={t("inspector.notePlaceholder")}
          aria-label={t("inspector.notes")}
          value={note}
          disabled={a.status !== "done"}
          onChange={(e) => setNote(e.target.value)}
          onBlur={saveNote}
        />
      </Section>
    </aside>
  );
}
