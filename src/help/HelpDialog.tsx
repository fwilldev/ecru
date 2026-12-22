import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bug, Coffee, FileArchive, RefreshCw, Search, X } from "lucide-react";
import { Button, Dialog, Input, toast } from "../components";
import { aboutIssues, exportDiagnostics } from "../core";
import { setHelpOpen, useOverlays } from "../shell/overlays";
import { openSettings } from "../shell/routes";
import { ShortcutGroups } from "../shell/shortcuts-dialog";
import { openKofi } from "../shell/support";
import { inTauri } from "../shell/window-controls";
import { FAQ, findFaq } from "./faq";

/** Backtick spans of a FAQ paragraph as code. */
function Text({ text }: { text: string }) {
  return <p>{text.split("`").map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part))}</p>;
}

export function HelpDialog() {
  const { t } = useTranslation();
  const { help, faq } = useOverlays();
  return (
    <Dialog open={help} onOpenChange={setHelpOpen} title={t("help.title")} wide>
      <HelpBody faq={faq} />
    </Dialog>
  );
}

/** Mounted per opening, so the search starts empty and `faq` starts open. */
function HelpBody({ faq }: { faq: string | null }) {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Set<string>>(() => new Set(faq ? [faq] : []));
  const body = useRef<HTMLDivElement>(null);
  const shown = q.trim() ? findFaq(q) : FAQ;

  useEffect(() => {
    if (!faq) return;
    const id = setTimeout(
      () => body.current?.querySelector(`[data-faq="${faq}"]`)?.scrollIntoView({ block: "start" }),
      50,
    );
    return () => clearTimeout(id);
  }, [faq]);

  const fail = (title: string) => (err: unknown) =>
    toast({ tone: "err", title, description: String(err) });
  const diagnostics = () =>
    exportDiagnostics().then(
      (path) => toast({ tone: "ok", title: t("diagnostics.savedTitle"), description: path }),
      fail(t("diagnostics.failedTitle")),
    );

  return (
    <div className="help-body" ref={body}>
      <div className="help-beta" role="note">
        <p className="t-strong">{t("beta.title")}</p>
        <p className="fg-2">{t("beta.body")}</p>
      </div>
      <Input
        data-autofocus
        icon={<Search aria-hidden />}
        placeholder={t("help.search")}
        aria-label={t("help.search")}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        trailing={
          q && (
            <button
              type="button"
              className="input-clear"
              aria-label={t("help.clearSearch")}
              onClick={() => setQ("")}
            >
              <X aria-hidden />
            </button>
          )
        }
      />
      <section>
        <h3 className="t-label">{t("help.faq")}</h3>
        {shown.length === 0 && <p className="fg-3">{t("help.noResults")}</p>}
        {shown.map((f) => (
          <details
            key={f.id}
            data-faq={f.id}
            className="faq-item"
            open={!!q.trim() || open.has(f.id)}
            onToggle={(e) => {
              const isOpen = e.currentTarget.open;
              setOpen((s) => {
                const next = new Set(s);
                if (isOpen) next.add(f.id);
                else next.delete(f.id);
                return next;
              });
            }}
          >
            <summary>{f.question}</summary>
            {f.body.map((p, i) => (
              <Text key={i} text={p} />
            ))}
          </details>
        ))}
      </section>
      <section>
        <h3 className="t-label">{t("help.more")}</h3>
        <div className="help-links">
          <Button icon={<FileArchive />} disabled={!inTauri} onClick={() => void diagnostics()}>
            {t("diagnostics.export")}
          </Button>
          <Button
            icon={<RefreshCw />}
            onClick={() => {
              setHelpOpen(false);
              openSettings("about", "about.version");
            }}
          >
            {t("help.versionUpdates")}
          </Button>
          <Button
            icon={<Bug />}
            disabled={!inTauri}
            onClick={() => aboutIssues().catch(fail(t("footer.openFailed")))}
          >
            {t("help.issues")}
          </Button>
          <Button icon={<Coffee />} disabled={!inTauri} onClick={openKofi}>
            {t("support.open")}
          </Button>
        </div>
      </section>
      <section>
        <h3 className="t-label">{t("shortcuts.title")}</h3>
        <ShortcutGroups />
      </section>
    </div>
  );
}
