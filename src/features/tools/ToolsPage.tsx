import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  AudioLines,
  Crop,
  Eraser,
  Film,
  Layers,
  Layers2,
  Link2,
  Maximize2,
  Music,
  PenTool,
  Scissors,
  Speech,
  Workflow,
  Wrench,
  ZoomIn,
} from "lucide-react";
import type { Task } from "../../catalog/types";
import { ScrollArea, Section, Tag, toast } from "../../components";
import { ffmpegStatus, type FfmpegStatus, type MediaOp } from "../../core";
import { catalogOf, useStudio } from "../../data/store";
import { inTauri } from "../../shell/window-controls";
import { SvgStudio } from "../svg/SvgStudio";
import { vectorModels } from "../svg/svg";
import { Chains } from "./Chains";
import { HiresTool } from "./HiresTool";
import { MediaTool } from "./MediaTool";
import { ProviderTool } from "./ProviderTool";
import { AssetPick } from "./pick";
import { MEDIA_TOOLS, providerTools } from "./tools";
import "./tools.css";

const ICONS: Record<MediaOp, ReactNode> = {
  extract_frame: <Film />,
  reframe: <Crop />,
  trim: <Scissors />,
  concat: <Link2 />,
  overlay: <Layers />,
  mux_audio: <Music />,
};
/** Tool tasks with an icon of their own; new ones from a provider package get the wrench. */
const TASK_ICONS: Partial<Record<string, ReactNode>> = {
  upscale: <Maximize2 />,
  bg_remove: <Eraser />,
  lipsync: <Speech />,
  interpolate: <AudioLines />,
  layers: <Layers2 />,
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

  const studios = [
    { kind: "hires", icon: <ZoomIn />, label: t("hires.nav") },
    { kind: "svg", icon: <PenTool />, label: t("tools.vectorNav") },
    { kind: "chains", icon: <Workflow />, label: t("chains.nav") },
  ] as const;

  return (
    <div className="library tools">
      <ScrollArea className="lib-side">
        <Section label={t("tools.local")} aux={<Tag>{t("tools.freeTag")}</Tag>}>
          <div className="facets">
            {MEDIA_TOOLS.map((m) => (
              <NavItem
                key={m.id}
                icon={ICONS[m.id]}
                label={t(`tools.op.${m.id}.title`)}
                on={pick.kind === "media" && pick.id === m.id}
                onClick={() => setPick({ kind: "media", id: m.id })}
              />
            ))}
          </div>
          {!local && <p className="t-meta fg-3 tool-hint">{t(`ffmpeg.hint.${os}`)}</p>}
        </Section>
        <Section label={t("tools.provider")}>
          <div className="facets">
            {tools.map((x) => (
              <NavItem
                key={x.task}
                icon={TASK_ICONS[x.task] ?? <Wrench />}
                label={t(`tasks.${x.task}`)}
                aux={t("composer.modelCount", { count: x.models.length })}
                on={pick.kind === "provider" && pick.task === x.task}
                onClick={() => setPick({ kind: "provider", task: x.task })}
              />
            ))}
          </div>
          {!tools.length && <p className="t-meta fg-3 tool-hint">{t("tools.noProviderTools")}</p>}
        </Section>
        <Section label={t("tools.studios")}>
          <div className="facets">
            {studios.map((x) => (
              <NavItem
                key={x.kind}
                icon={x.icon}
                label={x.label}
                on={pick.kind === x.kind}
                onClick={() => setPick({ kind: x.kind })}
              />
            ))}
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
            modelTool={(onResult) => (
              <ProviderTool
                embedded
                task="t2i"
                models={vectorModels(catalog)}
                prefill={null}
                onResult={onResult}
              />
            )}
          />
        )}
      </div>
    </div>
  );
}

function NavItem({
  icon,
  label,
  aux,
  on,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  aux?: string;
  on: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="facet tool-nav"
      aria-pressed={on}
      title={aux}
      onClick={onClick}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}
