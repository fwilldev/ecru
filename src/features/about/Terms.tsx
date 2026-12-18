import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "../../components";
import source from "../../../docs/terms.md?raw";
import notices from "../../../docs/third-party-notices.md?raw";

type Block = { kind: "h" | "p"; text: string } | { kind: "ul"; items: string[] };

/** The subset docs/terms.md uses: `##` headings, `-` lists, paragraphs; `#` title and `>` notes are skipped. */
export function parseTerms(md: string): Block[] {
  return md
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter((b) => b && !b.startsWith("# ") && !b.startsWith(">"))
    .map((b): Block => {
      if (b.startsWith("## ")) return { kind: "h", text: b.slice(3) };
      if (b.startsWith("- "))
        return { kind: "ul", items: b.split(/\n- /).map((i) => i.replace(/^- /, "")) };
      return { kind: "p", text: b.replace(/\n/g, " ") };
    });
}

const blocks = parseTerms(source);
const noticeBlocks = parseTerms(notices);

export function TermsDialog({ trigger }: { trigger: ReactElement }) {
  const { t } = useTranslation();
  return <DocDialog trigger={trigger} title={t("terms.title")} blocks={blocks} />;
}

/** docs/third-party-notices.md: bundled components and the editor's downloadable models. */
export function NoticesDialog({ trigger }: { trigger: ReactElement }) {
  const { t } = useTranslation();
  return <DocDialog trigger={trigger} title={t("about.notices")} blocks={noticeBlocks} />;
}

function DocDialog({
  trigger,
  title,
  blocks,
}: {
  trigger: ReactElement;
  title: string;
  blocks: Block[];
}) {
  return (
    <Dialog trigger={trigger} title={title} wide>
      <div className="terms">
        {blocks.map((b, i) =>
          b.kind === "h" ? (
            <h3 key={i} className="t-strong">
              {b.text}
            </h3>
          ) : b.kind === "ul" ? (
            <ul key={i} className="fg-2">
              {b.items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          ) : (
            <p key={i} className="fg-2">
              {b.text}
            </p>
          ),
        )}
      </div>
    </Dialog>
  );
}
