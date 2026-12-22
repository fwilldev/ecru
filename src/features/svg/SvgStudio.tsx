import {
  type CSSProperties,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Download,
  Eye,
  EyeOff,
  FileUp,
  PenTool,
  Save,
  Shapes,
  Sparkles,
  Trash2,
  Undo2,
  Wand2,
} from "lucide-react";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  IconButton,
  Input,
  Segmented,
  Select,
  Slider,
  Switch,
  Tabs,
  Tag,
  Textarea,
  cx,
  toast,
} from "../../components";
import { assetImport, llmCancel, llmChat, type LlmMessage } from "../../core";
import { formatUsd } from "../../catalog/price";
import type { Asset } from "../../data/assets";
import { actions, useStudio } from "../../data/store";
import { TaskChoice } from "../prompt-ai/TaskChoice";
import { aiState, choiceFor, loadAi, useAi } from "../../prompt-ai/state";
import { inTauri } from "../../shell/window-controls";
import { inspect } from "../tools/inspect";
import { ToolShell } from "../tools/stage";
import {
  svgApply,
  svgApplyAnswer,
  svgCheck,
  svgExport,
  svgHit,
  svgOpen,
  svgOutline,
  svgSave,
  svgVectorize,
  type SvgDoc,
  type SvgOp,
  type Trace,
} from "./api";
import {
  CREATE_TOKENS,
  EDIT_TOKENS,
  OPS_TOKENS,
  STYLES,
  costBound,
  createMessages,
  diffSummary,
  editMessages,
  isLarge,
  opsMessages,
  tokens,
  type Style,
} from "./svg";
import "./svg.css";

type Mode = "create" | "model" | "vectorize" | "import";

/** The working document: what the editor shows, what it was loaded from, and the session undo stack. */
interface Work {
  doc: SvgDoc;
  original: SvgDoc;
  history: SvgDoc[];
  /** Asset this version came from (thread `edit` on save); null for a new drawing. */
  parentId: string | null;
  source: "llm" | "edit" | "import";
  prompt: string;
}

/** Streams one chat with the SVG task's provider/model; returns a cancel function. */
function runChat(
  messages: LlmMessage[],
  maxTokens: number,
  h: { onText: (n: number) => void; onDone: (full: string) => void; onError: (e: string) => void },
): () => void {
  const choice = choiceFor("svg");
  if (!choice) {
    h.onError("noProvider");
    return () => undefined;
  }
  const id = crypto.randomUUID();
  let full = "";
  let finished = false;
  llmChat(
    { id, providerId: choice.providerId, model: choice.model, task: "svg", messages, maxTokens },
    (e) => {
      if (finished || e.type === "reasoning") return;
      if (e.type === "delta") {
        full += e.text;
        h.onText(full.length);
      } else {
        finished = true;
        if (e.type === "done") h.onDone(full.trim());
        else h.onError(e.message);
      }
    },
  ).catch((err: unknown) => {
    if (!finished) {
      finished = true;
      h.onError(String(err));
    }
  });
  return () => {
    if (!finished) void llmCancel(id);
  };
}

function useEstimate(messages: LlmMessage[] | null, budget: number) {
  const { t } = useTranslation();
  const choices = useAi((s) => s.choices);
  const providers = useAi((s) => s.providers);
  const choice = choiceFor("svg", { choices, providers });
  const model = useAi((s) =>
    choice ? s.models[choice.providerId]?.find((m) => m.id === choice.model) : undefined,
  );
  if (!messages) return null;
  const input = tokens(messages);
  const usd = costBound(model, input, budget);
  return usd === null
    ? t("svg.estimate", { input, output: budget })
    : t("svg.estimateCost", { input, output: budget, usd: formatUsd(usd) });
}

