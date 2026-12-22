/** What each local tool will do, shown on its input before it runs. */
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { Slider as RSlider } from "radix-ui";
import { Pause, Play } from "lucide-react";
import { Button, IconButton, cx } from "../../components";
import { mediaOf, type Asset } from "../../data/assets";
import { useBlurred, useStudio } from "../../data/store";
import { cropWindow, overlayHeight, overlayWidth, parseRatio } from "./geometry";
import { FitBox, Media, ratioOfAsset } from "./stage";
import type { MediaForm } from "./tools";

type Set = (p: Partial<MediaForm>) => void;
const pct = (n: number) => `${n * 100}%`;

/** Playback state of a stage video; while paused it stays on `hold` (seconds), if given. */
function useVideo(hold?: number) {
  const ref = useRef<HTMLVideoElement>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (el && hold !== undefined && !playing && Math.abs(el.currentTime - hold) > 0.02)
      el.currentTime = hold;
  }, [hold, playing]);
  const seek = (s: number) => {
    if (ref.current) ref.current.currentTime = s;
    setTime(s);
  };
  const toggle = () => {
    const v = ref.current;
    if (v?.paused) void v.play().catch(() => undefined);
    else v?.pause();
  };
  return {
    ref,
    time,
    playing,
    seek,
    toggle,
    media: {
      videoRef: ref,
      onTime: setTime,
      onPlay: () => setPlaying(true),
      onPause: () => setPlaying(false),
    },
  };
}

function PlayButton({ playing, onClick }: { playing: boolean; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <IconButton
      label={t(playing ? "tools.pause" : "tools.play")}
      icon={playing ? <Pause /> : <Play />}
      onClick={onClick}
    />
  );
}

function Scrub({
  value,
  max,
  label,
  onChange,
}: {
  value: number;
  max: number;
  label: string;
  onChange: (v: number) => void;
}) {
  return (
    <RSlider.Root
      className="slider scrub"
      min={0}
      max={max || 1}
      step={0.01}
      value={[Math.min(value, max || 1)]}
      onValueChange={([v]) => v !== undefined && onChange(v)}
    >
      <RSlider.Track className="slider-track">
        <RSlider.Range className="slider-range" />
      </RSlider.Track>
      <RSlider.Thumb className="slider-thumb" aria-label={label} />
    </RSlider.Root>
  );
}

/** Moving the time line picks that frame. */
export function FramePreview({ a, f, set }: { a: Asset; f: MediaForm; set: Set }) {
  const { t } = useTranslation();
  const duration = a.duration ?? 0;
  // The very last timestamp decodes to nothing in some players.
  const end = Math.max(0, duration - 0.04);
  const at = f.at === "first" ? 0 : f.at === "last" ? end : f.seconds;
  const v = useVideo(at);
  const shown = v.playing ? v.time : at;
  return (
    <>
      <FitBox ratio={ratioOfAsset(a)}>
        <Media
          a={a}
          {...v.media}
          onPause={() => {
            v.media.onPause();
            const now = v.ref.current?.currentTime;
            if (now !== undefined) set({ at: "time", seconds: Number(now.toFixed(2)) });
          }}
        />
      </FitBox>
      <div className="stage-time">
        <PlayButton playing={v.playing} onClick={v.toggle} />
        <Scrub
          label={t("tools.frameAt")}
          value={shown}
          max={duration}
          onChange={(s) => {
            v.ref.current?.pause();
            v.seek(s);
            set({ at: "time", seconds: s });
          }}
        />
        <span className="t-mono fg-2">
          {t("tools.timeOf", { at: shown.toFixed(2), end: duration.toFixed(2) })}
        </span>
      </div>
    </>
  );
}

