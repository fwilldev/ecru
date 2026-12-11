import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Copy,
  Download,
  ImagePlus,
  LayoutTemplate,
  Palette,
  Pencil,
  Play,
  Plus,
  Search,
  Upload,
} from "lucide-react";
import {
  Badge,
  Button,
  EmptyState,
  IconButton,
  Input,
  PanelHeader,
  ScrollArea,
  Section,
  Segmented,
  cx,
  toast,
} from "../../components";
import { useBlurred, useStudio } from "../../data/store";
import { reloadFonts } from "../editor/fonts";
import { DeleteButton } from "../references/ReferencesPage";
import { AssetPicker } from "../references/common";
import {
  brandImport,
  emptyBrand,
  emptyTemplate,
  templateDelete,
  templateDuplicate,
  templateExport,
  templateImport,
  type Brand,
  type ImportReport,
  type Template,
} from "./api";
import { BrandEditor } from "./BrandEditor";
import { FontManager } from "./FontManager";
import { sampleVars, setPreview, usePreview } from "./preview";
import { reloadTemplates, useTemplateStore } from "./store";
import { BlurThumb, TemplateEditor } from "./TemplateEditor";
import { UseTemplate } from "./UseTemplate";
import "./templates.css";

type View = { kind: "use" | "edit"; template: Template } | null;

/** The "create your first brand kit" hint was dismissed (a UI preference, kept in the window). */
const HINT_KEY = "ecru.templates.brandHintDismissed";

const matches = (q: string, ...texts: string[]) =>
  !q.trim() || texts.some((x) => x.toLowerCase().includes(q.trim().toLowerCase()));

