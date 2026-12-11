import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";
import { Button, Section, cx } from "../../components";
import type { BaseModel, EnginesInfo } from "../../core";
import { PROVIDERS } from "../../data/catalog";
import { catalogOf, useStudio } from "../../data/store";
import { baseRows, runsAt, trainableArchs, type BaseRow } from "../../loras/base-models";
import { sourceLabel } from "../../loras/engines";
import { formatBytes } from "../../loras/loras";
import { AddBaseModel } from "./AddBaseModel";

/**
 * Step 1: the base model, named like Civitai names it (images first, then video), each with its
 * architecture, license and where a LoRA of it runs afterwards; or an own checkpoint (Civitai link,
 * AIR, version id, Hugging Face repo or file, URL, local file). Names nothing here trains stay listed.
 */
export function BaseStep({
  info,
  bases,
  value,
  onChange,
  onAdded,
}: {
  info: EnginesInfo | null;
  bases: BaseModel[];
  value: string | null;
  onChange: (id: string) => void;
  onAdded: (m: BaseModel) => void;
}) {
  const { t } = useTranslation();
  const trainers = useStudio((s) => s.trainers);
  const catalog = useStudio(catalogOf);
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  if (!info) return <p className="t-meta fg-3">{t("loraWizard.loading")}</p>;
  const rows = baseRows(info, bases, trainers);
  const archs = trainableArchs(info);
  const own = bases.filter((b) => !b.suggested);
  const archName = (id: string) => info.architectures.find((a) => a.id === id)?.name ?? id;

  const where = (family: string) => {
    const r = runsAt(family, catalog, (id) => PROVIDERS[id] ?? id);
    const list = [
      ...r.providers,
      ...r.templates.map((n) => t("loraWizard.comfyTemplate", { name: n })),
    ];
    return list.length
      ? t("loraWizard.runsAt", { list: list.join(", ") })
      : t("loraWizard.runsNowhere");
  };
  const facts = (b: BaseModel) =>
    [
      archName(b.arch),
      b.gated ? t("loraWizard.gated") : null,
      t("baseModels.license", { license: b.license ?? t("baseModels.licenseUnknown") }),
      b.bytes ? formatBytes(b.bytes) : null,
    ]
      .filter(Boolean)
      .join(" · ");

  const row = (r: BaseRow) => {
    const on = !!r.base && r.base.id === value && (picked ?? r.entry.name) === r.entry.name;
    const needsOwn = r.trainable && !r.base;
    return (
      <button
        key={r.entry.name}
        type="button"
        role="radio"
        aria-checked={on}
        className={cx("base-row", on && "is-on", !r.trainable && "is-off")}
        disabled={!r.trainable}
        onClick={() => {
          if (needsOwn) return setAdding(true);
          if (r.base) {
            setPicked(r.entry.name);
            onChange(r.base.id);
          }
        }}
      >
        <span className="t-strong">{r.entry.name}</span>
        <span className="t-mono t-meta fg-3">
          {r.base ? facts(r.base) : (r.archName ?? t("loraWizard.noArch"))}
        </span>
        <span className="t-meta fg-2">
          {!r.trainable
            ? t("loraWizard.notTrainable", { note: r.entry.note ?? "" })
            : needsOwn
              ? t("loraWizard.needsOwn")
              : where(r.base?.baseFamily ?? "")}
        </span>
      </button>
    );
  };

  return (
    <>
      <p className="fg-2">{t("loraWizard.intro")}</p>
      {(["image", "video"] as const).map((g) => (
        <Section key={g} label={t(`loraWizard.baseGroup.${g}`)}>
          <div className="base-list" role="radiogroup" aria-label={t(`loraWizard.baseGroup.${g}`)}>
            {rows[g].map(row)}
          </div>
        </Section>
      ))}
      <Section
        label={t("loraWizard.ownTitle")}
        aux={
          <Button size="sm" icon={<Plus />} onClick={() => setAdding(true)}>
            {t("loraWizard.addOwn")}
          </Button>
        }
      >
        <p className="t-meta fg-3">{t("loraWizard.ownHint")}</p>
        {own.length > 0 && (
          <div className="base-list" role="radiogroup" aria-label={t("loraWizard.ownTitle")}>
            {own.map((b) => {
              const ok = archs.has(b.arch) || trainers.some((x) => x.spec.bases?.includes(b.id));
              return (
                <button
                  key={b.id}
                  type="button"
                  role="radio"
                  aria-checked={b.id === value}
                  className={cx("base-row", b.id === value && "is-on", !ok && "is-off")}
                  disabled={!ok}
                  onClick={() => {
                    setPicked(null);
                    onChange(b.id);
                  }}
                >
                  <span className="t-strong">{b.name}</span>
                  <span className="t-mono t-meta fg-3">
                    {[facts(b), sourceLabel(b.source)].join(" · ")}
                  </span>
                  <span className="t-meta fg-2">
                    {ok ? where(b.baseFamily) : t("loraWizard.notTrainable", { note: "" })}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </Section>
      {adding && (
        <AddBaseModel
          onClose={() => setAdding(false)}
          onSaved={(m) => {
            setAdding(false);
            setPicked(null);
            onAdded(m);
          }}
        />
      )}
    </>
  );
}
