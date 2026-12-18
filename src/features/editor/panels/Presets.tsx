/** The user's presets in the UI: adjustment presets in Properties, AI presets in the prompt bar. */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Bookmark, X } from "lucide-react";
import {
  Button,
  Dialog,
  IconButton,
  Input,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  Section,
} from "../../../components";
import { updateLayer, type Layer } from "../document";
import type { Ctx } from "../actions";
import {
  addPreset,
  removePreset,
  useUserPresets,
  type AiPreset,
  type AdjustPreset,
} from "../userPresets";

/** Asks for a preset name. */
export function SavePresetDialog({
  open,
  onClose,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  onSave: (name: string) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const ok = () => {
    if (!name.trim()) return;
    onSave(name.trim());
    setName("");
    onClose();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("editorPresets.saveTitle")}
      footer={
        <Button variant="primary" disabled={!name.trim()} onClick={ok}>
          {t("editorPresets.save")}
        </Button>
      }
    >
      <Input
        autoFocus
        aria-label={t("editorPresets.name")}
        placeholder={t("editorPresets.name")}
        value={name}
        maxLength={80}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && ok()}
      />
    </Dialog>
  );
}

export function AdjustPresets({
  c,
  layer: l,
}: {
  c: Ctx;
  layer: Extract<Layer, { kind: "adjustment" }>;
}) {
  const { t } = useTranslation();
  const all = useUserPresets();
  const [saving, setSaving] = useState(false);
  if (l.adjust.type === "lut") return null;
  const mine = all.filter(
    (p): p is AdjustPreset => p.kind === "adjust" && p.adjust.type === l.adjust.type,
  );
  const apply = (p: AdjustPreset) =>
    c.store.commit(
      updateLayer(c.store.s.doc, l.id, (x) =>
        x.kind === "adjustment" ? { ...x, adjust: structuredClone(p.adjust) } : x,
      ),
      "preset",
    );
  return (
    <>
      <Section
        label={t("editorPresets.mine")}
        aux={
          <IconButton
            size="sm"
            label={t("editorPresets.saveCurrent")}
            icon={<Bookmark />}
            onClick={() => setSaving(true)}
          />
        }
      >
        {!mine.length && <p className="t-meta fg-3">{t("editorPresets.none")}</p>}
        <div className="edp-chips">
          {mine.map((p) => (
            <span key={p.id} className="edp-chip edp-chip-x">
              <button type="button" onClick={() => apply(p)}>
                {p.name}
              </button>
              <button
                type="button"
                aria-label={t("editorPresets.remove", { name: p.name })}
                onClick={() => void removePreset(p.id)}
              >
                <X />
              </button>
            </span>
          ))}
        </div>
      </Section>
      <SavePresetDialog
        open={saving}
        onClose={() => setSaving(false)}
        onSave={(name) =>
          void addPreset({ kind: "adjust", name, adjust: structuredClone(l.adjust) })
        }
      />
    </>
  );
}

/** Prompt bar menu: apply or save AI presets (prompt and options, model only as a preference). */
export function AiPresetsMenu({
  current,
  onApply,
}: {
  current: Omit<AiPreset, "id" | "name" | "kind">;
  onApply: (p: AiPreset) => void;
}) {
  const { t } = useTranslation();
  const all = useUserPresets().filter((p): p is AiPreset => p.kind === "ai");
  const [saving, setSaving] = useState(false);
  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <IconButton label={t("editorPresets.aiMenu")} icon={<Bookmark />} />
        </MenuTrigger>
        <MenuContent>
          {all.map((p) => (
            <MenuItem key={p.id} onSelect={() => onApply(p)}>
              {p.name}
            </MenuItem>
          ))}
          {!all.length && <MenuItem disabled>{t("editorPresets.none")}</MenuItem>}
          <MenuSeparator />
          <MenuItem onSelect={() => setSaving(true)}>{t("editorPresets.saveCurrent")}</MenuItem>
          {all.length > 0 && <MenuSeparator />}
          {all.map((p) => (
            <MenuItem key={`x${p.id}`} onSelect={() => void removePreset(p.id)}>
              {t("editorPresets.remove", { name: p.name })}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
      <SavePresetDialog
        open={saving}
        onClose={() => setSaving(false)}
        onSave={(name) => void addPreset({ kind: "ai", name, ...current })}
      />
    </>
  );
}
