import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { openOnboarding } from "../onboarding/state";
import { navigate } from "../../shell/routes";
import {
  Clapperboard,
  Crop,
  Film,
  ImagePlus,
  Layers,
  Link2,
  Music,
  PenTool,
  Play,
  Scissors,
  Search,
  Workflow,
  Wrench,
  X,
  ZoomIn,
} from "lucide-react";
import { HiresPanel } from "../hires/HiresPanel";
import { loadHires } from "../hires/state";
import type { Values } from "../../catalog/input";
import { estimateCost, formatUsd } from "../../catalog/price";
import type { CatalogModel, Task } from "../../catalog/types";
import {
  Button,
  Dialog,
  EmptyState,
  Field,
  IconButton,
  Input,
  ModelSelect,
  ScrollArea,
  Section,
  Segmented,
  Slider,
  Textarea,
  cx,
  toast,
} from "../../components";
import {
  ffmpegStatus,
  intelSourceOpen,
  type FfmpegStatus,
  type JobRequest,
  type MediaOp,
} from "../../core";
import { ASSET_MIME, mediaOf, type Asset } from "../../data/assets";
import { offerKey } from "../../data/catalog";
import {
  PreflightError,
  actions,
  awaitJob,
  catalogOf,
  live,
  toolError,
  useBlurred,
  useStudio,
} from "../../data/store";
import { Reveal } from "../library/Reveal";
import { inTauri } from "../../shell/window-controls";
import { inspect } from "./inspect";
import { Advanced, Controls } from "../composer/controls";
import { modelChoices } from "../composer/options";
import { Chains } from "./Chains";
import { SvgStudio } from "../svg/SvgStudio";
import { vectorModels } from "../svg/svg";
import {
  ASPECTS,
  DEFAULT_FORM,
  MEDIA_TOOLS,
  accepts,
  inputKind,
  inputKinds,
  mediaParams,
  mediaTool,
  missingSlot,
  providerTools,
  toolInput,
  toolSlots,
  type InputKind,
  type MediaForm,
} from "./tools";

const ICONS: Record<MediaOp, ReactNode> = {
  extract_frame: <Film />,
  reframe: <Crop />,
  trim: <Scissors />,
  concat: <Link2 />,
  overlay: <Layers />,
  mux_audio: <Music />,
};

type Pick =
  | { kind: "media"; id: MediaOp }
  | { kind: "provider"; task: Task }
  | { kind: "chains" }
  | { kind: "hires" }
  | { kind: "svg" };