export function SvgStudio({
  prefill,
  pickImage,
  modelTool,
}: {
  prefill: { ids: string[]; tool: string } | null;
  pickImage: (id: string | null, onChange: (id: string | null) => void) => ReactNode;
  /** The catalog form for vector models; hands over each finished result. */
  modelTool: (onResult: (a: Asset) => void) => ReactNode;
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<Mode>(prefill?.tool === "vectorize" ? "vectorize" : "create");
  const [work, setWork] = useState<Work | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (inTauri && !aiState().loaded) void loadAi().catch(() => undefined);
  }, []);

  const fail = (title: string) => (e: unknown) =>
    toast({ tone: "err", title, description: String(e) });

  const openAsset = (id: string) => {
    setLoading(true);
    svgOpen(id)
      .then(
        (doc) =>
          setWork({ doc, original: doc, history: [], parentId: id, source: "edit", prompt: "" }),
        fail(t("svg.openFailed")),
      )
      .finally(() => setLoading(false));
  };

  // "Edit vector" from the Inspector opens that asset once.
  const opened = useRef(false);
  useEffect(() => {
    const id = prefill?.tool === "svg" ? prefill.ids[0] : undefined;
    if (id && !opened.current && inTauri) {
      opened.current = true;
      openAsset(id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill]);

  const startNew = (doc: SvgDoc, source: Work["source"], prompt: string) =>
    setWork({ doc, original: doc, history: [], parentId: null, source, prompt });

  const editor = useEditor(work, setWork);
  const modes = [
    { value: "create", icon: <Sparkles /> },
    { value: "model", icon: <Shapes /> },
    { value: "vectorize", icon: <Wand2 /> },
    { value: "import", icon: <FileUp /> },
  ] as const;

  return (
    <ToolShell
      title={t("svg.title")}
      body={t("svg.body")}
      stage={
        editor?.stage ?? (
          <EmptyState
            icon={<PenTool />}
            title={t(loading ? "svg.loading" : "svg.emptyTitle")}
            body={t("svg.emptyBody")}
            compact
          />
        )
      }
      side={editor?.side}
    >
      <div className="mode-grid" role="radiogroup" aria-label={t("svg.start")}>
        {modes.map((m) => (
          <button
            key={m.value}
            type="button"
            role="radio"
            aria-checked={mode === m.value}
            className="mode-tile"
            onClick={() => setMode(m.value)}
          >
            {m.icon}
            <span className="t-strong">{t(`svg.mode.${m.value}`)}</span>
            <span className="t-meta fg-3">{t(`svg.modeBody.${m.value}`)}</span>
          </button>
        ))}
      </div>
      {mode === "create" && (
        <CreatePanel onResult={(doc, prompt) => startNew(doc, "llm", prompt)} />
      )}
      {mode === "model" &&
        modelTool((a) => {
          if (a.kind === "svg") openAsset(a.id);
          else toast({ tone: "warn", title: t("svg.notVector") });
        })}
      {mode === "vectorize" && (
        <VectorizePanel
          initial={prefill?.tool === "vectorize" ? (prefill.ids[0] ?? null) : null}
          pickImage={pickImage}
          onDone={openAsset}
        />
      )}
      {mode === "import" && <ImportPanel onDone={openAsset} />}
    </ToolShell>
  );
}

function CreatePanel({ onResult }: { onResult: (doc: SvgDoc, prompt: string) => void }) {
  const { t } = useTranslation();
  const overrides = useAi((s) => s.overrides);
  const [idea, setIdea] = useState("");
  const [style, setStyle] = useState<Style>("icon");
  const [streamed, setStreamed] = useState<number | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  const messages = idea.trim() ? createMessages(idea, style, overrides) : null;
  const estimate = useEstimate(messages, CREATE_TOKENS);

  const run = () => {
    if (!messages) return;
    if (!inTauri) {
      toast({ tone: "info", title: t("promptAi.desktopOnly") });
      return;
    }
    setStreamed(0);
    cancel.current = runChat(messages, CREATE_TOKENS, {
      onText: setStreamed,
      onDone: (full) => {
        setStreamed(null);
        svgCheck(full).then(
          (doc) => {
            onResult(doc, idea.trim());
            if (doc.cleaned) toast({ tone: "warn", title: t("svg.cleaned") });
          },
          (e: unknown) => toast({ tone: "err", title: t("svg.invalid"), description: String(e) }),
        );
      },
      onError: (e) => {
        setStreamed(null);
        toast({
          tone: "err",
          title: t("promptAi.failed"),
          description: e === "noProvider" ? t("promptAi.noProviderBody") : e,
        });
      },
    });
  };

  return (
    <>
      <Field label={t("svg.model")}>{() => <TaskChoice task="svg" />}</Field>
      <Field label={t("svg.idea")}>
        {(id) => (
          <Textarea
            id={id}
            rows={4}
            value={idea}
            placeholder={t("svg.ideaPlaceholder")}
            onChange={(e) => setIdea(e.target.value)}
          />
        )}
      </Field>
      <div className="chips">
        {(["boat", "badge", "pattern"] as const).map((k) => (
          <button
            key={k}
            type="button"
            className="chip"
            onClick={() => setIdea(t(`svg.ideas.${k}.text`))}
          >
            {t(`svg.ideas.${k}.label`)}
          </button>
        ))}
      </div>
      <Field label={t("svg.style")}>
        {(id) => (
          <Select
            id={id}
            aria-label={t("svg.style")}
            value={style}
            onValueChange={(v) => setStyle(v as Style)}
            options={STYLES.map((s) => ({ value: s, label: t(`svg.styles.${s}`) }))}
          />
        )}
      </Field>
      <div className="tool-actions">
        {streamed === null ? (
          <Button variant="primary" icon={<Sparkles />} disabled={!messages} onClick={run}>
            {t("svg.create")}
          </Button>
        ) : (
          <>
            <Button loading>{t("svg.writing", { kb: (streamed / 1024).toFixed(1) })}</Button>
            <Button variant="ghost" onClick={() => cancel.current?.()}>
              {t("promptAi.stop")}
            </Button>
          </>
        )}
        {estimate && <span className="t-meta fg-3">{estimate}</span>}
      </div>
    </>
  );
}

function VectorizePanel({
  initial,
  pickImage,
  onDone,
}: {
  initial: string | null;
  pickImage: (id: string | null, onChange: (id: string | null) => void) => ReactNode;
  onDone: (assetId: string) => void;
}) {
  const { t } = useTranslation();
  const project = useStudio((s) => s.project);
  const [source, setSource] = useState<string | null>(initial);
  const [trace, setTrace] = useState<Required<Trace>>({
    preset: "logo",
    colors: 8,
    speckle: 4,
    mode: "spline",
  });
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<Trace>) => setTrace((x) => ({ ...x, ...p }));

  const run = () => {
    if (!source) return;
    setBusy(true);
    svgVectorize(source, trace, project)
      .then((item) => {
        actions.addItem(item);
        toast({ tone: "ok", title: t("svg.vectorized") });
        onDone(item.id);
      })
      .catch((e: unknown) =>
        toast({ tone: "err", title: t("svg.vectorizeFailed"), description: String(e) }),
      )
      .finally(() => setBusy(false));
  };

  return (
    <>
      <Field label={t("svg.source")}>{() => pickImage(source, setSource)}</Field>
      <Field label={t("svg.preset")} hint={t(`svg.presetHint.${trace.preset}`)}>
        {() => (
          <Segmented
            value={trace.preset}
            onValueChange={(v) =>
              set({ preset: v as Trace["preset"], colors: v === "illustration" ? 24 : 8 })
            }
            options={(["logo", "illustration", "lineart"] as const).map((p) => ({
              value: p,
              label: t(`svg.presets.${p}`),
            }))}
          />
        )}
      </Field>
      {trace.preset !== "lineart" && (
        <Field label={t("svg.colors")}>
          {(id) => (
            <Slider
              id={id}
              min={2}
              max={64}
              step={1}
              value={trace.colors}
              onValueChange={(v) => set({ colors: v })}
            />
          )}
        </Field>
      )}
      <Field label={t("svg.speckle")} hint={t("svg.speckleHint")}>
        {(id) => (
          <Slider
            id={id}
            min={0}
            max={32}
            step={1}
            value={trace.speckle}
            onValueChange={(v) => set({ speckle: v })}
          />
        )}
      </Field>
      <Field label={t("svg.curves")}>
        {() => (
          <Segmented
            value={trace.mode}
            onValueChange={(v) => set({ mode: v as Trace["mode"] })}
            options={(["spline", "polygon", "pixel"] as const).map((m) => ({
              value: m,
              label: t(`svg.curve.${m}`),
            }))}
          />
        )}
      </Field>
      <div className="tool-actions">
        <Button variant="primary" icon={<Wand2 />} loading={busy} disabled={!source} onClick={run}>
          {t("svg.vectorize")}
        </Button>
        <span className="t-meta fg-3">{t("svg.local")}</span>
      </div>
    </>
  );
}

