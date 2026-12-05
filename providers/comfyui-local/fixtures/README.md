# comfyui-local fixtures

- `*.json`: router replay fixtures for `router.toml` (`pnpm check:specs`), written by
  `node scripts/gen-comfyui-fixtures.mjs` from the bundled templates. Shapes follow ComfyUI's
  `server.py` (`/prompt`, `/history`, `/upload/image`), `execution.py` (validation errors) and the
  output nodes (`SaveImage`, core `SaveVideo` = `images` + `animated`, VideoHelperSuite
  `VHS_VideoCombine` = `gifs`); sources in `docs/providers/comfyui-local.md`. No real server and no
  token: `t2i-image` sets a placeholder token to prove it is sent as `Bearer`, the others run without.
- `raw/object_info.json`, `raw/system_stats.json`: what `scripts/mock-comfyui.mjs` serves (the node
  classes of the bundled templates; combos alternate between the list form and the `COMBO` form, as
  real servers mix both). Regenerate after changing templates:
  `node scripts/mock-comfyui.mjs --port 8795 & curl -s 127.0.0.1:8795/object_info | python3 -m json.tool > providers/comfyui-local/fixtures/raw/object_info.json`.
