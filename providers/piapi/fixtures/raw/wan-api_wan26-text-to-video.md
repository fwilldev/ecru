# Wan2.6 Text to Video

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
      summary: Wan2.6 Text to Video
      deprecated: false
      description: >-
        This is provided as part of the [Wan2.6
        API](https://piapi.ai/wan/wan-2-6) Wan2.6 Text to Video API.


        **Pricing**

        | Resolution | Price |

        | --- | --- |

        | 720P | $0.08/s |

        | 1080P | $0.12/s |


        **Note**

        1. When audio_url is provided, it will be used as audio in generated
        video.

        - If audio is longer than video duration, extra part will be truncated

        - If audio is shorter than video duration, missing part will be muted
      operationId: wan/wan26-text-to-video
      tags:
        - Endpoints/Wan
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
                  description: the model name
                  enum:
                    - Wan
                  x-apidog-enum:
                    - value: Wan
                      name: ''
                      description: ''
                task_type:
                  type: string
                  description: the task type
                  enum:
                    - wan26-txt2video
                  x-apidog-enum:
                    - value: wan26-txt2video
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
                    prompt_extend:
                      type: boolean
                      default: true
                      description: Auto extend prompt, very useful if prompt is short
                    shot_type:
                      type: string
                      enum:
                        - single
                        - multi
                      x-apidog-enum:
                        - value: single
                          name: ''
                          description: ''
                        - value: multi
                          name: ''
                          description: ''
                      default: single
                      description: >-
                        Single shot or multi shot. Only available when
                        prompt_extend is true
                    audio_url:
                      type: string
                      description: Used as audio if provided. Support wav/mps format
                    audio:
                      type: boolean
                      default: true
                      description: >-
                        Whether to generate audio with video. Only available
                        when audio_url is not provided.
                    resolution:
                      type: string
                      description: The resolution of the generated video
                      enum:
                        - 720P
                        - 1080P
                      x-apidog-enum:
                        - value: 720P
                          name: ''
                          description: ''
                        - value: 1080P
                          name: ''
                          description: ''
                      default: 1080P
                    aspect_ratio:
                      type: string
                      description: The aspect ratio of the generated video
                      enum:
                        - '16:9'
                        - '9:16'
                        - '1:1'
                        - '4:3'
                        - '3:4'
                      x-apidog-enum:
                        - value: '16:9'
                          name: ''
                          description: ''
                        - value: '9:16'
                          name: ''
                          description: ''
                        - value: '1:1'
                          name: ''
                          description: ''
                        - value: '4:3'
                          name: ''
                          description: ''
                        - value: '3:4'
                          name: ''
                          description: ''
                      default: '16:9'
                    duration:
                      type: integer
                      description: The duration of the generated video in seconds
                      enum:
                        - 5
                        - 10
                        - 15
                      x-apidog-enum:
                        - value: 5
                          name: ''
                          description: ''
                        - value: 10
                          name: ''
                          description: ''
                        - value: 15
                          name: ''
                          description: ''
                      default: 5
                    watermark:
                      type: boolean
                      default: false
                      description: >-
                        Add watermark "AI Generated" at right bottom corner of
                        the video if true
                    seed:
                      type: integer
                      description: Use the seed to generate video if provided
                      minimum: 0
                      maximum: 2147483647
                  x-apidog-orders:
                    - prompt
                    - negative_prompt
                    - prompt_extend
                    - shot_type
                    - audio_url
                    - audio
                    - resolution
                    - aspect_ratio
                    - duration
                    - watermark
                    - seed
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
              model: Wan
              task_type: wan26-txt2video
              input:
                prompt: >-
                  stylized animation, Sylvanas Windrunner, large expressive
                  eyes, cartoonish proportions, battling the Lich King Arthas,
                  exaggerated features, on a vibrant, colorful Icecrown Citadel,
                  swirling snow effect, dynamic poses, comic book panel framing,
                  strong rim lighting, saturated colors, stylized textures, epic
                  clash, cartoonish smoke and impact effects, close-up on
                  Sylvanas' determined face, wide shot of the chaotic battle,
                  vibrant and energetic, reminiscent of Arcane, 4k, animated
                negative_prompt: low resolution
                prompt_extend: true
                shot_type: multi
                audio_url: >-
                  https://help-static-aliyun-doc.aliyuncs.com/file-manage-files/zh-CN/20250923/hbiayh/%E4%BB%8E%E5%86%9B%E8%A1%8C.mp3
                audio: true
                resolution: 720p
                aspect_ratio: '16:9'
                duration: 5
                watermark: false
                seed: 0
              config:
                webhook_config:
                  endpoint: https://webhook.site/3c7b8a0b-bf72-46cc-8fb9-e5ca37100f9b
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
                  task_id: 29636325-347c-4361-9df1-76c6af8835ee
                  model: Wan
                  task_type: wan26-txt2video
                  status: pending
                  config:
                    service_mode: ''
                    webhook_config:
                      endpoint: >-
                        https://webhook.site/3c7b8a0b-bf72-46cc-8fb9-e5ca37100f9b
                      secret: ''
                  input:
                    prompt: >-
                      stylized animation, Sylvanas Windrunner, large expressive
                      eyes, cartoonish proportions, battling the Lich King
                      Arthas, exaggerated features, on a vibrant, colorful
                      Icecrown Citadel, swirling snow effect, dynamic poses,
                      comic book panel framing, strong rim lighting, saturated
                      colors, stylized textures, epic clash, cartoonish smoke
                      and impact effects, close-up on Sylvanas' determined face,
                      wide shot of the chaotic battle, vibrant and energetic,
                      reminiscent of Arcane, 4k, animated
                    negative_prompt: low resolution
                    prompt_extend: true
                    shot_type: multi
                    audio_url: >-
                      https://help-static-aliyun-doc.aliyuncs.com/file-manage-files/zh-CN/20250923/hbiayh/%E4%BB%8E%E5%86%9B%E8%A1%8C.mp3
                    audio: true
                    resolution: 720P
                    aspect_ratio: '16:9'
                    duration: 5
                    watermark: false
                    seed: 0
                  output: null
                  meta:
                    created_at: '2025-12-17T10:28:49.8528496Z'
                    started_at: '0001-01-01T00:00:00Z'
                    ended_at: '0001-01-01T00:00:00Z'
                    usage:
                      type: point
                      frozen: 4000000
                      consume: 0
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
      x-apidog-folder: Endpoints/Wan
      x-apidog-status: released
      x-run-in-apidog: https://app.apidog.com/web/project/675356/apis/api-25736338-run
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