function ImportPanel({ onDone }: { onDone: (assetId: string) => void }) {
  const { t } = useTranslation();
  const file = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);

  const take = (files: FileList | null) => {
    const f = Array.from(files ?? []).find(
      (x) => x.type === "image/svg+xml" || x.name.toLowerCase().endsWith(".svg"),
    );
    if (!f) {
      toast({ tone: "warn", title: t("svg.notSvg") });
      return;
    }
    if (!inTauri) {
      toast({ tone: "info", title: t("references.desktopOnly") });
      return;
    }
    setBusy(true);
    assetImport(f)
      .then((item) => {
        actions.addItem(item);
        toast({ tone: "ok", title: t("svg.imported") });
        onDone(item.id);
      })
      .catch((e: unknown) =>
        toast({ tone: "err", title: t("svg.importFailed"), description: String(e) }),
      )
      .finally(() => setBusy(false));
  };

  return (
    <div
      className={cx("svg-drop", over && "is-over")}
      onDragOver={(e: DragEvent) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e: DragEvent) => {
        e.preventDefault();
        setOver(false);
        take(e.dataTransfer.files);
      }}
    >
      <FileUp aria-hidden />
      <p className="t-meta fg-2">{t("svg.dropHint")}</p>
      <Button icon={<FileUp />} loading={busy} onClick={() => file.current?.click()}>
        {t("svg.pickFile")}
      </Button>
      <input
        ref={file}
        type="file"
        accept=".svg,image/svg+xml"
        hidden
        onChange={(e) => take(e.target.files)}
      />
    </div>
  );
}

