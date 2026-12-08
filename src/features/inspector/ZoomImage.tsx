import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, cx } from "../../components";

/**
 * An image fitted into its box (never upscaled), with wheel zoom, drag to pan, double-click for 100 %
 * and Fit / 100 % buttons. Width and height may be 0 when unknown; the loaded image supplies them.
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
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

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
  const set = (z: number) => {
    setZoom(z);
    if (!z) setPan({ x: 0, y: 0 });
  };

  return (
    <>
      <div
        ref={box}
        className={cx("stage", zoom > 0 && "is-zoomed")}
        onWheel={(e) => {
          const next = Math.max(fitScale, Math.min(8, scale * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
          set(next <= fitScale + 1e-3 ? 0 : next);
        }}
        onPointerDown={(e) => {
          if (!zoom) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d) setPan({ x: d.px + e.clientX - d.x, y: d.py + e.clientY - d.y });
        }}
        onPointerUp={() => (drag.current = null)}
        onClick={(e) => e.target === e.currentTarget && !zoom && onBackdrop?.()}
      >
        <img
          src={src}
          alt=""
          draggable={false}
          className="checker"
          onDoubleClick={() => set(zoom ? 0 : 1)}
          onLoad={(e) => {
            const im = e.currentTarget;
            if (!width || !height) setNatural({ w: im.naturalWidth, h: im.naturalHeight });
          }}
          style={{
            width: iw * scale,
            height: ih * scale,
            transform: `translate(${pan.x}px, ${pan.y}px)`,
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
        <Button size="sm" variant="ghost" aria-pressed={!zoom} onClick={() => set(0)}>
          {t("inspector.fit")}
        </Button>
        <Button size="sm" variant="ghost" aria-pressed={zoom === 1} onClick={() => set(1)}>
          {t("inspector.actual")}
        </Button>
      </div>
    </>
  );
}
