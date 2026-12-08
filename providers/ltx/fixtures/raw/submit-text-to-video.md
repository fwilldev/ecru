> For clean Markdown of any page, append .md to the page URL.
> For a complete documentation index, see https://docs.ltx.io/llms.txt.
> For AI client integration (Claude Code, Cursor, etc.), connect to the MCP server at https://docs.ltx.io/_mcp/server.

# Generate video from text

POST https://api.ltx.io/v2/text-to-video
Content-Type: application/json

Generate a video from a text prompt. Describe the scene, camera motion, and mood — the model returns a video with matching audio.

Responds immediately with the job `id` and `created_at` timestamp. Poll `GET /v2/text-to-video/{id}` until the status is `completed`, then download from `result.video_url`.

Requests that violate the content policy fail the job with `content_filtered_error`. An account without enough credit fails the same way, with `insufficient_funds_error`.

Billed per second of generated video. See [Pricing](/pricing).

Reference: https://docs.ltx.io/api-documentation/api-reference/async-video-generation/submit-text-to-video

## Authentication

- `Authorization` header (bearer token, required) — API key authentication

## Request

### Headers

- `Idempotency-Key` (string, optional) — A unique value per job, 1 to 255 characters, not counting quotes. Resending the request with the same Idempotency-Key returns the same job. See [Idempotent Requests](/idempotent-requests).

### Body (application/json)

This endpoint expects a TextToVideoRequest.

- `prompt` (string, required) — Text prompt describing the desired video content
- `model` (enum, required) — Model to use for generation. See [LTX-2.5](/models/ltx-2-5) and [LTX-2.3](/models/ltx-2-3) for details.
  - Allowed values: `ltx-2-3-fast`, `ltx-2-3-pro`, `ltx-2-5-fast`, `ltx-2-5-pro`
- `duration` (integer, required, nullable) — Video duration in seconds. See the support matrix for [LTX-2.5](/models/ltx-2-5#support-matrix) and [LTX-2.3](/models/ltx-2-3#support-matrix). Pass `null` to let `ltx-2-5-fast` or `ltx-2-5-pro` choose the length from your prompt — see [Automatic duration](/models/ltx-2-5#automatic-duration).
- `resolution` (string, required) — Output video resolution. See the resolution tables for [LTX-2.5](/models/ltx-2-5#resolutions) and [LTX-2.3](/models/ltx-2-3#resolutions).
- `fps` (integer, optional, default: 24) — Frame rate in frames per second. See the support matrix for [LTX-2.5](/models/ltx-2-5#support-matrix) and [LTX-2.3](/models/ltx-2-3#support-matrix).
- `generate_audio` (boolean, optional, default: true) — Generate audio for the video. When true, the generated video will include AI-generated audio matching the scene. When false, only silent video is generated.
- `camera_motion` (enum, optional) — Apply camera motion effects to the generated video.
  - Allowed values: `dolly_in`, `dolly_out`, `dolly_left`, `dolly_right`, `jib_up`, `jib_down`, `static`, `focus_shift`

## Response

### 202

Job submitted successfully

- `id` (string, required) — Unique job identifier. Use this to poll for status.
- `created_at` (datetime, required) — ISO 8601 timestamp of when the job was created.

## Errors

### 400 Bad Request Error

The request is invalid or malformed

- `type` (enum, required) — Response type indicator
  - Allowed values: `error`
- `error` (ErrorError, required)

### 401 Unauthorized Error

Authentication failed

- `type` (enum, required) — Response type indicator
  - Allowed values: `error`
- `error` (ErrorError, required)

### 413 Content Too Large Error

The request body exceeds 32 MB

- `type` (enum, required) — Response type indicator
  - Allowed values: `error`
- `error` (ErrorError, required)

### 422 Unprocessable Entity Error

The Idempotency-Key was already used with a different request

- `type` (enum, required) — Response type indicator
  - Allowed values: `error`
- `error` (ErrorError, required)

### 429 Too Many Requests Error

Queue limit exceeded

- `type` (enum, required) — Response type indicator
  - Allowed values: `error`
- `error` (ErrorError, required)

### 500 Internal Server Error

An unexpected error occurred

- `type` (enum, required) — Response type indicator
  - Allowed values: `error`
- `error` (ErrorError, required)

## Types

### ErrorError

- `type` (string, required) — Error type for programmatic handling
- `message` (string, required) — Human-readable error description

## Examples

**Request**

```json
{
  "prompt": "A majestic eagle soaring through clouds at sunset",
  "model": "ltx-2-5-pro",
  "duration": 8,
  "resolution": "1920x1080"
}
```

**SDK Code**

```typescript
const response = await fetch("https://api.ltx.io/v2/text-to-video", {
  method: "POST",
  headers: {
    Authorization: "Bearer YOUR_API_KEY",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    prompt: "A majestic eagle soaring through clouds at sunset",
    model: "ltx-2-5-pro",
    duration: 8,
    resolution: "1920x1080",
  }),
});
if (!response.ok) throw new Error(`Request failed: ${response.status}`);
const job: { id: string; created_at: string } = await response.json();
console.log(job.id); // Poll /v2/text-to-video/{id}; see /async-jobs.

```

```python
import requests

url = "https://api.ltx.io/v2/text-to-video"

payload = {
    "prompt": "A majestic eagle soaring through clouds at sunset",
    "model": "ltx-2-5-pro",
    "duration": 8,
    "resolution": "1920x1080"
}
headers = {
    "Authorization": "Bearer <token>",
    "Content-Type": "application/json"
}

response = requests.post(url, json=payload, headers=headers)

print(response.json())
```

```go
package main

import (
	"fmt"
	"strings"
	"net/http"
	"io"
)

func main() {

	url := "https://api.ltx.io/v2/text-to-video"

	payload := strings.NewReader("{\n  \"prompt\": \"A majestic eagle soaring through clouds at sunset\",\n  \"model\": \"ltx-2-5-pro\",\n  \"duration\": 8,\n  \"resolution\": \"1920x1080\"\n}")

	req, _ := http.NewRequest("POST", url, payload)

	req.Header.Add("Authorization", "Bearer <token>")
	req.Header.Add("Content-Type", "application/json")

	res, _ := http.DefaultClient.Do(req)

	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)

	fmt.Println(res)
	fmt.Println(string(body))

}
```

```java
import com.mashape.unirest.http.HttpResponse;
import com.mashape.unirest.http.Unirest;

HttpResponse<String> response = Unirest.post("https://api.ltx.io/v2/text-to-video")
  .header("Authorization", "Bearer <token>")
  .header("Content-Type", "application/json")
  .body("{\n  \"prompt\": \"A majestic eagle soaring through clouds at sunset\",\n  \"model\": \"ltx-2-5-pro\",\n  \"duration\": 8,\n  \"resolution\": \"1920x1080\"\n}")
  .asString();
```