type Backdrop = "checker" | "light" | "dark";

/** Stage and side panel of the open document, or null while nothing is open. */
function useEditor(work: Work | null, setWork: (w: Work | null) => void) {
  const { t } = useTranslation();
  const project = useStudio((s) => s.project);
  const [selected, setSelected] = useState<string[]>([]);
  const [view, setView] = useState<"after" | "before">("after");
  const [tab, setTab] = useState("palette");
  const [backdrop, setBackdrop] = useState<Backdrop>("checker");
  const [busy, setBusy] = useState(false);
  if (!work) return null;
  const { doc } = work;
  const changed = work.history.length > 0;

  const push = (next: SvgDoc) => {
    setWork({ ...work, doc: next, history: [...work.history, doc] });
    setView("after");
  };
  const apply = (ops: SvgOp[]) =>
    svgApply(doc.code, ops).then(
      (next) => {
        push(next);
        const r = next.applied?.rejected ?? [];
        if (r.length)
          toast({ tone: "warn", title: t("svg.rejected", { count: r.length }), description: r[0] });
      },
      (e: unknown) => toast({ tone: "err", title: t("svg.editFailed"), description: String(e) }),
    );
  const undo = () => {
    const prev = work.history.at(-1);
    if (prev) setWork({ ...work, doc: prev, history: work.history.slice(0, -1) });
  };
  const save = () => {
    setBusy(true);
    svgSave({
      code: doc.code,
      source: work.parentId ? "edit" : work.source,
      prompt: work.prompt || t("svg.savedPrompt"),
      parentId: work.parentId,
      project,
    })
      .then((item) => {
        actions.addItem(item);
        setWork({ ...work, original: doc, history: [], parentId: item.id, source: "edit" });
        toast({ tone: "ok", title: t("svg.saved") });
      })
      .catch((e: unknown) =>
        toast({ tone: "err", title: t("svg.saveFailed"), description: String(e) }),
      )
      .finally(() => setBusy(false));
  };

  const pick = (e: MouseEvent<HTMLImageElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    void svgHit(doc.code, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height).then(
      (key) => {
        setSelected(key ? (e.shiftKey ? [...new Set([...selected, key])] : [key]) : []);
        // AI edit works on the selection too, so a pick leaves that tab open.
        if (key && tab !== "ai") setTab("elements");
      },
      () => undefined,
    );
  };

  const shown = view === "before" ? work.original : doc;
  const root = doc.elements[0]?.key ?? "@0";

  const stage = (
    <>
      <div className="stage-bar">
        {changed && (
          <Segmented
            value={view}
            onValueChange={(v) => setView(v as "after" | "before")}
            options={[
              { value: "before", label: t("svg.before") },
              { value: "after", label: t("svg.after") },
            ]}
          />
        )}
        <Segmented
          aria-label={t("svg.backdrop")}
          value={backdrop}
          onValueChange={(v) => setBackdrop(v as Backdrop)}
          options={(["checker", "light", "dark"] as const).map((v) => ({
            value: v,
            label: t(`svg.backdrops.${v}`),
          }))}
        />
        <span className="spacer" />
        <IconButton label={t("svg.undo")} icon={<Undo2 />} disabled={!changed} onClick={undo} />
        <Button
          variant="primary"
          icon={<Save />}
          loading={busy}
          disabled={!!work.parentId && !changed}
          onClick={save}
        >
          {t(work.parentId ? "svg.saveVersion" : "svg.save")}
        </Button>
        {work.parentId && !changed && (
          <Button variant="ghost" onClick={() => work.parentId && inspect(work.parentId)}>
            {t("tools.inspect")}
          </Button>
        )}
      </div>
      <div className="stage-view">
        <div className={cx("svg-stage", `is-${backdrop}`)} key={shown.preview.length}>
          <img
            src={shown.preview}
            alt={t("svg.previewAlt")}
            draggable={false}
            onClick={view === "after" ? pick : undefined}
            style={{ "--ar": doc.info.width / doc.info.height } as CSSProperties}
          />
        </div>
      </div>
      <div className="stage-foot t-meta fg-3">
        <span className="t-mono fg-2">
          {t("svg.info", {
            w: Math.round(doc.info.width),
            h: Math.round(doc.info.height),
            n: doc.info.elements,
            kb: (doc.info.bytes / 1024).toFixed(1),
          })}
        </span>
        {doc.cleaned && <Badge tone="warn">{t("svg.cleanedShort")}</Badge>}
        <span className="spacer" />
        <span>{t("svg.pickHint")}</span>
      </div>
    </>
  );
  const side = (
    <div className="svg-side">
      <Tabs
        value={tab}
        onValueChange={setTab}
        tabs={[
          {
            value: "palette",
            label: t("svg.tab.palette"),
            content: <PalettePanel doc={doc} apply={apply} />,
          },
          {
            value: "text",
            label: t("svg.tab.text"),
            content: <TextPanel doc={doc} apply={apply} />,
          },
          {
            value: "elements",
            label: t("svg.tab.elements"),
            content: (
              <ElementsPanel
                doc={doc}
                root={root}
                selected={selected}
                onSelect={setSelected}
                apply={apply}
              />
            ),
          },
          {
            value: "ai",
            label: t("svg.tab.ai"),
            content: <AiPanel doc={doc} selected={selected} onResult={push} />,
          },
          { value: "export", label: t("svg.tab.export"), content: <ExportPanel doc={doc} /> },
        ]}
      />
    </div>
  );
  return { stage, side };
}

