import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Trash2, Upload } from "lucide-react";
import { Badge, Button, IconButton, toast } from "../../components";
import { ensureFonts, fontStack, importFont, removeFont, useFonts } from "../editor/fonts";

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
