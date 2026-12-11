import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Check,
  ChevronRight,
  CircleAlert,
  Clapperboard,
  Copy,
  LoaderCircle,
  Maximize2,
  Pencil,
  Shuffle,
  SquareArrowOutUpRight,
} from "lucide-react";
import { formatUsd } from "../../catalog/price";
import { cx, tokenMs } from "../../components";
import { actions } from "../../data/store";
import { ChatThumb, Gallery } from "./Gallery";
import { Markdown } from "./Markdown";
import type { PlanTask } from "./api";
import { lastLine, thoughtSecs, type UiMessage, type UiToolLog } from "./state";

interface MessageProps {
  message: UiMessage;
  focused: boolean;
  plan: ReactNode;
  /** Puts text into the composer (the user finishes and sends it). */
  onSuggest: (text: string) => void;
  /** Sends text as the next user message. */
  onPrompt: (text: string) => void;
}

export function Message({ message: m, focused, plan, onSuggest, onPrompt }: MessageProps) {
  const { t } = useTranslation();
  const c = m.content;
  const last = c.toolCalls[c.toolCalls.length - 1];
  // Working until the answer shows: no text or plan yet, or a tool still runs after some text.
  const busy = m.role !== "user" && !!m.streaming && !m.plan && (!c.text || !!last?.running);
  const [shown, setShown] = useState(busy);
  if (busy && !shown) setShown(true);
  if (m.role === "user") {
    return (
      <article className={cx("msg msg-user", focused && "is-focused")} data-msg={m.id}>
        {m.content.attachments.length > 0 && (
          <div className="msg-attachments">
            {m.content.attachments.map((id) => (
              <ChatThumb key={id} id={id} small />
            ))}
          </div>
        )}
        {m.content.text && <p className="msg-user-text">{m.content.text}</p>}
      </article>
    );
  }
  const finished = m.planStatus === "done" && m.assetIds.length > 0;
  const thinkingNow = m.thinkingSince != null;
  return (
    <article className={cx("msg msg-assistant", focused && "is-focused")} data-msg={m.id}>
      {c.thinking && !thinkingNow && <Thought text={c.thinking} ms={c.thinkingMs} />}
      {m.thinkingIgnored && <p className="t-meta fg-3">{t("chat.thinking.ignored")}</p>}
      {c.toolCalls.length > 0 && <ToolRows calls={c.toolCalls} />}
      {c.text && (
        <div className={cx("msg-text", m.streaming && "is-streaming")}>
          <Markdown text={c.text} />
        </div>
      )}
      {shown && (
        <Working
          activity={activityOf(c.toolCalls)}
          preview={thinkingNow ? lastLine(c.thinking) : ""}
          since={m.createdAt}
          leaving={!busy}
          onGone={setShown}
        />
      )}
      {c.ask && (
        <div className="msg-ask">
          <p className="t-strong">{c.ask.question}</p>
          <div className="msg-ask-choices">
            {c.ask.choices.map((choice) => (
              <button key={choice} type="button" className="chip" onClick={() => onPrompt(choice)}>
                {choice}
              </button>
            ))}
          </div>
        </div>
      )}
      {plan}
      {m.assetIds.length > 0 && <Gallery ids={m.assetIds} />}
      {finished && <Suggestions ids={m.assetIds} onSuggest={onSuggest} onPrompt={onPrompt} />}
      {c.error && (
        <p className="msg-error t-meta" role="alert">
          <CircleAlert aria-hidden />
          <span>{c.error}</span>
        </p>
      )}
      {c.cancelled && <p className="t-meta fg-3">{t("chat.stopped")}</p>}
      {!m.streaming && m.costUsd != null && m.costUsd > 0 && (
        <p className="msg-cost t-mono t-meta fg-3">
          {t("chat.llmCost", { usd: formatUsd(m.costUsd) })}
        </p>
      )}
    </article>
  );
}

const ACTIVITY: Record<string, "models" | "library" | "plan"> = {
  list_models: "models",
  search_library: "library",
  get_asset: "library",
  list_characters: "library",
  list_projects: "library",
  estimate_cost: "plan",
  propose_plan: "plan",
};

/** What the director does right now: the running tool call, otherwise it thinks. */
export function activityOf(calls: UiToolLog[]) {
  const last = calls[calls.length - 1];
  return (last?.running && ACTIVITY[last.name]) || "thinking";
}

/** Seconds since `since` once at least 3 s passed, else null; ticks every second. */
function useElapsed(since: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const s = Math.floor((now - since) / 1000);
  return s >= 3 ? s : null;
}

/**
 * The assistant row while the director works: pulsing dots, the current activity and the elapsed
 * time. When the answer arrives it drops out of the flow and fades over the incoming text.
 */
