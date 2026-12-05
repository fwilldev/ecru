import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input, Section, toast } from "../../components";
import { budgetSet, type BudgetView } from "../../core";
import { formatUsd } from "../../catalog/price";
import { actions, useStudio } from "../../data/store";
import { inTauri } from "../../shell/window-controls";

/** Global budget (enforced by the router too) and the current project's budget (enforced by Ecru). */
export function BudgetsSection() {
  const { t } = useTranslation();
  const budgets = useStudio((s) => s.budgets);
  const project = useStudio((s) => s.project);
  useEffect(() => actions.refreshBudgets(), [project]);
  const find = (scope: string) => budgets.find((b) => b.scope === scope);
  return (
    <Section label={t("settings.budgets")}>
      <BudgetRow
        key={`global:${find("global")?.limitUsd}`}
        scope="global"
        title={t("settings.budgetGlobal")}
        body={t("settings.budgetGlobalBody")}
        current={find("global")}
      />
      {project ? (
        <BudgetRow
          key={`${project}:${find(project)?.limitUsd}`}
          scope={project}
          title={t("settings.budgetProject", { project })}
          body={t("settings.budgetProjectBody")}
          current={find(project)}
        />
      ) : (
        <p className="fg-3">{t("settings.budgetNoProject")}</p>
      )}
    </Section>
  );
}

function BudgetRow({
  scope,
  title,
  body,
  current,
}: {
  scope: string;
  title: string;
  body: string;
  current?: BudgetView;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(current ? String(current.limitUsd) : "");
  const [busy, setBusy] = useState(false);

  const save = (usd: number | null) => {
    setBusy(true);
    budgetSet(scope, usd)
      .then(() => {
        toast({ tone: "ok", title: t("settings.budgetSaved") });
        actions.refreshBudgets();
      })
      .catch((e: unknown) =>
        toast({ tone: "err", title: t("settings.budgetFailed"), description: String(e) }),
      )
      .finally(() => setBusy(false));
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const usd = Number(value.replace(",", "."));
    if (!value.trim() || !Number.isFinite(usd) || usd < 0) {
      toast({ tone: "warn", title: t("settings.budgetInvalid") });
      return;
    }
    save(usd);
  };

  return (
    <form className="settings-row" onSubmit={submit}>
      <div>
        <p className="t-strong">{title}</p>
        <p className="fg-2">{body}</p>
        <p className="t-mono fg-3">
          {current
            ? t("settings.budgetSpent", {
                spent: formatUsd(current.spentUsd),
                limit: formatUsd(current.limitUsd),
              })
            : t("settings.budgetNone")}
        </p>
      </div>
      <div className="budget-edit">
        <Input
          mono
          inputMode="decimal"
          aria-label={title}
          placeholder={t("settings.budgetNone")}
          value={value}
          disabled={!inTauri}
          onChange={(e) => setValue(e.target.value)}
        />
        <Button size="sm" type="submit" loading={busy} disabled={!inTauri}>
          {t("settings.budgetSave")}
        </Button>
        {current && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => save(null)}>
            {t("settings.budgetRemove")}
          </Button>
        )}
      </div>
    </form>
  );
}
