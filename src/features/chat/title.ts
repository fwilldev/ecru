import { settingsGet } from "../../core";
import { SETTING_CHAT_TITLE_AI, aiState, loadAi, runAi } from "../../prompt-ai/state";
import { inTauri } from "../../shell/window-controls";
import { chat } from "./backend";

/**
 * After the first message: asks the "Chat title" task for a short title and applies it while the
 * word-based title (`expected`) is still in place. Off, no prompt AI or an error: silently null.
 */
export async function aiChatTitle(chatId: string, expected: string, text: string) {
  if (!inTauri || !text.trim()) return null;
  const settings = await settingsGet().catch(() => ({}) as Record<string, string>);
  if (settings[SETTING_CHAT_TITLE_AI] === "false") return null;
  if (!aiState().loaded) await loadAi().catch(() => undefined);
  return new Promise<string | null>((resolve) => {
    runAi(
      "chat-title",
      { prompt: text, modality: "image" },
      {
        onText: () => undefined,
        onDone: (answer) =>
          chat.chatTitleApply(chatId, expected, answer).then(resolve, () => resolve(null)),
        onError: () => resolve(null),
      },
    );
  });
}
