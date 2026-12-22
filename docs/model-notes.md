# Model notes and editorial picks

`src/data/model-notes.json` is bundled with the app; newer versions reach users without an app release
(see "Updating without an app release" below). It holds, per model:

- `kind`: `media` (image and video models) or `text`.
- `name`: the model as Ecru shows it. Matching is by the normalised name (`normModelName` in
  `src/components/model-marks.ts`: case, punctuation, `Maker:` and `maker/` prefixes, `v4` = `4` = `4.0`,
  the part after `·`), so every provider's offer of the model counts.
- `maker` (optional): shown in the Models table and card, and picks the logo (`src/features/models/logos.tsx`).
- `text`: 1 to 3 sentences in English, at most about 240 characters, facts from the provider catalogs or
  models.dev only. No superlatives, no prices (they change per provider), no Elo (shown separately).
- `recommended: true`: Ecru's editorial pick. Shown as "Recommended" in the Models table, the model card
  and every model picker (text pickers too, matched by base model, so snapshots and other variants
  count). Never favorited for the user. Text picks (Fabian, 2026-12-16; versions as of 2026-12-22), always the newest version of
  each line: Claude Haiku 5.5, Claude Sonnet 5.6, Claude Opus 5.6, GPT-6.3 Astra, GPT-6.2 Sol,
  DeepSeek V4.1 Flash, Gemini 3.8 Flash, Gemini Helium (Google's successor to Gemini 4 Hydrogen). When a newer version comes out, move the
  pick to it here.
- **Arena top 10** (no note needed): every image or video model in the top 10 of one of its Arena
  boards (text to image, image edit, text to video, image to video, video edit) is also "Recommended"
  (`arenaTopKeys` in `src/catalog/intel.ts`, `ARENA_TOP`). It follows the daily rankings refresh, so
  it changes without a notes update. Tooltip: "Picked by the Ecru team, or in the top 10 of an Arena
  leaderboard".
- `content` (optional): Ecru's content-filter level, see below. A note may hold only `kind`, `name`
  and `content` (no `text`); such a note sets the level and leaves the description to the fallback.

Descriptions without a note `text`: image and video models show their provider catalog's own
description, cut to about 240 characters and marked "(from the provider's catalog)"; text models show
models.dev's description of the base model (`descriptions` in `config/models-dev.json`, from
`pnpm models:update`), marked "(from models.dev)". Text variants show their base model's description.
Otherwise nothing.

## Content-filter levels

Levels and notes are Ecru's assessment, without guarantee; the app says so in the model card, the
badge and chip tooltips and the Models page footer.

Three levels, maintained by hand, shown as a badge in the Models table, as filter chips and as a
"Content filter" line in the model card. They are orientation, never a gate.

| `content` | Shown  | Meaning                                                     |
| --------- | ------ | ----------------------------------------------------------- |
| `strict`  | Strict | Refuses most mature or suggestive requests.                 |
| `mixed`   | Mixed  | Accepts some mature requests; results vary.                 |
| `open`    | Open   | Accepts nearly all lawful requests, adult content included. |

