/**
 * The common frame of every tool: settings on the left, a stage on the right that shows the input as
 * the settings will change it, then the result.
 */
import { useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { Clapperboard, CornerDownLeft, ImagePlus, Search } from "lucide-react";
import { Button, ScrollArea, Segmented, cx } from "../../components";
import { mediaOf, type Asset } from "../../data/assets";
import { actions, useBlurred, useStudio } from "../../data/store";
import { Reveal } from "../library/Reveal";
import { inspect } from "./inspect";

export function ToolShell({
  title,
  body,
  children,
  stage,
  side,
}: {
  title: string;
  body: string;
  /** The form; a `.tool-actions` row in it sticks to the bottom. */
  children: ReactNode;
  stage: ReactNode;
  /** A second panel right of the stage. */
  side?: ReactNode;
}) {
  return (
    <div className={cx("tool-page", !!side && "has-side")}>
      <aside className="tool-panel">
        <header className="tool-head">
          <h1 className="t-page">{title}</h1>
          <p className="t-meta fg-2">{body}</p>
        </header>
        <ScrollArea className="tool-body">
          <div className="tool-form">{children}</div>
        </ScrollArea>
      </aside>
      <section className="tool-stage" aria-label={title}>
        {stage}
      </section>
      {side && <aside className="tool-side">{side}</aside>}
    </div>
  );
}

export const ratioOfAsset = (a: Asset) =>
  a.aspect ?? (a.width && a.height ? a.width / a.height : 16 / 9);

/** The largest box of a ratio that fits the stage; children fill it. */
export function FitBox({
  ratio,
  className,
  children,
  boxRef,
}: {
  ratio: number;
  className?: string;
  children: ReactNode;
  boxRef?: Ref<HTMLDivElement>;
}) {
  return (
    <div className="fit">
      <div
        ref={boxRef}
        className={cx("fit-box", className)}
        style={{ "--ar": ratio } as CSSProperties}
      >
        {children}
      </div>
    </div>
  );
}

/** An asset filling its parent box: image, or a video with the given props. */
export function Media({
  a,
  videoRef,
  controls,
  muted = true,
  loop,
  onTime,
  onPlay,
  onPause,
  onEnded,
}: {
  a: Asset;
  videoRef?: Ref<HTMLVideoElement>;
  controls?: boolean;
  muted?: boolean;
  loop?: boolean;
  onTime?: (seconds: number) => void;
  onPlay?: () => void;
  onPause?: () => void;
  onEnded?: () => void;
}) {
  const m = mediaOf(a);
  const hidden = useBlurred(a.id);
  return (
    <div className={cx("stage-media", hidden && "is-blurred")}>
      <Reveal id={a.id} />
      {a.kind === "video" && m.video ? (
        <video
          ref={videoRef}
          src={m.video}
          poster={m.thumb || undefined}
          controls={controls}
          muted={muted}
          loop={loop}
          playsInline
          onTimeUpdate={(e) => onTime?.(e.currentTarget.currentTime)}
          onPlay={onPlay}
          onPause={onPause}
          onEnded={onEnded}
        />
      ) : (
        <img src={m.full || m.thumb} alt="" draggable={false} />
      )}
    </div>
  );
}

/** Before and after over each other with a movable edge. */
function Compare({ before, after }: { before: Asset; after: Asset }) {
  const { t } = useTranslation();
  const [at, setAt] = useState(50);
  return (
    <>
      <Media a={after} />
      <div className="compare-before" style={{ clipPath: `inset(0 ${100 - at}% 0 0)` }}>
        <Media a={before} />
      </div>
      <span className="compare-tag t-label is-left">{t("tools.before")}</span>
      <span className="compare-tag t-label is-right">{t("tools.after")}</span>
      <span className="compare-line" style={{ left: `${at}%` }} aria-hidden />
      <input
        type="range"
        className="compare-range"
        aria-label={t("tools.compare")}
        min={0}
        max={100}
        value={at}
        onChange={(e) => setAt(Number(e.target.value))}
      />
    </>
  );
}

/**
 * Preview and result share the stage. A new result shows at once; the switch goes back to the input,
 * and changing a setting should too (`onView`).
 */
export function Stage({
  input,
  result,
  running,
  source,
  view,
  onView,
  onReuse,
}: {
  /** Live preview of the input, or the drop zone. */
  input: ReactNode;
  result: Asset | null;
  running?: boolean;
  /** The input image, for the before/after comparison. */
  source?: Asset;
  view: "input" | "result";
  onView: (v: "input" | "result") => void;
  /** Offers the result as the tool's next input. */
  onReuse?: (id: string) => void;
}) {
  const { t } = useTranslation();
  const comparable =
    result?.kind === "image" &&
    source?.kind === "image" &&
    Math.abs(ratioOfAsset(result) / ratioOfAsset(source) - 1) < 0.03;
  const showResult = view === "result" && !!result && !running;
  return (
    <>
      {result && !running && (
        <div className="stage-bar">
          <Segmented
            aria-label={t("tools.view")}
            value={view}
            onValueChange={(v) => onView(v as "input" | "result")}
            options={[
              { value: "input", label: t("tools.preview") },
              { value: "result", label: t("tools.result") },
            ]}
          />
          <span className="spacer" />
          <ResultActions a={result} onReuse={onReuse} />
        </div>
      )}
      <div className="stage-view">
        {showResult ? (
          <FitBox key={result.id} ratio={ratioOfAsset(result)} className="is-result">
            {comparable ? (
              <Compare before={source} after={result} />
            ) : (
              <Media a={result} controls loop muted={false} />
            )}
          </FitBox>
        ) : (
          input
        )}
        {running && (
          <div className="stage-running" role="status">
            <span className="t-label">{t("timeline.running")}</span>
          </div>
        )}
      </div>
    </>
  );
}

function ResultActions({ a, onReuse }: { a: Asset; onReuse?: (id: string) => void }) {
  const { t } = useTranslation();
  return (
    <>
      {onReuse && (
        <Button size="sm" variant="ghost" icon={<CornerDownLeft />} onClick={() => onReuse(a.id)}>
          {t("tools.reuse")}
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        icon={<ImagePlus />}
        onClick={() => actions.useAsReference(a.id)}
      >
        {t("actions.useAsRef")}
      </Button>
      {a.kind === "image" && (
        <Button
          size="sm"
          variant="ghost"
          icon={<Clapperboard />}
          onClick={() => actions.useAsStartFrame(a.id)}
        >
          {t("timeline.useAsStart")}
        </Button>
      )}
      <Button size="sm" icon={<Search />} onClick={() => inspect(a.id)}>
        {t("tools.inspect")}
      </Button>
    </>
  );
}

export const useAsset = (id: string | null | undefined) =>
  useStudio((s) => (id ? s.assets.find((a) => a.id === id) : undefined));