export function ToolsPage() {
  const { t } = useTranslation();
  const catalog = useStudio(catalogOf);
  const request = useStudio((s) => s.toolRequest);
  const assets = useStudio((s) => s.assets);
  const [ffmpeg, setFfmpeg] = useState<FfmpegStatus | null>(null);
  const [pick, setPick] = useState<Pick>({ kind: "media", id: "extract_frame" });
  const [prefill, setPrefill] = useState<{
    ids: string[];
    options?: Record<string, unknown>;
    nonce: number;
  } | null>(null);
  const tools = useMemo(() => providerTools(catalog), [catalog]);

  useEffect(() => {
    if (inTauri) ffmpegStatus().then(setFfmpeg, () => undefined);
  }, []);

  // A tool opened from a context menu or the Inspector arrives pre-filled (once per request).
  const [seen, setSeen] = useState<number | null>(null);
  const [missingTool, setMissingTool] = useState<{ task: Task; nonce: number } | null>(null);
  if (request && request.nonce !== seen) {
    setSeen(request.nonce);
    const first = assets.find((a) => a.id === request.assetIds[0]);
    let tool = request.tool;
    if (!tool)
      tool =
        first?.kind === "video"
          ? "extract_frame"
          : tools.some((x) => x.task === "upscale")
            ? "upscale"
            : "reframe";
    const media = MEDIA_TOOLS.some((m) => m.id === tool);
    const provider = tools.some((x) => x.task === tool);
    const svg = tool === "svg" || tool === "vectorize";
    const hires = tool === "hires";
    if (tool === "chains") setPick({ kind: "chains" });
    else if (media) setPick({ kind: "media", id: tool as MediaOp });
    else if (provider) setPick({ kind: "provider", task: tool as Task });
    else if (svg) setPick({ kind: "svg" });
    else if (hires) setPick({ kind: "hires" });
    if (media || provider || svg || hires)
      setPrefill({
        ids: request.assetIds,
        options: svg ? { svgTool: tool } : request.options,
        nonce: request.nonce,
      });
    else if (tool !== "chains") setMissingTool({ task: tool as Task, nonce: request.nonce });
  }
  useEffect(() => {
    if (missingTool)
      toast({
        tone: "warn",
        title: t("tools.noProviderTool", { task: t(`tasks.${missingTool.task}`) }),
      });
  }, [missingTool, t]);

  const local = !inTauri || !!(ffmpeg?.ffmpeg && ffmpeg.ffprobe);
  const os =
    ffmpeg?.platform === "macos" || ffmpeg?.platform === "windows" ? ffmpeg.platform : "linux";

  return (
    <div className="library tools">
      <ScrollArea className="lib-side">
        <Section label={t("tools.local")}>
          <div className="facets">
            {MEDIA_TOOLS.map((m) => (
              <button
                key={m.id}
                type="button"
                className="facet tool-nav"
                aria-pressed={pick.kind === "media" && pick.id === m.id}
                onClick={() => setPick({ kind: "media", id: m.id })}
              >
                {ICONS[m.id]}
                <span>{t(`tools.op.${m.id}.title`)}</span>
              </button>
            ))}
          </div>
          {!local && <p className="t-meta fg-3 tool-hint">{t(`ffmpeg.hint.${os}`)}</p>}
        </Section>
        <Section label={t("tools.provider")}>
          <div className="facets">
            {tools.map((x) => (
              <button
                key={x.task}
                type="button"
                className="facet tool-nav"
                aria-pressed={pick.kind === "provider" && pick.task === x.task}
                onClick={() => setPick({ kind: "provider", task: x.task })}
              >
                <Wrench />
                <span>{t(`tasks.${x.task}`)}</span>
                <span className="t-mono">{x.models.length}</span>
              </button>
            ))}
          </div>
          {!tools.length && <p className="t-meta fg-3 tool-hint">{t("tools.noProviderTools")}</p>}
        </Section>
        <Section label={t("hires.title")}>
          <div className="facets">
            <button
              type="button"
              className="facet tool-nav"
              aria-pressed={pick.kind === "hires"}
              onClick={() => setPick({ kind: "hires" })}
            >
              <ZoomIn />
              <span>{t("hires.nav")}</span>
            </button>
          </div>
        </Section>
        <Section label={t("tools.vector")}>
          <div className="facets">
            <button
              type="button"
              className="facet tool-nav"
              aria-pressed={pick.kind === "svg"}
              onClick={() => setPick({ kind: "svg" })}
            >
              <PenTool />
              <span>{t("tools.vectorNav")}</span>
            </button>
          </div>
        </Section>
        <Section label={t("chains.title")}>
          <div className="facets">
            <button
              type="button"
              className="facet tool-nav"
              aria-pressed={pick.kind === "chains"}
              onClick={() => setPick({ kind: "chains" })}
            >
              <Workflow />
              <span>{t("chains.nav")}</span>
            </button>
          </div>
        </Section>
      </ScrollArea>
      <div className="lib-main">
        {pick.kind === "media" && (
          <MediaTool
            key={`${pick.id}-${prefill?.nonce ?? 0}`}
            id={pick.id}
            disabled={!local}
            hint={local ? null : t(`ffmpeg.hint.${os}`)}
            prefill={prefill}
          />
        )}
        {pick.kind === "provider" && (
          <ProviderTool
            key={`${pick.task}-${prefill?.nonce ?? 0}`}
            task={pick.task}
            models={tools.find((x) => x.task === pick.task)?.models ?? []}
            prefill={prefill}
          />
        )}
        {pick.kind === "chains" && <Chains />}
        {pick.kind === "hires" && (
          <HiresTool key={prefill?.nonce ?? 0} initial={prefill?.ids[0] ?? null} />
        )}
        {pick.kind === "svg" && (
          <SvgStudio
            key={prefill?.nonce ?? 0}
            prefill={
              typeof prefill?.options?.svgTool === "string"
                ? { ids: prefill.ids, tool: prefill.options.svgTool }
                : null
            }
            pickImage={(id, onChange) => <AssetPick kind="image" id={id} onChange={onChange} />}
            modelTool={<ProviderTool task="t2i" models={vectorModels(catalog)} prefill={null} />}
          />
        )}
      </div>
    </div>
  );
}

