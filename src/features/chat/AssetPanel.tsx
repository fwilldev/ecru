import { createContext, useContext, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, PanelRightClose, PanelRight, Paperclip } from "lucide-react";
import { Button, IconButton } from "../../components";
import { actions, useStudio } from "../../data/store";
import { DataPanel } from "../inspector/Inspector";
import { Lightbox } from "../references/common";
import { ChatThumb } from "./Gallery";

export const PANEL_MIN_W = 320;
export const PANEL_MAX_W = 520;
export const PANEL_DEFAULT_W = 380;

/** Lets every chat thumbnail select its asset into the side panel. */
export const AssetPanelContext = createContext<{ show: (id: string) => void } | null>(null);
export const useAssetPanel = () => useContext(AssetPanelContext);

export function AssetPanelToggle({ open, onClick }: { open: boolean; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <IconButton
      label={t("chat.panel.toggle")}
      aria-pressed={open}
      icon={<PanelRight />}
      onClick={onClick}
    />
  );
}

export function AssetPanel({
  ids,
  width,
  onWidth,
  onSave,
  onClose,
  onAttach,
}: {
  /** The current chat's results, in thread order, for the prev/next arrows. */
  ids: string[];
  width: number;
  onWidth: (w: number) => void;
  onSave: (w: number) => void;
  onClose: () => void;
  /** Puts the shown asset into the composer's attachments (inspecting alone never sends it). */
  onAttach: (id: string) => void;
}) {
  const { t } = useTranslation();
  const selected = useStudio((s) => s.selected);
  const assets = useStudio((s) => s.assets);
  const [zoom, setZoom] = useState(false);
  const a = assets.find((x) => x.id === selected);
  const index = a ? ids.indexOf(a.id) : -1;
  const clamp = (w: number) => Math.max(PANEL_MIN_W, Math.min(PANEL_MAX_W, w));
  const step = (dir: -1 | 1) => {
    const next = ids[index + dir];
    if (next) actions.select(next, false);
  };
  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    let w = width;
    const move = (ev: PointerEvent) => {
      w = clamp(width - (ev.clientX - x0));
      onWidth(w);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      onSave(w);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };
  return (
    <aside className="chat-panel-slot" aria-label={t("chat.panel.title")}>
      <div className="chat-panel" style={{ width }}>
        <div
          className="composer-resize chat-panel-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label={t("studio.resize")}
          aria-valuemin={PANEL_MIN_W}
          aria-valuemax={PANEL_MAX_W}
          aria-valuenow={width}
          tabIndex={0}
          onPointerDown={startResize}
          onDoubleClick={() => {
            onWidth(PANEL_DEFAULT_W);
            onSave(PANEL_DEFAULT_W);
          }}
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            const w = clamp(width + (e.key === "ArrowLeft" ? 16 : -16));
            onWidth(w);
            onSave(w);
          }}
        />
        <header className="chat-panel-head">
          <IconButton
            label={t("inspector.prev")}
            icon={<ChevronLeft />}
            disabled={index < 1}
            onClick={() => step(-1)}
          />
          <IconButton
            label={t("inspector.next")}
            icon={<ChevronRight />}
            disabled={index < 0 || index >= ids.length - 1}
            onClick={() => step(1)}
          />
          <span className="t-label chat-panel-title">
            {a ? a.modelName : t("chat.panel.title")}
          </span>
          {index >= 0 && (
            <span className="t-mono fg-3">
              {t("chat.panel.position", { n: index + 1, total: ids.length })}
            </span>
          )}
          <IconButton label={t("chat.panel.close")} icon={<PanelRightClose />} onClick={onClose} />
        </header>
        <div className="chat-panel-body">
          {a ? (
            <>
              <div className="chat-panel-preview">
                <ChatThumb
                  key={a.id}
                  id={a.id}
                  onOpen={a.kind === "video" ? undefined : () => setZoom(true)}
                />
              </div>
              <Button
                size="sm"
                icon={<Paperclip />}
                className="chat-panel-attach"
                onClick={() => onAttach(a.id)}
              >
                {t("chat.panel.attach")}
              </Button>
              <DataPanel asset={a} assets={assets} />
              <Lightbox
                open={zoom}
                list={[a.id]}
                id={a.id}
                onMove={() => undefined}
                onClose={() => setZoom(false)}
              />
            </>
          ) : (
            <p className="t-meta fg-3 chat-panel-empty">{t("chat.panel.empty")}</p>
          )}
        </div>
      </div>
    </aside>
  );
}
