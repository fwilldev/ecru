# Kling v3 Video Generation

> - Async processing mode, returns task ID for subsequent queries

- Supports text-to-video, image-to-video (first frame/first-last frame control)
- Supports standard mode (720P), professional mode (1080P), and 4K mode
- Supports video durations from 3 to 15 seconds
- Supports generating videos with audio

## Authorization

**Authorization** `string` _required_
All API endpoints require Bearer Token authentication
Get your API Key:
Visit the [API Key Management Page](https://apimart.ai/keys) to get your API Key
Add it to the request header:

## Request Parameters

**model** `string` _required_
Video generation model name
Supported models:

- `kling-v3` - Kling v3 (recommended)
  **nsfw\_check** `boolean` (default: false)
  Whether to run content moderation before submitting the video task.
- `true`: use `omni-moderation-latest` to review prompts and input images
- `false` or omitted: do not send a moderation request, adding no moderation cost or latency (default)
  **prompt** `string` _required_
  Text prompt
  Describe scenes, actions, styles in detail for better generation results. English prompts are recommended.
  Example: `"a golden retriever running on the beach, sunset, cinematic"`
  **negative\_prompt** `string`
  Negative prompt to exclude unwanted content
  Example: `"blurry, low quality, distorted"`
  **mode** `string` (default: std)
  Generation mode
  Options:
- `std` - Standard mode (720P)
- `pro` - Professional mode (1080P)
- `4k` - 4K mode
  Default: `std`
  **duration** `integer` (default: 5)
  Default: `5`
  Video duration (seconds)
  Range: 3-15 (minimum 3 seconds, maximum 15 seconds)
  **⚠️ Note:** Must be a plain number (e.g. `6`), do not add quotes, otherwise an error will occur
  **aspect\_ratio** `string` (default: 16:9)
  Video aspect ratio
  Options:
- `16:9` - Landscape
- `9:16` - Portrait
- `1:1` - Square
  Default: `16:9`
  **image\_urls** `array\<url\>`
  When using `element_list`, you must provide at least 1 image via `image_urls`.
  Image URL array for image-to-video generation
- Pass **1 image**: used as first frame
- Pass **2 images**: automatically assigned as first frame + last frame
  Maximum 2 images supported
  Example: `["https://example.com/first.jpg"]`

> [!WARNING]
>
> - Maximum 2 images supported
> - Image URLs must be publicly accessible without hotlink protection
> - In image-to-video mode, `aspect_ratio` may be overridden by the actual image ratio
>   **watermark** `boolean`
>   Whether to add watermark
>   **audio** `boolean` (default: false)
>   Whether to generate video with audio
>   **multi\_shot** `boolean` (default: false)
>   Whether to enable multi-shot mode.

- `true`
- `false`
  **shot\_type** `string`
  Shot split method: `customize` / `intelligence`.
  Required when `multi_shot=true`.
  **multi\_prompt** `array\<object\>`
  Per-shot information, such as prompt and duration.
  Define shot order, prompt, and duration via `index`, `prompt`, and `duration`.
- Supports 1 to 6 shots
- Maximum content length per shot is 512
- Each shot duration must be >= 1 and cannot exceed total task duration
- Sum of all shot durations must equal top-level `duration`
  Format:
  Required when `multi_shot=true` and `shot_type=customize`.
  **element\_list** `array\<object\>`
  When using `element_list`, you must provide at least 1 image via `image_urls`.

> [!WARNING]
>
> If no image is provided via `image_urls`, the element information in `element_list` may not take effect. `element_input_urls` defines subject reference images and cannot replace `image_urls`.
> Reference subject list, up to 3 subjects.

- Create on the fly via `name`, `description`, `element_input_urls`
  Example:
  Notes:
- `name`, `description`, and `element_input_urls` are required for on-the-fly creation
- `element_input_urls`: 2-4 images per subject (first as frontal image, rest as references)
- Reference elements in `prompt` with `@name`, e.g. `"@element_dog chasing @element_cat on grass"`

### Parameter Constraints

- `mode=4k` is supported for `kling-v3`
- `image_urls` supports up to 2 images (1 first frame, 2 first+last frames)
- When using `element_list`, you must provide at least 1 image via `image_urls`.
- Last-frame-only input is invalid (must include first frame)
- When `multi_shot=true`, top-level `prompt` can be omitted
- `multi_prompt` supports up to 6 shots, and `index` must start from 1 and be continuous

## Feature Support Matrix

| Type           | Feature     | std 5s | std 10s | std 15s | pro 5s | pro 10s |
| -------------- | ----------- | ------ | ------- | ------- | ------ | ------- |
| Text-to-Video  | Generation  | ✅     | ✅      | ✅      | ✅     | ✅      |
| Image-to-Video | Generation  | ✅     | ✅      | ✅      | ✅     | ✅      |
| Image-to-Video | First Frame | ✅     | ✅      | ✅      | ✅     | ✅      |
| Image-to-Video | Last Frame  | ✅     | ✅      | ✅      | ✅     | ✅      |

## Text-to-Video vs Image-to-Video

The system automatically determines the mode based on whether `image_urls` is provided: no images means text-to-video, with images means image-to-video.

| Parameter         | Text-to-Video      | Image-to-Video                      |
| ----------------- | ------------------ | ----------------------------------- |
| `prompt`          | ✅ Required        | ✅ Required                         |
| `image_urls`      | ❌ Not used        | ✅ Required (1-2 images)            |
| `negative_prompt` | ✅ Optional        | ✅ Optional                         |
| `mode`            | ✅ Optional        | ✅ Optional                         |
| `duration`        | ✅ Optional (3-15) | ✅ Optional (3-15)                  |
| `aspect_ratio`    | ✅ Optional        | ⚠️ May be overridden by image ratio |
| `watermark`       | ✅ Optional        | ✅ Optional                         |
| `audio`           | ✅ Optional        | ✅ Optional                         |

## Response

**code** `integer`
Response status code, 200 on success
**data** `array`
Response data array
**Array Elements**
**status** `string`
Task status, `submitted` when initially submitted
**task\_id** `string`
Unique task identifier for querying task status and results

## Use Cases

### Case 1: Text-to-Video (Standard Mode)

### Case 2: Text-to-Video (Pro Mode + Negative Prompt)

### Case 3: Text-to-Video (15 seconds)

### Case 4: Image-to-Video (First Frame)

### Case 5: Image-to-Video (First + Last Frame Control)

### Case 6: Generate Video with Audio

### Case 7: Multi-Shot Storyboard (`customize`, 15 seconds, portrait with audio)

> [!NOTE]
>
> **Query Task Results**
>
> Video generation is an async task that returns a `task_id` upon submission. Use the [Get Task Status](https://docs.apimart.ai/en/api-reference/tasks/status.md) endpoint to query generation progress and results.
> This documentation is built and hosted on [Mintlify](https://mintlify.com), a developer documentation platform.