/** Hires on any image: a library pick, or a file dropped or pasted onto the page. */
function HiresTool({ initial }: { initial: string | null }) {
  const { t } = useTranslation();
  const assets = useStudio((s) => s.assets);
  const [id, setId] = useState<string | null>(initial);
  const [over, setOver] = useState(false);
  useEffect(() => void loadHires(), []);
  const take = async (files: FileList | File[]) => {
    const f = [...files].find((x) => x.type.startsWith("image/"));
    if (!f) return;
    const made = await actions.importAsset(f);
    if (made) setId(made);
  };
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      if (e.clipboardData?.files.length) void take(e.clipboardData.files);
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  });
  const source = assets.find((a) => a.id === id && a.kind === "image") ?? null;
  return (
    <div className="tool-page">
      <ToolHead title={t("hires.title")} body={t("hires.body")} />
      <ScrollArea className="tool-body">
        <div
          className="tool-form hires-drop"
          data-over={over || undefined}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("Files")) {
              e.preventDefault();
              setOver(true);
            }
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            setOver(false);
            if (!e.dataTransfer.files.length) return;
            e.preventDefault();
            void take(e.dataTransfer.files);
          }}
        >
          <HiresPanel
            source={source}
            picker={<AssetPick kind="image" id={source?.id ?? null} onChange={setId} />}
          />
        </div>
      </ScrollArea>
    </div>
  );
}

function ToolHead({ title, body }: { title: string; body: string }) {
  return (
    <div className="lib-head tool-head">
      <div>
        <h1 className="t-page">{title}</h1>
        <p className="t-meta fg-3">{body}</p>
      </div>
    </div>
  );
}

