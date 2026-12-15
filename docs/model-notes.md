# Model notes and editorial picks

`src/data/model-notes.json` is bundled with the app and changes only with app updates. It holds, per model:

- `kind`: `media` (image and video models) or `text`.
- `name`: the model as Ecru shows it. Matching is by the normalised name (`normModelName` in
  `src/components/model-marks.ts`: case, punctuation, `Maker:` and `maker/` prefixes, `v4` = `4` = `4.0`,
  the part after `·`), so every provider's offer of the model counts.
- `maker` (optional): shown in the Models table and card, and picks the logo (`src/features/models/logos.tsx`).
- `text`: 1 to 3 sentences in English, at most about 240 characters, facts from the provider catalogs or
  models.dev only. No superlatives, no prices (they change per provider), no Elo (shown separately).
- `recommended: true`: Ecru's editorial pick. Shown as "Recommended" (tooltip "Picked by the Ecru team")
  in the Models table, the model card and every model picker. Never favorited for the user.

Models without a note show their provider catalog's own description, cut to about 240 characters and
marked "(from the provider's catalog)".

## Edit

1. Change or add an entry in `src/data/model-notes.json`; bump `version` and `updated`.
2. Check the name matches: open the Models page (`pnpm dev`, `#/models`) and look for the description.
3. `pnpm test src/features/models` checks the picks and the length limit.

Current picks (2026-12-15, Fabian): Seedream 5.5, Nano Banana 3, GPT Image 2.6 Sunburst.

Rankings never decide picks: the Elo shown comes from Artificial Analysis and keeps its attribution.
