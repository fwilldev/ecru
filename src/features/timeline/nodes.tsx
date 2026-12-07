import { memo, useState, type DragEvent } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { TriangleAlert } from "lucide-react";
import {
  Handle,
  Position,
  getBezierPath,
  useViewportStore,
  type EdgeProps,
  type Node,
  type NodeProps,
  type ViewportStore,
} from "@xyflow/react";
import type { ImageRole } from "../../catalog/types";
import { formatUsd } from "../../catalog/price";
import { Tooltip, cx, useFresh, useSettled } from "../../components";
import { ASSET_MIME, mediaOf, type Asset } from "../../data/assets";
import { useBlurred, useProgress } from "../../data/store";
import { Reveal } from "../library/Reveal";
import { THUMB_H } from "./layout";

export type AssetNode = Node<{ asset: Asset }, "asset">;

/** Level of detail: full cards, thumbnails only, or plain blocks when zoomed far out. */
export type Lod = "full" | "mid" | "low";
export const lodOf = (zoom: number): Lod => (zoom >= 0.55 ? "full" : zoom >= 0.12 ? "mid" : "low");
const lodSelector = (s: ViewportStore) => lodOf(s.transform[2]);

export function assetDetail(a: Asset, t: TFunction) {
  const size = a.kind === "video" ? `${Math.min(a.width, a.height)}p` : `${a.width}×${a.height}`;
  const cost = a.provider === "local" ? t("timeline.local") : formatUsd(a.cost);
  return `${size} · ${cost}`;
}

const handleStyle = { top: THUMB_H / 2 };

export const AssetCard = memo(function AssetCard({ data, selected }: NodeProps<AssetNode>) {
  const { t } = useTranslation();
  const lod = useViewportStore(lodSelector);
  const [hover, setHover] = useState(false);
  const a = data.asset;
  const media = mediaOf(a);
  const blurred = useBlurred(a.id) && a.status === "done";
  const fresh = useFresh(a.createdAt);
  const [settled, clearSettled] = useSettled(a.id, a.status);
  const handles = (
    <>
      <Handle type="target" position={Position.Left} style={handleStyle} isConnectable={false} />
      <Handle type="source" position={Position.Right} style={handleStyle} isConnectable={false} />
    </>
  );

  if (lod === "low") {
    return (
      <div
        className={cx("card card-block", `is-${a.status}`, selected && "is-selected")}
        data-asset={a.id}
      >
        {handles}
      </div>
    );
  }

  const full = lod === "full";
  const drag = (e: DragEvent) => {
    e.dataTransfer.setData(ASSET_MIME, a.id);
    e.dataTransfer.effectAllowed = "copy";
  };

  let thumb;
  if (a.status === "running") {
    thumb = <RunningThumb asset={a} label={full} />;
  } else if (a.status === "failed") {
    thumb = (
      <div className="card-th card-th-failed">
        <TriangleAlert aria-hidden />
        {full && <span className="t-label">{t("timeline.failed")}</span>}
      </div>
    );
  } else {
    thumb = (
      <div className="card-th">
        {media.thumb && <Thumb src={media.thumb} fade={settled === "done"} />}
        {full && hover && media.video && (
          <video src={media.video} autoPlay muted loop playsInline />
        )}
        {full && a.status === "done" && <Reveal id={a.id} />}
        {full && a.kind === "video" && (
          <span className="card-badge t-mono">
            {t("timeline.seconds", { n: a.duration?.toFixed(1) })}
          </span>
        )}
      </div>
    );
  }

  const card = (
    <div
      className={cx(
        "card",
        `is-${a.status}`,
        selected && "is-selected",
        full && "nopan",
        blurred && "is-blurred",
        fresh && "is-new",
        settled && "is-settled",
        settled === "done" && "is-finished",
      )}
      data-asset={a.id}
      data-kind={a.kind}
      draggable={full && a.status === "done"}
      onDragStart={drag}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onAnimationEnd={(e) => {
        if (e.animationName === "ecru-flash" || settled === "failed") clearSettled();
      }}
    >
      {handles}
      {thumb}
      <div className="card-meta">
        {full && (
          <>
            <div className="card-name">{a.modelName}</div>
            <div className="card-detail t-mono">
              {a.status === "failed"
                ? a.error?.split(":")[0]
                : a.status === "running"
                  ? t("timeline.ratio", { ratio: a.ratio.replace("x", ":") })
                  : assetDetail(a, t)}
            </div>
          </>
        )}
      </div>
      {selected && (
        <span className="card-brackets" aria-hidden>
          <i />
          <i />
          <i />
          <i />
        </span>
      )}
    </div>
  );

  return a.status === "failed" && full ? (
    <Tooltip content={a.error} side="top">
      {card}
    </Tooltip>
  ) : (
    card
  );
});

/** With `fade`, the image stays hidden until decoded and then fades in instead of popping in. */
function Thumb({ src, fade }: { src: string; fade: boolean }) {
  const [phase, setPhase] = useState<"wait" | "in" | undefined>(fade ? "wait" : undefined);
  const show = () => setPhase((p) => (p === "wait" ? "in" : p));
  return (
    <img
      src={src}
      alt=""
      draggable={false}
      decoding="async"
      loading="lazy"
      data-fade={phase}
      onLoad={show}
      onError={show}
    />
  );
}

function RunningThumb({ asset, label }: { asset: Asset; label: boolean }) {
  const { t } = useTranslation();
  const pct = Math.round(useProgress(asset.id, asset.progress ?? -1) * 100);
  // Router jobs report a status text, not a percentage.
  if (pct < 0) {
    return (
      <div className="card-th card-th-running is-indeterminate">
        {label && <span className="t-label">{t("timeline.running")}</span>}
        {label && asset.progressText && (
          <span className="card-pct t-mono" title={asset.progressText}>
            {asset.progressText.slice(0, 24)}
          </span>
        )}
        <span className="card-progress" />
      </div>
    );
  }
  return (
    <div className="card-th card-th-running">
      {label && <span className="t-label">{t("timeline.running")}</span>}
      <span className="card-pct t-mono" title={asset.progressText}>
        {t("timeline.percent", { n: pct })}
      </span>
      <span className="card-progress" style={{ transform: `scaleX(${pct / 100})` }} />
    </div>
  );
}

export type ThreadEdgeData = { role: ImageRole };

/** Bezier thread from source to derived asset; the role shows as line pattern, not color. */
export const ThreadEdge = memo(function ThreadEdge({
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  data,
}: EdgeProps & { data?: ThreadEdgeData }) {
  const [path] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition: Position.Right,
    targetX: targetX - 4,
    targetY,
    targetPosition: Position.Left,
  });
  return (
    <path
      className={`thread thread-${data?.role ?? "reference"}`}
      d={path}
      data-s={source}
      data-t={target}
    />
  );
});

export const nodeTypes = { asset: AssetCard };
export const edgeTypes = { thread: ThreadEdge };
