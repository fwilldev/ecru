import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { MessagesSquare } from "lucide-react";
import { chat } from "./backend";
import { openChatAt } from "./ChatPage";

/** Inspector line "From chat: <title>" for results of a chat plan; opens the chat at that message. */
export function FromChat({ assetId }: { assetId: string }) {
  const { t } = useTranslation();
  const [origin, setOrigin] = useState<{
    asset: string;
    chat: string;
    message: string;
    title: string;
  } | null>(null);
  useEffect(() => {
    let on = true;
    chat
      .chatAssetOrigin(assetId)
      .then(async (o) => {
        if (!o || !on) return;
        const title = (await chat.chatsList()).find((c) => c.id === o[0])?.title ?? "";
        if (on) setOrigin({ asset: assetId, chat: o[0], message: o[1], title });
      })
      .catch(() => undefined);
    return () => {
      on = false;
    };
  }, [assetId]);
  if (origin?.asset !== assetId) return null;
  return (
    <button
      type="button"
      className="from-chat t-meta"
      onClick={() => openChatAt(origin.chat, origin.message)}
    >
      <MessagesSquare aria-hidden />
      {t("chat.fromChat", { title: origin.title })}
    </button>
  );
}
