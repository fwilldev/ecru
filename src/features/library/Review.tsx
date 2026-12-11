import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronLeft, ChevronRight, Columns2, Star, X } from "lucide-react";
import { Button, IconButton, Kbd, cx } from "../../components";
import { RecreateActions } from "../prompt-ai/EditPrompt";
import { mediaOf, type Asset } from "../../data/assets";
import { actions, useBlurred, useStudio } from "../../data/store";
import { Reveal } from "./Reveal";

/**
 * Review mode: a fast keyboard pass over a selection or collection. 1–5 rate, K keeps (approved), X
 * rejects (both move on), ←/→ step, C compares with the next asset side by side, Esc leaves. Rating and
 * status go to the router's `POST /v1/review` (status gates `{{ref:…}}` expansion and the export's
 * "approved only"); rating 0 is not a router value, so a rating can be changed but not cleared here.
 */
export function Review({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const { t } = useTranslation();
  const assets = useStudio((s) => s.assets);
  const [i, setI] = useState(0);
  const [compare, setCompare] = useState(false);
  const list = ids.flatMap((id) => assets.find((a) => a.id === id) ?? []);
  const a = list[Math.min(i, list.length - 1)];
  const b = compare ? list[Math.min(i + 1, list.length - 1)] : undefined;
  const reviewed = list.filter((x) => x.reviewStatus !== "draft").length;

  useEffect(() => {
    const go = (d: number) => setI((x) => Math.max(0, Math.min(list.length - 1, x + d)));
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || !a) return;
      const k = e.key.toLowerCase();
      let handled = true;
      if (/^[1-5]$/.test(k)) {
        void actions.review([a.id], { rating: Number(k) });
      } else if (k === "k") {
        void actions.review([a.id], { status: "approved" });
        go(1);
      } else if (k === "x") {
        void actions.review([a.id], { status: "rejected" });
        go(1);
      } else if (k === "u") {
        void actions.review([a.id], { status: "draft" });
      } else if (k === "arrowright" || k === "n" || k === " ") go(1);
      else if (k === "arrowleft" || k === "p") go(-1);
      else if (k === "c") setCompare((c) => !c);
      else if (k === "escape") onClose();
      else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [a, list.length, onClose]);

  if (!a) return null;
  return (
    <div className="review" role="dialog" aria-modal="true" aria-label={t("review.title")}>
      <div className="review-head">
        <span className="t-label">{t("review.title")}</span>
        <span className="t-mono fg-3">
          {t("review.progress", { n: i + 1, total: list.length, done: reviewed })}
        </span>
        <span className="spacer" />
        <Button
          size="sm"
          variant={compare ? "secondary" : "ghost"}
          icon={<Columns2 />}
          onClick={() => setCompare(!compare)}
        >
          {t("review.compare")}
          <Kbd keys="c" />
        </Button>
        <IconButton label={t("common.close")} icon={<X />} onClick={onClose} />
      </div>
      <div className={cx("review-stage", b && b.id !== a.id && "is-compare")}>
        <ReviewMedia a={a} />
        {b && b.id !== a.id && <ReviewMedia a={b} />}
      </div>
      <div className="review-foot">
        <IconButton
          label={t("review.prev")}
          icon={<ChevronLeft />}
          disabled={i === 0}
          onClick={() => setI(i - 1)}
        />
        <span className="stars" role="radiogroup" aria-label={t("inspector.rating")}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={a.rating === n}
              aria-label={t("inspector.stars", { count: n })}
              className={cx(n <= a.rating && "is-on")}
              onClick={() => void actions.review([a.id], { rating: n })}
            >
              <Star aria-hidden />
            </button>
          ))}
        </span>
        <Button
          size="sm"
          variant={a.reviewStatus === "approved" ? "secondary" : "ghost"}
          icon={<Check />}
          onClick={() => {
            void actions.review([a.id], { status: "approved" });
            setI(Math.min(list.length - 1, i + 1));
          }}
        >
          {t("review.keep")}
          <Kbd keys="k" />
        </Button>
        <Button
          size="sm"
          variant={a.reviewStatus === "rejected" ? "secondary" : "ghost"}
          className="is-danger"
          icon={<X />}
          onClick={() => {
            void actions.review([a.id], { status: "rejected" });
            setI(Math.min(list.length - 1, i + 1));
          }}
        >
          {t("review.reject")}
          <Kbd keys="x" />
        </Button>
        <RecreateActions id={a.id} size="sm" onDone={onClose} />
        <span className="t-meta fg-3">{t("review.keys")}</span>
        <IconButton
          label={t("review.next")}
          icon={<ChevronRight />}
          disabled={i >= list.length - 1}
          onClick={() => setI(i + 1)}
        />
      </div>
    </div>
  );
}

function ReviewMedia({ a }: { a: Asset }) {
  const { t } = useTranslation();
  const m = mediaOf(a);
  const hidden = useBlurred(a.id);
  return (
    <figure className={cx("review-media", hidden && "is-blurred")}>
      <Reveal id={a.id} />
      {a.kind === "video" && m.video ? (
        <video src={m.video} poster={m.thumb || undefined} controls loop autoPlay muted />
      ) : (
        <img src={m.full} alt="" />
      )}
      <figcaption className="t-mono fg-3">
        {a.modelName}
        {a.reviewStatus !== "draft" && ` · ${t(`review.status.${a.reviewStatus ?? "draft"}`)}`}
        {a.rating > 0 && ` · ${t("library.ratingShort", { n: a.rating })}`}
      </figcaption>
    </figure>
  );
}