function PalettePanel({ doc, apply }: { doc: SvgDoc; apply: (ops: SvgOp[]) => Promise<void> }) {
  const { t } = useTranslation();
  const [swap, setSwap] = useState<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The native picker fires on every move; one edit per pause keeps the undo stack useful.
  const recolor = (from: string, to: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void apply([{ op: "recolor", map: { [from]: to } }]), 300);
  };
  if (!doc.palette.length) return <p className="t-meta fg-3">{t("svg.noColors")}</p>;
  const [a, b] = swap;
  return (
    <div className="svg-panel">
      <div className="svg-swatches">
        {doc.palette.map((s) => (
          <div
            key={s.color}
            className={cx("svg-swatch", swap.includes(s.color) && "is-picked")}
            title={t("svg.uses", { count: s.uses })}
          >
            <input
              type="color"
              aria-label={t("svg.recolor", { color: s.color })}
              defaultValue={s.color}
              onChange={(e) => recolor(s.color, e.target.value)}
            />
            <button
              type="button"
              className="t-mono"
              aria-pressed={swap.includes(s.color)}
              onClick={() =>
                setSwap((x) =>
                  x.includes(s.color) ? x.filter((c) => c !== s.color) : [...x, s.color].slice(-2),
                )
              }
            >
              {s.color}
            </button>
          </div>
        ))}
      </div>
      <div className="tool-row">
        <Button
          size="sm"
          disabled={!a || !b}
          onClick={() => {
            if (a && b) void apply([{ op: "recolor", map: { [a]: b, [b]: a } }]);
            setSwap([]);
          }}
        >
          {t("svg.swap")}
        </Button>
        <span className="t-meta fg-3">{t("svg.swapHint")}</span>
      </div>
    </div>
  );
}

