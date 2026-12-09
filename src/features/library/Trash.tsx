import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArchiveRestore, Trash2, TriangleAlert } from "lucide-react";
import { Badge, Button, Checkbox, Dialog, EmptyState, ScrollArea, cx } from "../../components";
import { mediaUrl } from "../../core";
import { mediaOf } from "../../data/assets";
import { actions, findAsset, useStudio } from "../../data/store";
import type { TrashItem } from "../../data/trash";
import { Confirm } from "./Library";

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function thumbOf(id: string, live: boolean): string | undefined {
  const a = findAsset(id);
  if (a) return mediaOf(a).thumb || undefined;
  return live ? mediaUrl("preview", id) : undefined;
}

/** A thumbnail in the current blur state ("Blur all results" unless revealed). */
function Thumb({ id, src }: { id: string; src?: string }) {
  const blurred = useStudio((s) => s.blurAll && !s.revealed.has(id));
  return (
    <span className={cx("trash-thumb", blurred && "is-blurred")}>
      {src && (
        <img
          src={src}
          alt=""
          draggable={false}
          onError={(e) => (e.currentTarget.style.visibility = "hidden")}
        />
      )}
    </span>
  );
}

/**
 * The one confirmation in front of every asset delete (`actions.remove`): Remove from Ecru keeps the
 * file, Delete file takes it too. Both go to the trash first. Cancel has the focus, Esc cancels.
 */
export function DeleteDialog() {
  const { t } = useTranslation();
  const ids = useStudio((s) => s.deleting);
  const live = useStudio((s) => s.scenario) === "live";
  const n = ids?.length ?? 0;
  const first = ids?.[0];
  const path = n === 1 && first ? findAsset(first)?.file.path : undefined;
  return (
    <Dialog
      open={n > 0}
      onOpenChange={(o) => !o && actions.cancelDelete()}
      title={t("trash.deleteTitle", { count: n })}
      footer={
        <>
          <Button variant="ghost" data-autofocus onClick={actions.cancelDelete}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => void actions.confirmDelete("removed")}>
            {t("trash.removeFromEcru")}
          </Button>
          <Button variant="danger" onClick={() => void actions.confirmDelete("file")}>
            {t("trash.deleteFile")}
          </Button>
        </>
      }
    >
      <div className="trash-preview">
        {(ids ?? []).slice(0, 4).map((id) => (
          <Thumb key={id} id={id} src={thumbOf(id, live)} />
        ))}
        {n > 4 && <span className="t-mono fg-3">{t("trash.more", { count: n - 4 })}</span>}
      </div>
      <dl className="trash-ways">
        <dt className="t-strong">{t("trash.removeFromEcru")}</dt>
        <dd className="fg-2">
          {t("trash.removeBody", { count: n })}
          {path && <span className="t-mono trash-path">{path}</span>}
        </dd>
        <dt className="t-strong">{t("trash.deleteFile")}</dt>
        <dd className="fg-2">{t("trash.deleteFileBody", { count: n })}</dd>
      </dl>
    </Dialog>
  );
}

/** Library › Trash: restore or delete for good. */
export function TrashView() {
  const { t } = useTranslation();
  const trash = useStudio((s) => s.trash);
  const live = useStudio((s) => s.scenario) === "live";
  const [picked, setPicked] = useState<string[]>([]);
  const [ask, setAsk] = useState<null | "picked" | "all">(null);
  const chosen = picked.filter((id) => trash.some((x) => x.id === id));
  const toggle = (id: string) =>
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  return (
    <div className="trash">
      <div className="lib-head">
        <h1 className="t-page">{t("trash.title")}</h1>
        <span className="t-mono fg-3">{t("trash.count", { count: trash.length })}</span>
        <span className="spacer" />
        <Button
          size="sm"
          icon={<ArchiveRestore />}
          disabled={!chosen.length}
          onClick={() => {
            void actions.restore(chosen);
            setPicked([]);
          }}
        >
          {t("trash.restore")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="is-danger"
          icon={<Trash2 />}
          disabled={!chosen.length}
          onClick={() => setAsk("picked")}
        >
          {t("trash.deleteForGood")}
        </Button>
        <Button size="sm" variant="danger" disabled={!trash.length} onClick={() => setAsk("all")}>
          {t("trash.empty")}
        </Button>
      </div>
      {trash.length === 0 ? (
        <div className="page-body">
          <EmptyState
            compact
            icon={<Trash2 />}
            title={t("trash.emptyTitle")}
            body={t("trash.emptyBody")}
          />
        </div>
      ) : (
        <ScrollArea className="trash-list">
          <ul>
            {trash.map((x) => (
              <Row
                key={x.id}
                item={x}
                live={live}
                picked={chosen.includes(x.id)}
                onPick={() => toggle(x.id)}
              />
            ))}
          </ul>
        </ScrollArea>
      )}
      <Confirm
        open={ask !== null}
        onOpenChange={(o) => !o && setAsk(null)}
        title={
          ask === "all"
            ? t("trash.emptyAskTitle", { count: trash.length })
            : t("trash.purgeAskTitle", { count: chosen.length })
        }
        body={t("trash.purgeAskBody")}
        confirm={t(ask === "all" ? "trash.empty" : "trash.deleteForGood")}
        onConfirm={() => {
          void actions.purge(ask === "all" ? trash.map((x) => x.id) : chosen);
          setPicked([]);
          setAsk(null);
        }}
      />
    </div>
  );
}

function Row({
  item: x,
  live,
  picked,
  onPick,
}: {
  item: TrashItem;
  live: boolean;
  picked: boolean;
  onPick: () => void;
}) {
  const { t } = useTranslation();
  const src = x.asset ? mediaOf(x.asset).thumb : live ? mediaUrl("preview", x.id) : undefined;
  return (
    <li className={cx("trash-row", picked && "is-picked")}>
      <Checkbox
        checked={picked}
        onCheckedChange={onPick}
        label={t("library.select", { id: x.id })}
      />
      <Thumb id={x.id} src={src || undefined} />
      <div className="trash-info">
        <span className="t-strong">{x.asset?.modelName ?? x.id}</span>
        <span className="t-meta fg-3">
          {t("trash.meta", {
            kind: t(x.kind === "file" ? "trash.kindFile" : "trash.kindRemoved"),
            when: dateTime.format(x.deletedAt),
          })}
        </span>
      </div>
      {x.missing && (
        <Badge tone="warn">
          <TriangleAlert aria-hidden />
          {t("trash.missing")}
        </Badge>
      )}
      <Button
        size="sm"
        variant="ghost"
        icon={<ArchiveRestore />}
        onClick={() => void actions.restore([x.id])}
      >
        {t("trash.restore")}
      </Button>
    </li>
  );
}
