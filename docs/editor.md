# Image editor

Classic global adjustments for image assets: light, colour, detail, effects, crop/rotate/flip and presets. Everything else (masks, inpainting, layers, text) is left to AI models. Code: `src/features/editor/`, Rust: `src-tauri/src/editor.rs`.

## Opening

- Inspector › **Adjust**, the asset context menu on the canvas and in the Library, or **E** with an image selected (`asset.adjust` in `src/shortcuts/registry.ts`).
- Images only; video assets and running/failed jobs do not show the action.
- An asset saved by the editor reopens on its **original** with the stored recipe (its `edit` thread names the source). Saving again makes another new asset; nothing is overwritten.

## Pipeline

```
media://asset/<id> ─fetch─▶ Blob ─createImageBitmap─▶ ImageBitmap (EXIF orientation applied, colour → sRGB)
      └─▶ WebGL2 texture SRGB8_ALPHA8 + mipmaps (the GPU linearises on sample)
             └─▶ one fragment shader (renderer.ts) ─▶ preview canvas  (canvas size × devicePixelRatio)
                                                   └▶ export canvas   (output size) ─toBlob─▶ PNG/JPEG
```

- **Preview == export.** Both run the same shader with the same recipe; only the canvas size differs. WKWebView has no `CanvasRenderingContext2D.filter`, so CSS/canvas filters were never an option.
- **Order in the shader:** source sample → sharpen (unsharp mask, 8 taps at 1 output px) → white balance and exposure (linear light) → sRGB encode → blacks/whites (levels) → brightness (midtone gamma) → shadows/highlights (luminance masks) → contrast (smoothstep S-curve / flatten) → vibrance → saturation → vignette → grain → triangular dither (±1/255, against banding) → 8-bit canvas.
- **Geometry** is one affine map from an output pixel to a source texture coordinate (`geometry.ts › outToSrc`): rotate in 90° steps → flip → straighten (about the centre, with the zoom that keeps the frame covered) → crop. Crop coordinates are normalised to the straightened frame, so the crop tool shows exactly what the export samples.
- **Grain** uses an integer hash (PCG) seeded from `recipe.seed` and the output pixel coordinate, so the export has the same pattern on every GPU. In a downscaled preview the grain and the sharpening are sampled, not filtered: they show their full effect only near 1:1.
- **Before/after:** the shader takes a split position; pixels left of it skip the adjustments (geometry still applies). Hold **\\** or the eye button for the whole image, or toggle the split line and drag it.

## Texture size limit

The source is uploaded at most at `min(MAX_TEXTURE_SIZE, 8192)` on its long side (`WORK_MAX` in `renderer.ts`; most GPUs report 8192–16384). A larger source is scaled down once on load (`createImageBitmap` resize, high quality), and the panel says so: "Large image: editing and saving at W × H px (original W × H px)". The export then has that size. There is no tiling; generated images are ≤ 4K, so this only hits huge imports.

Memory for a 4K source: bitmap ≈ 64 MB (CPU), texture + mipmaps ≈ 85 MB (GPU), plus the export canvas ≈ 64 MB while saving (its context is lost right after). The image never crosses IPC as JSON: the encoded file goes as the raw IPC body (like Library imports), the metadata in headers.

## Saving

- `exportType`: PNG for PNG (and other lossless) sources, JPEG at quality 0.95 for JPEG/WebP sources. WebKit cannot encode WebP (`toBlob` falls back to PNG), and a PNG of a photo-like JPEG source is 5–10× larger for no visible gain.
- Rust `asset_edit_save`: writes a temp file, `POST /v1/assets` (the router copies it into its library), adds it to the current project's collection, stores the thread `{source, role: "edit", slotField: "edit"}` in `thread_roles`, and stores the recipe JSON in the app.db setting `editor.recipe.<new asset id>`. No migration, the source asset is never touched.
- The new asset joins the canvas/Library with the "job finished" highlight (`markFinished`).

## Recipe format

```json
{
  "v": 1,
  "adjust": {
    "exposure": 0,
    "brightness": 0,
    "contrast": 0,
    "highlights": 0,
    "shadows": 0,
    "whites": 0,
    "blacks": 0,
    "temperature": 0,
    "tint": 0,
    "saturation": 0,
    "vibrance": 0,
    "sharpness": 0,
    "vignette": 0,
    "vignetteMidpoint": 50,
    "vignetteFeather": 50,
    "grain": 0,
    "grainSize": 25
  },
  "geometry": {
    "rotate": 0,
    "flipH": false,
    "flipV": false,
    "straighten": 0,
    "crop": { "x": 0, "y": 0, "w": 1, "h": 1 },
    "aspect": "free"
  },
  "seed": 1
}
```

Exposure is in EV (−3…+3); sharpness, grain and the vignette shape are 0…100; everything else −100…+100. `parseRecipe` clamps values, fills missing keys with defaults and drops unknown ones, so old recipes keep loading when parameters are added. Ranges and defaults live in one table (`ADJUST` in `recipe.ts`).

## Presets

`src/features/editor/presets.ts`: each preset is an id plus the adjustments it changes from the defaults; applying one sets the sliders (crop and rotation stay), and the user can tweak them afterwards. Thumbnails are rendered with the same shader from a 96 px copy of the source.

**Adding a preset:** add `{ id, adjust }` to `PRESETS`, add its label under `editor.presets.<id>` in `src/i18n/en.json`. The test checks that every preset has a label and stays within the slider ranges.

**LUTs (.cube), not built:** a preset would get an optional `lut` file; the renderer would parse the .cube into a 3D texture (`TEXTURE_3D`, WebGL2 has it) and the shader would do one lookup after the tone steps and before vignette/grain, with an intensity mix.