const WEIGHTS = ["300", "400", "500", "600", "700", "800"];

function TextPanel({ doc, apply }: { doc: SvgDoc; apply: (ops: SvgOp[]) => Promise<void> }) {
  const { t } = useTranslation();
  if (!doc.texts.length) return <p className="t-meta fg-3">{t("svg.noTexts")}</p>;
  // Inputs commit on blur; the key resets them when the document changes underneath.
  const commit = (before: string | null, value: string, op: (v: string) => SvgOp) => {
    if (value.trim() !== (before ?? "").trim()) void apply([op(value)]);
  };
  return (
    <div className="svg-panel">
      <p className="t-meta fg-3">{t("svg.fontNote")}</p>
      {doc.texts.map((x) => (
        <div key={`${x.key}-${doc.code.length}`} className="svg-text">
          <Input
            aria-label={t("svg.text")}
            defaultValue={x.text}
            onBlur={(e) =>
              commit(x.text, e.target.value, (v) => ({ op: "set_text", id: x.key, text: v }))
            }
          />
          <div className="tool-row">
            <Input
              aria-label={t("svg.font")}
              placeholder={t("svg.font")}
              defaultValue={x.fontFamily ?? ""}
              onBlur={(e) =>
                commit(x.fontFamily, e.target.value, (v) => ({
                  op: "set_style",
                  id: x.key,
                  props: { "font-family": v.trim() || null },
                }))
              }
            />
            <Input
              aria-label={t("svg.fontSize")}
              placeholder={t("svg.fontSize")}
              defaultValue={x.fontSize ?? ""}
              onBlur={(e) =>
                commit(x.fontSize, e.target.value, (v) => ({
                  op: "set_style",
                  id: x.key,
                  props: { "font-size": v.trim() || null },
                }))
              }
            />
            <Select
              compact
              aria-label={t("svg.fontWeight")}
              value={x.fontWeight ?? undefined}
              placeholder={t("svg.fontWeight")}
              options={WEIGHTS.map((w) => ({ value: w, label: w }))}
              onValueChange={(w) =>
                void apply([{ op: "set_style", id: x.key, props: { "font-weight": w } }])
              }
            />
          </div>
        </div>
      ))}
    </div>
  );
}

