import { cx } from "../components";
import type { Preset } from "./presets";
import "./presets.css";

/** Example pictures of the starter presets: one scene, one person, only the preset changes. */
const FILES = import.meta.glob<string>("../assets/presets/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});
const IMAGES = new Map(
  Object.entries(FILES).map(([path, url]) => [path.replace(/^.*\/|\.webp$/g, ""), url]),
);

export const presetImage = (name: string) => IMAGES.get(name);

/**
 * The picture of a preset; presets people write themselves show their prompt text instead. Camera
 * presets play their move while the surrounding `.preset-play` element is hovered or focused.
 */
export function PresetImage({ preset, className }: { preset: Preset; className?: string }) {
  const src = presetImage(preset.name);
  return (
    <span className={cx("preset-img", className)} data-move={preset.name}>
      {src ? (
        <img src={src} alt="" draggable={false} loading="lazy" decoding="async" />
      ) : (
        <span className="preset-text t-meta">{preset.text}</span>
      )}
    </span>
  );
}
