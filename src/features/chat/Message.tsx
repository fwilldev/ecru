import { useState, type ReactNode } from "react";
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
import { cx } from "../../components";
import { actions } from "../../data/store";
import { ChatThumb, Gallery } from "./Gallery";
import { Markdown } from "./Markdown";
import type { PlanTask } from "./api";
import type { UiMessage, UiToolLog } from "./state";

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
  const c = m.content;
  const thinking = m.streaming && !c.text && !c.toolCalls.length;
  const finished = m.planStatus === "done" && m.assetIds.length > 0;
  return (
    <article className={cx("msg msg-assistant", focused && "is-focused")} data-msg={m.id}>
      {c.toolCalls.length > 0 && <ToolRows calls={c.toolCalls} />}
      {thinking && (
        <p className="msg-thinking t-meta fg-3">
          <LoaderCircle className="spin" aria-hidden />
          {t("chat.thinking")}
        </p>
      )}
      {c.text && (
        <div className={cx("msg-text", m.streaming && "is-streaming")}>
          <Markdown text={c.text} />
        </div>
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
