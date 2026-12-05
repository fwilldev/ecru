type SetViewport = (v: { x: number; y: number; zoom: number }) => void;

/** Imperative Studio view commands for the command palette; components register them while mounted. */
export const studioView: {
  fit: () => void;
  zoomSelection: () => void;
  toggleLegend: () => void;
  toggleComposer: () => void;
  /** Timeline viewport, for the dev stress run (`ECRU_STRESS`). */
  setViewport: SetViewport;
} = {
  fit: () => {},
  zoomSelection: () => {},
  toggleLegend: () => {},
  toggleComposer: () => {},
  setViewport: () => {},
};