/** Crop: the part that stays, the rest dimmed. Pad: the picture inside its black bars. */
export function ReframePreview({ a, f }: { a: Asset; f: MediaForm }) {
  const { t } = useTranslation();
  const source = ratioOfAsset(a);
  const target = parseRatio(f.aspect);
  const c = cropWindow(source, target);
  if (f.mode === "pad")
    return (
      <FitBox ratio={target} className="is-pad">
        <Media a={a} loop />
        <span className="crop-tag t-mono">{f.aspect}</span>
      </FitBox>
    );
  return (
    <FitBox ratio={source}>
      <Media a={a} loop />
      <div
        className="crop-window"
        aria-label={t("tools.keeps")}
        style={{
          left: pct(c.left),
          top: pct(c.top),
          width: pct(c.width),
          height: pct(c.height),
        }}
      >
        <span className="crop-tag t-mono">{f.aspect}</span>
      </div>
    </FitBox>
  );
}

const MIN_CLIP = 0.1;

/** Two handles on one time line; playing stays inside the selection. */
export function TrimPreview({ a, f, set }: { a: Asset; f: MediaForm; set: Set }) {
  const { t } = useTranslation();
  const v = useVideo();
  const duration = a.duration ?? 0;
  const end = f.end || duration;
  const setStart = (s: number) => set({ start: Math.max(0, Math.min(s, end - MIN_CLIP)) });
  const setEnd = (s: number) => set({ end: Math.min(duration, Math.max(s, f.start + MIN_CLIP)) });
  return (
    <>
      <FitBox ratio={ratioOfAsset(a)}>
        <Media
          a={a}
          {...v.media}
          onTime={(s) => {
            v.media.onTime(s);
            if (v.playing && s >= end) v.seek(f.start);
          }}
        />
      </FitBox>
      <div className="stage-time is-trim">
        <PlayButton
          playing={v.playing}
          onClick={() => {
            if (!v.playing && (v.time < f.start || v.time >= end - 0.05)) v.seek(f.start);
            v.toggle();
          }}
        />
        <div className="trim-track">
          <RSlider.Root
            className="slider trim-range"
            min={0}
            max={duration || 1}
            step={0.01}
            minStepsBetweenThumbs={10}
            value={[f.start, end]}
            onValueChange={([s = 0, e = duration]) => {
              v.seek(s !== f.start ? s : e);
              set({ start: s, end: e });
            }}
          >
            <RSlider.Track className="slider-track">
              <RSlider.Range className="slider-range" />
            </RSlider.Track>
            <RSlider.Thumb className="slider-thumb" aria-label={t("tools.start")} />
            <RSlider.Thumb className="slider-thumb" aria-label={t("tools.end")} />
          </RSlider.Root>
          <span
            className="trim-head"
            style={{ left: pct(duration ? Math.min(1, v.time / duration) : 0) }}
            aria-hidden
          />
        </div>
        <span className="t-mono fg-2">{t("tools.secondsValue", { n: v.time.toFixed(2) })}</span>
        <Button size="sm" variant="ghost" onClick={() => setStart(v.time)}>
          {t("tools.startHere")}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setEnd(v.time)}>
          {t("tools.endHere")}
        </Button>
      </div>
    </>
  );
}

/** Plays the clips one after another in their order. */
export function ConcatPreview({ ids }: { ids: string[] }) {
  const { t } = useTranslation();
  const assets = useStudio((s) => s.assets);
  const clips = ids.flatMap((id) => assets.find((a) => a.id === id) ?? []);
  const [index, setIndex] = useState(0);
  const [running, setRunning] = useState(false);
  const v = useVideo();
  useEffect(() => {
    if (running) void v.ref.current?.play().catch(() => undefined);
  }, [index, running, v.ref]);
  const now = clips[Math.min(index, clips.length - 1)];
  const first = clips[0];
  if (!now || !first) return null;
  const go = (i: number, play: boolean) => {
    setIndex(i);
    setRunning(play);
  };
  return (
    <>
      <FitBox ratio={ratioOfAsset(first)} className="is-pad">
        <Media
          key={`${now.id}-${index}`}
          a={now}
          {...v.media}
          onEnded={() => go(index + 1 < clips.length ? index + 1 : 0, index + 1 < clips.length)}
        />
      </FitBox>
      <div className="stage-time">
        <PlayButton
          playing={v.playing}
          onClick={() => {
            setRunning(!v.playing);
            v.toggle();
          }}
        />
        <div className="clip-line">
          {clips.map((c, i) => (
            <button
              key={`${c.id}-${i}`}
              type="button"
              className={cx("clip t-mono", i === index && "is-on")}
              style={{ flexGrow: c.duration ?? 1 }}
              onClick={() => go(i, v.playing)}
            >
              {i + 1}
            </button>
          ))}
        </div>
        <span className="t-mono fg-2">
          {t("tools.totalSeconds", {
            n: clips.reduce((sum, c) => sum + (c.duration ?? 0), 0).toFixed(1),
          })}
        </span>
      </div>
    </>
  );
}

