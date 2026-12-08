import { useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { UserRoundPlus } from "lucide-react";
import { Button, Dialog, Field, Input, Select, Textarea, toast } from "../../components";
import { characterSave } from "../../core";
import { VIEWS, addImages, characterOutfits } from "../../characters/characters";
import {
  OUTFIT_SIDES,
  outfitName,
  outfitView,
  parseCharacter,
  serializeCharacter,
  type OutfitSide,
} from "../../characters/fields";
import { findAsset, live, useStudio } from "../../data/store";
import i18n from "../../i18n";
import { inTauri } from "../../shell/window-controls";
import { Thumb } from "./common";

let pending: string[] | null = null;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const setPending = (ids: string[] | null) => {
  pending = ids;
  listeners.forEach((l) => l());
};

/** Finished library images among `ids`; only those can join a character. */
export const characterImages = (ids: string[]) =>
  ids.filter((id) => {
    const a = findAsset(id);
    return a?.kind === "image" && a.status === "done";
  });

/** "Add to character…" from the library, timeline and inspector. */
export function openAddToCharacter(ids: string[]) {
  const images = characterImages(ids);
  if (!inTauri) toast({ tone: "info", title: i18n.t("references.desktopOnly") });
  else if (!images.length) toast({ tone: "warn", title: i18n.t("characters.addNone") });
  else setPending(images);
}

export function AddToCharacterHost() {
  const ids = useSyncExternalStore(subscribe, () => pending);
  return ids ? <AddDialog ids={ids} onClose={() => setPending(null)} /> : null;
}

function AddDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const { t } = useTranslation();
  const characters = useStudio((s) => s.characters);
  const [target, setTarget] = useState(characters[0]?.id ?? "new");
  const [name, setName] = useState("");
  const [view, setView] = useState("none");
  const [outfitNew, setOutfitNew] = useState({ name: "", prompt: "" });
  const [pickedSide, setSide] = useState<OutfitSide | null>(null);
  const [busy, setBusy] = useState(false);
  const ch = characters.find((c) => c.id === target);
  const one = ids.length === 1;
  const outfits = ch ? characterOutfits(ch) : [];
  const OUTFIT = "outfit:";
  const isNewOutfit = view === "newOutfit";
  // A switch of character can leave a stale outfit choice behind; it then falls back to none.
  const chosen = view.startsWith(OUTFIT)
    ? outfits.find((o) => o.name === view.slice(OUTFIT.length))
    : undefined;
  const category =
    chosen || isNewOutfit || (one && (VIEWS as readonly string[]).includes(view)) ? view : "none";
  const outfit = isNewOutfit ? outfitName(outfitNew.name) : chosen?.name;
  // One image goes to the first free side unless picked; several fill front, side, back in order.
  const side =
    pickedSide ?? OUTFIT_SIDES.find((s) => !chosen?.images.some((i) => i.side === s)) ?? "front";
  const clash = isNewOutfit && outfits.some((o) => o.name.toLowerCase() === outfit?.toLowerCase());

  const add = () => {
    setBusy(true);
    const spec = parseCharacter(ch?.description ?? "");
    const views = outfit
      ? one
        ? [outfitView(outfit, side)]
        : OUTFIT_SIDES.map((s) => outfitView(outfit, s))
      : category === "none"
        ? null
        : category;
    characterSave({
      id: ch?.id ?? null,
      name: ch?.name ?? name.trim(),
      description: isNewOutfit
        ? serializeCharacter({
            ...spec,
            outfits: [...spec.outfits, { name: outfitNew.name, prompt: outfitNew.prompt }],
          })
        : (ch?.description ?? ""),
      images: addImages(ch?.images ?? [], ids, views),
    })
      .then(
        async (c) => {
          await live.loadReferences();
          toast({ tone: "ok", title: t("characters.added", { count: ids.length, name: c.name }) });
          onClose();
        },
        (e: unknown) =>
          toast({ tone: "err", title: t("characters.saveFailed"), description: String(e) }),
      )
      .finally(() => setBusy(false));
  };

  return (
    <Dialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={t("characters.addTitle", { count: ids.length })}
      description={t("characters.addBody")}
      footer={
        <Button
          variant="primary"
          icon={<UserRoundPlus />}
          loading={busy}
          disabled={(!ch && !name.trim()) || (isNewOutfit && (!outfit || clash))}
          onClick={add}
        >
          {t("characters.addConfirm", { count: ids.length })}
        </Button>
      }
    >
      <div className="char-add">
        <div className="char-add-thumbs">
          {ids.slice(0, 8).map((id) => (
            <Thumb key={id} id={id} />
          ))}
        </div>
        <Field label={t("characters.addTarget")}>
          {(id) => (
            <Select
              id={id}
              aria-label={t("characters.addTarget")}
              value={target}
              onValueChange={setTarget}
              options={[
                ...characters.map((c) => ({ value: c.id, label: c.name })),
                { value: "new", label: t("characters.addNew") },
              ]}
            />
          )}
        </Field>
        {!ch && (
          <Field label={t("characters.name")}>
            {(id) => (
              <Input
                id={id}
                autoFocus
                value={name}
                placeholder={t("characters.namePlaceholder")}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
        )}
        <Field
          label={t("characters.category")}
          hint={t(one ? "characters.categoryHint" : "characters.categoryMany")}
        >
          {(id) => (
            <Select
              id={id}
              aria-label={t("characters.category")}
              value={category}
              onValueChange={(v) => {
                setView(v);
                setSide(null);
              }}
              options={[
                { value: "none", label: t("characters.noCategory") },
                ...(one ? VIEWS.map((v) => ({ value: v, label: t(`views.${v}`) })) : []),
                ...outfits.map((o) => ({
                  value: OUTFIT + o.name,
                  label: t("characters.outfitNamed", { name: o.name }),
                })),
                { value: "newOutfit", label: t("characters.outfitNew") },
              ]}
            />
          )}
        </Field>
        {isNewOutfit && (
          <div className="char-add-outfit">
            <Field
              label={t("characters.outfitName")}
              hint={clash ? t("characters.outfitClash") : undefined}
            >
              {(id) => (
                <Input
                  id={id}
                  autoFocus
                  value={outfitNew.name}
                  invalid={clash}
                  placeholder={t("characters.outfitNamePlaceholder")}
                  onChange={(e) => setOutfitNew({ ...outfitNew, name: e.target.value })}
                />
              )}
            </Field>
            <Field label={t("characters.outfitPrompt")} hint={t("characters.outfitPromptHint")}>
              {(id) => (
                <Textarea
                  id={id}
                  rows={2}
                  value={outfitNew.prompt}
                  onChange={(e) => setOutfitNew({ ...outfitNew, prompt: e.target.value })}
                />
              )}
            </Field>
          </div>
        )}
        {outfit !== undefined &&
          (one ? (
            <Field label={t("characters.outfitSide")} hint={t("characters.outfitSideHint")}>
              {(id) => (
                <Select
                  id={id}
                  aria-label={t("characters.outfitSide")}
                  value={side}
                  onValueChange={(v) => setSide(v as OutfitSide)}
                  options={OUTFIT_SIDES.map((s) => ({
                    value: s,
                    label: t(`characters.side.${s}`),
                  }))}
                />
              )}
            </Field>
          ) : (
            <p className="t-meta fg-3">{t("characters.outfitMany")}</p>
          ))}
      </div>
    </Dialog>
  );
}
