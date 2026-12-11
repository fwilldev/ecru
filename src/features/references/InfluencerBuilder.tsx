import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, Eraser, Shuffle, X } from "lucide-react";
import { Button, IconButton, cx } from "../../components";
import {
  TRAIT_GROUPS,
  shuffleTraits,
  toggleTrait,
  type TraitSelection,
} from "../../characters/traits";
import type { TKey } from "../../i18n";
import { AddImages, Thumb } from "./common";

/** Groups open at first; the rest stay folded until the user wants them. */
const OPEN = ["gender", "age", "ethnicity", "vibe"];

/**
 * Influencer builder: collapsible trait groups of tiles that write into the fields below, a
 * shuffle for a random plausible person, and an optional photo the face is made from.
 */
export function InfluencerBuilder({
  traits,
  onTraits,
  photo,
  onPhoto,
}: {
  traits: TraitSelection;
  onTraits: (next: TraitSelection) => void;
  photo: string | undefined;
  onPhoto: (id: string | undefined) => void;
}) {
  const { t } = useTranslation();
  const label = (g: string, o: string) => t(`influencer.option.${g}.${o}` as TKey);
  const picked = Object.values(traits).flat().length;
  return (
    <section className="ib" aria-labelledby="ib-title">
      <div className="ib-head">
        <div>
          <h3 id="ib-title" className="t-label">
            {t("influencer.title")}
          </h3>
          <p className="t-meta fg-3">{t("influencer.hint")}</p>
        </div>
        <Button size="sm" icon={<Shuffle />} onClick={() => onTraits(shuffleTraits())}>
          {t("influencer.shuffle")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon={<Eraser />}
          disabled={!picked}
          onClick={() => onTraits({})}
        >
          {t("influencer.clear")}
        </Button>
      </div>
      <div className="ib-photo">
        <span className="t-label">{t("influencer.photo")}</span>
        <span className="t-meta fg-3">{t("influencer.photoHint")}</span>
        {photo ? (
          <div className="ib-photo-pick">
            <Thumb id={photo} />
            <IconButton
              size="sm"
              label={t("influencer.photoRemove")}
              icon={<X />}
              onClick={() => onPhoto(undefined)}
            />
          </div>
        ) : (
          <AddImages onAdd={(ids) => ids[0] && onPhoto(ids[0])} />
        )}
      </div>
      <div className="ib-groups">
        {TRAIT_GROUPS.map((g) => {
          const sel = traits[g.id] ?? [];
          return (
            <details key={g.id} className="ib-group" open={OPEN.includes(g.id)}>
              <summary>
                <ChevronRight aria-hidden />
                <span className="t-label">{t(`influencer.group.${g.id}` as TKey)}</span>
                {g.multi && <span className="t-micro fg-3">{t("influencer.multi")}</span>}
                <span className="ib-picked t-meta fg-2">
                  {sel.map((o) => label(g.id, o)).join(", ")}
                </span>
              </summary>
              <div
                className="ib-tiles"
                role="group"
                aria-label={t(`influencer.group.${g.id}` as TKey)}
              >
                {g.options.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    className={cx("ib-tile", o.swatch && "has-swatch")}
                    aria-pressed={sel.includes(o.id)}
                    onClick={() => onTraits(toggleTrait(traits, g.id, o.id))}
                  >
                    {o.swatch && (
                      <span
                        className="ib-swatch"
                        aria-hidden
                        style={{ "--swatch": `var(--swatch-${o.swatch})` } as CSSProperties}
                      />
                    )}
                    {label(g.id, o.id)}
                  </button>
                ))}
              </div>
            </details>
          );
        })}
      </div>
    </section>
  );
}
