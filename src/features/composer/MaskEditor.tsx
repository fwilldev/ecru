import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { Brush, Eraser } from "lucide-react";
import { Button, Dialog, Segmented, Slider } from "../../components";

export interface Stroke {
  erase: boolean;
  /** Brush diameter in image pixels. */
  size: number;
  points: [number, number][];
}

/** Strokes per picture, so reopening the editor continues the last mask (this session only). */
const kept = new Map<string, Stroke[]>();

/** A pointer position on the displayed canvas in the picture's own pixels. */
export function toImagePoint(
  x: number,
  y: number,
  rect: { left: number; top: number; width: number; height: number },
  w: number,
  h: number,
): [number, number] {
  const px = ((x - rect.left) / Math.max(1, rect.width)) * w;
  const py = ((y - rect.top) / Math.max(1, rect.height)) * h;
  return [Math.min(w, Math.max(0, px)), Math.min(h, Math.max(0, py))];
}

function draw(ctx: CanvasRenderingContext2D, strokes: Stroke[]) {
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const s of strokes) {
    ctx.globalCompositeOperation = s.erase ? "destination-out" : "source-over";
    ctx.strokeStyle = "white";
    ctx.fillStyle = "white";
    ctx.lineWidth = s.size;
    const [first, ...rest] = s.points;
    if (!first) continue;
    if (!rest.length) {
      ctx.beginPath();
      ctx.arc(first[0], first[1], s.size / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(first[0], first[1]);
    for (const [x, y] of rest) ctx.lineTo(x, y);
    ctx.stroke();
  }
  ctx.globalCompositeOperation = "source-over";
}

/**
 * Paints an inpaint mask over a picture: brush and eraser, brush size, clear. The result is a
 * black/white PNG at the picture's size (white = repaint), handed to `onSave` as a file that the
 * Composer imports as an asset for the mask slot.
 */
export function MaskEditor({
  open,
  onOpenChange,
  image,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  image: { id: string; src: string };
  onSave: (file: File) => void;
}) {
  const { t } = useTranslation();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [strokes, setStrokes] = useState<Stroke[]>(() => kept.get(image.id) ?? []);
  const [erase, setErase] = useState(false);
  const [brush, setBrush] = useState(48);
  const drawing = useRef(false);

  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (ctx && size) draw(ctx, strokes);
  }, [strokes, size]);

  const point = (e: PointerEvent<HTMLCanvasElement>) =>
    toImagePoint(
      e.clientX,
      e.clientY,
      e.currentTarget.getBoundingClientRect(),
      size?.w ?? 1,
      size?.h ?? 1,
    );

  const save = () => {
    const src = canvas.current;
    if (!src || !size) return;
    const out = document.createElement("canvas");
    out.width = size.w;
    out.height = size.h;
    const ctx = out.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "black";
    ctx.fillRect(0, 0, size.w, size.h);
    ctx.drawImage(src, 0, 0);
    out.toBlob((blob) => {
      if (!blob) return;
      kept.set(image.id, strokes);
      onSave(new File([blob], `mask-${image.id.slice(0, 8)}.png`, { type: "image/png" }));
      onOpenChange(false);
    }, "image/png");
  };

  return (
    <Dialog
      wide
      open={open}
      onOpenChange={onOpenChange}
      title={t("mask.title")}
      description={t("mask.description")}
      footer={
        <>
          <Button variant="ghost" onClick={() => setStrokes([])} disabled={!strokes.length}>
            {t("mask.clear")}
          </Button>
          <Button variant="primary" onClick={save} disabled={!strokes.length || !size}>
            {t("mask.save")}
          </Button>
        </>
      }
    >
      <div className="mask-tools">
        <Segmented
          aria-label={t("mask.tool")}
          value={erase ? "erase" : "paint"}
          onValueChange={(v) => setErase(v === "erase")}
          options={[
            { value: "paint", label: t("mask.paint"), icon: <Brush /> },
            { value: "erase", label: t("mask.erase"), icon: <Eraser /> },
          ]}
        />
        <div className="mask-size">
          <span className="t-meta fg-2">{t("mask.size")}</span>
          <Slider
            aria-label={t("mask.size")}
            value={brush}
            min={4}
            max={256}
            step={4}
            onValueChange={setBrush}
            format={(v) => t("mask.px", { n: v })}
          />
        </div>
      </div>
      <div className="mask-stage">
        <div className="mask-frame">
          <img
            src={image.src}
            alt=""
            draggable={false}
            onLoad={(e) =>
              setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
            }
          />
          {size && (
            <canvas
              ref={canvas}
              className="mask-canvas"
              data-testid="mask-canvas"
              width={size.w}
              height={size.h}
              aria-label={t("mask.canvas")}
              onPointerDown={(e) => {
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // Synthetic or already-released pointers cannot be captured; drawing still works.
                }
                drawing.current = true;
                setStrokes((s) => [...s, { erase, size: brush, points: [point(e)] }]);
              }}
              onPointerMove={(e) => {
                if (!drawing.current) return;
                const p = point(e);
                setStrokes((s) => {
                  const last = s[s.length - 1];
                  return last ? [...s.slice(0, -1), { ...last, points: [...last.points, p] }] : s;
                });
              }}
              onPointerUp={() => (drawing.current = false)}
              onPointerCancel={() => (drawing.current = false)}
            />
          )}
        </div>
      </div>
    </Dialog>
  );
}
