import { useState } from "react";
import { useTranslation } from "react-i18next";
import { cx } from "../../components";
import { mediaOf } from "../../data/assets";
import { findAsset, useBlurred, useStudio } from "../../data/store";
import { Reveal } from "../library/Reveal";
import { Lightbox, thumbOf } from "../references/common";

/** One result or attachment: blurred while "Blur all" is on, with the Library's reveal eye. */
export function ChatThumb({
  id,
  onOpen,
  small,
}: {
  id: string;
  onOpen?: () => void;
  small?: boolean;
}) {
  const { t } = useTranslation();
  const a = useStudio((s) => s.assets.find((x) => x.id === id));
  const blurred = useBlurred(id);
  const src = a ? mediaOf(a).thumb : thumbOf(id);
  const video = a?.kind === "video" && a.status === "done" ? mediaOf(a).video : undefined;
  return (
    <div
      className={cx("chat-thumb", small && "is-small", blurred && "is-blurred")}
      style={a?.aspect ? { aspectRatio: String(a.aspect) } : undefined}
    >
      {video && !small ? (
        <video src={video} poster={src} controls preload="none" playsInline />
      ) : src ? (
        <button
          type="button"
          className="chat-thumb-open"
          aria-label={t("chat.openResult")}
          disabled={!onOpen || blurred}
          onClick={onOpen}
        >
          <img src={src} alt="" loading="lazy" draggable={false} />
        </button>
      ) : (
        <span className="chat-thumb-missing t-label">{t("chat.missing")}</span>
      )}
      {src && <Reveal id={id} />}
    </div>
  );
}

/** A message's results: a grid for several images, a player for videos; images open the Lightbox. */
export function Gallery({ ids }: { ids: string[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const blurAll = useStudio((s) => s.blurAll);
  const revealed = useStudio((s) => s.revealed);
  const images = ids.filter((id) => findAsset(id)?.kind !== "video");
  const viewable = images.filter((id) => !blurAll || revealed.has(id));
  return (
    <div className="chat-gallery" data-count={Math.min(ids.length, 4)}>
      {ids.map((id, i) => (
        <div key={id} className="chat-gallery-item" style={{ animationDelay: `${i * 60}ms` }}>
          <ChatThumb id={id} onOpen={() => setOpen(id)} />
        </div>
      ))}
      <Lightbox
        open={!!open}
        list={viewable}
        id={open ?? ""}
        onMove={setOpen}
        onClose={() => setOpen(null)}
      />
    </div>
  );
}
