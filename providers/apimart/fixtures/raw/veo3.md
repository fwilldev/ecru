# VEO3 Video Generation

> - Asynchronous processing mode, returns task ID for subsequent queries

- Supports multiple generation modes including text-to-video and image-to-video
- Supports **4K** resolution output
- Generated video links are valid for 24 hours, please save them promptly

> [!NOTE]
>
> **Model name compatibility note**: This endpoint also accepts the aliases `veo3.1-fast-ext` (equivalent to `veo3.1-fast`), `veo3.1-quality-ext` (equivalent to `veo3.1-quality`), and `veo3.1-lite-ext` (equivalent to `veo3.1-lite`). Each alias is interchangeable with its model and produces identical results.

## Authorization

**Authorization** `string` _required_
All API endpoints require Bearer Token authentication
Get your API Key:
Visit the [API Key Management Page](https://apimart.ai/keys) to get your API Key
Add to the request header:

## Request Parameters

**model** `string` _required_ (default: veo3.1-fast)
Video generation model name
Available models:

- `veo3.1-fast` - Fast generation model, suitable for quick previews and iterations (compatible alias `veo3.1-fast-ext`)
- `veo3.1-quality` - High quality generation model, suitable for final production (compatible alias `veo3.1-quality-ext`)
- `veo3.1-lite` - Lightweight generation model, suitable for low-cost batch generation (compatible alias `veo3.1-lite-ext`)
  Example: `"veo3.1-fast"`

> [!NOTE]
>
> For backward compatibility, the aliases `veo3.1-fast-ext` (for `veo3.1-fast`), `veo3.1-quality-ext` (for `veo3.1-quality`) and `veo3.1-lite-ext` (for `veo3.1-lite`) remain usable.
> **nsfw\_check** `boolean` (default: false)
> Whether to run content moderation before submitting the video task.

- `true`: use `omni-moderation-latest` to review prompts and input images
- `false` or omitted: do not send a moderation request, adding no moderation cost or latency (default)
  **prompt** `string` _required_
  Text description for video generation
  **duration** `integer`
  Video duration in seconds
  Fixed value: `8` (VEO3 only supports 8 seconds duration)
  **aspect\_ratio** `string`
  Video aspect ratio
  Supported formats:
- `16:9` (Landscape)
- `9:16` (Portrait)
  **generation\_type** `string`
  Video generation type
  Supported types:
- `frame` - Frame-to-video (FL mode)
- `reference` - Reference image-to-video
  If not specified, defaults based on image count: 2 images for frame-to-video, 3 images for reference image-to-video
  **Note: `veo3.1-quality` model does not support `reference` mode**

> [!WARNING]
>
> `veo3.1-lite` model does not support this parameter, do not pass it
> **image\_urls** `array\<url\>`
> Array of reference image URLs for image-to-video generation
> Supports publicly accessible image URLs (http\:// or https\://)
> Example: `["https://example.com/image.jpg"]`
> **Limitations:**

- Maximum 3 images
- For frame-to-video mode: first image is the start frame, second image is the end frame
- Maximum file size: 10MB
- Supported formats: .jpeg, .jpg, .png, .webp

> [!WARNING]
>
> `veo3.1-lite` model does not support this parameter, do not pass it
> **resolution** `string`
> Video resolution
> Supported values:

- `720p` (Default)
- `1080p`
- `4k`
  **enable\_gif** `boolean`
  Enable GIF output format. Default: false
  Note: GIF and 1080p/4k resolution cannot be used simultaneously
  **official\_fallback** `boolean` (default: false)
  Whether to use official channel as fallback
- `false`: Do not use (default)
- `true`: Use official channel

> [!WARNING]
>
> `veo3.1-lite` model does not support this parameter, do not pass it

## Response

**code** `integer`
Response status code
**data** `array`
Response data array
**Properties**
**status** `string`
Task status

- `submitted` - Submitted
  **task\_id** `string`
  Unique task identifier
  This documentation is built and hosted on [Mintlify](https://mintlify.com), a developer documentation platform.