/** The TEMPLATES tab: templates (use, edit, import/export) and brand kits with the font manager. */
export function TemplatesPage() {
  const { t } = useTranslation();
  const { templates, brands } = useTemplateStore();
  const [section, setSection] = useState<"templates" | "brands">("templates");
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>(null);
  const [brandId, setBrandId] = useState<string | null>(null);
  const [draftBrand, setDraftBrand] = useState<Brand | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const [hintDismissed, setHintDismissed] = useState(
    () => globalThis.localStorage?.getItem(HINT_KEY) === "1",
  );
  const sample = useStudio(
    (s) =>
      [...s.assets].reverse().find((a) => a.kind === "image" && a.status === "done")?.id ?? null,
  );

  useEffect(() => {
    void reloadFonts().catch(() => undefined);
  }, []);

  const fail = (e: unknown) =>
    toast({ tone: "err", title: t("templates.failed"), description: String(e) });
  const reported = <T,>(r: ImportReport<T>, name: string) => {
    const missing = [
      ...r.missing_assets.map((a) => t("templates.missingAsset", { id: a })),
      ...r.missing_fonts.map((f) => t("templates.missingFont", { id: f })),
      ...(r.missing_brand ? [t("templates.missingBrand")] : []),
    ];
    toast({
      tone: missing.length ? "warn" : "ok",
      title: t("templates.imported", { name }),
      description: missing.join(" · ") || undefined,
    });
    return reloadTemplates();
  };

  if (view?.kind === "use")
    return <UseTemplate template={view.template} onClose={() => setView(null)} />;
  if (view?.kind === "edit")
    return (
      <TemplateEditor
        initial={view.template}
        onClose={() => {
          setView(null);
          void reloadTemplates();
        }}
      />
    );

  const shownTemplates = templates.filter((x) => matches(query, x.name, x.description));
  const shownBrands = brands.filter((b) => matches(query, b.name, b.handle));
  const brand = draftBrand ?? brands.find((b) => b.id === brandId) ?? shownBrands[0] ?? null;

  return (
    <div className="page tpl-page">
      <PanelHeader
        title={t("nav.templates")}
        actions={
          <>
            <Segmented
              value={section}
              onValueChange={(v) => setSection(v as typeof section)}
              aria-label={t("templates.section")}
              options={[
                { value: "templates", label: t("templates.templates") },
                { value: "brands", label: t("templates.brands") },
              ]}
            />
            <Input
              icon={<Search aria-hidden />}
              aria-label={t("templates.search")}
              placeholder={t("templates.search")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <Button size="sm" icon={<Upload />} onClick={() => file.current?.click()}>
              {t("templates.import")}
            </Button>
            <input
              ref={file}
              type="file"
              hidden
              accept=".json,application/json"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                if (section === "templates")
                  templateImport(f).then((r) => reported(r, r.item.name), fail);
                else brandImport(f).then((r) => reported(r, r.item.name), fail);
              }}
            />
            <Button
              size="sm"
              variant="primary"
              icon={<Plus />}
              onClick={() =>
                section === "templates"
                  ? setView({
                      kind: "edit",
                      template: { ...emptyTemplate(), name: t("templates.newName") },
                    })
                  : setDraftBrand({ ...emptyBrand(), name: t("templates.newBrandName") })
              }
            >
              {t(section === "templates" ? "templates.new" : "templates.newBrand")}
            </Button>
          </>
        }
      />
      {brands.length === 0 && !draftBrand && !hintDismissed && (
        <div className="tpl-hint">
          <EmptyState
            compact
            icon={<Palette />}
            title={t("templates.brandHintTitle")}
            body={t("templates.brandHintBody")}
            actions={
              <>
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Plus />}
                  onClick={() => {
                    setSection("brands");
                    setDraftBrand({ ...emptyBrand(), name: t("templates.newBrandName") });
                  }}
                >
                  {t("templates.brandHintCreate")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    globalThis.localStorage?.setItem(HINT_KEY, "1");
                    setHintDismissed(true);
                  }}
                >
                  {t("templates.dismiss")}
                </Button>
              </>
            }
          />
        </div>
      )}
      {section === "templates" ? (
        <ScrollArea className="tpl-scroll">
          {shownTemplates.length === 0 ? (
            <EmptyState
              icon={<LayoutTemplate />}
              title={t("templates.emptyTitle")}
              body={t("templates.emptyBody")}
            />
          ) : (
            <ul className="tpl-grid" aria-label={t("templates.templates")}>
              {shownTemplates.map((x) => (
                <TemplateCard
                  key={x.id}
                  template={x}
                  brand={brands.find((b) => b.id === x.brand_id)?.name}
                  sample={sample}
                  onUse={() => setView({ kind: "use", template: x })}
                  onEdit={() => setView({ kind: "edit", template: x })}
                  onFail={fail}
                />
              ))}
            </ul>
          )}
        </ScrollArea>
      ) : (
        <div className="tpl-split tpl-brands">
          <ScrollArea className="tpl-form">
            <div className="tpl-form-body">
              {shownBrands.length === 0 && !draftBrand && (
                <p className="t-meta fg-3">{t("templates.noBrands")}</p>
              )}
              <ul className="tpl-brand-list" aria-label={t("templates.brands")}>
                {shownBrands.map((b) => (
                  <li key={b.id}>
                    <button
                      type="button"
                      className={cx("tpl-brand-row", brand?.id === b.id && "is-active")}
                      aria-current={brand?.id === b.id}
                      onClick={() => {
                        setDraftBrand(null);
                        setBrandId(b.id);
                      }}
                    >
                      {b.logos.default ? (
                        <BlurThumb id={b.logos.default} />
                      ) : (
                        <span className="tpl-thumb" />
                      )}
                      <span>
                        <span className="t-strong">{b.name}</span>
                        <span className="t-meta fg-3">{b.handle}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              <Section label={t("templates.fontManager")} collapsible defaultOpen={false}>
                <FontManager />
              </Section>
            </div>
          </ScrollArea>
          <ScrollArea className="tpl-side tpl-brand-side">
            {brand ? (
              <BrandEditor
                key={brand.id || "new"}
                initial={brand}
                onSaved={(b) => {
                  setDraftBrand(null);
                  setBrandId(b?.id ?? null);
                }}
              />
            ) : (
              <EmptyState compact icon={<LayoutTemplate />} title={t("templates.noBrands")} />
            )}
          </ScrollArea>
        </div>
      )}
    </div>
  );
}

function TemplateCard({
  template: x,
  brand,
  sample,
  onUse,
  onEdit,
  onFail,
}: {
  template: Template;
  brand?: string;
  sample: string | null;
  onUse: () => void;
  onEdit: () => void;
  onFail: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const [picking, setPicking] = useState(false);
  return (
    <li className="tpl-card">
      <AssetPicker
        open={picking}
        onOpenChange={setPicking}
        kind={x.kind}
        onPick={(ids) => {
          setPicking(false);
          const id = ids[0];
          if (id)
            setPreview(x, id).then(
              () => toast({ tone: "ok", title: t("templates.previewSet") }),
              onFail,
            );
        }}
      />
      <button
        type="button"
        className="tpl-card-preview"
        aria-label={t("templates.useName", { name: x.name })}
        onClick={onUse}
      >
        {x.preview_asset_id ? (
          <BlurThumb id={x.preview_asset_id} />
        ) : (
          <CardPreview template={x} sample={sample} />
        )}
      </button>
      <div className="tpl-card-body">
        <span className="t-strong">{x.name}</span>
        <span className="t-meta fg-3">
          {t("templates.cardMeta", {
            w: x.width,
            h: x.height,
            kind: t(`templates.kinds.${x.kind}`),
          })}
        </span>
        <div className="tpl-row tpl-wrap">
          {x.starter && <Badge>{t("templates.starter")}</Badge>}
          {brand && <Badge>{brand}</Badge>}
        </div>
        <div className="tpl-row">
          <Button size="sm" variant="primary" icon={<Play />} onClick={onUse}>
            {t("templates.use")}
          </Button>
          <span className="tpl-gap" />
          <IconButton size="sm" label={t("templates.edit")} icon={<Pencil />} onClick={onEdit} />
          <IconButton
            size="sm"
            label={t("templates.usePreview")}
            icon={<ImagePlus />}
            onClick={() => setPicking(true)}
          />
          <IconButton
            size="sm"
            label={t("templates.duplicate")}
            icon={<Copy />}
            onClick={() => templateDuplicate(x.id).then(reloadTemplates, onFail)}
          />
          <IconButton
            size="sm"
            label={t("templates.export")}
            icon={<Download />}
            onClick={() =>
              templateExport(x.id).then(
                (path) => toast({ tone: "ok", title: t("templates.exported"), description: path }),
                onFail,
              )
            }
          />
          <DeleteButton
            label={t("templates.delete")}
            confirm={t("templates.deleteConfirm", { name: x.name })}
            onConfirm={() => templateDelete(x.id).then(reloadTemplates, onFail)}
          />
        </div>
      </div>
    </li>
  );
}

/** A rendered preview with the newest library image, else the format as a box. */
function CardPreview({ template, sample }: { template: Template; sample: string | null }) {
  const { t } = useTranslation();
  const p = usePreview(
    sample ? template : null,
    sampleVars(template, sample),
    template.brand_id,
    320,
  );
  const blurred = useBlurred(sample ?? "");
  return (
    <span
      className={cx("tpl-card-frame", blurred && "is-blurred")}
      style={{ aspectRatio: `${template.width} / ${template.height}` }}
    >
      {p.url ? (
        <img src={p.url} alt="" />
      ) : (
        <span className="t-mono t-meta fg-3">
          {t("templates.cardMeta", {
            w: template.width,
            h: template.height,
            kind: t(`templates.kinds.${template.kind}`),
          })}
        </span>
      )}
    </span>
  );
}
