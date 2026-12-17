import { useEffect, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { PanelLeftOpen } from "lucide-react";
import { IconButton, Segmented } from "../../components";
import { useStudio } from "../../data/store";
import { useShortcut } from "../../shortcuts/registry";
import { Composer } from "../composer/Composer";
import { LibraryPage } from "../library/Library";
import { Timeline } from "../timeline/Timeline";
import { studioView } from "./view";

const MIN_W = 340;
const MAX_W = 560;
// ponytail: panel state in localStorage until the Rust core persists UI state in app.db.
const read = (key: string, fallback: number) =>
  Number(localStorage.getItem(key) ?? fallback) || fallback;

export function StudioPage() {
  const { t } = useTranslation();
  const [width, setWidth] = useState(() => read("ecru.composer.width", 400));
  const [open, setOpen] = useState(() => localStorage.getItem("ecru.composer.open") !== "0");
  const [pane, setPane] = useState<"timeline" | "library">(() =>
    localStorage.getItem("ecru.studio.view") === "library" ? "library" : "timeline",
  );
  const changePane = (v: string) => {
    const next = v === "library" ? "library" : "timeline";
    setPane(next);
    localStorage.setItem("ecru.studio.view", next);
  };

  const setOpenPersist = (o: boolean) => {
    setOpen(o);
    localStorage.setItem("ecru.composer.open", o ? "1" : "0");
  };
  const toggle = () => setOpenPersist(!open);
  const promptFocus = useStudio((s) => s.promptFocus);
  // Recreate asks for the Composer (the store already saved the choice).
  const [seenFocus, setSeenFocus] = useState(promptFocus);
  if (seenFocus !== promptFocus) {
    setSeenFocus(promptFocus);
    setOpen(true);
  }
  useShortcut("composer.toggle", toggle);
  useEffect(() => {
    studioView.toggleComposer = toggle;
  });

  const startResize = (e: PointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const w0 = width;
    let w = w0;
    const move = (ev: globalThis.PointerEvent) => {
      w = Math.max(MIN_W, Math.min(MAX_W, w0 + ev.clientX - x0));
      setWidth(w);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      localStorage.setItem("ecru.composer.width", String(w));
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };

  const lead = (
    <>
      {!open && (
        <IconButton
          label={t("studio.expand")}
          icon={<PanelLeftOpen />}
          shortcut="composer.toggle"
          onClick={() => setOpenPersist(true)}
        />
      )}
      <Segmented
        aria-label={t("studio.view")}
        value={pane}
        onValueChange={(v) => v && changePane(v)}
        options={[
          { value: "timeline", label: t("studio.timeline") },
          { value: "library", label: t("studio.library") },
        ]}
      />
    </>
  );

  return (
    <div
      className="studio"
      style={{ gridTemplateColumns: open ? `${width}px minmax(0, 1fr)` : "minmax(0, 1fr)" }}
    >
      {open && (
        <div className="composer-wrap">
          <Composer onCollapse={() => setOpenPersist(false)} />
          <div
            className="composer-resize"
            role="separator"
            aria-orientation="vertical"
            aria-label={t("studio.resize")}
            aria-valuemin={MIN_W}
            aria-valuemax={MAX_W}
            aria-valuenow={width}
            tabIndex={0}
            onPointerDown={startResize}
            onDoubleClick={() => {
              setWidth(400);
              localStorage.setItem("ecru.composer.width", "400");
            }}
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              e.preventDefault();
              const w = Math.max(
                MIN_W,
                Math.min(MAX_W, width + (e.key === "ArrowLeft" ? -16 : 16)),
              );
              setWidth(w);
              localStorage.setItem("ecru.composer.width", String(w));
            }}
          />
        </div>
      )}
      {pane === "timeline" ? (
        <Timeline composerOpen={open} onOpenComposer={() => setOpenPersist(true)} lead={lead} />
      ) : (
        <div className="studio-library">
          <LibraryPage lead={lead} />
        </div>
      )}
    </div>
  );
}
