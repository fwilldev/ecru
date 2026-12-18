# Ideogram fixtures

No key existed (2026-12-08); everything comes from https://developer.ideogram.ai and the public OpenAPI files.

- `ideogram-4-5-sync.json`: router replay fixture with the documented request and answer; the URL is made up.
- `raw/image-generate-*.json`: the docs' example request and answer. `raw/api-pricing-tables-2026-12-08.md`: the pricing page text. `raw/content-policy.md`: the quoted policy lines.
- `raw/editor/*.md` (2026-12-18, Editor Pro P7): the v2 docs pages for masked edits (mask colours per endpoint), Precise Edit 4.5, Inpaint 3.0, Reframe 3.0, Replace Background 4.5, Remove Background and Remove Objects (`https://developer.ideogram.ai/v2/...md`). Every image and mask is a `file` field, "Multipart requests only", with no URL, base64 or upload alternative; the pinned router's multipart submit sends text fields only (its built-in cometapi spec: "file parts are not sent"), so none of them is wired.
