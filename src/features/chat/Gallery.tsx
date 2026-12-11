import { useTranslation } from "react-i18next";
import { cx } from "../../components";
import { mediaOf } from "../../data/assets";
import { useBlurred, useStudio } from "../../data/store";
import { AssetContextMenu } from "../inspector/AssetMenu";
import { Reveal } from "../library/Reveal";
import { thumbOf } from "../references/common";
import { useAssetPanel } from "./AssetPanel";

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
  const panel = useAssetPanel();
  const select = onOpen ?? (panel ? () => panel.show(id) : undefined);
  const selected = useStudio((s) => !!panel && s.selected === id);
  const a = useStudio((s) => s.assets.find((x) => x.id === id));
  const blurred = useBlurred(id);
  const src = a ? mediaOf(a).thumb : thumbOf(id);
  const video = a?.kind === "video" && a.status === "done" ? mediaOf(a).video : undefined;
  return (
    <AssetContextMenu id={id}>
      <div
        className={cx(
          "chat-thumb",
          small && "is-small",
          blurred && "is-blurred",
          selected && "is-selected",
        )}
        style={a?.aspect ? { aspectRatio: String(a.aspect) } : undefined}
        onClick={video && !small && !blurred ? select : undefined}
      >
        {video && !small ? (
          <video src={video} poster={src} controls preload="none" playsInline />
        ) : src ? (
          <button
            type="button"
            className="chat-thumb-open"
            aria-label={t("chat.openResult")}
            disabled={!select || blurred}
            onClick={select}
          >
            <img src={src} alt="" loading="lazy" draggable={false} />
          </button>
        ) : (
          <span className="chat-thumb-missing t-label">{t("chat.missing")}</span>
        )}
        {src && <Reveal id={id} />}
      </div>
    </AssetContextMenu>
  );
}

/** A message's results: a grid for several images, a player for videos; a click selects into the side panel. */
export function Gallery({ ids }: { ids: string[] }) {
  return (
    <div className="chat-gallery" data-count={Math.min(ids.length, 4)}>
      {ids.map((id, i) => (
        <div key={id} className="chat-gallery-item" style={{ animationDelay: `${i * 60}ms` }}>
          <ChatThumb id={id} />
        </div>
      ))}
    </div>
  );
}
