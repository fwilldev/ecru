import { useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { UserRoundPlus } from "lucide-react";
import { Button, Dialog, Field, Input, Select, toast } from "../../components";
import { characterSave } from "../../core";
import { VIEWS, addImages } from "../../characters/characters";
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
  const [busy, setBusy] = useState(false);
  const ch = characters.find((c) => c.id === target);
  const one = ids.length === 1;

  const add = () => {
    setBusy(true);
    characterSave({
      id: ch?.id ?? null,
      name: ch?.name ?? name.trim(),
      description: ch?.description ?? "",
      images: addImages(ch?.images ?? [], ids, one && view !== "none" ? view : null),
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
          disabled={!ch && !name.trim()}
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
              value={one ? view : "none"}
              disabled={!one}
              onValueChange={setView}
              options={[
                { value: "none", label: t("characters.noCategory") },
                ...VIEWS.map((v) => ({ value: v, label: t(`views.${v}`) })),
              ]}
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}
