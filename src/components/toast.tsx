import { useSyncExternalStore, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { Toast as R } from "radix-ui";
import { Button, IconButton } from "./button";

export type Tone = "ok" | "warn" | "err" | "info";

interface ToastItem {
  id: number;
  title: ReactNode;
  description?: ReactNode;
  tone: Tone;
  open: boolean;
  /** One button, e.g. Undo; clicking it also closes the toast. */
  action?: { label: string; run: () => void };
  /** Milliseconds; the Toaster's 5 s otherwise. */
  duration?: number;
}

let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function toast(t: Omit<ToastItem, "id" | "open" | "tone"> & { tone?: Tone }) {
  items = [...items, { id: nextId++, tone: "info", ...t, open: true }];
  emit();
}

function close(id: number) {
  items = items.map((i) => (i.id === id ? { ...i, open: false } : i));
  emit();
  // Keep the closed item mounted for its exit animation, then drop it.
  setTimeout(() => {
    items = items.filter((i) => i.id !== id);
    emit();
  }, 300);
}

export const TONE_ICON = {
  ok: CircleCheck,
  warn: TriangleAlert,
  err: CircleAlert,
  info: Info,
} as const;

export function ToastCard({
  item,
  onClose,
}: {
  item: Omit<ToastItem, "open">;
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  const Icon = TONE_ICON[item.tone];
  return (
    <>
      <Icon aria-hidden />
      <R.Title className="toast-title">{item.title}</R.Title>
      {item.description && <R.Description className="toast-desc">{item.description}</R.Description>}
      {item.action && (
        <R.Action asChild altText={item.action.label}>
          <Button size="sm" className="toast-action" onClick={item.action.run}>
            {item.action.label}
          </Button>
        </R.Action>
      )}
      <R.Close asChild onClick={onClose}>
        <IconButton className="toast-close" label={t("common.dismiss")} icon={<X />} size="sm" />
      </R.Close>
    </>
  );
}

/** Static, always-open toasts rendered in place (component overview). */
export function ToastPreview({ list }: { list: Omit<ToastItem, "open" | "id">[] }) {
  return (
    <R.Provider duration={Infinity}>
      {list.map((item, i) => (
        <R.Root key={i} open className={`toast tone-${item.tone}`} onOpenChange={() => undefined}>
          <ToastCard item={{ ...item, id: i }} />
        </R.Root>
      ))}
      <R.Viewport className="toast-viewport toast-viewport-inline" />
    </R.Provider>
  );
}

export function Toaster({ children }: { children: ReactNode }) {
  const list = useSyncExternalStore(subscribe, () => items);
  return (
    <R.Provider duration={5000} swipeDirection="right">
      {children}
      {list.map((item) => (
        <R.Root
          key={item.id}
          open={item.open}
          onOpenChange={(o) => !o && close(item.id)}
          className={`toast tone-${item.tone}`}
          type={item.tone === "err" || item.action ? "foreground" : "background"}
          duration={item.duration}
        >
          <ToastCard item={item} />
        </R.Root>
      ))}
      <R.Viewport className="toast-viewport" />
    </R.Provider>
  );
}
