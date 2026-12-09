> For clean Markdown of any page, append .md to the page URL.
> For a complete documentation index, see https://docs.ltx.io/llms.txt.
> For AI client integration (Claude Code, Cursor, etc.), connect to the MCP server at https://docs.ltx.io/_mcp/server.

# Pricing

> Detailed pricing for LTX API video generation endpoints. Understand cost per second based on model, resolution, and endpoint type.

Video generation is billed per second of output video. Higher resolution and premium models have proportionally higher costs. For enterprise plans, please [contact our sales team](https://ltx.io/forms/ltx-contact-sales?placement=docs_pricing).

> **Note**
>
> With [automatic duration](/models/ltx-2-5#automatic-duration) you are charged for the length the model produces. On prepaid accounts, credits are held against the longest duration your resolution and frame rate allow until the job finishes, and the remainder is released then.

## Text-to-Video

Generate videos from text prompts. Pricing is based on the **duration of the generated video** in seconds. Available as [**v2/text-to-video**](/api-documentation/api-reference/async-video-generation/submit-text-to-video).

| Model            | Resolution                                                          | Cost per second |
| ---------------- | ------------------------------------------------------------------- | --------------- |
| **ltx-2-5-fast** | `1280x720` / `720x1280` / `720x720` / `1080x720` / `720x1080`       | \$0.09          |
|                  | `1920x1080` / `1080x1920` / `1080x1080` / `1620x1080` / `1080x1620` | \$0.13          |
|                  | `2560x1440` / `1440x2560` / `1440x1440` / `2160x1440` / `1440x2160` | \$0.19          |
|                  | `3840x2160` / `2160x3840` / `2160x2160` / `3240x2160` / `2160x3240` | \$0.30          |
| **ltx-2-5-pro**  | `1280x720` / `720x1280` / `720x720` / `1080x720` / `720x1080`       | \$0.12          |
|                  | `1920x1080` / `1080x1920` / `1080x1080` / `1620x1080` / `1080x1620` | \$0.17          |
|                  | `2560x1440` / `1440x2560` / `1440x1440` / `2160x1440` / `1440x2160` | \$0.25          |
|                  | `3840x2160` / `2160x3840` / `2160x2160` / `3240x2160` / `2160x3240` | \$0.39          |
| **ltx-2-3-fast** | `1280x720` / `720x1280`                                             | \$0.03          |
|                  | `1920x1080` / `1080x1920`                                           | \$0.06          |
|                  | `2560x1440` / `1440x2560`                                           | \$0.12          |
|                  | `3840x2160` / `2160x3840`                                           | \$0.24          |
| **ltx-2-3-pro**  | `1280x720` / `720x1280`                                             | \$0.04          |
|                  | `1920x1080` / `1080x1920`                                           | \$0.08          |
|                  | `2560x1440` / `1440x2560`                                           | \$0.16          |
|                  | `3840x2160` / `2160x3840`                                           | \$0.32          |

## Image-to-Video

Generate videos from an input image. Pricing is based on the **duration of the generated video** in seconds. Available as [**v2/image-to-video**](/api-documentation/api-reference/async-video-generation/submit-image-to-video).

| Model            | Resolution                                                          | Cost per second |
| ---------------- | ------------------------------------------------------------------- | --------------- |
| **ltx-2-5-fast** | `1280x720` / `720x1280` / `720x720` / `1080x720` / `720x1080`       | \$0.09          |
|                  | `1920x1080` / `1080x1920` / `1080x1080` / `1620x1080` / `1080x1620` | \$0.13          |
|                  | `2560x1440` / `1440x2560` / `1440x1440` / `2160x1440` / `1440x2160` | \$0.19          |
|                  | `3840x2160` / `2160x3840` / `2160x2160` / `3240x2160` / `2160x3240` | \$0.30          |
| **ltx-2-5-pro**  | `1280x720` / `720x1280` / `720x720` / `1080x720` / `720x1080`       | \$0.12          |
|                  | `1920x1080` / `1080x1920` / `1080x1080` / `1620x1080` / `1080x1620` | \$0.17          |
|                  | `2560x1440` / `1440x2560` / `1440x1440` / `2160x1440` / `1440x2160` | \$0.25          |
|                  | `3840x2160` / `2160x3840` / `2160x2160` / `3240x2160` / `2160x3240` | \$0.39          |
| **ltx-2-3-fast** | `1280x720` / `720x1280`                                             | \$0.03          |
|                  | `1920x1080` / `1080x1920`                                           | \$0.06          |
|                  | `2560x1440` / `1440x2560`                                           | \$0.12          |
|                  | `3840x2160` / `2160x3840`                                           | \$0.24          |
| **ltx-2-3-pro**  | `1280x720` / `720x1280`                                             | \$0.04          |
|                  | `1920x1080` / `1080x1920`                                           | \$0.08          |
|                  | `2560x1440` / `1440x2560`                                           | \$0.16          |
|                  | `3840x2160` / `2160x3840`                                           | \$0.32          |

## Audio-to-Video

Generate videos synchronized to audio input. Pricing is based on the **duration of the input audio** in seconds. Available as [**v2/audio-to-video**](/api-documentation/api-reference/async-video-generation/submit-audio-to-video).

| Model            | Resolution                                                          | Cost per second |
| ---------------- | ------------------------------------------------------------------- | --------------- |
| **ltx-2-5-fast** | `1280x720` / `720x1280` / `720x720` / `1080x720` / `720x1080`       | \$0.09          |
|                  | `1920x1080` / `1080x1920` / `1080x1080` / `1620x1080` / `1080x1620` | \$0.13          |
|                  | `2560x1440` / `1440x2560` / `1440x1440` / `2160x1440` / `1440x2160` | \$0.19          |
|                  | `3840x2160` / `2160x3840` / `2160x2160` / `3240x2160` / `2160x3240` | \$0.30          |
| **ltx-2-5-pro**  | `1280x720` / `720x1280` / `720x720` / `1080x720` / `720x1080`       | \$0.12          |
|                  | `1920x1080` / `1080x1920` / `1080x1080` / `1620x1080` / `1080x1620` | \$0.17          |
|                  | `2560x1440` / `1440x2560` / `1440x1440` / `2160x1440` / `1440x2160` | \$0.25          |
|                  | `3840x2160` / `2160x3840` / `2160x2160` / `3240x2160` / `2160x3240` | \$0.39          |
| **ltx-2-3-pro**  | `1280x720` / `720x1280`                                             | \$0.06          |
|                  | `1920x1080` / `1080x1920`                                           | \$0.10          |
|                  | `2560x1440` / `1440x2560`                                           | \$0.18          |
|                  | `3840x2160` / `2160x3840`                                           | \$0.34          |

## Retake (Video Editing)

Edit and regenerate portions of an existing video. Pricing is based on the **duration of the input video**. Available as [**v2/retake**](/api-documentation/api-reference/async-video-generation/submit-retake).

| Model           | Resolution                | Cost per second |
| --------------- | ------------------------- | --------------- |
| **ltx-2-3-pro** | `1920x1080` / `1080x1920` | \$0.10          |

## Extend (Video Extension)

Extend a video by generating additional frames at the beginning or end.
Pricing is based on the **duration of the extended portion** plus **context frames** from the input video, capped at a total of 505 billed frames. The resulting billed seconds depend on the input video's frame rate (\~21 seconds at 24fps). Available as [**v2/extend**](/api-documentation/api-reference/async-video-generation/submit-extend).

| Model           | Resolution                | Cost per second |
| --------------- | ------------------------- | --------------- |
| **ltx-2-3-pro** | `1920x1080` / `1080x1920` | \$0.10          |

## SDR to HDR

Convert SDR videos into HDR at the same resolution. Pricing is tiered by **input pixel count** — the input snaps to the smallest tier that can contain it. Billed per second of input video. Available as [**v2/video-to-video-hdr**](/api-documentation/api-reference/async-video-generation/submit-video-to-video-hdr).

| Input resolution tier              | Cost per second until Dec 31, 2026 | Cost per second from Jan 1, 2027 |
| ---------------------------------- | ---------------------------------- | -------------------------------- |
| Up to 1080p (≤ `1920×1080` pixels) | \$0.20                             | \$0.40                           |
| Up to 1440p (≤ `2560×1440` pixels) | \$0.40                             | \$0.80                           |
| Up to 4K (≤ `3840×2160` pixels)    | \$0.80                             | \$1.60                           |

## Video Translation

Rates for [video translation](/video-translation) are the same at every resolution. You pay per
second of your source video, and each request's total is rounded to the nearest cent.

| Request                                                                                                       | Mode                              | Cost                                                                       |
| ------------------------------------------------------------------------------------------------------------- | --------------------------------- | -------------------------------------------------------------------------- |
| [Translate a video](/api-documentation/api-reference/video-translation/submit-video-translation)              | `audio_only` or `audio_and_faces` | $0.025 per second (about $1.50 per minute) per successful target language  |
|                                                                                                               | `audio_and_full_video`            | $0.0667 per second (about $4.00 per minute) per successful target language |
| [Create a project](/api-documentation/api-reference/video-translation/create-video-translation-project)       | —                                 | \$0.10 per project, regardless of video length                             |
| [Create a transcript](/api-documentation/api-reference/video-translation/create-video-translation-transcript) | —                                 | $0.0075 per second (about $0.45 per minute)                                |
| [Generate a video](/api-documentation/api-reference/video-translation/generate-video-translation)             | `audio_only` or `audio_and_faces` | $0.0158 per second (about $0.95 per minute)                                |
|                                                                                                               | `audio_and_full_video`            | $0.0575 per second (about $3.45 per minute)                                |

The one-request translation price includes the project it creates. You pay only for successful jobs.

If you translate a 25-second video into Spanish and French in one request with the default
`audio_and_faces` mode, each successful language adds 62.5 cents ($0.025 × 25). If both succeed,
you pay $1.25. If only one succeeds, you pay 63 cents.

## Video Reframe

Reframe a video to a new resolution, filling in the missing areas with generated content. Pricing is tiered by output resolution and billed per second of input video. Available as [**v2/video-to-video-reframe**](/api-documentation/api-reference/async-video-generation/submit-video-to-video-reframe).

| Output resolution | Cost per second |
| ----------------- | --------------- |
| 720p              | \$0.10          |
| 1080p             | \$0.20          |

## Alpha Gen

Extract a grayscale alpha matte that separates a video's foreground from its background. Pricing is tiered by the input's **short side** (the smaller of width and height) and billed per second of input video. Inputs with a short side below 1080 pixels are billed at the 1080p tier. Available as [**v2/video-alpha-gen**](/api-documentation/api-reference/async-video-generation/submit-video-alpha-gen).

| Input short side  | Cost per second |
| ----------------- | --------------- |
| Up to 1080 pixels | \$0.10          |
| Up to 1440 pixels | \$0.25          |
| Up to 2160 pixels | \$1.00          |

## Video Upscale

Upscale a video to 1080p, 4K or 8K. Pricing is tiered by the output resolution you choose and billed per second of input video. Available as [**v2/video-upscale**](/api-documentation/api-reference/async-video-generation/submit-video-upscale).

| Output resolution | Cost per second |
| ----------------- | --------------- |
| 1080p             | \$0.08          |
| 4K                | \$0.30          |
| 8K                | \$1.20          |

## Video Compositing

Blend a foreground element into a shot. Pricing is tiered by the input's **short side** (the smaller of width and height) and billed per second of input video. Available as [**v2/video-compositing**](/api-documentation/api-reference/async-video-generation/submit-video-compositing).

| Input short side  | Cost per second |
| ----------------- | --------------- |
| Up to 720 pixels  | \$0.20          |
| Up to 1080 pixels | \$0.40          |
| Up to 1440 pixels | \$0.80          |
| Up to 2176 pixels | \$1.60          |

## Shot Edit

Carry changes from up to 10 edited stills across a shot. Pricing is tiered by the video's **short side** (the smaller of width and height) and billed per second of input video. Available as [**v2/video-shot-edit**](/api-documentation/api-reference/async-video-generation/submit-video-shot-edit).

| Video short side  | Cost per second |
| ----------------- | --------------- |
| Up to 720 pixels  | \$0.12          |
| Up to 1080 pixels | \$0.17          |
