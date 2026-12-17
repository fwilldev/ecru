import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { openHires } from "../hires/state";
import {
  Ban,
  Clapperboard,
  ClipboardCopy,
  Copy,
  Eraser,
  Film,
  FolderOpen,
  ImagePlus,
  LocateFixed,
  Maximize2,
  Pencil,
  RotateCw,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Tag as TagIcon,
  Trash2,
  UserRoundPlus,
  Wrench,
  ZoomIn,
} from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  toast,
} from "../../components";
import { assetReveal, mediaUrl } from "../../core";
import { mediaOf, type Asset } from "../../data/assets";
import { isRecreatable } from "../../data/recreate";
import { actions, findAsset, getState, useStudio } from "../../data/store";
import i18n from "../../i18n";
import { openAddToCharacter } from "../references/AddToCharacter";
import { openEditor } from "../editor/Editor";

const t = i18n.t.bind(i18n);

function copyPrompt(text: string) {
  void navigator.clipboard?.writeText(text);
  toast({ tone: "ok", title: t("timeline.copied") });
}

/**
 * Copies an image as PNG. The PNG is handed over as a promise so WebKit still counts the click as the
 * user gesture; other formats are re-encoded (media:// sends CORS headers, so the canvas stays clean).
 */
export function copyImage(src: string) {
  const png = (async () => {
    const blob = await (await fetch(src)).blob();
    if (blob.type === "image/png") return blob;
    const bmp = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    canvas.getContext("2d")?.drawImage(bmp, 0, 0);
    return new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("png"))), "image/png"),
    );
  })();
  navigator.clipboard.write([new ClipboardItem({ "image/png": png })]).then(
    () => toast({ tone: "ok", title: t("actions.imageCopied") }),
    (e: unknown) => toast({ tone: "err", title: t("actions.copyImage"), description: String(e) }),
  );
}

export const revealAsset = (id: string) =>
  assetReveal(id).catch((e: unknown) =>
    toast({ tone: "err", title: t("actions.showInFolder"), description: String(e) }),
  );

/**
 * The one asset menu (grid, timeline, Inspector, lightbox): open and reuse, edit, organise, delete.
 * Running and failed jobs get only what applies to a job.
 */
