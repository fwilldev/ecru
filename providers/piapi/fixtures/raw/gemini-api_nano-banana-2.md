# Nano Banana 2

## OpenAPI Specification

````yaml
openapi: 3.0.1
info:
  title: ""
  description: ""
  version: 1.0.0
paths:
  /api/v1/task:
    post:
      summary: Nano Banana 2
      deprecated: false
      description: >
        Nano Banana 2 and Nano Banana 2.1 support text-to-image generation and
        image editing through the same task API.


        Set `model` to `gemini` and select the version using `task_type`:

        - `nano-banana-2`: Nano Banana 2.

        - `nano-banana-2.1`: Nano Banana 2.1. It accepts the same input fields
        as Nano Banana 2.


        ### Pricing


        | Task type | 1K | 2K | 4K |

        | --- | --- | --- | --- |

        | `nano-banana-2` | \$0.06/image | \$0.08/image | \$0.12/image |

        | `nano-banana-2.1` | \$0.03/image | \$0.04/image | \$0.09/image |


        ### Usage


        Send a non-empty `prompt`. To edit an image, also provide publicly
        accessible HTTP(S) URLs in `image_urls`.


        The input fields are `prompt`, `image_urls`, `output_format`,
        `aspect_ratio`, and `resolution`. Resolution defaults to `1K`. For
        text-to-image, the default aspect ratio is `16:9`; for editing, omitting
        the aspect ratio follows the reference image.


        `output_format` accepts `jpg`, `png`, or `webp` and defaults to `png`.
        The returned file format may differ from this preference; inspect the
        image URL or Content-Type. No format conversion is guaranteed.


        Task creation is asynchronous. Poll `GET /api/v1/task/{task_id}` until
        the task reaches a terminal status. Successful tasks return images in
        `output.image_urls`.


        ### Nano Banana 2.1 request


        ```json

        {
          "model": "gemini",
          "task_type": "nano-banana-2.1",
          "input": {
            "prompt": "A red apple on a white table, photorealistic",
            "aspect_ratio": "1:1",
            "resolution": "1K",
            "output_format": "jpg"
          }
        }

        ```
      operationId: gemini/nano-banana-2
      tags:
        - Endpoints/Gemini
      parameters:
        - name: X-API-Key
          in: header
          description: Your API KEY used for request authorization
          required: true
          example: ""
          schema:
            type: string
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                model:
                  type: string
                  description: the model name, should be 'gemini'
                  enum:
                    - gemini
                task_type:
                  type: string
                  description: Select nano-banana-2 or nano-banana-2.1.
                  enum:
                    - nano-banana-2
                    - nano-banana-2.1
                  x-apidog-enum:
                    - value: nano-banana-2
                      name: Nano Banana 2
                      description: Nano Banana 2
                    - value: nano-banana-2.1
                      name: Nano Banana 2.1
                      description: Nano Banana 2.1
                input:
                  type: object
                  properties:
                    prompt:
                      type: string
                      description: The prompt for image generation or editing.
                    image_urls:
                      type: array
                      items:
                        type: string
                      description: List of URLs of input images for editing, max 14 images.
                    output_format:
                      type: string
                      enum:
                        - jpg
                        - png
                        - webp
                      default: png
                      description: >-
                        Preferred image format. The returned file format may
                        differ; no conversion is guaranteed.
                    aspect_ratio:
                      type: string
                      enum:
                        - "1:1"
                        - "16:9"
                        - "9:16"
                        - "4:3"
                        - "3:4"
                        - "21:9"
                        - "3:2"
                        - "2:3"
                        - "5:4"
                        - "4:5"
                        - "1:4"
                        - "1:8"
                        - "4:1"
                        - "8:1"
                      description: >-
                        Aspect ratio of output image. For text-to-image, default
                        is "16:9". For image-to-image, default is to match input
                        image aspect ratio.
                    resolution:
                      type: string
                      enum:
                        - 1K
                        - 2K
                        - 4K
                      default: 1K
                      description: Resolution of the output image.
                  required:
                    - prompt
                  description: the input param of the task
                  x-apidog-orders:
                    - prompt
                    - image_urls
                    - output_format
                    - aspect_ratio
                    - resolution
                config:
                  type: object
                  properties:
                    webhook_config:
                      type: object
                      properties:
                        endpoint:
                          type: string
                        secret:
                          type: string
                      description: >-
                        Webhook provides timely task notifications. Check [PiAPI
                        webhook](/docs/unified-webhook) for detail.
                      x-apidog-orders:
                        - endpoint
                        - secret
                    service_mode:
                      type: string
                      description: >
                        This allows users to choose whether this specific task
                        will get processed under PAYG or HYA mode. If
                        unspecified, then this task will get processed under
                        whatever mode (PAYG or HYA)
                         the user chose on the workspace setting of your account.
                        - `public` means this task will be processed under PAYG
                        mode.

                        - `private` means this task will be processed under HYA
                        mode.
                      enum:
                        - public
                        - private
                  x-apidog-orders:
                    - webhook_config
                    - service_mode
              required:
                - model
                - task_type
                - input
              x-apidog-orders:
                - model
                - task_type
                - input
                - config
            examples:
              "1":
                value:
                  model: gemini
                  task_type: nano-banana-2
                  input:
                    prompt: A red apple on a white table, photorealistic
                    output_format: jpg
                    aspect_ratio: "1:1"
                    resolution: 1K
                  config:
                    webhook_config:
                      endpoint: ""
                      secret: ""
                summary: Nano Banana 2
              Nano Banana 2.1:
                value:
                  model: gemini
                  task_type: nano-banana-2.1
                  input:
                    prompt: A red apple on a white table, photorealistic
                    output_format: jpg
                    aspect_ratio: "1:1"
                    resolution: 1K
                  config:
                    webhook_config:
                      endpoint: ""
                      secret: ""
                summary: Nano Banana 2.1
      responses:
        "200":
          description: ""
          content:
            application/json:
              schema:
                type: object
                properties:
                  code:
                    type: integer
                  data:
                    type: object
                    properties:
                      task_id:
                        type: string
                      model:
                        type: string
                      task_type:
                        type: string
                      status:
                        type: string
                        enum:
                          - Completed
                          - Processing
                          - Pending
                          - Failed
                          - Staged
                        description: >-
                          Hover on the "Completed" option and you coult see the
                          explaintion of all status:
                          completed/processing/pending/failed/staged
                      input:
                        type: object
                        properties: {}
                        x-apidog-orders: []
                      output:
                        type: object
                        properties:
                          image_urls:
                            type: array
                            items:
                              type: string
                            description: the result image URLs
                        required:
                          - image_urls
                        x-apidog-orders:
                          - image_urls
                        nullable: true
                      meta:
                        type: object
                        properties:
                          created_at:
                            type: string
                            description: >-
                              The time when the task was submitted to us (staged
                              and/or pending)
                          started_at:
                            type: string
                            description: >-
                              The time when the task started processing. the
                              time from created_at to time of started_at is time
                              the job spent in the "staged“ stage and/or
                              the"pending" stage if there were any.
                          ended_at:
                            type: string
                            description: The time when the task finished processing.
                          usage:
                            type: object
                            properties:
                              type:
                                type: string
                              frozen:
                                type: number
                              consume:
                                type: number
                            required:
                              - type
                              - frozen
                              - consume
                            x-apidog-orders:
                              - type
                              - frozen
                              - consume
                          is_using_private_pool:
                            type: boolean
                        required:
                          - usage
                          - is_using_private_pool
                        x-apidog-orders:
                          - created_at
                          - started_at
                          - ended_at
                          - usage
                          - is_using_private_pool
                      detail:
                        type: "null"
                      logs:
                        type: array
                        items:
                          type: object
                          properties: {}
                          x-apidog-orders: []
                      error:
                        type: object
                        properties:
                          code:
                            type: integer
                          message:
                            type: string
                        x-apidog-orders:
                          - code
                          - message
                    required:
                      - task_id
                      - model
                      - task_type
                      - status
                      - input
                      - output
                      - meta
                      - detail
                      - logs
                      - error
                    x-apidog-orders:
                      - task_id
                      - model
                      - task_type
                      - status
                      - input
                      - output
                      - meta
                      - detail
                      - logs
                      - error
                  message:
                    type: string
                    description: >-
                      If you get non-null error message, here are some steps you
                      chould follow:

                      - Check our [common error
                      message](https://climbing-adapter-afb.notion.site/Common-Error-Messages-6d108f5a8f644238b05ca50d47bbb0f4)

                      - Retry for several times

                      - If you have retried for more than 3 times and still not
                      work, file a ticket on Discord and our support will be
                      with you soon.
                required:
                  - code
                  - data
                  - message
                x-apidog-orders:
                  - code
                  - data
                  - message
              examples:
                Task Created:
                  summary: Task Created (pending)
                  value:
                    code: 200
                    data:
                      task_id: qgycnfg4jxrmr0cwyq0rzc9tac
                      model: gemini
                      task_type: nano-banana-2
                      status: pending
                      config:
                        service_mode: ""
                        webhook_config:
                          endpoint: ""
                          secret: ""
                      input:
                        prompt: A red apple on a white table, photorealistic
                        aspect_ratio: "1:1"
                        output_format: jpg
                        resolution: 1K
                      output: null
                      meta:
                        created_at: "2026-03-16T08:26:33.495Z"
                        started_at: "0001-01-01T00:00:00Z"
                        ended_at: "0001-01-01T00:00:00Z"
                        usage:
                          type: point
                          frozen: 600000
                          consume: 0
                        is_using_private_pool: false
                      detail: null
                      logs: []
                      error:
                        code: 0
                        raw_message: ""
                        message: ""
                        detail: null
                    message: success
                Task Completed:
                  summary: Task Completed
                  value:
                    code: 200
                    data:
                      task_id: qgycnfg4jxrmr0cwyq0rzc9tac
                      model: gemini
                      task_type: nano-banana-2
                      status: completed
                      config:
                        service_mode: ""
                        webhook_config:
                          endpoint: ""
                          secret: ""
                      input:
                        prompt: A red apple on a white table, photorealistic
                        aspect_ratio: "1:1"
                        output_format: jpg
                        resolution: 1K
                      output:
                        image_urls:
                          - https://example.jpeg
                      meta:
                        created_at: "2026-03-16T08:26:33.495Z"
                        started_at: "2026-03-16T08:26:35.000Z"
                        ended_at: "2026-03-16T08:27:25.090Z"
                        usage:
                          type: point
                          frozen: 0
                          consume: 600000
                        is_using_private_pool: false
                      detail: null
                      logs: []
                      error:
                        code: 0
                        raw_message: ""
                        message: ""
                        detail: null
                    message: success
                NB2.1 Task Created (pending):
                  summary: NB2.1 Task Created (pending)
                  value:
                    code: 200
                    data:
                      task_id: qgycnfg4jxrmr0cwyq0rzc9tac
                      model: gemini
                      task_type: nano-banana-2.1
                      status: pending
                      config:
                        service_mode: ""
                        webhook_config:
                          endpoint: ""
                          secret: ""
                      input:
                        prompt: A red apple on a white table, photorealistic
                        aspect_ratio: "1:1"
                        output_format: jpg
                        resolution: 1K
                      output: null
                      meta:
                        created_at: "2026-03-16T08:26:33.495Z"
                        started_at: "0001-01-01T00:00:00Z"
                        ended_at: "0001-01-01T00:00:00Z"
                        usage:
                          type: point
                          frozen: 300000
                          consume: 0
                        is_using_private_pool: false
                      detail: null
                      logs: []
                      error:
                        code: 0
                        raw_message: ""
                        message: ""
                        detail: null
                    message: success
                NB2.1 Task Completed:
                  summary: NB2.1 Task Completed
                  value:
                    code: 200
                    data:
                      task_id: qgycnfg4jxrmr0cwyq0rzc9tac
                      model: gemini
                      task_type: nano-banana-2.1
                      status: completed
                      config:
                        service_mode: ""
                        webhook_config:
                          endpoint: ""
                          secret: ""
                      input:
                        prompt: A red apple on a white table, photorealistic
                        aspect_ratio: "1:1"
                        output_format: jpg
                        resolution: 1K
                      output:
                        image_urls:
                          - https://example.jpeg
                      meta:
                        created_at: "2026-03-16T08:26:33.495Z"
                        started_at: "2026-03-16T08:26:35.000Z"
                        ended_at: "2026-03-16T08:27:25.090Z"
                        usage:
                          type: point
                          frozen: 0
                          consume: 300000
                        is_using_private_pool: false
                      detail: null
                      logs: []
                      error:
                        code: 0
                        raw_message: ""
                        message: ""
                        detail: null
                    message: success
          headers: {}
          x-apidog-name: Success
      security: []
      x-apidog-folder: Endpoints/Gemini
      x-apidog-status: released
      x-run-in-apidog: https://app.apidog.com/web/project/675356/apis/api-30866487-run
components:
  schemas: {}
  securitySchemes: {}
servers:
  - url: https://api.piapi.ai
    description: Develop Env
security: []
````
