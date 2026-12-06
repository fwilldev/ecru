/**
 * Library tile geometry: square grid or masonry (columns of tiles at the asset's own aspect). Both are
 * plain rectangles, so the view mounts only the tiles that intersect the scroll window and the lasso
 * selects by geometry, including tiles that are not mounted.
 */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Layout {
  boxes: Box[];
  height: number;
}

export const TILE_MIN = 200;
export const GAP = 12;
export const CAPTION_H = 36;

function columns(width: number) {
  const inner = Math.max(0, width - GAP * 2);
  const cols = Math.max(1, Math.floor((inner + GAP) / (TILE_MIN + GAP)));
  return { cols, tileW: (inner - GAP * (cols - 1)) / cols };
}

export function gridLayout(n: number, width: number): Layout {
  const { cols, tileW } = columns(width);
  const rowH = tileW + CAPTION_H + GAP;
  const boxes = Array.from({ length: n }, (_, i) => ({
    x: GAP + (i % cols) * (tileW + GAP),
    y: GAP + Math.floor(i / cols) * rowH,
    w: tileW,
    h: tileW + CAPTION_H,
  }));
  return { boxes, height: Math.ceil(n / cols) * rowH + GAP };
}

/** Each tile goes into the shortest column; `aspects` are width / height (clamped to 1:3 … 3:1). */
export function masonryLayout(aspects: number[], width: number): Layout {
  const { cols, tileW } = columns(width);
  const heights = new Array<number>(cols).fill(GAP);
  const boxes = aspects.map((r) => {
    const aspect = Math.min(3, Math.max(1 / 3, r > 0 ? r : 1));
    let col = 0;
    for (let c = 1; c < cols; c++) if ((heights[c] ?? 0) < (heights[col] ?? 0)) col = c;
    const h = tileW / aspect + CAPTION_H;
    const y = heights[col] ?? GAP;
    const box = { x: GAP + col * (tileW + GAP), y, w: tileW, h };
    heights[col] = y + h + GAP;
    return box;
  });
  return { boxes, height: Math.max(...heights) };
}

const overlaps = (b: Box, r: Box) =>
  b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y;

/** Indices of the boxes inside the vertical window [top, bottom]. */
export function inWindow(boxes: Box[], top: number, bottom: number): number[] {
  const out: number[] = [];
  boxes.forEach((b, i) => {
    if (b.y < bottom && b.y + b.h > top) out.push(i);
  });
  return out;
}

/** Indices of the boxes a lasso rectangle touches (any corner order). */
export function lassoHits(boxes: Box[], a: { x: number; y: number }, b: { x: number; y: number }) {
  const r = {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  };
  const out: number[] = [];
  boxes.forEach((box, i) => {
    if (overlaps(box, r)) out.push(i);
  });
  return out;
}

/** Ids from `anchor` to `id` (either order) in list order, for Shift-click. */
export function range(ids: string[], anchor: string, id: string): string[] {
  const a = ids.indexOf(anchor);
  const b = ids.indexOf(id);
  if (a < 0 || b < 0) return [id];
  return ids.slice(Math.min(a, b), Math.max(a, b) + 1);
}
