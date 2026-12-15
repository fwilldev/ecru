import { useRef, useState, type Dispatch, type ReactElement, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { ImagePlus, Plus, RefreshCw, ScanEye, Trash2, Upload, Wand2, X } from "lucide-react";
import {
  Button,
  Dialog,
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  Segmented,
  Tag,
  Textarea,
  cx,
  toast,
} from "../../components";
import { formatUsd } from "../../catalog/price";
import type { CatalogModel } from "../../catalog/types";
import type { CaptionStyle } from "../../core";
import type { characterModels } from "../../characters/characters";
import { runStep, stepEstimate, type Step } from "../../characters/studio";
import { actions, budgetLeft, useStudio } from "../../data/store";
import { InvalidAnswer, perImageUsd, pool, type ImportGroup } from "../../loras/dataset-import";
import {
  extraCaption,
  extraPrompt,
  framingCaption,
  newExtra,
  type Extra,
} from "../../loras/extras";
import { ModelChoice } from "./Characters";
import { AssetPicker, Thumb } from "./common";
import { analyzeAsset, type Choice } from "./WizardImport";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The library picker and the hidden file input behind every "add own image" menu of the wizard.
 * `place` gets the target the menu named and the new asset ids.
 */
export function useOwnPicker(
  place: (target: string, ids: string[], how: "library" | "file") => void,
) {
  const target = useRef<string | null>(null);
  const [picking, setPicking] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const importFiles = async (files: File[]) => {
    const ids = await Promise.all(
      files.filter((f) => f.type.startsWith("image/")).map((f) => actions.importAsset(f)),
    );
    const ok = ids.filter((x): x is string => !!x);
    if (target.current && ok.length) place(target.current, ok, "file");
  };
  return {
    library: (to: string) => {
      target.current = to;
      setPicking(true);
    },
    files: (to: string) => {
      target.current = to;
      input.current?.click();
    },
    nodes: (
      <>
        <input
          ref={input}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files?.length) void importFiles(Array.from(e.target.files));
            e.target.value = "";
          }}
        />
        <AssetPicker
          open={picking}
          onOpenChange={setPicking}
          onPick={(ids) => {
            setPicking(false);
            if (target.current && ids.length) place(target.current, ids, "library");
          }}
        />
      </>
    ),
  };
}

