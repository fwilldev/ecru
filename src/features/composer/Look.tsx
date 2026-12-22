/**
 * The presets in the Composer: one picture tile per category (camera only for video) that shows the
 * choice, and a gallery beside the panel that stays open, so a shot, a filter and a style can be
 * combined in one go.
 */
import { useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Camera, Check, Film, Frame, Palette, Search, Settings2, X } from "lucide-react";
import { Button, EmptyState, IconButton, Input, Popover, Segmented, cx } from "../../components";
import { actions, currentModel, presetsOf, useStudio } from "../../data/store";
import { PresetImage } from "../../presets/PresetImage";
import {
  CATEGORIES,
  cameraValue,
  groupPresets,
  type Preset,
  type PresetCategory,
} from "../../presets/presets";
import { openReferences } from "../references/tab";

const ICONS: Record<PresetCategory, ReactNode> = {
  camera: <Film aria-hidden />,
  shot: <Frame aria-hidden />,
  filter: <Palette aria-hidden />,
  style: <Camera aria-hidden />,
};

export function Look() {
  const { t } = useTranslation();
  const c = useStudio((s) => s.composer);
  const presets = useStudio(presetsOf);
  const [open, setOpen] = useState<PresetCategory | null>(null);
  // The gallery starts at the panel's edge, so the tiles stay visible while choosing.
  const [offset, setOffset] = useState(4);
  const row = useRef<HTMLDivElement>(null);
  const show = (k: PresetCategory, index: number) => {
    const panel = row.current?.closest(".composer")?.getBoundingClientRect();
    const tile = row.current?.children[index]?.getBoundingClientRect();
    if (panel && tile) setOffset(panel.right - tile.right + 8);
    setOpen(k);
  };
  const categories = CATEGORIES.filter((k) => k !== "camera" || c.modality === "video");
  return (
    <div className="look" ref={row}>
      {categories.map((k, i) => {
        const chosen = presets.find((p) => p.name === c[k]);
        return (
          <div key={k} className={cx("look-tile", chosen && "is-set")}>
            <Popover
              side="right"
              className="look-gallery"
              open={open === k}
              sideOffset={offset}
              onOpenChange={(o) => (o ? show(k, i) : setOpen(null))}
              trigger={
                <button
                  type="button"
                  className="look-open preset-play"
                  aria-label={t("presets.choose", {
                    category: t(`presets.${k}`),
                    name: chosen?.label ?? t("presets.none"),
                  })}
                >
                  <span className="look-pic">
                    {chosen ? <PresetImage preset={chosen} /> : ICONS[k]}
                  </span>
                  <span className="look-label t-label">{t(`presets.${k}`)}</span>
                  <span className="look-name">{chosen?.label ?? t("presets.none")}</span>
                </button>
              }
            >
              <Gallery start={k} categories={categories} />
            </Popover>
            {chosen && (
              <IconButton
                size="sm"
                label={t("presets.clear", { name: chosen.label })}
                icon={<X />}
                onClick={() => actions.composer({ [k]: undefined })}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

function Gallery({ start, categories }: { start: PresetCategory; categories: PresetCategory[] }) {
  const { t } = useTranslation();
  const c = useStudio((s) => s.composer);
  const model = useStudio(currentModel);
  const groups = groupPresets(useStudio(presetsOf));
  const [tab, setTab] = useState<PresetCategory>(start);
  const [q, setQ] = useState("");
  const [hovered, setHovered] = useState<Preset | null>(null);

  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (p: Preset) => {
    const hay = `${p.label} ${p.text}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  };
  // A search looks through every category; without one the tab decides.
  const shown = (words.length ? categories : [tab])
    .map((k) => ({ k, list: groups[k].filter(fits) }))
    .filter((g) => g.list.length);
  const chosen = categories.flatMap((k) => groups[k].filter((p) => p.name === c[k]));
  const about = hovered ?? groups[tab].find((p) => p.name === c[tab]);
  const field = about && model && cameraValue(model, about);

  return (
    <>
      <div className="look-head">
        <Segmented
          aria-label={t("presets.category")}
          value={words.length ? "" : tab}
          onValueChange={(v) => {
            setTab(v as PresetCategory);
            setQ("");
            setHovered(null);
          }}
          options={categories.map((k) => ({ value: k, label: t(`presets.${k}`) }))}
        />
        <Input
          icon={<Search aria-hidden />}
          aria-label={t("presets.search")}
          placeholder={t("presets.search")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <IconButton
          label={t("presets.manage")}
          icon={<Settings2 />}
          onClick={() => openReferences("presets")}
        />
      </div>
      <div className="look-scroll" onPointerLeave={() => setHovered(null)}>
        {shown.map(({ k, list }) => (
          <section key={k} aria-label={t(`presets.${k}`)}>
            {words.length > 0 && <h4 className="t-label fg-3">{t(`presets.${k}`)}</h4>}
            <div className="look-grid">
              {list.map((p) => {
                const on = c[k] === p.name;
                return (
                  <button
                    key={p.name}
                    type="button"
                    className="look-card preset-play"
                    aria-pressed={on}
                    onPointerEnter={() => setHovered(p)}
                    onFocus={() => setHovered(p)}
                    onClick={() => actions.composer({ [k]: on ? undefined : p.name })}
                  >
                    <PresetImage preset={p} />
                    {on && <Check aria-hidden />}
                    <span className="t-meta" title={p.label}>
                      {p.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
        {!shown.length && (
          <EmptyState
            compact
            icon={<Search />}
            title={t(words.length ? "presets.noMatch" : "presets.noneInGroup")}
          />
        )}
      </div>
      <div className="look-foot">
        <p className="t-meta fg-2">
          {about
            ? field
              ? t("presets.fieldHint", { value: field.value })
              : t("presets.addsText", { text: about.text })
            : t("presets.galleryHint")}
        </p>
        <Button
          size="sm"
          variant="ghost"
          disabled={!chosen.length}
          onClick={() =>
            actions.composer({
              camera: undefined,
              shot: undefined,
              filter: undefined,
              style: undefined,
            })
          }
        >
          {t("presets.clearAll")}
        </Button>
      </div>
    </>
  );
}
