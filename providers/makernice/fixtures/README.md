# Makernice fixtures

No Makernice key was available; everything here comes from public sources (checked 2026-12-08):

- `raw/responses.json`: `GET https://api.makernice.com/v1/models` (public, no key), unchanged, keyed
  by the URL both catalog sources request. Source of the ids, modes, resolutions, durations and
  options in `overrides/`.
- `raw/pricing.json`: `GET https://api.makernice.com/v1/pricing` (public, no key; price list v18),
  unchanged. Source of the USD prices in `overrides/`.
- `raw/docs.md`: https://makernice.com/docs.md (Markdown copy of https://makernice.com/docs/).
- `raw/aup.md`: https://makernice.com/aup.md (acceptable-use policy; content rating).
- Router replay fixtures: none here. The router's built-in spec ships its own
  (`quote-then-generate`), which `pnpm check:specs` replays. Add a sanitized real trace after the
  first paid run.
