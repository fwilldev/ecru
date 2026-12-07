# MiniMax H3

Source: https://docs.novita.ai/api-reference/model-apis-minimax-h3

Submit async MiniMax H3 or H3-Max video generation, video regeneration, and H3-Context-IR prompt tasks, then poll one query endpoint for results and usage.

`POST https://api.novita.ai/v3/minimax-en/v2/video_generation`

The parameters and usage align with the official documentation. For detailed parameters, refer directly to the official documentation.

## 1. Overview

This document describes how to call the MiniMax H3 (overseas edition) native video generation protocol, including request parameters, task queries, and billing rules.

MiniMax H3 is an asynchronous video generation endpoint: after a task is submitted, a task ID is returned, and the client obtains the task status through the query endpoint. Once the task succeeds, `content.url` in the response is the address of the generated result.

The parameters and usage align with the official documentation. For detailed parameters, refer directly to the official documentation.

### 1.1 Endpoints

The overseas edition of MiniMax H3 includes three capabilities. Each has its own creation endpoint, and they share a single query endpoint:

| Capability         | Create task                                 |
| ------------------ | ------------------------------------------- |
| Video generation   | `POST /v3/minimax-en/v2/video_generation`   |
| Video regeneration | `POST /v3/minimax-en/v2/video_regeneration` |
| H3-Context-IR      | `POST /v3/minimax-en/v2/h3_context_ir`      |

All three capabilities share the same query endpoint:

```text theme={"system"}
GET https://{api_domain}/v3/minimax-en/v2/query/video_generation/{task_id}
```

Here `{api_domain}` is the API domain provided to you by the platform, and `{task_id}` is the task ID returned by the creation endpoint. `task.task_type` in the query response distinguishes the capability (`generation`, `regeneration`, or `h3_context_ir`).

### 1.2 Authentication

All requests must carry the platform API Key; POST requests that create tasks must also specify the JSON content type:

```text theme={"system"}
Authorization: Bearer <YOUR_API_KEY>
Content-Type: application/json
```

### 1.3 Supported models

The `model` in the request body determines which model is used. Available values are as follows:

| Model          | Supported resolutions | Input billing                                                                                                     |
| -------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------- |
| MiniMax-H3     | 768P, 2K              | The first 5 input images are free, and any excess is billed per image; reference video input is billed per second |
| MiniMax-H3-Max | 480P, 768P            | The first 2 input images are free, and any excess is billed per image; reference video input is billed per second |

The two models share the same endpoint addresses, authentication method, request structure, and query structure. They differ only in the `model` value, the supported resolutions, and the number of free input images.

### 1.4 Billing

MiniMax H3 is billed by actual generation usage, and no fee is deducted in advance when a task is submitted:

| Usage                  | Billing unit                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Input images           | The first 5 images of MiniMax-H3 and the first 2 images of MiniMax-H3-Max are free; the excess is billed per image |
| Reference video input  | Seconds, tiered by output resolution                                                                               |
| Generated video output | Seconds, tiered by output resolution                                                                               |

MiniMax-H3 uses different price tiers for 768P / 2K, and MiniMax-H3-Max uses different price tiers for 480P / 768P. The exact unit price depends on the overseas-edition entry on the pricing page of your platform. Failed or cancelled tasks do not incur a successful-generation fee.

### 1.5 Billing and usage field mapping

After each successful generation, the response's `usage` returns the usage of this request. The fee depends only on the seconds / image count in it, priced in tiers by video resolution (768P / 2K for H3, 480P / 768P for H3-Max); token-related fields do not participate in billing. The table below uses MiniMax-H3 as an example and explains each field; the rules for MiniMax-H3-Max are the same, except that the number of free input images is 2. The fields are explained as follows:

