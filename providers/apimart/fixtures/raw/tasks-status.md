> ## Documentation Index
>
> Fetch the complete documentation index at: https://docs.apimart.ai/llms.txt
> Use this file to discover all available pages before exploring further.

# Get Task Status

> - Query the execution status and result of an asynchronous task

- Real-time status updates and progress tracking
- Retrieve generation results when tasks are completed
- Error messages available in 10 languages (en/zh/ja/ko/ru/fr/de/id/pt/es)

```json 200 - Image Generation Task theme={null}
{
  "code": 200,
  "data": {
    "id": "task_01KA040M0HP1GJWBJYZMKX1XS1",
    "status": "completed",
    "cost": 0.15,
    "credits_cost": 1.5,
    "progress": 100,
    "result": {
      "images": [
        {
          "url": [
            "https://upload.apimart.ai/f/image/9998236911693428-e8d7441f-f7b4-4130-97ad-9ef8a0dde2ce-image_task_01KA0413RT2GGNZJ9GWQ4PXF2F_0.png"
          ],
          "expires_at": 1763174708
        }
      ]
    },
    "created": 1763088289,
    "completed": 1763088308,
    "estimated_time": 60,
    "actual_time": 19
  }
}
json 400 theme={null}
{
  "error": {
    "code": 400,
    "message": "Invalid task ID",
    "type": "invalid_request_error"
  }
}
json 401 theme={null}
{
  "error": {
    "code": 401,
    "message": "Invalid authentication credentials",
    "type": "authentication_error"
  }
}
json 402 theme={null}
{
  "error": {
    "code": 402,
    "message": "Insufficient balance. Please top up your account",
    "type": "payment_required"
  }
}
json 403 theme={null}
{
  "error": {
    "code": 403,
    "message": "Access forbidden. You don't have permission to access this resource",
    "type": "permission_error"
  }
}
json 429 theme={null}
{
  "error": {
    "code": 429,
    "message": "Rate limit exceeded. Please try again later",
    "type": "rate_limit_error"
  }
}
json 500 theme={null}
{
  "error": {
    "code": 500,
    "message": "Internal server error. Please try again later",
    "type": "server_error"
  }
}
json 502 theme={null}
{
  "error": {
    "code": 502,
    "message": "Bad gateway. The server is temporarily unavailable",
    "type": "bad_gateway"
  }
}
Authorization: Bearer YOUR_API_KEY
```

## Path parameters

**task\_id** `string` _required_
Task ID returned by the generation API

## Query parameters

**language** `string`
Language of `error.message` for failed tasks. Supported values:

- `en` - English
- `zh` - Simplified Chinese
- `ja` - Japanese
- `ko` - Korean
- `ru` - Russian
- `fr` - French
- `de` - German
- `id` - Indonesian
- `pt` - Portuguese
- `es` - Spanish
  Values are case-insensitive, and surrounding whitespace is trimmed. Use the two-letter codes above; regional tags such as `zh-CN`, `en-US`, and `pt-BR` are not recognized.
  This parameter only affects `error.message`. If omitted or set to an unsupported value, the original error message is returned.

## Response

**id** `string`
Unique task identifier
**status** `string`
Task status values:

- `pending` - Queued for processing
- `processing` - In progress
- `completed` - Finished successfully
- `failed` - Failed
- `cancelled` - Cancelled by user
  **cost** `number`
  Cost charged for this task
  **credits\_cost** `number`
  Credits charged for this task
  **progress** `integer`
  Task progress percentage (0–100)
  **result** `object`
  Task result, returned only when status is `completed`
  **Properties**
  **images** `array`
  Array of generated image objects (for image generation tasks)
  **videos** `array`
  Array of generated video objects (for video generation tasks)
  **created** `integer`
  Task creation timestamp
  **completed** `integer`
  Task completion timestamp (only present when completed)
  **estimated\_time** `integer`
  Estimated completion time in seconds
  **actual\_time** `integer`
  Actual completion time in seconds (only present when completed)
  **error** `object`
  Error details (only present when status is `failed`)
  **Properties**
  **code** `integer`
  Error code
  **message** `string`
  Error message
  **type** `string`
  Error type
  This documentation is built and hosted on [Mintlify](https://mintlify.com), a developer documentation platform.
