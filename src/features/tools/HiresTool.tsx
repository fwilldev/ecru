import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStudio } from "../../data/store";
import { HiresPanel } from "../hires/HiresPanel";
import { loadHires } from "../hires/state";
import { AssetPick, DropStage } from "./pick";
import { FitBox, Media, Stage, ToolShell, ratioOfAsset } from "./stage";

/** Hires on any image. The run is a chain of its own; its newest image shows up on the stage. */
export function HiresTool({ initial }: { initial: string | null }) {
  const { t } = useTranslation();
  const assets = useStudio((s) => s.assets);
  const [id, setId] = useState<string | null>(initial);
  const [since, setSince] = useState<number | null>(null);
  const [view, setView] = useState<"input" | "result">("result");
  useEffect(() => void loadHires(), []);
  const source = assets.find((a) => a.id === id && a.kind === "image") ?? null;
  const result = useMemo(() => {
    if (!id || since === null) return null;
    // Two steps at most: upscale of the source, then the refine pass of that.
    const family = new Set([id]);
    const made = assets
      .filter((a) => a.createdAt >= since && a.kind === "image")
      .sort((a, b) => a.createdAt - b.createdAt)
      .filter((a) => a.refs.some((r) => family.has(r.assetId)) && family.add(a.id));
    return made.filter((a) => a.status === "done").at(-1) ?? null;
  }, [assets, id, since]);
  const pick = (next: string | null) => {
    setId(next);
    setSince(null);
  };
  return (
    <ToolShell
      title={t("hires.title")}
      body={t("hires.body")}
      stage={
        <Stage
          input={
            source ? (
              <FitBox ratio={ratioOfAsset(source)}>
                <Media a={source} />
              </FitBox>
            ) : (
              <DropStage kind="image" onPick={(ids) => pick(ids[0] ?? null)} />
            )
          }
          source={source ?? undefined}
          result={result}
          view={view}
          onView={setView}
        />
      }
    >
      <HiresPanel
        source={source}
        picker={<AssetPick kind="image" id={source?.id ?? null} onChange={pick} />}
        onStarted={() => {
          // Router timestamps are whole seconds.
          setSince(Date.now() - 2000);
          setView("result");
        }}
      />
    </ToolShell>
  );
}
