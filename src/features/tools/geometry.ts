/** Preview geometry of the local tools, in fractions of the shown box. */

/** The centred crop window of ratio `target` inside media of ratio `source`. */
export function cropWindow(source: number, target: number) {
  const width = Math.min(1, target / source);
  const height = Math.min(1, source / target);
  return { left: (1 - width) / 2, top: (1 - height) / 2, width, height };
}

export const parseRatio = (s: string) => {
  const [w, h] = s.split(":").map(Number);
  return w && h ? w / h : 1;
};

export interface Size {
  width: number;
  height: number;
}

/** Overlay width in base pixels; 0 (the router's "natural size") resolves to the image's own. */
export const overlayWidth = (width: number, overlay: Size) => (width > 0 ? width : overlay.width);

export const overlayHeight = (width: number, overlay: Size) =>
  overlay.width ? (width * overlay.height) / overlay.width : width;

/** Position of an anchor (`h`, `v`: 0 start, 0.5 centre, 1 end) with a margin of 4 % of the short side. */
export function anchored(base: Size, overlay: Size, width: number, h: number, v: number) {
  const pad = Math.round(Math.min(base.width, base.height) * 0.04);
  const at = (room: number, f: number) =>
    Math.round(Math.max(0, f === 0.5 ? room / 2 : pad + f * (room - 2 * pad)));
  return {
    x: at(base.width - width, h),
    y: at(base.height - overlayHeight(width, overlay), v),
  };
}