function MediaTool({
  id,
  disabled,
  hint,
  prefill,
}: {
  id: MediaOp;
  disabled: boolean;
  hint: string | null;
  prefill: { ids: string[]; options?: Record<string, unknown> } | null;
}) {
  const { t } = useTranslation();
  const def = mediaTool(id);
  const assets = useStudio((s) => s.assets);
  const [f, setF] = useState<MediaForm>(() => {
    const first = def.inputs[0] ?? { param: "asset_id" as const, kind: "visual" as const };
    const fill = (prefill?.ids ?? []).filter((x) => {
      const a = assets.find((y) => y.id === x);
      return a && accepts(first.kind, a);
    });
    return {
      ...DEFAULT_FORM,
      ...(prefill?.options?.at === "first" || prefill?.options?.at === "last"
        ? { at: prefill.options.at }
        : {}),
      assets: fill.length
        ? { [first.param]: first.param === "asset_ids" ? fill : fill.slice(0, 1) }
        : {},
    };
  });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Asset | null>(null);
  const built = mediaParams(def, f);
  const set = (p: Partial<MediaForm>) => setF((x) => ({ ...x, ...p }));
  const setAssets = (param: string, ids: string[]) =>
    set({ assets: { ...f.assets, [param]: ids } });
  const video = assets.find((a) => a.id === f.assets.asset_id?.[0] && a.kind === "video");

  const run = async () => {
    if (!("params" in built)) return;
    setBusy(true);
    try {
      setResult(await actions.runMediaTool(id, built.params));
      toast({ tone: "ok", title: t("tools.done", { tool: t(`tools.op.${id}.title`) }) });
    } catch (e) {
      toast({ tone: "err", title: t("tools.failed"), description: toolError(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tool-page">
      <ToolHead title={t(`tools.op.${id}.title`)} body={t(`tools.op.${id}.body`)} />
      <ScrollArea className="tool-body">
        <div className="tool-form">
          {hint && <p className="tool-warn t-meta">{hint}</p>}
          {def.inputs.map((input) => (
            <Field key={input.param} label={t(`tools.param.${input.param}`)}>
              {() =>
                input.param === "asset_ids" ? (
                  <AssetList
                    kind={input.kind}
                    ids={f.assets.asset_ids ?? []}
                    onChange={(ids) => setAssets("asset_ids", ids)}
                  />
                ) : (
                  <AssetPick
                    kind={input.kind}
                    id={f.assets[input.param]?.[0] ?? null}
                    onChange={(x) => setAssets(input.param, x ? [x] : [])}
                  />
                )
              }
            </Field>
          ))}
          {id === "extract_frame" && (
            <Field label={t("tools.frameAt")}>
              {() => (
                <div className="tool-row">
                  <Segmented
                    aria-label={t("tools.frameAt")}
                    value={f.at}
                    onValueChange={(v) => set({ at: v as MediaForm["at"] })}
                    options={(["first", "last", "time"] as const).map((v) => ({
                      value: v,
                      label: t(`tools.at.${v}`),
                    }))}
                  />
                  {f.at === "time" && (
                    <Input
                      type="number"
                      mono
                      min={0}
                      step={0.1}
                      aria-label={t("tools.seconds")}
                      trailing={t("units.s")}
                      value={f.seconds}
                      onChange={(e) => set({ seconds: Number(e.target.value) })}
                    />
                  )}
                </div>
              )}
            </Field>
          )}
          {id === "reframe" && (
            <>
              <Field label={t("tools.aspect")}>
                {() => (
                  <Segmented
                    mono
                    aria-label={t("tools.aspect")}
                    value={f.aspect}
                    onValueChange={(v) => set({ aspect: v })}
                    options={ASPECTS.map((v) => ({ value: v, label: v }))}
                  />
                )}
              </Field>
              <Field label={t("tools.mode")}>
                {() => (
                  <Segmented
                    aria-label={t("tools.mode")}
                    value={f.mode}
                    onValueChange={(v) => set({ mode: v as MediaForm["mode"] })}
                    options={(["crop", "pad"] as const).map((v) => ({
                      value: v,
                      label: t(`tools.modes.${v}`),
                    }))}
                  />
                )}
              </Field>
            </>
          )}
          {id === "trim" && <TrimScrubber video={video} f={f} set={set} />}
          {id === "overlay" && (
            <div className="tool-row">
              {(["x", "y", "width"] as const).map((k) => (
                <Field key={k} label={t(`tools.overlay.${k}`)}>
                  {(fid) => (
                    <Input
                      id={fid}
                      type="number"
                      mono
                      min={0}
                      trailing={t("units.px")}
                      value={f[k]}
                      onChange={(e) => set({ [k]: Number(e.target.value) })}
                    />
                  )}
                </Field>
              ))}
            </div>
          )}
          <div className="tool-actions">
            <Button
              variant="primary"
              icon={<Play />}
              loading={busy}
              disabled={disabled || busy || !("params" in built)}
              onClick={() => void run()}
            >
              {t("tools.run")}
            </Button>
            <span className="t-meta fg-3">{t("tools.free")}</span>
          </div>
        </div>
        <Result asset={result} />
      </ScrollArea>
    </div>
  );
}

function TrimScrubber({
  video,
  f,
  set,
}: {
  video: Asset | undefined;
  f: MediaForm;
  set: (p: Partial<MediaForm>) => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLVideoElement>(null);
  const hidden = useBlurred(video?.id ?? "");
  const duration = video?.duration ?? 0;
  const end = f.end || duration;
  const seek = (s: number) => {
    if (ref.current) ref.current.currentTime = s;
  };
  if (!video) return <p className="t-meta fg-3">{t("tools.trimPick")}</p>;
  return (
    <div className={cx("trim", hidden && "is-blurred")}>
      <Reveal id={video.id} />
      <video
        ref={ref}
        src={mediaOf(video).video}
        poster={mediaOf(video).thumb || undefined}
        muted
      />
      <Field label={t("tools.start")} aux={t("tools.secondsValue", { n: f.start.toFixed(2) })}>
        {(fid) => (
          <Slider
            id={fid}
            min={0}
            max={duration}
            step={0.05}
            value={f.start}
            onValueChange={(v) => {
              set({ start: Math.min(v, end - 0.1) });
              seek(v);
            }}
          />
        )}
      </Field>
      <Field label={t("tools.end")} aux={t("tools.secondsValue", { n: end.toFixed(2) })}>
        {(fid) => (
          <Slider
            id={fid}
            min={0}
            max={duration}
            step={0.05}
            value={end}
            onValueChange={(v) => {
              set({ end: Math.max(v, f.start + 0.1) });
              seek(v);
            }}
          />
        )}
      </Field>
    </div>
  );
}

function ProviderTool({
  task,
  models,
  prefill,
}: {
  task: Task;
  models: CatalogModel[];
  prefill: { ids: string[] } | null;
}) {
  const { t } = useTranslation();
  const scenario = useStudio((s) => s.scenario);
  const project = useStudio((s) => s.project);
  const assets = useStudio((s) => s.assets);
  // Image and video models of one tool (upscalers) never share a list; the given file picks the side.
  const kinds = inputKinds(models);
  const [kind, setKind] = useState(() => {
    const given = assets.find((a) => a.id === prefill?.ids[0])?.kind;
    return kinds.find((k) => k === given) ?? kinds[0] ?? "image";
  });
  const shown = models.filter((x) => inputKind(x) === kind);
  const [offer, setOffer] = useState(shown[0] ? offerKey(shown[0]) : "");
  const m = shown.find((x) => offerKey(x) === offer) ?? shown[0];
  const slots = m ? toolSlots(m) : [];
  const [picks, setPicks] = useState<(string | null)[]>(() => {
    const ids = prefill?.ids ?? [];
    return slots.map((s, i) =>
      i === 0
        ? (ids.find(
            (x) => assets.find((a) => a.id === x)?.kind === (s.kind === "audio" ? "video" : s.kind),
          ) ?? null)
        : null,
    );
  });
  const [values, setValues] = useState<Values>({});
  const [prompt, setPrompt] = useState("");
  const [quoted, setQuoted] = useState<{ key: string; usd: number | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Asset | null>(null);
  const input = m ? toolInput(m, picks, values, prompt) : {};
  const estimate = m ? (estimateCost(m, input, 1)?.totalUsd ?? null) : null;
  const inputKey = `${offer}|${JSON.stringify(input)}`;
  const quote = quoted?.key === inputKey ? quoted.usd : null;

  useEffect(() => {
    if (!m || scenario !== "live") return;
    let stale = false;
    const timer = setTimeout(() => {
      void live.quote(m, input).then((usd) => !stale && setQuoted({ key: inputKey, usd }));
    }, 400);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputKey, scenario]);

  if (!m) {
    return (
      <div className="page-body">
        <EmptyState
          icon={<Wrench />}
          title={t("tools.noModels")}
          body={t("tools.noProviderTools")}
          actions={
            <>
              <Button variant="primary" onClick={() => openOnboarding("providers")}>
                {t("onboarding.setUpProvider")}
              </Button>
              <Button variant="ghost" onClick={() => navigate("settings")}>
                {t("onboarding.openSettings")}
              </Button>
            </>
          }
        />
      </div>
    );
  }
  const price = quote ?? estimate;
  const missing = missingSlot(m, picks);
  const needsPrompt =
    m.promptField !== null &&
    m.promptField !== undefined &&
    m.required?.includes(m.promptField) &&
    !prompt.trim();

  const run = async () => {
    if (scenario !== "live") {
      toast({ tone: "info", title: t("tools.run"), description: t("prototype.notWired") });
      return;
    }
    const threads = toolSlots(m).flatMap((s, i) => {
      const id = picks[i];
      return id ? [{ sourceAssetId: id, role: "reference", slotField: s.field }] : [];
    });
    const req: JobRequest = {
      provider: m.provider,
      model: m.model,
      input,
      estimatedCostUsd: price,
      project,
      threads,
    };
    setBusy(true);
    setResult(null);
    try {
      const [id] = await live.run(req, 1, undefined, undefined, "tools");
      if (id) {
        const made = await awaitJob(id);
        setResult(made[0] ?? null);
      }
    } catch (e) {
      toast({
        tone: "err",
        title: t(e instanceof PreflightError ? "composer.preflightFailed" : "tools.failed"),
        description: toolError(e),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tool-page">
      <ToolHead title={t(`tasks.${task}`)} body={t("tools.providerBody")} />
      <ScrollArea className="tool-body">
        <div className="tool-form">
          {kinds.length > 1 && (
            <Segmented
              aria-label={t("tools.inputKind")}
              value={kind}
              onValueChange={(v) => {
                const next = models.find((x) => inputKind(x) === v);
                setKind(v as typeof kind);
                setOffer(next ? offerKey(next) : "");
                setValues({});
                setPicks([]);
              }}
              options={kinds.map((k) => ({ value: k, label: t(`tools.kind.${k}`) }))}
            />
          )}
          <Field label={t("tools.model")}>
            {(fid) => (
              <ModelSelect
                id={fid}
                aria-label={t("tools.model")}
                models={modelChoices(shown, t, task)}
                value={offerKey(m)}
                onValueChange={(v) => {
                  setOffer(v);
                  setValues({});
                }}
                onEloSource={() => void intelSourceOpen().catch(() => undefined)}
              />
            )}
          </Field>
          {slots.map((s, i) => (
            <Field key={`${s.field}-${s.index}`} label={t("tools.inputField", { field: s.field })}>
              {() => (
                <AssetPick
                  kind={s.kind === "audio" ? "sound" : s.kind}
                  id={picks[i] ?? null}
                  onChange={(x) =>
                    setPicks(slots.map((_, k) => (k === i ? x : (picks[k] ?? null))))
                  }
                />
              )}
            </Field>
          ))}
          {m.promptField !== null && (
            <Field label={t("composer.prompt")}>
              {(fid) => (
                <Textarea id={fid} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
              )}
            </Field>
          )}
          <Controls
            model={m}
            values={values}
            onChange={(k, v) => setValues({ ...values, [k]: v })}
          />
          <Advanced
            model={m}
            values={values}
            onChange={(k, v) => setValues({ ...values, [k]: v })}
          />
          <div className="tool-actions">
            <Button
              variant="primary"
              icon={<Play />}
              loading={busy}
              disabled={busy || !!missing || needsPrompt}
              onClick={() => void run()}
            >
              {t("tools.run")}
            </Button>
            <span className="t-mono fg-2">
              {price === null
                ? t("tools.priceUnknown")
                : t(quote !== null ? "tools.priceQuote" : "tools.priceEstimate", {
                    price: formatUsd(price),
                  })}
            </span>
          </div>
        </div>
        <Result asset={result} running={busy} />
      </ScrollArea>
    </div>
  );
}

function Result({ asset, running }: { asset: Asset | null; running?: boolean }) {
  const { t } = useTranslation();
  if (!asset && !running) return null;
  return (
    <div className="tool-result">
      <span className="t-label">{t("tools.result")}</span>
      {asset ? (
        <>
          <Thumb a={asset} large />
          <div className="tool-row">
            <Button size="sm" variant="ghost" icon={<Search />} onClick={() => inspect(asset.id)}>
              {t("tools.inspect")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={<ImagePlus />}
              onClick={() => actions.useAsReference(asset.id)}
            >
              {t("actions.useAsRef")}
            </Button>
            {asset.kind === "image" && (
              <Button
                size="sm"
                variant="ghost"
                icon={<Clapperboard />}
                onClick={() => actions.useAsStartFrame(asset.id)}
              >
                {t("timeline.useAsStart")}
              </Button>
            )}
          </div>
        </>
      ) : (
        <div className="tool-thumb is-running t-label">{t("timeline.running")}</div>
      )}
    </div>
  );
}

/** `inButton`: inside a picker cell, which is a button itself; blurred without an eye button. */
function Thumb({ a, large, inButton }: { a: Asset; large?: boolean; inButton?: boolean }) {
  const m = mediaOf(a);
  const hidden = useBlurred(a.id);
  return (
    <div className={cx("tool-thumb", large && "is-large", hidden && "is-blurred")}>
      {!inButton && <Reveal id={a.id} />}
      {large && a.kind === "video" && m.video ? (
        <video src={m.video} poster={m.thumb || undefined} controls loop muted />
      ) : m.thumb ? (
        <img src={large ? m.full : m.thumb} alt="" draggable={false} />
      ) : (
        <Film aria-hidden />
      )}
    </div>
  );
}

const fits = (kind: InputKind) => (a: Asset) => a.status === "done" && accepts(kind, a);

function AssetPick({
  kind,
  id,
  onChange,
}: {
  kind: InputKind;
  id: string | null;
  onChange: (id: string | null) => void;
}) {
  const { t } = useTranslation();
  const assets = useStudio((s) => s.assets);
  const [open, setOpen] = useState(false);
  const a = assets.find((x) => x.id === id);
  const drop = (e: DragEvent) => {
    const dropped = e.dataTransfer.getData(ASSET_MIME);
    const d = assets.find((x) => x.id === dropped);
    if (d && fits(kind)(d)) onChange(d.id);
  };
  return (
    <div
      className="asset-pick"
      onDragOver={(e) => e.dataTransfer.types.includes(ASSET_MIME) && e.preventDefault()}
      onDrop={drop}
    >
      {a ? (
        <>
          <Thumb a={a} />
          <span className="asset-pick-name">
            <span>{a.modelName}</span>
            <span className="t-mono fg-3">{a.id}</span>
          </span>
          <IconButton
            size="sm"
            label={t("tools.clear")}
            icon={<X />}
            onClick={() => onChange(null)}
          />
        </>
      ) : (
        <span className="t-meta fg-3">{t(`tools.pick.${kind}`)}</span>
      )}
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        {t("tools.choose")}
      </Button>
      <AssetPicker
        open={open}
        onOpenChange={setOpen}
        kind={kind}
        onPick={(x) => {
          onChange(x);
          setOpen(false);
        }}
      />
    </div>
  );
}

function AssetList({
  kind,
  ids,
  onChange,
}: {
  kind: InputKind;
  ids: string[];
  onChange: (ids: string[]) => void;
}) {
  const { t } = useTranslation();
  const assets = useStudio((s) => s.assets);
  const [open, setOpen] = useState(false);
  const move = (i: number, d: -1 | 1) => {
    const next = [...ids];
    const j = i + d;
    if (j < 0 || j >= next.length) return;
    const [x, y] = [next[i], next[j]];
    if (x === undefined || y === undefined) return;
    next[i] = y;
    next[j] = x;
    onChange(next);
  };
  return (
    <div className="asset-list">
      {ids.map((id, i) => {
        const a = assets.find((x) => x.id === id);
        return (
          <div key={`${id}-${i}`} className="asset-pick">
            <span className="t-mono fg-3">{i + 1}</span>
            {a && <Thumb a={a} />}
            <span className="asset-pick-name">
              <span>{a?.modelName ?? id}</span>
              <span className="t-mono fg-3">
                {a?.duration ? t("timeline.seconds", { n: a.duration.toFixed(1) }) : id}
              </span>
            </span>
            <Button size="sm" variant="ghost" disabled={i === 0} onClick={() => move(i, -1)}>
              {t("tools.up")}
            </Button>
            <IconButton
              size="sm"
              label={t("tools.clear")}
              icon={<X />}
              onClick={() => onChange(ids.filter((_, k) => k !== i))}
            />
          </div>
        );
      })}
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        {t("tools.addClip")}
      </Button>
      <AssetPicker
        open={open}
        onOpenChange={setOpen}
        kind={kind}
        onPick={(x) => {
          onChange([...ids, x]);
          setOpen(false);
        }}
      />
    </div>
  );
}

const PICKER_MAX = 120;

function AssetPicker({
  open,
  onOpenChange,
  kind,
  onPick,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  kind: InputKind;
  onPick: (id: string) => void;
}) {
  const { t } = useTranslation();
  const assets = useStudio((s) => s.assets);
  const [q, setQ] = useState("");
  const list = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return assets
      .filter(fits(kind))
      .filter((a) => {
        const hay = `${a.prompt} ${a.modelName} ${a.tags.join(" ")} ${a.id}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, PICKER_MAX);
  }, [assets, kind, q]);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("tools.choose")}
      description={t(`tools.pick.${kind}`)}
      wide
    >
      {open && (
        <>
          <Input
            autoFocus
            icon={<Search aria-hidden />}
            aria-label={t("library.search")}
            placeholder={t("library.search")}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <div className="picker-grid">
            {list.map((a) => (
              <button key={a.id} type="button" className="picker-cell" onClick={() => onPick(a.id)}>
                <Thumb a={a} inButton />
                <span className="t-mono fg-3">{a.modelName}</span>
              </button>
            ))}
          </div>
          {!list.length && <p className="t-meta fg-3">{t("tools.nothingFits")}</p>}
        </>
      )}
    </Dialog>
  );
}
