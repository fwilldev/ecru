# Nano banana Pro Image Generation

> - Asynchronous processing mode, returns task ID for subsequent queries

- High-quality image generation, professional-grade image creation
- Generated image links are valid for 24 hours, please save them promptly

> [!NOTE]
>
> **Model name compatibility note**: This endpoint also accepts the alias `nano-banana-pro-ext`, which is equivalent to `gemini-3-pro-image-preview`. The two are interchangeable and produce identical results.

## Authorizations

**Authorization** `string` _required_
All APIs require authentication using Bearer Token
Get API Key:
Visit [API Key Management Page](https://apimart.ai/keys) to obtain your API Key
Add to request header:

## Body

**model** `string` _required_ (default: gemini-3-pro-image-preview)
Image generation model name
Supported models:

- `gemini-3-pro-image-preview` - Standard version (compatible alias `nano-banana-pro-ext`)
- `gemini-3-pro-image-preview-official` - Official version (compatible alias `nano-banana-pro`)
  Example: `"gemini-3-pro-image-preview"` or `"gemini-3-pro-image-preview-official"`

> [!NOTE]
>
> For backward compatibility, the aliases `nano-banana-pro-ext` (for `gemini-3-pro-image-preview`) and `nano-banana-pro` (for `gemini-3-pro-image-preview-official`) remain usable.
> **nsfw\_check** `boolean` (default: false)
> Whether to run content moderation before submitting the image task.

- `true`: use `omni-moderation-latest` to review prompts and input images
- `false` or omitted: do not send a moderation request, adding no moderation cost or latency (default)
  **prompt** `string` _required_
  Text description for image generation
  **size** `string`
  Image generation size
  Supported formats:
- Ratios: `auto`, `1:1`, `2:3`, `3:2`, `3:4`, `4:3`, `4:5`, `5:4`, `9:16`, `16:9`, `21:9`
  `nano-banana-pro` and `nano-banana-pro-ext` do not support `1:4`, `4:1`, `1:8`, or `8:1`.

> [!WARNING]
>
> For text-to-image, when `size` is `auto`, the default is `1:1` or `16:9`; for image-to-image, the aspect ratio follows the upstream response. We recommend specifying an aspect ratio.
> **n** `integer`
> Number of images to generate
> Range: 1
> Default: 1
> **⚠️ Note:** Must be a pure number (e.g. `1`), do not add quotes, otherwise it will error
> **resolution** `string`
> Output image resolution
> Supported values:

- `1K` - 1K resolution (default)
- `2K` - 2K resolution
- `4K` - 4K resolution
  **⚠️ Note:** Generating 4K images with base64 format takes longer processing time
  **official\_fallback** `boolean` (default: false)
  Whether to use the official channel fallback
- `false`: Do not use (default)
- `true`: Use official channel

> [!WARNING]
>
> When using the official channel (`gemini-3-pro-image-preview-official`), this parameter cannot be used.
> **image\_urls** `array`
> List of reference image URLs for image-to-image or image editing
> **💡 Quick Fill (Try it area):**

1. Click "+ Add an item" to add an image URL
2. Enter the complete image URL address or base64 data
   **Detailed field description**
   Each element in the array is a string, supporting two formats:
   **1. Complete image URL address**

- Publicly accessible image URL (http\:// or https\://)
- Example: `"https://example.com/image.jpg"`
  **2. Base64 encoded format**
- **Must use complete Data URI format**
- Format: `data:image/{format};base64,{base64data}`
- Supported image formats: jpeg, png, webp, etc.
- Example: `"data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABg..."`
- ⚠️ Note: Must include the `data:image/jpeg;base64,` prefix
  **Limitations:**
- Single image must not exceed 30MB
- Supported formats: .jpeg, .jpg, .png, .webp
  **Limit:** Maximum 14 images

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
