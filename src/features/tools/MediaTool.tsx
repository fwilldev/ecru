/** The router's ffmpeg operations, each with a live preview of what it will do. */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Play } from "lucide-react";
import { Button, Field, Input, Segmented, toast } from "../../components";
import type { MediaOp } from "../../core";
import type { Asset } from "../../data/assets";
import { actions, toolError, useStudio } from "../../data/store";
import { anchored, overlayWidth } from "./geometry";
import { AssetList, AssetPick, DropStage } from "./pick";
import {
  ConcatPreview,
  FramePreview,
  MuxPreview,
  OverlayPreview,
  ReframePreview,
  TrimPreview,
} from "./previews";
import { Stage, ToolShell, useAsset } from "./stage";
import { ASPECTS, DEFAULT_FORM, accepts, mediaParams, mediaTool, type MediaForm } from "./tools";

const ANCHORS = [0, 0.5, 1] as const;
/** A new overlay (a logo, mostly) starts at a quarter of the base width, bottom right. */
const OVERLAY_SHARE = 0.25;

export function MediaTool({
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
  const first = def.inputs[0] ?? { param: "asset_id" as const, kind: "visual" as const };
  const second = def.inputs[1];
  const [f, setF] = useState<MediaForm>(() => {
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
  const [view, setView] = useState<"input" | "result">("input");
  const built = mediaParams(def, f);
  const set = (p: Partial<MediaForm>) => {
    setF((x) => ({ ...x, ...p }));
    setView("input");
  };
  const main = useAsset(f.assets[first.param]?.[0]);
  const other = useAsset(second && f.assets[second.param]?.[0]);

  const setAssets = (param: string, ids: string[]) => {
    const next = { ...f, assets: { ...f.assets, [param]: ids } };
    const find = (x?: string) => assets.find((a) => a.id === x);
    // Another clip: the old selection does not apply.
    if (id === "trim") Object.assign(next, { start: 0, end: 0 });
    if (id === "overlay") {
      const base = find(next.assets.base_asset_id?.[0]);
      const over = find(next.assets.overlay_asset_id?.[0]);
      if (base?.width && over?.width) {
        next.width = Math.round(base.width * OVERLAY_SHARE);
        Object.assign(next, anchored(base, over, next.width, 1, 1));
      }
    }
    set(next);
  };

  const run = async () => {
    if (!("params" in built)) return;
    setBusy(true);
    try {
      setResult(await actions.runMediaTool(id, built.params));
      setView("result");
      toast({ tone: "ok", title: t("tools.done", { tool: t(`tools.op.${id}.title`) }) });
    } catch (e) {
      toast({ tone: "err", title: t("tools.failed"), description: toolError(e) });
    } finally {
      setBusy(false);
    }
  };

  const list = first.param === "asset_ids";
  const preview = !main ? (
    <DropStage
      kind={first.kind}
      multiple={list}
      onPick={(ids) => setAssets(first.param, list ? ids : ids.slice(0, 1))}
    />
  ) : id === "extract_frame" ? (
    <FramePreview key={main.id} a={main} f={f} set={set} />
  ) : id === "reframe" ? (
    <ReframePreview a={main} f={f} />
  ) : id === "trim" ? (
    <TrimPreview key={main.id} a={main} f={f} set={set} />
  ) : id === "concat" ? (
    <ConcatPreview ids={f.assets.asset_ids ?? []} />
  ) : id === "overlay" ? (
    <OverlayPreview base={main} overlay={other} f={f} set={set} />
  ) : (
    <MuxPreview key={main.id} video={main} sound={other} />
  );

  return (
    <ToolShell
      title={t(`tools.op.${id}.title`)}
      body={t(`tools.op.${id}.body`)}
      stage={
        <Stage
          input={preview}
          result={result}
          running={busy}
          view={view}
          onView={setView}
          onReuse={
            result && accepts(first.kind, result)
              ? (x) => {
                  setAssets(first.param, list ? [...(f.assets.asset_ids ?? []), x] : [x]);
                  setResult(null);
                }
              : undefined
          }
        />
      }
    >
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
        <>
          <Field label={t("tools.frameAt")} hint={t("tools.frameHint")}>
            {() => (
              <Segmented
                aria-label={t("tools.frameAt")}
                value={f.at}
                onValueChange={(v) => set({ at: v as MediaForm["at"] })}
                options={(["first", "last", "time"] as const).map((v) => ({
                  value: v,
                  label: t(`tools.at.${v}`),
                }))}
              />
            )}
          </Field>
          {f.at === "time" && (
            <Field label={t("tools.seconds")}>
              {(fid) => (
                <Input
                  id={fid}
                  type="number"
                  mono
                  min={0}
                  max={main?.duration}
                  step={0.1}
                  trailing={t("units.s")}
                  value={Number(f.seconds.toFixed(2))}
                  onChange={(e) => set({ seconds: Number(e.target.value) })}
                />
              )}
            </Field>
          )}
        </>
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
          <Field label={t("tools.mode")} hint={t(`tools.modeHint.${f.mode}`)}>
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
      {id === "trim" && main && (
        <div className="tool-row">
          {(["start", "end"] as const).map((k) => (
            <Field key={k} label={t(`tools.${k}`)}>
              {(fid) => (
                <Input
                  id={fid}
                  type="number"
                  mono
                  min={0}
                  max={main.duration}
                  step={0.1}
                  trailing={t("units.s")}
                  value={Number((k === "end" ? f.end || (main.duration ?? 0) : f.start).toFixed(2))}
                  onChange={(e) => set({ [k]: Math.max(0, Number(e.target.value)) })}
                />
              )}
            </Field>
          ))}
        </div>
      )}
      {id === "overlay" && (
        <>
          <Field label={t("tools.overlay.position")} hint={t("tools.overlay.hint")}>
            {() => (
              <div className="anchor-grid" role="group" aria-label={t("tools.overlay.position")}>
                {ANCHORS.flatMap((v) =>
                  ANCHORS.map((h) => {
                    const at =
                      main && other
                        ? anchored(main, other, overlayWidth(f.width, other), h, v)
                        : null;
                    return (
                      <button
                        key={`${h}-${v}`}
                        type="button"
                        aria-label={t("tools.overlay.anchor", {
                          h: t(`tools.overlay.h${h * 2}` as "tools.overlay.h0"),
                          v: t(`tools.overlay.v${v * 2}` as "tools.overlay.v0"),
                        })}
                        aria-pressed={!!at && at.x === f.x && at.y === f.y}
                        disabled={!at}
                        onClick={() => at && set(at)}
                      />
                    );
                  }),
                )}
              </div>
            )}
          </Field>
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
        </>
      )}
      <div className="tool-actions">
        <Button
          variant="primary"
          icon={<Play />}
          loading={busy}
          disabled={disabled || busy || !("params" in built)}
          onClick={() => void run()}
        >
          {t(`tools.op.${id}.run`)}
        </Button>
        <span className="t-meta fg-3">{t("tools.free")}</span>
      </div>
    </ToolShell>
  );
}
