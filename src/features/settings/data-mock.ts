/**
 * Browser preview of Settings › Data (no core): an estimate, an export, an import preview with
 * renames and a backup, shaped like the core's answers; plus the model notes (built-in, and an
 * "updated" file after "Check now"). The app never loads this file.
 */
import type { DataBackup, DataImportPlan, DataImportSummary, ModelNotesState } from "../../core";
import type { ModelNotesFile } from "../../data/favorites";
import bundled from "../../data/model-notes.json";

const builtin = bundled as ModelNotesFile;
let notes: ModelNotesState = {
  source: "builtin",
  version: builtin.version,
  updated: builtin.updated,
  checkedAt: null,
  repo: "https://github.com/fwilldev/ecru-meta",
  notes: builtin,
};
/** One more pick than the bundle, as if the repo had a newer file. */
function updatedNotes(): ModelNotesState {
  let picked = false;
  const list = builtin.notes.map((n) => {
    if (picked || n.recommended || n.kind !== "media" || !n.text) return n;
    picked = true;
    return { ...n, recommended: true };
  });
  const file = { ...builtin, version: builtin.version + 1, updated: "2026-12-16", notes: list };
  return { ...notes, source: "updated", version: file.version, updated: file.updated, notes: file };
}

const plan: DataImportPlan = {
  manifest: {
    format: 1,
    appVersion: "0.1.0",
    dbVersion: 23,
    routerVersion: "0.1.0",
    createdAt: Date.UTC(2026, 11, 14, 9, 30),
    device: "Studio-MacBook",
    counts: { assets: 412, videos: 38, characters: 4 },
    totalBytes: 2_460_000_000,
    options: { videos: true, loras: false, chats: true },
  },
  kinds: {
    media: { new: 371, present: 41, updated: 0, renamed: 0 },
    projects: { new: 2, present: 3, updated: 0, renamed: 0 },
    characters: { new: 2, present: 1, updated: 0, renamed: 1 },
    references: { new: 1, present: 0, updated: 0, renamed: 0 },
    snippets: { new: 5, present: 2, updated: 0, renamed: 1 },
    loras: { new: 3, present: 0, updated: 1, renamed: 0 },
    templates: { new: 4, present: 6, updated: 1, renamed: 0 },
    chats: { new: 12, present: 0, updated: 0, renamed: 0 },
    settings: { new: 6, present: 9, updated: 2, renamed: 0 },
  },
  renames: [
    { kind: "character", from: "Mara", to: "Mara (2)" },
    { kind: "snippet", from: "camera_orbit", to: "camera_orbit_2" },
  ],
  warnings: [{ code: "loraFilesMissing", count: 3 }],
  bytes: 2_210_000_000,
  hasSettings: true,
};

const summary: DataImportSummary = {
  kinds: plan.kinds,
  renames: plan.renames,
  warnings: plan.warnings,
  cancelled: false,
  backup: "import-1797240000000",
};

let backups: DataBackup[] = [
  { name: "import-1797240000000", createdAt: 1797240000000, bytes: 18_400_000 },
  { name: "import-1796900000000", createdAt: 1796900000000, bytes: 15_100_000 },
];

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function dataMock(cmd: string, args?: unknown): Promise<unknown> {
  const a = (args ?? {}) as Record<string, unknown>;
  switch (cmd) {
    case "data_export_estimate":
      return {
        images: { count: 374, bytes: 612_000_000 },
        videos: { count: 38, bytes: 1_840_000_000 },
        loras: { count: 3, bytes: 684_000_000 },
        fonts: { count: 2, bytes: 410_000 },
        chats: 12,
      };
    case "data_export":
      await wait(600);
      return { path: "~/Downloads/ecru-export-2026-12-14.ecru", bytes: 2_452_000_000, counts: {} };
    case "data_import_begin":
      return "mock";
    case "data_import_chunk":
      return 0;
    case "data_import_analyze":
      await wait(300);
      return plan;
    case "data_import_apply":
      await wait(600);
      return summary;
    case "data_backups_list":
      return backups;
    case "data_backup_delete":
      backups = backups.filter((b) => b.name !== a.name);
      return null;
    case "model_notes":
      return notes;
    case "model_notes_check": {
      await wait(400);
      const newer = notes.source === "builtin";
      notes = { ...(newer ? updatedNotes() : notes), checkedAt: Date.now() };
      return { newer, state: notes };
    }
    default:
      return null;
  }
}
