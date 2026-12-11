import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Download, Plus, Save, Trash2 } from "lucide-react";
import { Button, IconButton, Input, Select, Textarea, toast } from "../../components";
import { fontStack, useFonts } from "../editor/fonts";
import { ANCHORS } from "../editor/localEdit";
import { DeleteButton } from "../references/ReferencesPage";
import {
  STANDARD_COLORS,
  STANDARD_STYLES,
  brandDelete,
  brandDuplicate,
  brandExport,
  brandSave,
  type Brand,
} from "./api";
import { reloadTemplates } from "./store";
import { AssetField, ColorField, Labeled, NumField, TextLookFields } from "./TemplateEditor";

const without = (m: Record<string, string>, k: string) =>
  Object.fromEntries(Object.entries(m).filter(([x]) => x !== k));

const LOGO_KEYS = ["default", "dark", "light"] as const;

/** Brand kit editor: logos, colours, fonts, text styles, style phrase and references, logo placement. */
export function BrandEditor({
  initial,
  onSaved,
}: {
  initial: Brand;
  onSaved: (b: Brand | null) => void;
}) {
  const { t } = useTranslation();
  const fonts = useFonts();
  const [b, setB] = useState(initial);
  const [extra, setExtra] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<Brand>) => setB((x) => ({ ...x, ...patch }));
  const styles = [...new Set([...STANDARD_STYLES, ...Object.keys(b.text_styles)])];
  const colors = [...new Set([...STANDARD_COLORS, ...Object.keys(b.colors)])];
  const fail = (title: string) => (e: unknown) =>
    toast({ tone: "err", title, description: String(e) });

  const save = () => {
    setSaving(true);
    setError(null);
    brandSave(b)
      .then((saved) => {
        setB(saved);
        toast({ tone: "ok", title: t("templates.saved"), description: saved.name });
        onSaved(saved);
        return reloadTemplates();
      })
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setSaving(false));
  };

  return (
    <div className="tpl-form-body">
      <div className="tpl-row">
        <h3 className="t-panel">{b.name || t("templates.newBrand")}</h3>
        <span className="tpl-gap" />
        {b.id && (
          <>
            <IconButton
              size="sm"
              label={t("templates.duplicate")}
              icon={<Copy />}
              onClick={() =>
                brandDuplicate(b.id).then(
                  (d) => {
                    onSaved(d);
                    return reloadTemplates();
                  },
                  fail(t("templates.failed")),
                )
              }
            />
            <IconButton
              size="sm"
              label={t("templates.export")}
              icon={<Download />}
              onClick={() =>
                brandExport(b.id).then(
                  (path) =>
                    toast({ tone: "ok", title: t("templates.exported"), description: path }),
                  fail(t("templates.failed")),
                )
              }
            />
            <DeleteButton
              label={t("templates.deleteBrand")}
              confirm={t("templates.deleteBrandConfirm", { name: b.name })}
              onConfirm={() =>
                brandDelete(b.id).then(
                  () => {
                    onSaved(null);
                    return reloadTemplates();
                  },
                  fail(t("templates.failed")),
                )
              }
            />
          </>
        )}
        <Button size="sm" variant="primary" icon={<Save />} loading={saving} onClick={save}>
          {t("templates.save")}
        </Button>
      </div>
      {error && (
        <p className="tpl-error t-meta" role="alert">
          {error}
        </p>
      )}
      <div className="tpl-fields">
        <Labeled label={t("templates.name")}>
          <Input
            aria-label={t("templates.name")}
            value={b.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        </Labeled>
        <Labeled label={t("templates.handle")}>
          <Input
            aria-label={t("templates.handle")}
            value={b.handle}
            onChange={(e) => set({ handle: e.target.value })}
          />
        </Labeled>
      </div>

      <h4 className="t-label">{t("templates.logosTitle")}</h4>
      <div className="tpl-logos">
        {LOGO_KEYS.map((k) => {
          const id = b.logos[k];
          return (
            <AssetField
              key={k}
              label={t(`templates.logoKind.${k}`)}
              kind="image"
              ids={id ? [id] : []}
              onChange={(ids) => set({ logos: { ...b.logos, [k]: ids[0] ?? null } })}
            />
          );
        })}
      </div>

      <h4 className="t-label">{t("templates.colors")}</h4>
      <div className="tpl-fields">
        {colors.map((k) => (
          <span key={k} className="tpl-color-row">
            <ColorField
              label={
                STANDARD_COLORS.includes(k as (typeof STANDARD_COLORS)[number])
                  ? t(`templates.colorNames.${k as (typeof STANDARD_COLORS)[number]}`)
                  : k
              }
              value={b.colors[k]}
              onChange={(c) => set({ colors: c ? { ...b.colors, [k]: c } : without(b.colors, k) })}
            />
            {!STANDARD_COLORS.includes(k as (typeof STANDARD_COLORS)[number]) && (
              <IconButton
                size="sm"
                label={t("templates.remove")}
                icon={<Trash2 />}
                onClick={() => set({ colors: without(b.colors, k) })}
              />
            )}
          </span>
        ))}
        <Labeled label={t("templates.extraColor")}>
          <span className="tpl-row">
            <Input
              mono
              aria-label={t("templates.extraColor")}
              value={extra}
              onChange={(e) => setExtra(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ""))}
            />
            <IconButton
              size="sm"
              label={t("templates.addColor")}
              icon={<Plus />}
              disabled={!extra || extra in b.colors}
              onClick={() => {
                set({ colors: { ...b.colors, [extra]: "white" } });
                setExtra("");
              }}
            />
          </span>
        </Labeled>
      </div>

      <h4 className="t-label">{t("templates.fonts")}</h4>
      <div className="tpl-row tpl-wrap">
        {b.fonts.map((id) => (
          <span key={id} className="tpl-font-chip" style={{ fontFamily: fontStack(id) }}>
            {fonts.find((f) => f.id === id)?.label ?? id}
            <IconButton
              size="sm"
              label={t("templates.remove")}
              icon={<Trash2 />}
              onClick={() => set({ fonts: b.fonts.filter((f) => f !== id) })}
            />
          </span>
        ))}
        <Select
          compact
          aria-label={t("templates.addFont")}
          placeholder={t("templates.addFont")}
          options={fonts
            .filter((f) => !b.fonts.includes(f.id))
            .map((f) => ({
              value: f.id,
              label: <span style={{ fontFamily: fontStack(f.id) }}>{f.label}</span>,
            }))}
          onValueChange={(id) => set({ fonts: [...b.fonts, id] })}
        />
      </div>

      <h4 className="t-label">{t("templates.textStyles")}</h4>
      {styles.map((s) => {
        const look = b.text_styles[s] ?? {};
        return (
          <div key={s} className="tpl-style">
            <span className="t-strong" style={{ fontFamily: fontStack(look.font) }}>
              {STANDARD_STYLES.includes(s as (typeof STANDARD_STYLES)[number])
                ? t(`templates.styles.${s as (typeof STANDARD_STYLES)[number]}`)
                : s}
            </span>
            <div className="tpl-fields">
              <TextLookFields
                look={look}
                onChange={(p) => set({ text_styles: { ...b.text_styles, [s]: { ...look, ...p } } })}
              />
            </div>
          </div>
        );
      })}

      <Labeled wide label={t("templates.stylePhrase")}>
        <Textarea
          aria-label={t("templates.stylePhrase")}
          rows={2}
          value={b.style_phrase}
          onChange={(e) => set({ style_phrase: e.target.value })}
        />
      </Labeled>
      <AssetField
        label={t("templates.styleRefs")}
        kind="image"
        ids={b.style_refs}
        multiple
        onChange={(style_refs) => set({ style_refs: style_refs.slice(0, 8) })}
      />

      <h4 className="t-label">{t("templates.placement")}</h4>
      <div className="tpl-fields">
        <Labeled label={t("templates.anchor")}>
          <Select
            compact
            aria-label={t("templates.anchor")}
            value={b.logo_placement.anchor}
            options={ANCHORS.map((a) => ({ value: a, label: t(`chat.local.anchor.${a}`) }))}
            onValueChange={(anchor) =>
              set({
                logo_placement: { ...b.logo_placement, anchor: anchor as (typeof ANCHORS)[number] },
              })
            }
          />
        </Labeled>
        <NumField
          label={t("templates.widthPct")}
          value={b.logo_placement.width_pct}
          min={1}
          max={100}
          onChange={(width_pct) => set({ logo_placement: { ...b.logo_placement, width_pct } })}
        />
        <NumField
          label={t("templates.margin")}
          value={b.logo_placement.margin_pct}
          min={0}
          max={40}
          step={0.5}
          onChange={(margin_pct) => set({ logo_placement: { ...b.logo_placement, margin_pct } })}
        />
        <NumField
          label={t("templates.opacity")}
          value={b.logo_placement.opacity}
          min={0}
          max={1}
          step={0.05}
          onChange={(opacity) => set({ logo_placement: { ...b.logo_placement, opacity } })}
        />
      </div>
    </div>
  );
}
