/** Tool options of Object select: status, point count, clear, and the model download when missing. */
import { useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Button, Checkbox } from "../../../components";
import type { Ctx } from "../actions";
import { useEd } from "../store";
import * as obj from "../tools/objectSelect";
import { DownloadButton } from "./ModelDownload";

export function ObjectOptions({ c }: { c: Ctx }) {
  const { t } = useTranslation();
  const st = useSyncExternalStore(obj.subscribeObj, obj.objState);
  const tool = useEd(c.store, (s) => s.tool);
  const allLayers = useEd(c.store, (s) => s.wand.allLayers);
  const active = useEd(c.store, (s) => s.active);

  // A switch of layer or scope is another picture: analyse it again.
  useEffect(() => {
    if (tool === "object") void obj.ensureEmbedding(c);
  }, [allLayers, active, tool, c]);

  // Analyse the image as soon as the tool is picked, so the first click is quick.
  useEffect(() => {
    if (tool === "object") void obj.ensureEmbedding(c);
    else obj.end();
  }, [tool, c]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!obj.objState().session) return;
      if (e.key === "Escape" || e.key === "Enter") {
        e.stopPropagation();
        obj.end();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      obj.end();
    };
  }, []);

  const layers = (
    <Checkbox
      label={t("editorPro.opt.allLayers")}
      checked={allLayers}
      onCheckedChange={(v) => {
        obj.end();
        c.store.set({ wand: { ...c.store.s.wand, allLayers: v } });
      }}
    />
  );
  const n = st.session ? st.session.points.length + (st.session.box ? 1 : 0) : 0;
  if (st.status === "missing")
    return (
      <>
        <span className="t-meta fg-2">{t("editorLocal.objectNeedsModel")}</span>
        <DownloadButton id={obj.SAM} onDone={() => void obj.ensureEmbedding(c)} />
        {layers}
      </>
    );
  return (
    <>
      <span className="t-meta fg-3" role="status">
        {st.status === "analysing"
          ? t("editorLocal.analysing")
          : st.status === "error"
            ? t("editorLocal.objectFailed", { error: st.error ?? "" })
            : t("editorLocal.objectHint")}
      </span>
      {layers}
      {n > 0 && (
        <>
          <span className="t-mono fg-2">{t("editorLocal.prompts", { count: n })}</span>
          <Button size="sm" variant="ghost" onClick={() => obj.clearPoints(c)}>
            {t("editorLocal.clearPoints")}
          </Button>
          <Button size="sm" variant="ghost" onClick={obj.end}>
            {t("editorLocal.done")}
          </Button>
        </>
      )}
    </>
  );
}
