/**
 * "Which model for what?": every AI function with the model Auto takes, why, what it costs, and
 * whether it can run now. Computed from the catalog, the Arena board and the curated notes.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Dialog } from "../../../components";
import type { TKey } from "../../../i18n";
import { formatUsd } from "../../../catalog/price";
import { loadIntel, modelIntel } from "../../../catalog/intel";
import { offerKey } from "../../../data/catalog";
import { contentFor } from "../../../data/favorites";
import { useStudio } from "../../../data/store";
import { openOnboarding } from "../../onboarding/state";
import type { Ctx } from "../actions";
import { DownloadButton } from "../local/ModelDownload";
import { isLocal } from "../local/catalog";
import type { CatalogModel } from "../../../catalog/types";
import { ACTION_DEFS, ACTION_GROUPS, GROUPS, type ActionId } from "./actions";
import { choicesFor, resolveChoice, whyKey } from "./guide";
import { useEditorCatalog } from "./PromptBar";
import { useAiPrefs } from "./prefs";
import { estimate } from "./run";
import { setAi } from "./state";

export function ModelGuide({ open, onClose, c }: { open: boolean; onClose: () => void; c?: Ctx }) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("editorAi.guide.title")}
      description={t("editorAi.guide.intro")}
      wide
    >
      {open && <Rows c={c} onClose={onClose} />}
    </Dialog>
  );
}

function Rows({ c, onClose }: { c?: Ctx; onClose: () => void }) {
  const { t } = useTranslation();
  const catalog = useEditorCatalog();
  const [, ready] = useState(false);
  useEffect(() => void loadIntel().then(ready), []);
  return (
    <div className="edp-guide">
      {GROUPS.map((g) => (
        <section key={g}>
          <h3 className="t-label">{t(`editorAi.groups.${g}`)}</h3>
          <ul>
            {ACTION_GROUPS[g].map((a) => (
              <Row key={a} a={a} catalog={catalog} c={c} onClose={onClose} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Row({
  a,
  catalog,
  c,
  onClose,
}: {
  a: ActionId;
  catalog: CatalogModel[];
  c?: Ctx;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const prefs = useAiPrefs();
  const safe = useStudio((s) => s.hideExplicit);
  const own = ACTION_DEFS[a].result === "local";
  const r = own ? null : resolveChoice(choicesFor(a, catalog), prefs.last[a], offerKey);
  const m = r?.choice.model;
  const missing = m && isLocal(m) && !m.installed ? m : null;
  const elo = m && m.tasks.includes("edit") ? modelIntel(m, "edit").elo : undefined;
  const usd =
    m && !isLocal(m)
      ? estimate(
          { action: a, model: m, prompt: "", count: 1, references: [], strength: 0.3 },
          [1024, 1024],
        )
      : null;
  const price =
    own || (m && isLocal(m))
      ? t("editorAi.free")
      : usd !== null
        ? t("editorAi.price", { usd: formatUsd(usd) })
        : t("editorAi.priceUnknown");
  const level = m && !isLocal(m) ? contentFor("media", m.name) : undefined;
  const state = own || (m && !missing) ? "ready" : missing ? "download" : "missing";
  return (
    <li className="edp-guide-row" data-action={a} data-state={state}>
      <div>
        <span className="t-strong">{t(`editorAi.actions.${a}`)}</span>
        <p className="t-meta fg-2">{t(`editorAi.about.${a}`)}</p>
      </div>
      <div>
        {own ? (
          <span>{t("editorAi.guide.builtIn")}</span>
        ) : m && r ? (
          <>
            <span>{r.auto ? t("editorAi.auto", { model: m.name }) : m.name}</span>
            <p className="t-meta fg-2">
              {[
                t(`editorAi.why.${whyKey(r.choice)}` as TKey),
                elo && t(elo.upTo ? "intel.eloShortUpTo" : "intel.eloShort", { value: elo.value }),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {level && (
              <p className="t-meta fg-3">
                {t("models.filterTitle", {
                  level: t(`models.filter.${level}`),
                  hint: t(safe ? `models.filterHintSafe.${level}` : `models.filterHint.${level}`),
                })}
              </p>
            )}
          </>
        ) : (
          <span className="fg-2">{t("editorAi.guide.none")}</span>
        )}
      </div>
      <div className="edp-guide-end">
        {state !== "missing" && <span className="t-mono fg-2">{price}</span>}
        {missing ? (
          <DownloadButton id={missing.model} />
        ) : state === "missing" ? (
          <Button
            size="sm"
            onClick={() => {
              onClose();
              openOnboarding("providers");
            }}
          >
            {t("onboarding.setUpProvider")}
          </Button>
        ) : (
          c && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setAi({ pick: a, open: true });
                onClose();
              }}
            >
              {t("editorAi.guide.use")}
            </Button>
          )
        )}
      </div>
    </li>
  );
}
