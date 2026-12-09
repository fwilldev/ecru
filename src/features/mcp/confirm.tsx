/** "Ask in Ecru before each paid generation": the dialog an MCP `generate` waits for. */
import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Button, Dialog } from "../../components";
import { formatUsd } from "../../catalog/price";

interface Ask {
  client: string;
  model: string;
  prompt: string;
  count: number;
  usd: number | null;
  answer: (ok: boolean) => void;
}

/** The core stops waiting after two minutes; the dialog closes a little earlier. */
const OPEN_MS = 115_000;

let current: Ask | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function askConfirm(args: Record<string, unknown>): Promise<boolean> {
  current?.answer(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => ask.answer(false), OPEN_MS);
    const ask: Ask = {
      client: String(args.client ?? ""),
      model: String(args.model ?? ""),
      prompt: typeof args.prompt === "string" ? args.prompt : "",
      count: Number(args.count ?? 1),
      usd: typeof args.usd === "number" ? args.usd : null,
      answer: (ok) => {
        clearTimeout(timer);
        if (current === ask) {
          current = null;
          emit();
        }
        resolve(ok);
      },
    };
    current = ask;
    emit();
  });
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export function McpConfirmHost() {
  const { t } = useTranslation();
  const ask = useSyncExternalStore(subscribe, () => current);
  if (!ask) return null;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && ask.answer(false)}
      title={t("mcp.confirmTitle", { client: ask.client })}
      description={
        ask.usd === null
          ? t("mcp.confirmBodyUnknown", { count: ask.count, model: ask.model })
          : t("mcp.confirmBody", { count: ask.count, model: ask.model, cost: formatUsd(ask.usd) })
      }
      footer={
        <>
          <Button variant="ghost" data-autofocus onClick={() => ask.answer(false)}>
            {t("mcp.decline")}
          </Button>
          <Button variant="primary" onClick={() => ask.answer(true)}>
            {t("mcp.allow")}
          </Button>
        </>
      }
    >
      {ask.prompt && <p className="fg-2 mcp-confirm-prompt">{ask.prompt}</p>}
    </Dialog>
  );
}
