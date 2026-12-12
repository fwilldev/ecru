import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, Search, Trash2, Upload } from "lucide-react";
import { Badge, Button, IconButton, Input, Select, toast } from "../../components";
import {
  ensureFonts,
  fontStack,
  importFont,
  installFont,
  removeFont,
  sampleFont,
  searchFonts,
  useFonts,
  type CatalogHit,
} from "../editor/fonts";

/** Every font with a preview in itself; import TTF/OTF/WOFF/WOFF2, remove the user's own. */
export function FontManager() {
  const { t } = useTranslation();
  const fonts = useFonts();
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void ensureFonts(fonts.map((f) => f.id));
  }, [fonts]);

  return (
    <div className="tpl-fonts">
      <Button size="sm" icon={<Upload />} loading={busy} onClick={() => file.current?.click()}>
        {t("templates.importFont")}
      </Button>
      <input
        ref={file}
        type="file"
        hidden
        accept=".ttf,.otf,.woff,.woff2"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          setBusy(true);
          importFont(f)
            .then(
              (font) =>
                toast({ tone: "ok", title: t("templates.fontAdded"), description: font.label }),
              (err: unknown) =>
                toast({
                  tone: "err",
                  title: t("templates.importFailed"),
                  description: String(err),
                }),
            )
            .finally(() => setBusy(false));
        }}
      />
      <FindFonts />
      <ul className="tpl-font-list">
        {fonts.map((f) => (
          <li key={f.id}>
            <span className="tpl-font-sample" style={{ fontFamily: fontStack(f.id) }}>
              {f.label}
            </span>
            <Badge tone={f.missing ? "warn" : undefined}>
              {t(f.missing ? "templates.fontMissing" : `templates.fontKind.${f.kind}`)}
            </Badge>
            {f.kind === "user" && (
              <IconButton
                size="sm"
                label={t("templates.removeFont")}
                icon={<Trash2 />}
                onClick={() =>
                  void removeFont(f.id).catch((err: unknown) =>
                    toast({ tone: "err", title: t("templates.failed"), description: String(err) }),
                  )
                }
              />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

const CATEGORIES = ["all", "sans-serif", "serif", "display", "handwriting", "monospace"] as const;

/** Search the installed fonts and the free online catalog by name or description; install one. */
function FindFonts() {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>("all");
  const [hits, setHits] = useState<CatalogHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [samples, setSamples] = useState<Record<string, string>>({});
  const [installing, setInstalling] = useState<string | null>(null);

  const search = () => {
    setBusy(true);
    searchFonts(query, category === "all" ? undefined : category)
      .then(
        (r) => {
          setHits(r.fonts);
          setError(r.catalog_error ?? null);
        },
        (e: unknown) => setError(String(e)),
      )
      .finally(() => setBusy(false));
  };
  const familyOf = (h: CatalogHit) =>
    h.installed ? fontStack(h.font) : h.catalog_id && samples[h.catalog_id];

  return (
    <section className="tpl-font-find" aria-label={t("templates.findFonts")}>
      <h4 className="t-label fg-3">{t("templates.findFonts")}</h4>
      <form
        className="tpl-font-search"
        onSubmit={(e) => {
          e.preventDefault();
          search();
        }}
      >
        <Input
          aria-label={t("templates.fontQuery")}
          placeholder={t("templates.fontQuery")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Select
          compact
          aria-label={t("templates.fontCategory.all")}
          value={category}
          options={CATEGORIES.map((c) => ({ value: c, label: t(`templates.fontCategory.${c}`) }))}
          onValueChange={(v) => setCategory(v as (typeof CATEGORIES)[number])}
        />
        <Button size="sm" type="submit" icon={<Search />} loading={busy}>
          {t("templates.fontSearch")}
        </Button>
      </form>
      <p className="t-meta fg-3">{t("templates.fontCatalogNote")}</p>
      {error && (
        <p className="t-meta plan-error" role="alert">
          {t("templates.fontCatalogError", { error })}
        </p>
      )}
      {hits && !hits.length && <p className="t-meta fg-3">{t("templates.fontNone")}</p>}
      {hits && hits.length > 0 && (
        <ul className="tpl-font-list">
          {hits.map((h) => {
            const family = familyOf(h);
            return (
              <li key={h.font}>
                <span
                  className="tpl-font-sample"
                  style={family ? { fontFamily: family } : undefined}
                  title={h.name}
                >
                  {family ? t("templates.fontSampleText") : h.name}
                </span>
                {family && <span className="t-meta fg-2">{h.name}</span>}
                <Badge>
                  {t(`templates.fontCategory.${h.category}`, { defaultValue: h.category })}
                </Badge>
                {h.licence && <span className="t-meta t-mono fg-3">{h.licence}</span>}
                {h.installed ? (
                  <Badge tone="ok">{t("templates.fontInstalled")}</Badge>
                ) : (
                  <>
                    {h.catalog_id && !samples[h.catalog_id] && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          const id = h.catalog_id ?? "";
                          void sampleFont(id).then(
                            (f) => setSamples((x) => ({ ...x, [id]: f })),
                            (e: unknown) => setError(String(e)),
                          );
                        }}
                      >
                        {t("templates.fontSample")}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      icon={<Download />}
                      loading={installing === h.catalog_id}
                      onClick={() => {
                        const id = h.catalog_id ?? "";
                        setInstalling(id);
                        installFont(id)
                          .then(
                            (f) => {
                              toast({
                                tone: "ok",
                                title: t("templates.fontInstalledToast"),
                                description: f.label,
                              });
                              setHits((l) =>
                                (l ?? []).map((x) =>
                                  x.catalog_id === id ? { ...x, installed: true, font: f.id } : x,
                                ),
                              );
                            },
                            (e: unknown) =>
                              toast({
                                tone: "err",
                                title: t("templates.fontInstallFailed"),
                                description: String(e),
                              }),
                          )
                          .finally(() => setInstalling(null));
                      }}
                    >
                      {t("templates.fontInstall")}
                    </Button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
