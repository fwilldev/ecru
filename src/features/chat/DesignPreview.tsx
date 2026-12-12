import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { cx } from "../../components";
import { previewDesign, type LocalOp } from "../editor/localEdit";
import { useBlurred } from "../../data/store";
import { assetUrl } from "./backend";

/**
 * A live draft of a design (plan card, Edit design): the source with the ops, rendered locally at
 * preview size and again shortly after a field changes. Free; nothing is saved.
 */
export function DesignPreview({
  source,
  ops,
  max = 420,
  className,
}: {
  source: string;
  ops: LocalOp[];
  max?: number;
  className?: string;
}) {
  const { t } = useTranslation();
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const blurred = useBlurred(source);
  const key = JSON.stringify(ops);
  useEffect(() => {
    const src = assetUrl(source);
    if (!src) return;
    let live = true;
    const timer = setTimeout(() => {
      setBusy(true);
      previewDesign(src, ops, assetUrl, max)
        .then(
          (p) => {
            if (!live) return;
            setUrl(p.image);
            setError(null);
          },
          (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
        )
        .finally(() => live && setBusy(false));
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // `key` stands for the ops.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, key, max]);
  return (
    <figure
      className={cx("design-preview", busy && "is-busy", blurred && "is-blurred", className)}
      aria-label={t("chat.design.preview")}
    >
      {url ? (
        <img src={url} alt={t("chat.design.preview")} draggable={false} />
      ) : (
        <span className="design-preview-empty t-meta fg-3">
          {error ?? t("chat.design.rendering")}
        </span>
      )}
    </figure>
  );
}
