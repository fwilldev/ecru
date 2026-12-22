/** Properties section for layer effects (drop shadow, outer glow, stroke, colour overlay). */
import { useTranslation } from "react-i18next";
import { Plus, Trash2 } from "lucide-react";
import {
  Checkbox,
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  Section,
  cx,
} from "../../../components";
import { EFFECT_TYPES, defaultEffect, type Effect, type Layer } from "../document";
import { SliderRow } from "./Properties";

type Set = (fn: (x: Layer) => Layer, label: string, key?: string | null) => void;

const FIELDS: Record<Effect["type"], (keyof Effect)[]> = {
  drop_shadow: ["opacity", "distance", "angle", "size", "spread"],
  outer_glow: ["opacity", "size", "spread"],
  stroke: ["opacity", "size"],
  color_overlay: ["opacity"],
};

const RANGE: Partial<Record<keyof Effect, [number, number, number, string]>> = {
  opacity: [0, 100, 1, "%"],
  distance: [0, 200, 1, " px"],
  angle: [-180, 180, 1, "°"],
  size: [0, 100, 0.5, " px"],
  spread: [0, 100, 1, "%"],
};

export function EffectFields({
  effect: e,
  put,
  seal,
}: {
  effect: Effect;
  put: (e: Effect, field: string) => void;
  seal: () => void;
}) {
  const { t } = useTranslation();
  return FIELDS[e.type].map((k) => {
    const [min, max, step, unit] = RANGE[k] ?? [0, 100, 1, ""];
    const raw = e[k] as number;
    return (
      <SliderRow
        key={k}
        label={t(`editorFx.field.${k as "opacity"}`)}
        value={k === "opacity" ? Math.round(raw * 100) : raw}
        min={min}
        max={max}
        step={step}
        format={(v) => `${v}${unit}`}
        onChange={(v) => put({ ...e, [k]: k === "opacity" ? v / 100 : v }, k)}
        onCommit={seal}
      />
    );
  });
}

export function EffectsEditor({
  layer: l,
  set,
  seal,
}: {
  layer: Layer;
  set: Set;
  seal: () => void;
}) {
  const { t } = useTranslation();
  const list = l.effects ?? [];
  const put = (i: number, e: Effect | null, key: string | null = null) =>
    set(
      (x) => {
        const cur = x.effects ?? [];
        const next = e ? cur.map((g, j) => (j === i ? e : g)) : cur.filter((_, j) => j !== i);
        const out: Layer = { ...x, effects: next };
        if (!next.length) delete out.effects;
        return out;
      },
      "effect",
      key,
    );
  // The text section has its own shadow controls; they edit the first shadow.
  const own = l.kind === "text" ? list.findIndex((e) => e.type === "drop_shadow") : -1;
  return (
    <Section
      label={t("editorFx.title")}
      collapsible
      defaultOpen={list.length > 0}
      aux={
        <Menu>
          <MenuTrigger asChild>
            <IconButton size="sm" label={t("editorFx.add")} icon={<Plus />} />
          </MenuTrigger>
          <MenuContent>
            {EFFECT_TYPES.map((type) => (
              <MenuItem
                key={type}
                onSelect={() =>
                  set(
                    (x) => ({ ...x, effects: [...(x.effects ?? []), defaultEffect(type)] }),
                    "effect",
                  )
                }
              >
                {t(`editorFx.type.${type}`)}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      }
    >
      {!list.length && <p className="t-meta fg-3">{t("editorFx.none")}</p>}
      {list.map(
        (e, i) =>
          i !== own && (
            <div key={i} className={cx("edp-filter", !e.enabled && "is-off")}>
              <div className="edp-row">
                <Checkbox
                  label={t(`editorFx.type.${e.type}`)}
                  checked={e.enabled}
                  onCheckedChange={(v) => put(i, { ...e, enabled: v })}
                />
                <label className="edp-color edp-color-sm">
                  <input
                    type="color"
                    aria-label={t("editorFx.color")}
                    value={e.color}
                    onChange={(ev) => put(i, { ...e, color: ev.target.value }, `fx:${i}:color`)}
                    onBlur={seal}
                  />
                </label>
                <IconButton
                  size="sm"
                  label={t("editorFx.remove")}
                  icon={<Trash2 />}
                  onClick={() => put(i, null)}
                />
              </div>
              <EffectFields effect={e} put={(x, k) => put(i, x, `fx:${i}:${k}`)} seal={seal} />
            </div>
          ),
      )}
    </Section>
  );
}