function Working({
  activity,
  preview,
  since,
  leaving,
  onGone,
}: {
  activity: ReturnType<typeof activityOf>;
  /** The last line of the thinking while it streams. */
  preview: string;
  since: number;
  leaving: boolean;
  /** Stable (a state setter), so the exit animation is not restarted by re-renders. */
  onGone: (shown: false) => void;
}) {
  const { t } = useTranslation();
  const el = useRef<HTMLParagraphElement>(null);
  const elapsed = useElapsed(since);
  useLayoutEffect(() => {
    const node = el.current;
    if (!leaving || !node) return;
    // WAAPI resolves at once when the token is 0 (reduced motion), so the row never sticks.
    const a = node.animate([{}, { opacity: 0, transform: "translateY(-4px)" }], {
      duration: tokenMs(node, "--dur-base"),
      easing: getComputedStyle(node).getPropertyValue("--ease-out").trim(),
      fill: "forwards",
    });
    a.finished.then(
      () => onGone(false),
      () => undefined,
    );
    return () => a.cancel();
  }, [leaving, onGone]);
  return (
    <p
      ref={el}
      className={cx("msg-working t-meta", leaving && "is-leaving")}
      role="status"
      aria-label={t("chat.working.label")}
    >
      <span className="msg-working-dots" aria-hidden>
        <span />
        <span />
        <span />
      </span>
      <span key={activity} className="msg-working-label">
        {t(`chat.working.${activity}`)}
      </span>
      {elapsed != null && (
        <span className="msg-working-time t-mono fg-3">
          {t("chat.working.elapsed", { s: elapsed })}
        </span>
      )}
      {preview && (
        <span className="msg-working-preview fg-3" aria-hidden>
          {preview}
        </span>
      )}
    </p>
  );
}

/** "Thought for 6 s": the model's thinking, collapsed until opened; muted and selectable. */
function Thought({ text, ms }: { text: string; ms: number | undefined }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div className={cx("msg-thought", open && "is-open")}>
      <button
        type="button"
        className="msg-thought-head t-meta"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span>{t("chat.thinking.thought", { s: thoughtSecs(ms) })}</span>
        <ChevronRight className="msg-thought-chevron" aria-hidden />
      </button>
      {open && <div className="msg-thought-text t-meta">{text}</div>}
    </div>
  );
}

const TOOL_LABEL = {
  list_models: "chat.tool.listModels",
  search_library: "chat.tool.searchLibrary",
  get_asset: "chat.tool.getAsset",
  list_characters: "chat.tool.listCharacters",
  list_projects: "chat.tool.listProjects",
  estimate_cost: "chat.tool.estimateCost",
  get_job: "chat.tool.getJob",
  propose_plan: "chat.tool.proposePlan",
  ask_user: "chat.tool.askUser",
} as const;

/** One line per tool call ("Listed models for text-to-image"); the summary unfolds on click. */
function ToolRows({ calls }: { calls: UiToolLog[] }) {
  const { t } = useTranslation();
  return (
    <ul className="tool-rows">
      {calls.map((call, i) => {
        const args = (call.arguments ?? {}) as Record<string, unknown>;
        const key = TOOL_LABEL[call.name as keyof typeof TOOL_LABEL] ?? "chat.tool.other";
        const task = typeof args.task === "string" ? (args.task as PlanTask) : null;
        const label = t(key, {
          name: call.name,
          task: task ? t(`chat.task.${task}`, { defaultValue: task }) : "",
          query: typeof args.query === "string" ? args.query : "",
          id: typeof args.id === "string" ? args.id : "",
        });
        return <ToolRow key={call.id ?? i} call={call} label={label} />;
      })}
    </ul>
  );
}

function ToolRow({ call, label }: { call: UiToolLog; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <li className={cx("tool-row", !call.ok && "is-failed", open && "is-open")}>
      <button
        type="button"
        className="tool-row-head t-meta"
        aria-expanded={open}
        disabled={!call.summary}
        onClick={() => setOpen((o) => !o)}
      >
        {call.running ? (
          <LoaderCircle className="spin" aria-hidden />
        ) : call.ok ? (
          <Check aria-hidden />
        ) : (
          <CircleAlert aria-hidden />
        )}
        <span>{label}</span>
        {call.summary && <ChevronRight className="tool-row-chevron" aria-hidden />}
      </button>
      {open && <p className="tool-row-summary t-mono t-meta fg-3">{call.summary}</p>}
    </li>
  );
}

/** Follow-ups under finished results; they only write or send a message, never start paid work. */
function Suggestions({
  ids,
  onSuggest,
  onPrompt,
}: {
  ids: string[];
  onSuggest: (text: string) => void;
  onPrompt: (text: string) => void;
}) {
  const { t } = useTranslation();
  const list = ids.join(", ");
  const first = ids[0] ?? "";
  return (
    <div className="msg-suggest">
      <button
        type="button"
        className="chip"
        onClick={() => onPrompt(t("chat.suggest.variationText", { ids: list }))}
      >
        <Copy aria-hidden />
        {t("chat.suggest.variation")}
      </button>
      <button
        type="button"
        className="chip"
        onClick={() => onPrompt(t("chat.suggest.animateText", { id: first }))}
      >
        <Clapperboard aria-hidden />
        {t("chat.suggest.animate")}
      </button>
      <button
        type="button"
        className="chip"
        onClick={() => onPrompt(t("chat.suggest.upscaleText", { id: first }))}
      >
        <Maximize2 aria-hidden />
        {t("chat.suggest.upscale")}
      </button>
      <button
        type="button"
        className="chip"
        onClick={() => onSuggest(t("chat.suggest.editText", { id: first }))}
      >
        <Pencil aria-hidden />
        {t("chat.suggest.edit")}
      </button>
      <button type="button" className="chip" onClick={() => actions.recreate(first)}>
        <Shuffle aria-hidden />
        {t("actions.recreate")}
      </button>
      <button type="button" className="chip" onClick={() => void actions.openInStudio(first)}>
        <SquareArrowOutUpRight aria-hidden />
        {t("chat.suggest.studio")}
      </button>
    </div>
  );
}