| `usage` field       | Meaning                                          | Billed                         | Billing rule                                                                                                                             |
| ------------------- | ------------------------------------------------ | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `output_seconds`    | Output duration of the generated video (seconds) | ✅ Billed                      | Resolution unit price × `output_seconds`                                                                                                 |
| `input_seconds`     | Input video duration (seconds)                   | ✅ Billed (not charged when 0) | Resolution unit price × `input_seconds`                                                                                                  |
| `input_image_count` | Number of input images                           | ✅ Excess billed               | First 5 free for H3: (`input_image_count` − 5) × image unit price; first 2 free for H3-Max: (`input_image_count` − 2) × image unit price |
| `total_seconds`     | = `input_seconds` + `output_seconds`             | ❌ Not billed                  | For aggregate verification only                                                                                                          |
| `total_tokens`      | Token statistics returned by the upstream        | ❌ Not billed                  | For reference only; not used for billing                                                                                                 |
| `prompt_tokens`     | Same as above                                    | ❌ Not billed                  | For reference only                                                                                                                       |
| `completion_tokens` | Same as above                                    | ❌ Not billed                  | For reference only                                                                                                                       |

Billing formula: fee per item = resolution unit price × usage; fee for this request = sum of all billed items. The video resolution can be viewed in the `task.resolution` field of the query response. Settlement is done once after the task succeeds; failed or cancelled tasks are not billed.

## 2. Create a video generation task

### 2.1 Request example: text-to-video

Text-to-video requires a text prompt and a non-adaptive aspect ratio:

```bash theme={"system"}
curl -X POST 'https://{api_domain}/v3/minimax-en/v2/video_generation' \
  -H 'Authorization: Bearer <YOUR_API_KEY>' \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "MiniMax-H3",
    "content": [
      {
        "type": "text",
        "text": "A cinematic product video in a clean studio"
      }
    ],
    "resolution": "768P",
    "duration": 4,
    "ratio": "16:9"
  }'
```

### 2.2 Request example: first-frame-to-video

```bash theme={"system"}
curl -X POST 'https://{api_domain}/v3/minimax-en/v2/video_generation' \
  -H 'Authorization: Bearer <YOUR_API_KEY>' \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "MiniMax-H3",
    "content": [
      {
        "type": "text",
        "text": "Animate the subject naturally and keep the composition stable"
      },
      {
        "type": "image_url",
        "image_url": {
          "url": "https://your-cdn.example.com/first-frame.png"
        },
        "role": "first_frame"
      }
    ],
    "resolution": "768P",
    "duration": 4,
    "ratio": "adaptive"
  }'
```

You can also pass a single image without a `role`, in which case it is treated as the first frame.

### 2.3 Request example: reference-material-to-video

Reference images, videos, and audio use their corresponding roles:

```bash theme={"system"}
curl -X POST 'https://{api_domain}/v3/minimax-en/v2/video_generation' \
  -H 'Authorization: Bearer <YOUR_API_KEY>' \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "MiniMax-H3",
    "content": [
      {
        "type": "text",
        "text": "Create a product demonstration while preserving the reference style"
      },
      {
        "type": "image_url",
        "image_url": {
          "url": "https://your-cdn.example.com/product.png"
        },
        "role": "reference_image"
      },
      {
        "type": "video_url",
        "video_url": {
          "url": "https://your-cdn.example.com/reference.mp4"
        },
        "role": "reference_video"
      },
      {
        "type": "audio_url",
        "audio_url": {
          "url": "https://your-cdn.example.com/reference.mp3"
        },
        "role": "reference_audio"
      }
    ],
    "resolution": "2K",
    "duration": 6,
    "ratio": "16:9"
  }'
```

### 2.4 Request fields

