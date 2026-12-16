import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, cx } from "../../components";
import { MAX_ZOOM, clampPan, panAt, wheelFactor, type Pan } from "./zoom";

/**
 * An image fitted into its box (never upscaled), zoomable like common photo viewers: wheel or pinch
 * zooms around the cursor (the point under it stays put), drag pans, the image never leaves the
 * stage, double-click toggles Fit / 100 % at the clicked point, `+` `-` `0` on the keyboard, and
 * Fit / 100 % buttons. Width and height may be 0 when unknown; the loaded image supplies them.
 */
export function ZoomImage({
  src,
  width = 0,
  height = 0,
  onBackdrop,
  children,
}: {
  src: string;
  width?: number;
  height?: number;
  /** A click on the empty stage while fitted. */
  onBackdrop?: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  // zoom 0 means "fit"; otherwise CSS px per image px.
  const [zoom, setZoom] = useState(0);
  const [pan, setPan] = useState<Pan>({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; px: number; py: number; moved: boolean } | null>(
    null,
  );

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(
      ([e]) => e && setSize({ w: e.contentRect.width, h: e.contentRect.height }),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const [natural, setNatural] = useState({ w: width, h: height });
  const iw = natural.w || 1;
  const ih = natural.h || 1;
  const fitScale = size.w ? Math.min(size.w / iw, size.h / ih, 1) : 0;
  const scale = zoom || fitScale;

  /** Zooms to `next` keeping the stage point `at` (relative to the stage centre) in place. */
  const zoomTo = (next: number, at: Pan = { x: 0, y: 0 }) => {
    if (!fitScale) return;
    const z = Math.max(fitScale, Math.min(MAX_ZOOM, next));
    if (z <= fitScale + 1e-3) {
      setZoom(0);
      setPan({ x: 0, y: 0 });
      return;
    }
    const p = panAt(pan, scale, z, at);
    setZoom(z);
    setPan(clampPan(p, { w: iw * z, h: ih * z }, size));
  };

  /** The pointer relative to the stage centre. */
  const at = (clientX: number, clientY: number): Pan => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return { x: 0, y: 0 };
    return { x: clientX - r.left - r.width / 2, y: clientY - r.top - r.height / 2 };
  };
  // Re-registered every render so it sees the current zoom and pan.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // React's onWheel is passive: preventDefault (no page scroll, no browser zoom on pinch) needs
    // a native listener.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const f = wheelFactor(e.deltaY, e.deltaMode, e.ctrlKey);
      zoomTo(scale * f, at(e.clientX, e.clientY));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  });

  return (
    <>
      <div
        ref={box}
        tabIndex={0}
        className={cx("stage", "zoom-stage", zoom > 0 && "is-zoomed")}
        onKeyDown={(e) => {
          if (e.metaKey || e.ctrlKey || e.altKey) return;
          if (e.key === "+" || e.key === "=") zoomTo(scale * 1.25);
          else if (e.key === "-") zoomTo(scale / 1.25);
          else if (e.key === "0") zoomTo(0);
          else return;
          e.preventDefault();
        }}
        onPointerDown={(e) => {
          if (!zoom || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          d.moved ||= Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 3;
          setPan(
            clampPan(
              { x: d.px + e.clientX - d.x, y: d.py + e.clientY - d.y },
              { w: iw * scale, h: ih * scale },
              size,
            ),
          );
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
        onClick={(e) => e.target === e.currentTarget && !zoom && onBackdrop?.()}
        // On the stage, not the image: pointer capture while panning retargets clicks to it.
        onDoubleClick={(e) => {
          if (e.target !== e.currentTarget || zoom) zoomTo(zoom ? 0 : 1, at(e.clientX, e.clientY));
        }}
      >
        <img
          src={src}
          alt=""
          draggable={false}
          className="checker"
          onLoad={(e) => {
            const im = e.currentTarget;
            if (!width || !height) setNatural({ w: im.naturalWidth, h: im.naturalHeight });
          }}
          style={{
            width: iw * scale,
            height: ih * scale,
            transform: `translate(-50%, -50%) translate(${pan.x}px, ${pan.y}px)`,
          }}
        />
        {children}
      </div>
      <div className="transport">
        <span className="t-mono fg-3">
          {t("inspector.dimensions", { w: natural.w, h: natural.h })}
        </span>
        <span className="spacer" />
        <span className="t-mono fg-2">{t("timeline.percent", { n: Math.round(scale * 100) })}</span>
        <Button size="sm" variant="ghost" aria-pressed={!zoom} onClick={() => zoomTo(0)}>
          {t("inspector.fit")}
        </Button>
        <Button size="sm" variant="ghost" aria-pressed={zoom === 1} onClick={() => zoomTo(1)}>
          {t("inspector.actual")}
        </Button>
      </div>
    </>
  );
}
