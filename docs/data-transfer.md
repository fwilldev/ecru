# Data export and import (`.ecru`)

Until there is sync, Settings › Data moves a whole Ecru to another computer: **Export…** writes one `.ecru`
file, **Import…** merges such a file onto the library that is already there. Code: `src-tauri/src/data_transfer.rs`
(core), `src/features/settings/DataTransfer.tsx` (UI). Verified against the pinned router v0.1.0 in
`e2e::data_export_import_round_trip_through_the_real_router`.

## Router facts it relies on (v0.1.0, checked 2026-12-14)

- An asset id is the first 16 hex chars of the file's SHA-256: the same file has the same id everywhere, and
  importing it again is a no-op. So asset ids and job ids need no remapping; every app.db reference stays valid.
- `POST /v1/assets {path, prompt, tags}` restores the job from metadata the router embeds in the files it
  writes: same job id, provider, model, input and lineage (`inputs`; a parent imported later links too).
  **This holds for videos (MP4) as well as images** (checked with a mock-provider clip in the e2e test).
  Lost in the restore: cost, the job's and the asset's `created_at` (both become the import time), review
  data, description; tags become `"<provider> <model>"`; the prompt is the one passed to the import call.
- Plain reference names with spaces and parentheses (`Mara (2)`) work in `{{ref:Mara (2).description}}`.

## File format (`format` 1)

A ZIP:

