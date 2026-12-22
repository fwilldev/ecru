import { toast } from "../components";
import { aboutOpen } from "../core";
import i18n from "../i18n";

/** Opens Ecru's Ko-fi page in the browser. */
export const openKofi = () =>
  void aboutOpen("kofi").catch((e: unknown) =>
    toast({ tone: "err", title: i18n.t("footer.openFailed"), description: String(e) }),
  );