export function AssetMenuItems({
  asset: a,
  Item,
  Separator,
}: {
  asset: Asset;
  Item: typeof ContextMenuItem;
  Separator: () => ReactNode;
}) {
  const { t } = useTranslation();
  const done = a.status === "done";
  const live = useStudio((s) => s.scenario) === "live";
  if (a.status === "running" || (a.status === "failed" && live)) {
    return (
      <>
        {a.status === "running" ? (
          <Item icon={<Ban />} onSelect={() => actions.cancel(a.id)}>
            {t("timeline.cancel")}
          </Item>
        ) : (
          <Item icon={<RotateCw />} onSelect={() => actions.retry(a.id)}>
            {t("timeline.retry")}
          </Item>
        )}
        {a.prompt && (
          <Item icon={<Copy />} onSelect={() => copyPrompt(a.prompt)}>
            {t("timeline.copyPrompt")}
          </Item>
        )}
        <Separator />
        <Item icon={<Trash2 />} danger onSelect={() => actions.remove([a.id])}>
          {t(a.status === "running" ? "jobs.dismiss" : "actions.delete")}
        </Item>
      </>
    );
  }
  const image = a.kind === "image";
  return (
    <>
      <Item
        icon={<LocateFixed />}
        shortcut="asset.openInStudio"
        disabled={!done}
        onSelect={() => void actions.openInStudio(a.id)}
      >
        {t("actions.openInStudio")}
      </Item>
      <Item
        icon={<ImagePlus />}
        shortcut="asset.useAsRef"
        disabled={!done}
        onSelect={() => actions.useAsReference(a.id)}
      >
        {t("actions.useAsRef")}
      </Item>
      {image && (
        <Item
          icon={<Clapperboard />}
          disabled={!done}
          onSelect={() => actions.useAsStartFrame(a.id)}
        >
          {t("timeline.useAsStart")}
        </Item>
      )}
      {isRecreatable(a) && (
        <>
          <Item icon={<Shuffle />} onSelect={() => actions.recreate(a.id)}>
            {t("actions.recreate")}
          </Item>
          <Item icon={<Pencil />} onSelect={() => actions.openEditPrompt(a.id)}>
            {t("actions.editPrompt")}
          </Item>
        </>
      )}
      {a.prompt && (
        <Item icon={<Copy />} onSelect={() => copyPrompt(a.prompt)}>
          {t("timeline.copyPrompt")}
        </Item>
      )}
      {image && (
        <Item icon={<UserRoundPlus />} disabled={!done} onSelect={() => openAddToCharacter([a.id])}>
          {t("characters.addToCharacter")}
        </Item>
      )}
      <Separator />
      {a.kind === "video" ? (
        <>
          <Item icon={<Film />} disabled={!done} onSelect={() => actions.extractLastFrame(a.id)}>
            {t("actions.extractLastFrame")}
          </Item>
          <Item
            icon={<Clapperboard />}
            disabled={!done}
            onSelect={() => void actions.continueClip(a.id)}
          >
            {t("actions.continueClip")}
          </Item>
        </>
      ) : (
        image && (
          <>
            <Item
              icon={<SlidersHorizontal />}
              shortcut="asset.adjust"
              disabled={!done}
              onSelect={() => void openEditor(a.id)}
            >
              {t("actions.adjust")}
            </Item>
            <Item icon={<Maximize2 />} disabled={!done} onSelect={() => actions.upscale(a.id)}>
              {t("actions.upscale")}
            </Item>
            <Item icon={<ZoomIn />} disabled={!done} onSelect={() => openHires(a.id)}>
              {t("actions.hires")}
            </Item>
            <Item
              icon={<Eraser />}
              disabled={!done}
              onSelect={() => actions.openTool("bg_remove", [a.id])}
            >
              {t("actions.removeBackground")}
            </Item>
          </>
        )
      )}
      <Item icon={<Wrench />} disabled={!done} onSelect={() => actions.openTool("", [a.id])}>
        {t("actions.openInTools")}
      </Item>
      <Item icon={<Sparkles />} disabled={!done} onSelect={() => void actions.findSimilar(a.id)}>
        {t("actions.findSimilar")}
      </Item>
      <Separator />
      {image && (
        <Item icon={<ClipboardCopy />} disabled={!done} onSelect={() => copyImage(mediaOf(a).full)}>
          {t("actions.copyImage")}
        </Item>
      )}
      {a.media && (
        <Item icon={<FolderOpen />} disabled={!done} onSelect={() => void revealAsset(a.id)}>
          {t("actions.showInFolder")}
        </Item>
      )}
      <Item icon={<TagIcon />} disabled={!done} onSelect={() => actions.openTags([a.id])}>
        {t("actions.tags")}
      </Item>
      <Separator />
      <Item icon={<Trash2 />} danger onSelect={() => actions.remove([a.id])}>
        {t("actions.deleteAsk")}
      </Item>
    </>
  );
}

/** Items for an asset outside the loaded project (a character's image in the lightbox). */
function ForeignItems({ id }: { id: string }) {
  const { t } = useTranslation();
  const live = getState().scenario === "live";
  return (
    <>
      <ContextMenuItem
        icon={<LocateFixed />}
        shortcut="asset.openInStudio"
        onSelect={() => void actions.openInStudio(id)}
      >
        {t("actions.openInStudio")}
      </ContextMenuItem>
      {live && (
        <ContextMenuItem icon={<ClipboardCopy />} onSelect={() => copyImage(mediaUrl("asset", id))}>
          {t("actions.copyImage")}
        </ContextMenuItem>
      )}
      {live && (
        <ContextMenuItem icon={<FolderOpen />} onSelect={() => void revealAsset(id)}>
          {t("actions.showInFolder")}
        </ContextMenuItem>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem icon={<Trash2 />} danger onSelect={() => actions.remove([id])}>
        {t("actions.deleteAsk")}
      </ContextMenuItem>
    </>
  );
}

/** Right click on an open image or video (Inspector, lightbox): the asset menu instead of WebKit's. */
export function AssetContextMenu({ id, children }: { id: string; children: ReactNode }) {
  const a = useStudio(() => findAsset(id));
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div className="asset-menu-area">{children}</div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {a ? (
          <AssetMenuItems asset={a} Item={ContextMenuItem} Separator={ContextMenuSeparator} />
        ) : (
          <ForeignItems id={id} />
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