| Entry              | Content                                                                                                                                                                                                                                                                                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifest.json`    | `format`, `appVersion`, `dbVersion` (app.db `user_version`), `routerVersion`, `createdAt` (ms), `device`, `counts`, `totalBytes`, `options` (switches used).                                                                                                                                                                                              |
| `app.json`         | app.db rows per table (column → value). LoRA `file_path` is `loras/<file>` (or null), `router_asset_id` is dropped.                                                                                                                                                                                                                                       |
| `router.json`      | `assets` (id, archive file, mime, bytes, prompt, tags, description, status, rating, review_notes, created_at, job_id, collections), `jobs` (id, provider, model, input, cost, cost_unit, created_at, status, outputs, inputs), `refs` (name, kind, description, tags, assets with role in order), `collections`, `snippets`, `budgets` (name, limit_usd). |
| `media/<id>.<ext>` | Library files, stored uncompressed.                                                                                                                                                                                                                                                                                                                       |
| `fonts/<file>`     | User and catalog font files.                                                                                                                                                                                                                                                                                                                              |
| `loras/<file>`     | LoRA weights, only with the **LoRA files** switch.                                                                                                                                                                                                                                                                                                        |

All router data is read over its REST API. The export streams file by file into `<name>.ecru.part` in Downloads
(`ecru-export-YYYY-MM-DD.ecru`, `-2`… when taken) and renames it at the end; progress comes on the
`data-transfer` event, cancel deletes the part file.

**Switches:** Videos (default on), LoRA files (default off; the size is shown), Chats (default on).

**Not exported:** API keys (OS keychain), `spend`, `trash` and trashed assets, `mcp_jobs`, `lora_uploads`,
the router's LoRA upload copies (tag `ecru-lora`), running trainings and chain runs, jobs without an exported
output (running, waiting, failed), dismissed jobs of those, the ComfyUI client id setting, window/UI state.

## Import: analyze, then apply

`data_import_begin/chunk/finish` streams the picked file in 8 MB chunks into `<app data>/imports/` (a WebView
file has no path). **Analyze** reads manifest and JSON, refuses files with a higher `format` or app.db
version ("update Ecru"), and computes per kind: new / already here / updated / renamed, the renames, warnings
and the bytes to copy; it writes nothing. **Apply** recomputes the same plan, then:

1. **Backup**: `VACUUM INTO` of app.db and of the router's `ai-media-router.db` into
   `<app data>/backups/import-<unix ms>/`. Both are WAL databases; `VACUUM INTO` makes a consistent copy while
   they are in use, so the router keeps running. This is the only place Ecru opens the router database, and only
   read-only to copy it.
2. **Media**, parents before children (job inputs; topological order), so lineage links. New assets: file
   extracted to a temp dir, `POST /v1/assets` with the original prompt and tags, then `PATCH` (tags,
   description) and `/v1/review` (status, rating, notes). Existing assets (same id): local review, rating,
   notes and description stay; only empty fields are filled; tags are joined.
3. **Projects** (router collections): same name, case-insensitive, is the same project; the assets are added.
   **Budgets**: the local one wins, missing ones are added.
4. **Presets** (snippets) and **references**, then the router references of characters.
5. **app.db** in one transaction (see rules below), plus `imported_jobs` and `imported_assets`.

Router calls are idempotent, so a failed or cancelled import can simply be run again. Cancel stops before the
next item; what is imported stays (the app.db part runs last, so after a cancel it comes with the rerun).

## Merge rules

| Record                                                                                      | Rule                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rows with the same UUID and `updated_at` (text or unix ms)                                  | The newer `updated_at` wins.                                                                                                                                                                                                                                                                                                      |
| Rows without `updated_at` (chat messages, message assets, dismissed jobs, …)                | Inserted if missing, else the local row stays.                                                                                                                                                                                                                                                                                    |
| Characters                                                                                  | Same UUID: newer wins (its views and router reference replace the local ones). Another character or reference with the same name or ref name: the imported one becomes `Name (2)` (`(3)`, … unique against characters and router references, case-insensitive); name and ref name stay equal. Its images get the new name as tag. |
| Plain references                                                                            | No id: same name and same content (kind, description, images with roles) is the same; a variant from an earlier import (`Name (2)` with the same content) too; otherwise `Name (2)`.                                                                                                                                              |
| Presets (snippets)                                                                          | Same name and text: skipped; a `name_N` variant with the same text: the same; otherwise `name_2`, `name_3`, ….                                                                                                                                                                                                                    |
| Placeholders                                                                                | After a rename, `{{ref:old}}`, `{{ref:old.<field>}}` and `{{snippet:old}}` are rewritten in the imported chains (`steps`), templates and brand kits (`data`), chat plans and preset texts. Job inputs are history and stay.                                                                                                       |
| Projects                                                                                    | Same name: the local row (budget) stays.                                                                                                                                                                                                                                                                                          |
| `chat_messages.plan_id` taken by another message                                            | The imported message gets a new plan id.                                                                                                                                                                                                                                                                                          |
| Device settings (`settings`, `llm_tasks`, `llm_endpoints`, `llm_vision`, `model_favorites`) | Only with **Also import settings** (off by default); then newer wins by key (favorites are added to the local ones).                                                                                                                                                                                                              |
| Prompt overrides                                                                            | Only when there is no local override for that prompt.                                                                                                                                                                                                                                                                             |
| LoRAs                                                                                       | File copied to `<app data>/loras/` when included (an existing file stays) and `file_path` set; without it the entry shows "file missing" as before. The router upload copy is made again on first use. A missing character becomes NULL.                                                                                          |
| Trainings                                                                                   | Only finished ones are exported.                                                                                                                                                                                                                                                                                                  |
| Fonts                                                                                       | Same id: the local one stays. The same catalog font (`source`) under another id: the local one serves. File names carry the font id, so they cannot collide otherwise.                                                                                                                                                            |
| Spend ledger                                                                                | Not exported; imported costs never go into `spend`.                                                                                                                                                                                                                                                                               |

## Job data the router loses (`imported_jobs`, `imported_assets`)

Migration 16 (app.db `user_version` 16) adds `imported_jobs (job_id, provider, model, cost, cost_unit, created_at, data)` and
`imported_assets (asset_id, created_at)`. The import fills one row per exported job and per newly imported
asset. `library::apply_imported` uses them: the asset's original time on the timeline, the job's time, its
cost when the router's job has none, and the whole job for a file whose job the router does not know. A later
export of this library takes cost and times from there again. `imported_assets` is an addition to the brief:
without it every imported item would sit at the import time on the timeline.

## Backups and restore

Settings › Data › Backups lists `backups/import-*` (newest first) with **Restore** and **Delete**. Restore
needs both databases closed, so it writes `backups/restore.pending` and restarts Ecru; at the next start
`restore_pending` copies `app.db` and `router/ai-media-router.db` back (removing their `-wal`/`-shm`) before
either is opened, then the router starts as usual. Only the five newest import backups are kept: each new
backup removes older ones (`prune_backups`), except the one a restore is scheduled for. A restore resets the
databases only; media files that came with the import stay on disk (nothing is deleted).

## Known limits

- Restore puts the databases back, not the files: media and LoRA/font files the import added stay on disk
  (unused by the restored library).
- Plain references and presets have no id; the same name with changed content after an earlier import gives
  another `(2)`/`_2` variant instead of an update.
- A rename of a character on the other device and an edit here: the newer `updated_at` wins as a whole; there
  is no field-level merge.
- The whole router library list is read in one request (`limit=100000`), like the Library does.
- A rating cannot be cleared in the router (1–5 only), so "no rating" never overwrites one.
- Files from a newer Ecru (`format` or app.db version) are refused; older files import fine (missing columns
  take their defaults).
