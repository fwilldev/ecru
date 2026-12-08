# Veo3.1 Text to Video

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
      summary: Veo3.1 Text to Video
      deprecated: false
      description: |
        This is provided as Veo3.1 Video Text to Video API.  available models: 
        - veo3.1-video
        - veo3.1-video-fast

        Pricing

        | Model | Generate Audio | Price |
        | --- | --- | --- |
        | veo3.1-video | True | $0.24/s |
        | veo3.1-video | False | $0.12/s |
        | veo3.1-video-fast | True | $0.09/s |
        | veo3.1-video-fast | False | $0.06/s |
      operationId: veo3.1/text-to-video
      tags:
        - Endpoints/Veo3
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
                  description: the model name, should be 'veo3.1'
                  enum:
                    - veo3.1
                  x-apidog-enum:
                    - value: veo3.1
                      name: ''
                      description: ''
                task_type:
                  type: string
                  description: the task_type
                  enum:
                    - veo3.1-video
                    - veo3.1-video-fast
                  x-apidog-enum:
                    - value: veo3.1-video
                      name: ''
                      description: ''
                    - value: veo3.1-video-fast
                      name: ''
                      description: ''
                input:
                  type: object
                  properties:
                    prompt:
                      type: string
                      description: The text prompt describing the video to generate
                    negative_prompt:
                      type: string
                      description: A negative prompt to guide the video generation
                    aspect_ratio:
                      type: string
                      description: The aspect ratio of the generated video
                      enum:
                        - '16:9'
                        - '9:16'
                      x-apidog-enum:
                        - value: '16:9'
                          name: ''
                          description: ''
                        - value: '9:16'
                          name: ''
                          description: ''
                      default: '16:9'
                    duration:
                      type: string
                      description: The duration of the generated video in seconds
                      enum:
                        - 4s
                        - 6s
                        - 8s
                      x-apidog-enum:
                        - value: 4s
                          name: ''
                          description: ''
                        - value: 6s
                          name: ''
                          description: ''
                        - value: 8s
                          name: ''
                          description: ''
                      default: 8s
                    resolution:
                      type: string
                      description: The resolution of the generated video in seconds
                      enum:
                        - 720p
                        - 1080p
                      x-apidog-enum:
                        - value: 720p
                          name: ''
                          description: ''
                        - value: 1080p
                          name: ''
                          description: ''
                      default: 720p
                    generate_audio:
                      type: boolean
                      default: false
                      description: >-
                        Whether to generate audio for the video. It cost less if
                        false
                    seed:
                      type: integer
                      description: A seed to use for the video generation
                  x-apidog-orders:
                    - prompt
                    - negative_prompt
                    - aspect_ratio
                    - duration
                    - resolution
                    - generate_audio
                    - seed
                  required:
                    - prompt
                  description: |
                    the input param of the veo task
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
              model: veo3.1
              task_type: veo3.1-video-fast
              input:
                prompt: >-
                  A medium shot, historical adventure setting: Warm lamplight
                  illuminates a cartographer in a cluttered study, poring over
                  an ancient, sprawling map spread across a large table.
                  Cartographer: 'According to this old sea chart, the lost
                  island isn't myth! We must prepare an expedition immediately!'
                negative_prompt: static background
                aspect_ratio: '16:9'
                duration: 8s
                resolution: 720p
                generate_audio: false
              config:
                webhook_config:
                  endpoint: https://webhook.site/4cefe58d-d5b8-4694-b30a-9118747b9631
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
                timestamp: 1758063366
                data:
                  task_id: 52f22274-0fb7-4184-b5f1-e854e12fbf12
                  model: veo3.1
                  task_type: veo3.1-video-fast
                  status: completed
                  config:
                    service_mode: ''
                    webhook_config:
                      endpoint: >-
                        https://webhook.site/4cefe58d-d5b8-4694-b30a-9118747b9631
                      secret: ''
                  input:
                    aspect_ratio: '1:1'
                    duration: 4s
                    generate_audio: false
                    negative_prompt: static background
                    prompt: >-
                      A medium shot, historical adventure setting: Warm
                      lamplight illuminates a cartographer in a cluttered study,
                      poring over an ancient, sprawling map spread across a
                      large table. Cartographer: 'According to this old sea
                      chart, the lost island isn't myth! We must prepare an
                      expedition immediately!'
                    resolution: 720p
                  output:
                    video: >-
                      https://img.theapi.app/ephemeral/00da9d89-b4e0-4945-93aa-d55bafd3b435.mp4
                  meta:
                    created_at: '2025-09-16T22:54:16.847387261Z'
                    started_at: '2025-09-16T22:54:17.792225577Z'
                    ended_at: '2025-09-16T22:56:06.792096964Z'
                    usage:
                      type: llm
                      frozen: 0
                      consume: 4000000
                    is_using_private_pool: false
                  detail: null
                  logs: []
                  error:
                    code: 0
                    raw_message: ''
                    message: ''
                    detail: null
          headers: {}
          x-apidog-name: Success
      security: []
      x-apidog-folder: Endpoints/Veo3
      x-apidog-status: released
      x-run-in-apidog: https://app.apidog.com/web/project/675356/apis/api-23300750-run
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