| Field                     | Type    | Required                   | Description                                                                                                                                                   |
| ------------------------- | ------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`                   | string  | Yes                        | `MiniMax-H3` or `MiniMax-H3-Max`                                                                                                                              |
| `content`                 | array   | Yes                        | Multimodal input list; every request must contain one non-empty `text` item                                                                                   |
| `content[].type`          | string  | Yes                        | `text`, `image_url`, `video_url`, or `audio_url`                                                                                                              |
| `content[].text`          | string  | Required for text items    | Non-empty prompt; each text item supports up to 7000 characters                                                                                               |
| `content[].image_url.url` | string  | Required for image items   | Public URL, `mm_file://{file_id}`, or an image Base64 data URI                                                                                                |
| `content[].video_url.url` | string  | Required for video items   | Public URL, `mm_file://{file_id}`, or an MP4 Base64 data URI                                                                                                  |
| `content[].audio_url.url` | string  | Required for audio items   | Public URL, `mm_file://{file_id}`, or an audio Base64 data URI                                                                                                |
| `content[].role`          | string  | Required by scenario       | `first_frame`, `last_frame`, `reference_image`, `reference_video`, or `reference_audio`; a single image without a `role` is treated as the first frame        |
| `resolution`              | string  | Yes                        | Minimax-H3: `768P` or `2K`; Minimax-H3-Max: `480P` or `768P`                                                                                                  |
| `duration`                | integer | Yes                        | Minimax-H3: an integer from 4 to 15 seconds; Minimax-H3-Max: an integer from 5 to 15 seconds                                                                  |
| `ratio`                   | string  | Required for text-to-video | `adaptive`, `21:9`, `16:9`, `4:3`, `1:1`, `3:4`, or `9:16`; `adaptive` is not available for text-to-video, and image-to-video is always handled as `adaptive` |
| `callback_url`            | string  | No                         | Task status callback address; on first configuration, the `challenge` in the verification request must be returned unchanged within 3 seconds                 |

### 2.5 Content combination rules

| Rule                                     | Restriction                                                                                                                                                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text                                     | Every request must contain one non-empty text prompt; each text item supports up to 7000 characters                                                                                                     |
| First frame / last frame                 | At most 1 first frame and at most 1 last frame; first frame only, last frame only, and first + last frame combinations are supported                                                                    |
| Reference images                         | At most 9, using `role=reference_image`                                                                                                                                                                 |
| Reference videos                         | At most 3, using `role=reference_video`; each segment is 2 to 15 seconds, and the total duration must not exceed 15 seconds                                                                             |
| Reference audio                          | At most 3, using `role=reference_audio`; each segment is 2 to 15 seconds, and the total duration must not exceed 15 seconds; it can be the only type of reference material submitted together with text |
| Material mode                            | The first-frame/last-frame mode cannot be mixed with the `reference_image`, `reference_video`, or `reference_audio` modes                                                                               |
| Text-to-video aspect ratio               | `ratio` must be provided and cannot be `adaptive`                                                                                                                                                       |
| Image-to-video aspect ratio              | Determined by the input image and always handled as `adaptive`; other valid values passed in are ignored                                                                                                |
| Reference-material-to-video aspect ratio | `ratio` may be omitted, defaulting to `adaptive`; a specific aspect ratio may also be specified                                                                                                         |
| Callback                                 | `callback_url` is supported; status values are `queued`, `running`, `succeeded`, `failed`, `cancelled`                                                                                                  |

### 2.6 Input material limits

The total size of a single request body must not exceed 64 MB. Base64 increases the data size by about 33%, so larger materials should preferentially use a public URL or `mm_file://{file_id}`.

| Material        | Format                                                                | Per-file limit     | Quantity, duration, and dimension limits                                                                                                                                    |
| --------------- | --------------------------------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Image           | JPG, JPEG, PNG, WEBP, HEIC, HEIF                                      | No more than 30 MB | Width and height both 256 to 5760 px; aspect ratio 0.4 to 2.5; at most 1 first frame, at most 1 last frame, and at most 9 reference images                                  |
| Reference video | MP4, MOV; video codec H.264/AVC or H.265/HEVC; audio codec AAC or MP3 | No more than 50 MB | At most 3; each segment 2 to 15 seconds, total duration no more than 15 seconds; width and height both 256 to 5760 px; aspect ratio 0.4 to 2.5; frame rate 23.976 to 60 fps |
| Reference audio | WAV, MP3                                                              | No more than 15 MB | At most 3; each segment 2 to 15 seconds, total duration no more than 15 seconds                                                                                             |

### 2.7 Create response

A successful creation returns a task ID:

```json theme={"system"}
{
  "task_id": "427916141998479"
}
```

Please save this ID and use it to call the query endpoint. The task ID is the only identifier for subsequently querying the task status and obtaining the result.

## 3. Query task

### 3.1 Query example

```bash theme={"system"}
curl -X GET 'https://{api_domain}/v3/minimax-en/v2/query/video_generation/427916141998479' \
  -H 'Authorization: Bearer <YOUR_API_KEY>'
```
