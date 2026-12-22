# Tools, reference mentions and preset pictures (UI)

## Tools page (`src/features/tools`)

Every tool uses `ToolShell` (`stage.tsx`): settings panel on the left, stage on the right, optionally a second panel (`side`: runs of the chain builder, editor of the Vector studio). A `.tool-actions` row inside the form sticks to the panel's bottom, so Run and the price stay visible.

- **Stage** shows the input as the settings will change it (`previews.tsx`: frame scrubber, crop window or black bars, trim range, clip sequence, draggable overlay, video with the other sound), then the result. Image in, image out of the same ratio gets a before/after slider. Preview geometry is pure and tested (`geometry.ts`).
- **Inputs** (`pick.tsx`) come from the library, this computer, drag and drop or paste.
- **A new provider task** appears by itself (`tools.ts`); a title and description of its own go to `tools.task.<task>` in `en.json`, an icon to `TASK_ICONS`.
- **Chain builder** (`Chains.tsx`, `chain.ts`): steps are inserted, removed, duplicated and swapped with their numbers rewritten; a step that used a removed one takes that one's source. Settings changed per step are saved with the chain and restored (`savedValues`).

## Reference images in the prompt (`src/data/refs.ts`)

The Composer writes `Image 2` for the second reference slot, whatever the model. On submit (`composedInput`):

1. Mentions become the model's own token with the position the provider sees (empty slots do not count). The token comes from the catalog (`x-ui.reference_tokens` on the prompt → `MediaSlot.token`, e.g. `@Image{index}`, `<Picture {index}>`); without one it is `Image {index}`.
2. With "Name images" on (default, remembered), a line `Reference images: Image 1 = the person, Image 2.` goes in front. It lists images with a purpose and images the prompt does not mention. A single image without a purpose gets no line; neither does an empty prompt.

Library and search show the prompt without the line (`withoutRefLine`); Recreate reads both back (`readReferences`). **Auto Sort** closes gaps between slots (start and end frames stay) and moves the mentions along; a mention whose image is gone becomes `Image ?` and is warned about.

## Preset pictures (`src/assets/presets/<snippet name>.webp`)

One picture per starter preset, 384 px WebP. All are edits of one master picture (same person, clothes and place), so only the preset differs. Made on 2026-12-22 with `google/nano-banana-3/edit` at SpicyAPI. A new starter preset needs a file with its snippet name; without one, and for presets people write, the tile shows the prompt text (`PresetImage`).
