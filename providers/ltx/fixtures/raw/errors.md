> For clean Markdown of any page, append .md to the page URL.
> For a complete documentation index, see https://docs.ltx.io/llms.txt.
> For AI client integration (Claude Code, Cursor, etc.), connect to the MCP server at https://docs.ltx.io/_mcp/server.

# Error Handling

> Learn how LTX communicates errors and how to handle them gracefully. Includes error codes, response examples, and best practices.

Every error has a `type` you can branch on in code and a human-readable `message`. This page lists each type, where it can appear, and which ones are safe to retry.

## Error response format

Errors use this structure:

```json
{
  "type": "error",
  "error": {
    "type": "error_type",
    "message": "Human-readable error message"
  }
}
```

The same `{ type, message }` shape surfaces in two places:

- **[HTTP errors](#http-errors):** in the response body of a failed `POST` or `GET` request.
- **[Job failures](#job-failures):** in the `error` field of a job with `status: "failed"`.

## HTTP errors

| Status | Error type                 | Description                                                                                                                  |
| ------ | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 400    | `invalid_request_error`    | Invalid request parameters.                                                                                                  |
| 401    | `authentication_error`     | API key missing or invalid.                                                                                                  |
| 402    | `insufficient_funds_error` | Not enough credits to request an upload URL from `POST /v1/upload`. See [Pricing](/pricing).                                 |
| 404    | `not_found_error`          | The job, project or transcript doesn't exist or has expired.                                                                 |
| 413    | `request_too_large_error`  | Request body exceeds 32 MB. See [Input Formats](/input-formats).                                                             |
| 422    | `idempotency_error`        | The `Idempotency-Key` was already used with a different request. See [Idempotent Requests](/idempotent-requests#key-errors). |
| 429    | `rate_limit_error`         | Queue limit exceeded. See [Concurrency and Queue Limits](/rate-limits). [Retryable](#retry-guidance)                         |
| 500    | `api_error`                | Unexpected server error. [Retryable](#retry-guidance)                                                                        |

## Job failures

If a job fails after you submit it, polling it still returns `200`. The job's `status` is `"failed"`, and its `error` field says why:

```json
{
  "id": "a1b2c3d4e5f67890abcdef1234567890",
  "status": "failed",
  "created_at": "2026-01-15T10:00:00.000Z",
  "completed_at": "2026-01-15T10:02:30.000Z",
  "error": {
    "type": "content_filtered_error",
    "message": "Content filtered due to policy restrictions"
  }
}
```

A failed job can't be resumed; to retry, submit the request again. If you send an [`Idempotency-Key`](/idempotent-requests), use a new one.

| Error type                  | Description                                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `invalid_request_error`     | The input failed checks that run with the job, for example media that can't be decoded or exceeds a limit. `message` has the details. |
| `insufficient_funds_error`  | Not enough credits to run the job. See [Pricing](/pricing).                                                                           |
| `not_found_error`           | A video translation project or transcript is missing or has expired.                                                                  |
| `content_filtered_error`    | Content rejected by safety filters.                                                                                                   |
| `api_error`                 | Unexpected server error. [Retryable](#retry-guidance)                                                                                 |
| `service_unavailable_error` | An input file couldn't be fetched from [Cloud Storage](/input-formats#cloud-storage-upload). [Retryable](#retry-guidance)             |
| `overloaded_error`          | No capacity to run the job in time. [Retryable](#retry-guidance)                                                                      |
| `request_timeout_error`     | The request exceeded its processing time limit. [Retryable](#retry-guidance)                                                          |

## Retry guidance

For retryable errors, use exponential backoff with jitter — a random delay of up to 50% of your backoff interval prevents thundering-herd retries. On `429`, honor the `Retry-After` header if present. When a `POST` you sent with an `Idempotency-Key` times out or returns a `5xx`, retry it with the same key, so the retry can't create a second job. After a job fails, use a new key.
