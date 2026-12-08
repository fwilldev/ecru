# Nano Banana Pro

## OpenAPI Specification

```yaml
openapi: 3.0.1
info:
  title: ''
  description: ''
  version: 1.0.0
paths:
  /api/v1/task:
    post:
      summary: Nano Banana Pro
      deprecated: false
      description: |
        This is provided as Nano Banana Pro image API.  available models: 
        - nano-banana-pro

        **Pricing**
        - $0.105 per image(1K, 2K)
        - $0.18 per image(4K)
      operationId: gemini/nano-banana-pro
      tags:
        - Endpoints/Gemini
      parameters:
        - name: X-API-Key
          in: header
          description: Your API KEY used for request authorization
          required: true
          example: ''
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
                  x-apidog-enum:
                    - value: gemini
                      name: ''
                      description: ''
                task_type:
                  type: string
                  description: the task_type, should be 'nano-banana-pro'
                  enum:
                    - nano-banana-pro
                  x-apidog-enum:
                    - value: nano-banana-pro
                      name: ''
                      description: ''
                input:
                  type: object
                  properties:
                    prompt:
                      type: string
                      description: The prompt for image editing.
                    image_urls:
                      type: array
                      items:
                        type: string
                      description: List of URLs of input images for editing, max 14 images.
                    output_format:
                      type: string
                      description: Format of output image
                      enum:
                        - jpeg
                        - png
                      x-apidog-enum:
                        - value: jpeg
                          name: ''
                          description: ''
                        - value: png
                          name: ''
                          description: ''
                      default: png
                    aspect_ratio:
                      type: string
                      enum:
                        - '21:9'
                        - '1:1'
                        - '4:3'
                        - '3:2'
                        - '2:3'
                        - '5:4'
                        - '4:5'
                        - '3:4'
                        - '16:9'
                        - '9:16'
                      x-apidog-enum:
                        - value: '21:9'
                          name: ''
                          description: ''
                        - value: '1:1'
                          name: ''
                          description: ''
                        - value: '4:3'
                          name: ''
                          description: ''
                        - value: '3:2'
                          name: ''
                          description: ''
                        - value: '2:3'
                          name: ''
                          description: ''
                        - value: '5:4'
                          name: ''
                          description: ''
                        - value: '4:5'
                          name: ''
                          description: ''
                        - value: '3:4'
                          name: ''
                          description: ''
                        - value: '16:9'
                          name: ''
                          description: ''
                        - value: '9:16'
                          name: ''
                          description: ''
                      description: >-
                        Aspect of output image. t2i default is "1:1", i2i
                        default is None(use input image ar)
                    resolution:
                      type: string
                      enum:
                        - 1K
                        - 2K
                        - 4K
                      x-apidog-enum:
                        - value: 1K
                          name: ''
                          description: ''
                        - value: 2K
                          name: ''
                          description: ''
                        - value: 4K
                          name: ''
                          description: ''
                      default: 1K
                      description: Resolution of the output image
                    safety_level:
                      type: string
                      enum:
                        - low
                        - medium
                        - high
                      x-apidog-enum:
                        - value: low
                          name: ''
                          description: ''
                        - value: medium
                          name: ''
                          description: ''
                        - value: high
                          name: ''
                          description: ''
                      default: high
                      description: >-
                        Safety Level of the prompt validation. low: strictest
                        level. medium: block some prompts. high: most
                        permissive, only block the most risky prompts.
                  x-apidog-orders:
                    - prompt
                    - image_urls
                    - output_format
                    - aspect_ratio
                    - resolution
                    - safety_level
                  required:
                    - prompt
                  description: |
                    the input param of the flux task
                  x-apidog-ignore-properties: []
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
                      x-apidog-ignore-properties: []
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
                  x-apidog-ignore-properties: []
              x-apidog-refs:
                01J8PNX50491VGB1V6ZTHX081W:
                  $ref: '#/components/schemas/config'
              x-apidog-orders:
                - model
                - task_type
                - input
                - 01J8PNX50491VGB1V6ZTHX081W
              required:
                - model
                - task_type
                - input
              x-apidog-ignore-properties:
                - config
            example:
              model: gemini
              task_type: nano-banana-pro
              input:
                prompt: >-
                  An action shot of a black lab swimming in an inground suburban
                  swimming pool. The camera is placed meticulously on the water
                  line, dividing the image in half, revealing both the dogs head
                  above water holding a tennis ball in it's mouth, and it's paws
                  paddling underwater.
                output_format: png
                aspect_ratio: '16:9'
                resolution: 1K
                safety_level: high
              config:
                webhook_config:
                  endpoint: https://webhook.site/3101de1a-6e2e-451c-8538-efd5875888d7
                  secret: ''
      responses:
        '200':
          description: ''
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
                        x-apidog-enum:
                          - value: Completed
                            name: ''
                            description: ''
                          - value: Processing
                            name: ''
                            description: >-
                              Means that your jobs is currently being processed.
                              Number of "processing" jobs counts as part of the
                              "concurrent jobs"
                          - value: Pending
                            name: ''
                            description: >-
                              Means that we recognizes the jobs you sent should
                              be processed by MJ/Luma/Suno/Kling/etc but right
                              now none of the  account is available to receive
                              further jobs. During peak loads there can be
                              longer wait time to get your jobs from "pending"
                              to "processing". If reducing waiting time is your
                              primary concern, then a combination of
                              Pay-as-you-go and Host-your-own-account option
                              might suit you better.Number of "pending" jobs
                              counts as part of the "concurrent jobs"
                          - value: Failed
                            name: ''
                            description: Task failed. Check the error message for detail.
                          - value: Staged
                            name: ''
                            description: >-
                              A stage only in Midjourney task . Means that you
                              have exceeded the number of your "concurrent jobs"
                              limit and your jobs are being queuedNumber of
                              "staged" jobs does not count as part of the
                              "concurrent jobs". Also, please note the maximum
                              number of jobs in the "staged" queue is 50. So if
                              your operational needs exceed the 50 jobs limit,
                              then please create your own queuing system logic. 
                        description: >-
                          Hover on the "Completed" option and you coult see the
                          explaintion of all status:
                          completed/processing/pending/failed/staged
                      input:
                        type: object
                        properties: {}
                        x-apidog-orders: []
                        x-apidog-ignore-properties: []
                      output:
                        type: object
                        properties:
                          image_url:
                            type: string
                            description: if the result contains only one image
                          image_urls:
                            type: array
                            items:
                              type: string
                            description: if the result contains multiple images
                        x-apidog-orders:
                          - image_url
                          - image_urls
                        x-apidog-ignore-properties: []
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
                            x-apidog-orders:
                              - type
                              - frozen
                              - consume
                            required:
                              - type
                              - frozen
                              - consume
                            x-apidog-ignore-properties: []
                          is_using_private_pool:
                            type: boolean
                        x-apidog-orders:
                          - created_at
                          - started_at
                          - ended_at
                          - usage
                          - is_using_private_pool
                        required:
                          - usage
                          - is_using_private_pool
                        x-apidog-ignore-properties: []
                      detail:
                        type: 'null'
                      logs:
                        type: array
                        items:
                          type: object
                          properties: {}
                          x-apidog-orders: []
                          x-apidog-ignore-properties: []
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
                        x-apidog-ignore-properties: []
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
                    x-apidog-ignore-properties: []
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
                x-apidog-refs: {}
                x-apidog-orders:
                  - code
                  - data
                  - message
                required:
                  - code
                  - data
                  - message
                x-apidog-ignore-properties: []
              example:
                code: 200
                data:
                  task_id: 020cc2c6-6b7d-460d-87a8-73f19eda0860
                  model: gemini
                  task_type: nano-banana-pro
                  status: pending
                  config:
                    service_mode: ''
                    webhook_config:
                      endpoint: >-
                        https://webhook.site/3101de1a-6e2e-451c-8538-efd5875888d7
                      secret: ''
                  input:
                    prompt: >-
                      An action shot of a black lab swimming in an inground
                      suburban swimming pool. The camera is placed meticulously
                      on the water line, dividing the image in half, revealing
                      both the dogs head above water holding a tennis ball in
                      it's mouth, and it's paws paddling underwater.
                    aspect_ratio: '16:9'
                    output_format: png
                    resolution: 1K
                    safety_level: high
                  output: null
                  meta:
                    created_at: '2025-11-24T03:47:17.621497171Z'
                    started_at: '0001-01-01T00:00:00Z'
                    ended_at: '0001-01-01T00:00:00Z'
                    usage:
                      type: llm
                      frozen: 0
                      consume: 1050000
                    is_using_private_pool: false
                  detail: null
                  logs: []
                  error:
                    code: 0
                    raw_message: ''
                    message: ''
                    detail: null
                message: success
          headers: {}
          x-apidog-name: Success
      security: []
      x-apidog-folder: Endpoints/Gemini
      x-apidog-status: released
      x-run-in-apidog: https://app.apidog.com/web/project/675356/apis/api-24612576-run
components:
  schemas:
    config:
      type: object
      properties:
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
              x-apidog-ignore-properties: []
            service_mode:
              type: string
              description: >
                This allows users to choose whether this specific task will get
                processed under PAYG or HYA mode. If unspecified, then this task
                will get processed under whatever mode (PAYG or HYA)
                 the user chose on the workspace setting of your account.
                - `public` means this task will be processed under PAYG mode.

                - `private` means this task will be processed under HYA mode.
              enum:
                - public
                - private
          x-apidog-orders:
            - webhook_config
            - service_mode
          x-apidog-ignore-properties: []
      x-apidog-orders:
        - config
      x-apidog-ignore-properties: []
      x-apidog-folder: ''
  securitySchemes: {}
servers:
  - url: https://api.piapi.ai
    description: Develop Env
security: []

```