/** "From library", "From this computer…" and, for extras, "Generate from prompt…" plus the hint. */
export function AddMenu({
  trigger,
  onLibrary,
  onFiles,
  onPrompt,
}: {
  trigger: ReactElement;
  onLibrary: () => void;
  onFiles: () => void;
  onPrompt?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Menu>
      <MenuTrigger asChild>{trigger}</MenuTrigger>
      <MenuContent>
        <MenuItem icon={<ImagePlus />} onSelect={onLibrary}>
          {t("loraWizard.ownLibrary")}
        </MenuItem>
        <MenuItem icon={<Upload />} onSelect={onFiles}>
          {t("loraWizard.ownFiles")}
        </MenuItem>
        {onPrompt && (
          <>
            <MenuItem icon={<Wand2 />} onSelect={onPrompt}>
              {t("loraWizard.extras.fromPrompt")}
            </MenuItem>
            <MenuSeparator />
            <p className="menu-hint t-meta fg-3">{t("loraWizard.extras.hint")}</p>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}

/** What the extras need from the wizard; the same for both sources of the dataset step. */
export interface ExtrasCtx {
  extras: Extra[];
  setExtras: Dispatch<SetStateAction<Extra[]>>;
  style: CaptionStyle;
  nsfw: boolean;
  models: ReturnType<typeof characterModels>;
  model: CatalogModel | undefined;
  setModel: (m: CatalogModel) => void;
  refs: string[];
  /** The character's description for the prompt. */
  who: string;
  character: string;
}

const describable = (e: Extra) => !!e.assetId && e.source !== "prompt";

/**
 * Extra images per group: the "+ Add" menu of a group, its extra cards, "Describe all empty" and the
 * prompt dialog. `vision` is the import's vision model (`lora.importVision`).
 */
export function useExtras(c: ExtrasCtx, vision: Choice | null, visionPrice?: [number, number]) {
  const { t } = useTranslation();
  const left = useStudio(budgetLeft);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [promptFor, setPromptFor] = useState<ImportGroup | null>(null);
  const ctrl = useRef<AbortController | null>(null);
  const attempts = useRef(new Map<string, number>());
  const canDescribe = !!vision && !progress;
  const mark = (id: string, on: boolean) =>
    setBusy((b) => {
      const n = new Set(b);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });
  const setError = (id: string, msg: string | null) =>
    setErrors((x) => {
      const { [id]: _, ...rest } = x;
      void _;
      return msg ? { ...rest, [id]: msg } : rest;
    });
  const update = (id: string, f: (e: Extra) => Extra) =>
    c.setExtras((l) => l.map((e) => (e.id === id ? f(e) : e)));

  const picker = useOwnPicker((group, ids, how) =>
    c.setExtras((l) => [
      ...l,
      ...ids.map((assetId) =>
        newExtra(group as ImportGroup, { assetId, caption: "", source: how, own: true }),
      ),
    ]),
  );

  const stepOf = (e: Pick<Extra, "group" | "prompt">, model: CatalogModel, count = 1): Step => ({
    view: e.group === "face" ? "face" : "body",
    model,
    prompt: extraPrompt(e.group, e.prompt ?? "", c.who, c.nsfw),
    refs: c.refs,
    count,
    draft: true,
    character: c.character,
  });
  const overBudget = (usd: number) => left !== null && usd > left + 1e-9;

  /** Makes prompt extras one image each (budget checked by the caller). */
  const make = (list: Extra[], model: CatalogModel) => {
    list.forEach((e) => {
      mark(e.id, true);
      setError(e.id, null);
      runStep(stepOf(e, model))
        .then((made) => {
          const a = made[0];
          if (a) update(e.id, (x) => ({ ...x, assetId: a.id, generated: true }));
        })
        .catch((err: unknown) => setError(e.id, errText(err)))
        .finally(() => mark(e.id, false));
    });
  };
  const regenerate = (e: Extra) => {
    if (!c.model) return;
    if (overBudget(stepEstimate(stepOf(e, c.model))?.totalUsd ?? 0)) {
      toast({ tone: "warn", title: t("composer.blocker.budget") });
      return;
    }
    make([e], c.model);
  };

  /** Fills empty descriptions with the vision model, 3 at a time, cancelable. */
  const describe = async (list: Extra[]) => {
    if (!vision || !list.length || ctrl.current) return;
    const ab = new AbortController();
    ctrl.current = ab;
    setProgress({ done: 0, total: list.length });
    await pool(
      list,
      3,
      async (e) => {
        if (!e.assetId) return;
        const n = attempts.current.get(e.id) ?? 0;
        attempts.current.set(e.id, n + 1);
        mark(e.id, true);
        try {
          const a = await analyzeAsset(e.assetId, vision, c.style, false, ab.signal, n);
          update(e.id, (x) => ({ ...x, caption: a.caption }));
          setError(e.id, null);
        } catch (err) {
          if (!ab.signal.aborted)
            setError(
              e.id,
              err instanceof InvalidAnswer
                ? t("loraWizard.import.invalid", { answer: err.message })
                : errText(err),
            );
        } finally {
          mark(e.id, false);
          setProgress((p) => p && { ...p, done: p.done + 1 });
        }
      },
      ab.signal,
    );
    ctrl.current = null;
    setProgress(null);
  };

  const empty = c.extras.filter((e) => describable(e) && !e.caption.trim());
  const usd = perImageUsd(visionPrice);

  const add = (group: ImportGroup) => (
    <AddMenu
      trigger={
        <Button size="sm" variant="ghost" icon={<Plus />}>
          {t("loraWizard.extras.add")}
        </Button>
      }
      onLibrary={() => picker.library(group)}
      onFiles={() => picker.files(group)}
      onPrompt={() => setPromptFor(group)}
    />
  );

  const cards = (group: ImportGroup) =>
    c.extras
      .filter((e) => e.group === group)
      .map((e) => {
        const working = busy.has(e.id);
        const err = errors[e.id];
        const state = working
          ? e.source === "prompt"
            ? "loraWizard.extras.making"
            : "loraWizard.extras.describing"
          : !e.assetId
            ? "loraWizard.slotMissing"
            : e.generated
              ? "loraWizard.slotGenerated"
              : "loraWizard.slotOwn";
        return (
          <div key={e.id} className={cx("dataset-item is-extra", !e.assetId && "is-off")}>
            <div className="dataset-slot">
              {e.assetId ? <Thumb id={e.assetId} /> : <span className="dataset-missing" />}
              <span className="t-meta dataset-slot-label">
                {t("loraWizard.slotLabel", {
                  shot: t(`loraWizard.extras.source.${e.source}`),
                  state: t(state),
                })}
              </span>
            </div>
            <div className="dataset-tools">
              <Tag>{t("loraWizard.extras.added")}</Tag>
              {e.source === "prompt" ? (
                <IconButton
                  size="sm"
                  label={t(e.assetId ? "loraWizard.regenerate" : "loraWizard.generateOne")}
                  icon={<RefreshCw className={working ? "spin" : undefined} />}
                  disabled={!c.model || working || !c.refs.length}
                  onClick={() => regenerate(e)}
                />
              ) : (
                <IconButton
                  size="sm"
                  label={t("loraWizard.extras.describe")}
                  icon={<ScanEye />}
                  disabled={!canDescribe || working}
                  onClick={() => void describe([e])}
                />
              )}
              <IconButton
                size="sm"
                label={t("loraWizard.drop")}
                icon={<Trash2 />}
                disabled={working}
                onClick={() => c.setExtras((l) => l.filter((x) => x.id !== e.id))}
              />
            </div>
            {err && <p className="t-meta err-text">{err}</p>}
            {e.assetId && (
              <Textarea
                aria-label={t("loraWizard.extras.description")}
                rows={3}
                placeholder={framingCaption(e.group, c.style) || t("loraWizard.import.noCaption")}
                value={e.caption}
                onChange={(ev) => update(e.id, (x) => ({ ...x, caption: ev.target.value }))}
              />
            )}
          </div>
        );
      });

  const toolbar =
    empty.length > 0 || progress ? (
      <div className="wizard-actions">
        {progress ? (
          <>
            <Button loading>{t("loraWizard.extras.describingAll", progress)}</Button>
            <Button icon={<X />} onClick={() => ctrl.current?.abort()}>
              {t("common.cancel")}
            </Button>
          </>
        ) : (
          <Button icon={<ScanEye />} disabled={!canDescribe} onClick={() => void describe(empty)}>
            {t("loraWizard.extras.describeAll", { count: empty.length })}
          </Button>
        )}
        {usd !== null && (
          <span className="t-mono t-meta fg-2">
            {t("loraWizard.import.perImage", { price: formatUsd(usd) })}
          </span>
        )}
      </div>
    ) : null;

  const nodes = (
    <>
      {picker.nodes}
      {promptFor && (
        <PromptDialog
          key={promptFor}
          group={promptFor}
          c={c}
          estimate={(text, n, m) => stepEstimate(stepOf({ group: promptFor, prompt: text }, m, n))}
          overBudget={overBudget}
          onClose={() => setPromptFor(null)}
          onRun={(text, n, m) => {
            const list = Array.from({ length: n }, () =>
              newExtra(promptFor, {
                caption: extraCaption(promptFor, text, c.style),
                source: "prompt",
                prompt: text.trim(),
                generated: true,
              }),
            );
            c.setExtras((l) => [...l, ...list]);
            make(list, m);
            setPromptFor(null);
          }}
        />
      )}
    </>
  );

  return { add, cards, toolbar, nodes, needsVision: c.extras.some(describable) };
}

/** Free text, 1–4 images, the edit model and the dataset's references; price before Run. */
function PromptDialog({
  group,
  c,
  estimate,
  overBudget,
  onClose,
  onRun,
}: {
  group: ImportGroup;
  c: ExtrasCtx;
  estimate: (text: string, n: number, m: CatalogModel) => ReturnType<typeof stepEstimate>;
  overBudget: (usd: number) => boolean;
  onClose: () => void;
  onRun: (text: string, n: number, m: CatalogModel) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [n, setN] = useState(1);
  const est = c.model ? estimate(text || "x", n, c.model) : null;
  const usd = est?.totalUsd ?? 0;
  const over = overBudget(usd);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("loraWizard.extras.promptTitle", { group: t(`loraWizard.group.${group}`) })}
      footer={
        <>
          {est && (
            <span className={over ? "t-mono t-meta err-text" : "t-mono t-meta fg-2"}>
              {t(est.floor ? "characters.costFloor" : "characters.cost", {
                price: formatUsd(usd),
              })}
            </span>
          )}
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button
            variant="primary"
            icon={<Wand2 />}
            disabled={!c.model || !text.trim() || !c.refs.length || over}
            onClick={() => c.model && onRun(text, n, c.model)}
          >
            {t("loraWizard.extras.run", { count: n })}
          </Button>
        </>
      }
    >
      <div className="wizard-grid">
        <span className="t-label">{t("loraWizard.extras.what")}</span>
        <Textarea
          aria-label={t("loraWizard.extras.what")}
          rows={3}
          placeholder={t("loraWizard.extras.whatPlaceholder")}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <span />
        <span className="t-meta fg-3">{t("loraWizard.extras.hint")}</span>
        <span className="t-label">{t("loraWizard.count")}</span>
        <Segmented
          aria-label={t("loraWizard.count")}
          value={String(n)}
          onValueChange={(v) => setN(Number(v))}
          options={["1", "2", "3", "4"].map((v) => ({ value: v, label: v }))}
        />
        <span className="t-label">{t("characters.editModel")}</span>
        {c.models.length === 0 ? (
          <p className="fg-3 t-meta">{t("loraWizard.noModel")}</p>
        ) : (
          <ModelChoice
            label={t("characters.editModel")}
            models={c.models.map((x) => x.model)}
            suitable={(m) => !!c.models.find((x) => x.model === m)?.suitable}
            value={c.model}
            onChange={c.setModel}
          />
        )}
        <span className="t-label">{t("loraWizard.refs")}</span>
        <div className="dataset-refs">
          {c.refs.map((id) => (
            <span key={id} className="dataset-ref">
              <Thumb id={id} />
            </span>
          ))}
          {!c.refs.length && <span className="t-meta warn-text">{t("loraWizard.noAnchors")}</span>}
        </div>
      </div>
      <p className="t-meta fg-3">
        {t(c.nsfw ? "loraWizard.extras.adultNsfw" : "loraWizard.extras.adult")}
      </p>
    </Dialog>
  );
}