/** Drag the overlay to place it, drag its corner to size it; all values are base pixels. */
export function OverlayPreview({
  base,
  overlay,
  f,
  set,
}: {
  base: Asset;
  overlay: Asset | undefined;
  f: MediaForm;
  set: Set;
}) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ px: number; py: number; f: MediaForm; size: boolean } | null>(null);
  const hidden = useBlurred(overlay?.id ?? "");
  const width = overlay ? overlayWidth(f.width, overlay) : 0;

  const down = (e: PointerEvent<HTMLElement>, size: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { px: e.clientX, py: e.clientY, f: { ...f, width }, size };
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    const rect = box.current?.getBoundingClientRect();
    if (!d || !rect?.width) return;
    const scale = base.width / rect.width;
    const dx = (e.clientX - d.px) * scale;
    const dy = (e.clientY - d.py) * scale;
    if (d.size)
      set({ width: Math.round(Math.max(8, Math.min(base.width - d.f.x, d.f.width + dx))) });
    else if (overlay)
      set({
        x: Math.round(Math.max(0, Math.min(base.width - width, d.f.x + dx))),
        y: Math.round(
          Math.max(0, Math.min(base.height - overlayHeight(width, overlay), d.f.y + dy)),
        ),
      });
  };
  const up = () => {
    drag.current = null;
  };
  return (
    <FitBox ratio={ratioOfAsset(base)} boxRef={box}>
      <Media a={base} loop />
      {overlay && (
        <div
          className={cx("overlay-item", hidden && "is-blurred")}
          style={{
            left: pct(f.x / base.width),
            top: pct(f.y / base.height),
            width: pct(width / base.width),
          }}
          title={t("tools.overlay.drag")}
          onPointerDown={(e) => down(e, false)}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
        >
          <img src={mediaOf(overlay).full} alt="" draggable={false} />
          <span
            className="overlay-size"
            title={t("tools.overlay.resize")}
            onPointerDown={(e) => down(e, true)}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
          />
        </div>
      )}
    </FitBox>
  );
}

/** The video with the other clip's sound, both started together. */
export function MuxPreview({ video, sound }: { video: Asset; sound: Asset | undefined }) {
  const { t } = useTranslation();
  const audio = useRef<HTMLVideoElement>(null);
  const v = useVideo();
  const src = sound && mediaOf(sound).video;
  return (
    <>
      <FitBox ratio={ratioOfAsset(video)}>
        <Media
          a={video}
          {...v.media}
          onPlay={() => {
            v.media.onPlay();
            if (!audio.current) return;
            audio.current.currentTime = v.ref.current?.currentTime ?? 0;
            void audio.current.play().catch(() => undefined);
          }}
          onPause={() => {
            v.media.onPause();
            audio.current?.pause();
          }}
        />
        {src && <video ref={audio} src={src} hidden />}
      </FitBox>
      <div className="stage-time">
        <PlayButton playing={v.playing} onClick={v.toggle} />
        <Scrub
          label={t("tools.position")}
          value={v.time}
          max={video.duration ?? 0}
          onChange={(s) => {
            v.seek(s);
            if (audio.current) audio.current.currentTime = s;
          }}
        />
        <span className="t-mono fg-2">
          {t("tools.timeOf", {
            at: v.time.toFixed(1),
            end: (video.duration ?? 0).toFixed(1),
          })}
        </span>
      </div>
    </>
  );
}
