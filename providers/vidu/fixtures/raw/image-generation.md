> ## Documentation Index
>
> Fetch the complete documentation index at: https://platform.vidu.com/docs/llms.txt
> Use this file to discover all available pages before exploring further.

# Image Generation

<a id="create-reference2image-1"></a>

## Create Image Generation Task

```
POST /ent/v2/reference2image
```

### Headers

| Name            | Type     | Required | Description                                                              |
| --------------- | -------- | -------- | ------------------------------------------------------------------------ |
| `Content-Type`  | `string` | Required | Data exchange format；Example: `Application/json`                        |
| `Authorization` | `string` | Required | Replace `{your api key}` with your token；Example: `Token{your api key}` |

### Body parameters

| Name           | Type      | Required | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------- | --------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`        | `string`  | Required | Model name Optional values: `viduq2`, `viduq1` `viduq2`: Supports text-to-image, image editing, and reference-to-image `viduq1`: Supports reference-to-image                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `images`       | `string`  | Optional | Image reference viduq2: Supports input of 0–7 images viduq1: Supports input of 1–7 images The model uses the subject in the images passed in this parameter as a reference, and generates a video with a subject consistent with the images. Note 1: Supports passing images as Base64 encoding or image URL (ensure it is accessible) Note 2: Images support png, jpeg, jpg, webp formats Note 3: Image pixel dimensions must not be smaller than 128*128, and the aspect ratio must be less than 1:4 or 4:1 Note 4: The size must not exceed 50M Note 5: Please note that the post body of the http request must not exceed 20MB, and the encoding must include an appropriate content type string, for base64,{base64_encode}normal；Example: `data:image/png`                                                               |
| `prompt`       | `string`  | Required | Text prompt Text description for video generation, must not exceed 2000 characters Note 1: The viduq2 model supports text-to-image; when using the viduq2 model without uploading any images, the model will use the text content of this parameter to generate an image                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `seed`         | `integer` | Optional | Random seed parameter If not passed or set to 0 by default, a random number will be used instead If manually set, the specified seed will be used                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `aspect_ratio` | `string`  | Optional | Aspect ratio parameter; different models support different ratios: `viduq1`: Default value `16:9`, optional values: `16:9`, `9:16`, `1:1`, `3:4`, `4:3` `viduq2`: Default value `16:9`, optional values as follows: `16:9`, `9:16`, `1:1`, `3:4`, `4:3`, `21:9`, `2:3`, `3:2` `auto`: Indicates the same aspect ratio as the first input image                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `resolution`   | `string`  | Optional | Resolution parameter; different models support different resolutions: `viduq1`: Default `1080p`, options: `1080p` `viduq2`: Default `1080p`, options: `1080p`, `2K`, `4K`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `payload`      | `string`  | Optional | Pass-through parameter No processing is done, only data transmission Note: **Maximum 1048576 characters**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `callback_url` | `string`  | Optional | Callback protocol You need to actively set `callback_url` when creating the task. The request method is POST. When the video generation task status changes, Vidu will send a callback request containing the latest task status to this address. The callback request content structure is consistent with the response body of the [Query Task API](https://platform.vidu.cn/docs/search-task-api) The "status" returned in the callback includes the following states: `processing` Task is processing `success` Task completed (callback sent up to three times if delivery fails) `failed` Task failed (callback sent up to three times if delivery fails) Vidu uses a callback signature algorithm for authentication. For details, see: [Callback Signature Algorithm](https://platform.vidu.cn/docs/callback-signature) |

### Request example

```shell
curl -X POST -H "Authorization: Token {your_api_key}" -H "Content-Type: application/json" -d '
{
    "model": "viduq2",
    "images":["your_image_url1","your_image_url2","your_image_url3"],
    "prompt": "your_prompt",
    "seed": 0,
    "aspect_ratio":"16:9",
    "resolution":"2K",
    "payload":"",
}' https://api.vidu.com/ent/v2/reference2image
```

### Response

#### 200 OK

| Name           | Type      | Required | Description                                                                                                                                                           |
| -------------- | --------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `task_id`      | `string`  | Optional | Task ID generated by Vidu                                                                                                                                             |
| `state`        | `string`  | Optional | Processing status Optional values: `created` Created successfully `queueing` Task queueing `processing` Task processing `success` Task succeeded `failed` Task failed |
| `model`        | `string`  | Optional | Model name used in this call                                                                                                                                          |
| `prompt`       | `string`  | Optional | Prompt parameter used in this call                                                                                                                                    |
| `images`       | `string`  | Optional | Image parameter used in this call                                                                                                                                     |
| `seed`         | `integer` | Optional | Random seed parameter used in this call                                                                                                                               |
| `aspect_ratio` | `string`  | Optional | Aspect ratio parameter used in this call                                                                                                                              |
| `resolution`   | `string`  | Optional | Resolution parameter used in this call                                                                                                                                |
| `callback_url` | `string`  | Optional | Callback parameter passed in this call                                                                                                                                |
| `payload`      | `string`  | Optional | Pass-through parameter passed in this call                                                                                                                            |
| `credits`      | `integer` | Optional | Number of credits consumed by this call                                                                                                                               |
| `created_at`   | `string`  | Optional | Task creation time                                                                                                                                                    |

```json
{
  "task_id": "your_task_id_here",
  "state": "created",
  "model": "viduq2",
  "images": ["your_image_url1", "your_image_url2", "your_image_url3"],
  "prompt": "your_prompt",
  "seed": 0,
  "aspect_ratio": "16:9",
  "resolution": "2K",
  "payload": "",
  "credits": 12,
  "created_at": "2025-08-07T09:53:22.083033428Z"
}
```

<a id="get-creations-2"></a>

## Query Video Creations

```
GET /ent/v2/tasks/{id}/creations
```

### Headers

| Name            | Type     | Required | Description                                                             |
| --------------- | -------- | -------- | ----------------------------------------------------------------------- |
| `Authorization` | `string` | Required | Replace {your api key} with your token；Example: `Token {your api key}` |

### Path parameters

| Name | Type     | Required | Description                                                            |
| ---- | -------- | -------- | ---------------------------------------------------------------------- |
| `id` | `string` | Required | Task ID, returned upon successful creation by the create task endpoint |

### Request example

```shell
curl -X GET -H "Authorization: Token {your_api_key}" https://api.vidu.com/ent/v2/tasks/{your_id}/creations
```

### Response

#### 200 OK

| Name                | Type      | Required | Description                                                                                                                                                 |
| ------------------- | --------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                | `string`  | Optional | Task ID                                                                                                                                                     |
| `state`             | `string`  | Optional | Processing status Optional values: created Created successfully queueing Task queueing processing Task processing success Task succeeded failed Task failed |
| `err_code`          | `string`  | Optional | Error code, see the error code table for details                                                                                                            |
| `credits`           | `integer` | Optional | Number of credits consumed by this task, unit: credits                                                                                                      |
| `payload`           | `string`  | Optional | Pass-through parameter passed in this task call                                                                                                             |
| `bgm`               | `boolean` | Optional | Whether bgm is used in this task call                                                                                                                       |
| `off_peak`          | `boolean` | Optional | Whether off-peak mode is used in this task call                                                                                                             |
| `creations`         | `array`   | Optional | Creation results                                                                                                                                            |
| ↳ `id`              | `string`  | Optional | Creation ID, used to identify different creations                                                                                                           |
| ↳ `url`             | `string`  | Optional | Creation URL, valid for 24 hours                                                                                                                            |
| ↳ `cover_url`       | `string`  | Optional | Creation cover image, valid for 24 hours                                                                                                                    |
| ↳ `watermarked_url` | `string`  | Optional | Watermarked creation URL, valid for 24 hours                                                                                                                |

```json
{
  "id": "your_task_id",
  "state": "success",
  "err_code": "",
  "credits": 4,
  "payload": "",
  "creations": [
    {
      "id": "your_creations_id",
      "url": "your_generated_results_url",
      "cover_url": "your_generated_results_cover_url",
      "watermarked_url": "your_generated_results_watermarked_url"
    }
  ]
}
```