function ElementsPanel({
  doc,
  root,
  selected,
  onSelect,
  apply,
}: {
  doc: SvgDoc;
  root: string;
  selected: string[];
  onSelect: (keys: string[]) => void;
  apply: (ops: SvgOp[]) => Promise<void>;
}) {
  const { t } = useTranslation();
  const setRoot = (name: string, value: string) =>
    void apply([{ op: "set_attr", id: root, name, value: value.trim() || null }]);
  const rootEl = { width: "", height: "", viewBox: doc.info.viewBox ?? "" };
  return (
    <div className="svg-panel">
      <div className="tool-row" key={doc.code.length}>
        {(["width", "height", "viewBox"] as const).map((name) => (
          <Field key={name} label={t(`svg.attr.${name}`)}>
            {(id) => (
              <Input
                id={id}
                mono
                defaultValue={rootEl[name]}
                placeholder={name === "viewBox" ? "" : t("svg.auto")}
                onBlur={(e) => e.target.value !== rootEl[name] && setRoot(name, e.target.value)}
              />
            )}
          </Field>
        ))}
      </div>
      <ul className="svg-tree">
        {doc.elements.slice(1).map((el) => (
          <li
            key={el.key}
            className={cx(selected.includes(el.key) && "is-selected", el.hidden && "is-hidden")}
            style={{ paddingLeft: `calc(var(--sp-4) * ${el.depth})` }}
          >
            <button type="button" className="svg-tree-name" onClick={() => onSelect([el.key])}>
              <span className="t-mono">{t("svg.tag", { name: el.name })}</span>
              {el.label && <span className="fg-3 t-meta">{el.label}</span>}
            </button>
            <IconButton
              size="sm"
              label={t(el.hidden ? "svg.show" : "svg.hide")}
              icon={el.hidden ? <EyeOff /> : <Eye />}
              onClick={() =>
                void apply([
                  { op: "set_style", id: el.key, props: { display: el.hidden ? null : "none" } },
                ])
              }
            />
            <IconButton
              size="sm"
              label={t("svg.delete")}
              icon={<Trash2 />}
              onClick={() => void apply([{ op: "delete", id: el.key }])}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

function AiPanel({
  doc,
  selected,
  onResult,
}: {
  doc: SvgDoc;
  selected: string[];
  onResult: (d: SvgDoc) => void;
}) {
  const { t } = useTranslation();
  const overrides = useAi((s) => s.overrides);
  const [instruction, setInstruction] = useState("");
  const [streamed, setStreamed] = useState<number | null>(null);
  const [outline, setOutline] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  const large = isLarge(doc);

  useEffect(() => {
    if (!large || !inTauri) return;
    let stale = false;
    svgOutline(doc.code, selected).then(
      (o) => !stale && setOutline(o),
      () => undefined,
    );
    return () => {
      stale = true;
    };
  }, [large, doc.code, selected]);

  const messages = !instruction.trim()
    ? null
    : large
      ? outline === null
        ? null
        : opsMessages(instruction, outline, overrides)
      : editMessages(instruction, doc.code, overrides);
  const budget = large ? OPS_TOKENS : EDIT_TOKENS;
  const estimate = useEstimate(messages, budget);

  const run = () => {
    if (!messages) return;
    setStreamed(0);
    setSummary(null);
    const done = (next: SvgDoc) => {
      onResult(next);
      if (next.applied) {
        setSummary(
          t("svg.opsSummary", {
            applied: next.applied.applied,
            rejected: next.applied.rejected.length,
          }),
        );
      } else {
        const d = diffSummary(doc, next);
        setSummary(
          t("svg.diffSummary", {
            e0: d.elements[0],
            e1: d.elements[1],
            c0: d.colors[0],
            c1: d.colors[1],
            k0: d.kb[0].toFixed(1),
            k1: d.kb[1].toFixed(1),
          }),
        );
      }
      if (next.cleaned) toast({ tone: "warn", title: t("svg.cleaned") });
    };
    cancel.current = runChat(messages, budget, {
      onText: setStreamed,
      onDone: (full) => {
        setStreamed(null);
        (large ? svgApplyAnswer(doc.code, full) : svgCheck(full)).then(done, (e: unknown) =>
          toast({ tone: "err", title: t("svg.invalid"), description: String(e) }),
        );
      },
      onError: (e) => {
        setStreamed(null);
        toast({
          tone: "err",
          title: t("promptAi.failed"),
          description: e === "noProvider" ? t("promptAi.noProviderBody") : e,
        });
      },
    });
  };

  return (
    <div className="svg-panel">
      <TaskChoice task="svg" compact />
      <Textarea
        rows={3}
        value={instruction}
        aria-label={t("svg.instruction")}
        placeholder={t("svg.instructionPlaceholder")}
        onChange={(e) => setInstruction(e.target.value)}
      />
      <div className="tool-row">
        <Tag>{t(large ? "svg.modeOps" : "svg.modeWhole")}</Tag>
        {selected.map((k) => (
          <Tag key={k}>{t("svg.selectedKey", { key: k })}</Tag>
        ))}
      </div>
      <div className="tool-actions">
        {streamed === null ? (
          <Button variant="primary" icon={<Sparkles />} disabled={!messages} onClick={run}>
            {t("svg.applyAi")}
          </Button>
        ) : (
          <>
            <Button loading>{t("svg.writing", { kb: (streamed / 1024).toFixed(1) })}</Button>
            <Button variant="ghost" onClick={() => cancel.current?.()}>
              {t("promptAi.stop")}
            </Button>
          </>
        )}
        {estimate && <span className="t-meta fg-3">{estimate}</span>}
      </div>
      {summary && <p className="t-meta svg-summary">{summary}</p>}
    </div>
  );
}

function ExportPanel({ doc }: { doc: SvgDoc }) {
  const { t } = useTranslation();
  const [format, setFormat] = useState<"svg" | "png">("svg");
  const [width, setWidth] = useState(String(Math.max(16, Math.round(doc.info.width * 2))));
  const [flat, setFlat] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = () => {
    setBusy(true);
    svgExport({
      code: doc.code,
      format,
      width: Number(width) || undefined,
      textToPaths: flat,
      name: t("svg.exportName"),
    })
      .then((path) => toast({ tone: "ok", title: t("svg.exported"), description: path }))
      .catch((e: unknown) =>
        toast({ tone: "err", title: t("svg.exportFailed"), description: String(e) }),
      )
      .finally(() => setBusy(false));
  };
  return (
    <div className="svg-panel">
      <Segmented
        value={format}
        onValueChange={(v) => setFormat(v as "svg" | "png")}
        options={[
          { value: "svg", label: t("svg.formatSvg") },
          { value: "png", label: t("svg.formatPng") },
        ]}
      />
      {format === "png" ? (
        <Field label={t("svg.pngWidth")} hint={t("svg.pngHint")}>
          {(id) => (
            <Input
              id={id}
              mono
              inputMode="numeric"
              value={width}
              onChange={(e) => setWidth(e.target.value.replace(/\D/g, ""))}
            />
          )}
        </Field>
      ) : (
        <Switch checked={flat} onCheckedChange={setFlat} label={t("svg.textToPaths")} />
      )}
      <div className="tool-actions">
        <Button icon={<Download />} loading={busy} onClick={run}>
          {t("svg.export")}
        </Button>
        <span className="t-meta fg-3">{t("svg.exportHint")}</span>
      </div>
    </div>
  );
}