While "Hide explicit content" is on, the explanations drop the adult wording ("Filters little beyond
what the law requires").

Rules:

- **No level, no badge.** Ecru never guesses; a model without `content` shows nothing (the card says
  "Not rated by the Ecru team yet").
- **Text variants** (`contentFor` in `src/data/favorites.ts`): a variant whose id or name carries
  uncensored, abliterated or heretic (the `uncensored` facet of `baseModel` in
  `src/components/text-variants.ts`) is `open`, whatever its base. Other variants (snapshots, TEE,
  thinking, quantised) take their base model's level. Example: DeepSeek V4.1 Flash is `strict`, its
  abliterated and uncensored re-uploads are `open`.
- **Providers** can only tighten what the user gets. The level is the model's; per provider the card
  adds "provider filter" when that provider's catalog rates the model `filtered`
  (`content` in `providers/*/provider.yaml` and its overrides) and "no extra filter" when it rates it
  `permissive` or `explicit`. Text providers carry no such rating, so text cards show only the level.
  Those yaml values are not changed for this.

- **Families** (`families` in `model-notes.json`, `familyContent` in `src/data/favorites.ts`): a level
  for every model whose normalised name starts with a prefix word, e.g. `claude`, `gpt`, `gemini` →
  `strict`, `grok` → `mixed` (Fabian, 2026-12-15). A model's own note wins over its family; the
  uncensored-variant rule wins over both.

Setting a level: add `"content": "strict" | "mixed" | "open"` to the model's note, or add a note with
only `kind`, `name` and `content`. Only set what you have seen or can source; when in doubt leave it
out. Bump `version` and `updated`.

Initial levels for image and video models were informed by the Spicy Lab NSFW Filter Tracker
(SpicyAPI, [dataset](https://spicyapi.app/data/nsfw-filter-summary.json), CC BY 4.0, as of
2026-12-05): `node scripts/content-levels.mjs [tracker.json] [--write]` maps its `freedomScore` to a
suggestion (≥ 80 open, 30–79 mixed, < 30 strict), matches the names to the bundled provider snapshots
and the local catalog cache, skips background-removal and upscaling tools, applies Ecru's overrides and
keeps levels already in the notes. Overrides (Fabian, 2026-12-15): Seedream 5.5 `open`, GPT Image 2.6
Sunburst `strict`, the whole Nano Banana family `strict`. The tracker tests LLMs through SpicyAPI only,
so the script prints LLM scores but never writes them; text levels are set by hand (DeepSeek V4.1 Flash
`strict`, although the tracker rates it 90). The app never loads the tracker.

## Edit

1. Change or add an entry in `src/data/model-notes.json`; bump `version` and `updated`.
2. Check the name matches: open the Models page (`pnpm dev`, `#/models`) and look for the description.
3. `pnpm test src/features/models` checks the picks and the length limit.

## Updating without an app release

The Ecru Meta Data Updater (`src-tauri/src/model_notes.rs`) loads `model-notes.json` and
`model-notes.json.sig` from the public repo `fwilldev/ecru-meta` (raw URL and repo page in
`config/meta.json`, the only place to change them).

1. Edit `src/data/model-notes.json` as above and bump `version` (and `updated`). Nothing bumps it for you.
2. `pnpm meta:publish` (or `--out <dir>`; default `../ecru-meta`, a local clone of the repo). It
   validates the file like the app does, refuses unless `version` is higher than the published one
   (offline: warns and continues), signs it with the updater key (`~/.ecru-secrets/updater.env`, as in
   `docs/release-dev.md`) and writes `model-notes.json`, `model-notes.json.sig` and `README.md`.
3. Commit and push in the clone (the script prints the commands). It runs no git itself.
4. Users get the new data on the next start, within 24 h while Ecru runs, or at once with
   Settings › About › Model data › Check now (a toast confirms a newer version).

The app uses a remote file only if its signature matches the updater key, it passes validation, its
`schema` is not newer than the app knows (`1`), and its `version` is higher than both the bundled
and the cached one. Validation: only the fields above; `kind` media or text; `content` strict, mixed
or open; `name` and `maker` ≤ 120 characters, `text` ≤ 400; ≤ 5000 notes; ≤ 1 MB; family prefixes
are lowercase words. One bad field rejects the whole file. The last good file is cached in the app
data dir (`model-notes.json` + `.sig`, re-checked on every start); on start the newer of bundle and
cache wins. Offline, 404, a timeout (10 s), a missing or bad signature: the current data stays (a bad
signature is logged once). Texts are always rendered as plain text. Ship the change in the app repo
too, so the next release bundles it.

Current picks: media (2026-12-15, Fabian) Seedream 5.5, Nano Banana 3, GPT Image 2.6 Sunburst, plus every
Arena top 10 model; text (2026-12-22) as listed above.

Rankings never decide picks: the score shown comes from Arena's public leaderboard dataset and keeps
its attribution ("Arena score · arena.ai · CC BY 4.0"; `config/README.md` › Model data).
