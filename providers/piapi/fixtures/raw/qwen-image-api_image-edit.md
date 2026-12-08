# Image Edit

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
      summary: Image Edit
      deprecated: false
      description: >
        Edit images with Qwen Image Edit (2509) using `model: Qubico/qwen-image`
        and `task_type: image-edit`. Qwen Image 2.1 currently supports
        text-to-image only.


        Each edit costs $0.025. Submit a task, then use [Get task](./get-task)
        to retrieve its status and output.


        - `prompt` and `image1` are required. `image2` and `image3` are optional
        reference images.

        - `steps` accepts 1–16, defaults to 8 when omitted or non-positive, and
        values above 16 are capped at 16.

        - `seed` is random when omitted or non-positive. Supply a positive
        integer for a selected seed.

        - `flow_shift` accepts 1–7 and uses the supplied value. Omitted or null
        defaults to 1; values below 1 become 1, and values above 7 become 7. Set
        3 explicitly if desired.

        - `denoise` accepts 0–1, including 0. Omitted or null defaults to 1.
        Out-of-range values are rejected before image processing or credits are
        reserved.


        - `negative_prompt`: Accepted and encoded, but the current legacy
        workflow uses CFG=1, so negative_prompt does not provide classifier-free
        negative guidance.


        A newly accepted pending edit reports `meta.usage.type: point`, `frozen:
        250000`, and `consume: 0`. After successful completion, `frozen` is 0
        and `consume` is 250000. Status values are lowercase; the output can be
        `null` before completion.
      operationId: qwen-image/image-edit
      tags:
        - Endpoints/Qwen Image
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
                  description: Use Qubico/qwen-image for image editing.
                  enum:
                    - Qubico/qwen-image
                  x-apidog-enum:
                    - value: Qubico/qwen-image
                      name: ''
                      description: ''
                task_type:
                  type: string
                  description: the task_type, currently only supports 'image-edit'
                  enum:
                    - image-edit
                  x-apidog-enum:
                    - value: image-edit
                      name: ''
                      description: ''
                input:
                  type: object
                  properties:
                    image1:
                      type: string
                      description: Input image to edit
                    image2:
                      type: string
                      description: Reference image 2
                    image3:
                      type: string
                      description: Reference image 3
                    prompt:
                      type: string
                      description: The prompt for image generation
                    negative_prompt:
                      type: string
                      description: >-
                        Accepted and encoded, but the current legacy workflow
                        uses CFG=1, so negative_prompt does not provide
                        classifier-free negative guidance.
                    steps:
                      type: integer
                      description: >-
                        Default 8 when omitted or non-positive. Use 1–16; values
                        above 16 are capped at 16.
                      default: 8
                      maximum: 16
                      minimum: 1
                    seed:
                      type: integer
                      default: -1
                      description: Random seed for generation if -1. Given seed if > 0
                    flow_shift:
                      type: number
                      minimum: 1
                      maximum: 7
                      default: 1
                      description: >-
                        Sampling shift, 1–7. Values in this range are used as
                        supplied. Omitted or null becomes 1; values below 1
                        become 1 and values above 7 are capped at 7. Set 3
                        explicitly if desired.
                    denoise:
                      type: number
                      minimum: 0
                      maximum: 1
                      default: 1
                      description: >-
                        Denoising value used by the image-edit sampler, from 0
                        to 1 inclusive. Explicit 0 is supported. Omitted or null
                        defaults to 1. Out-of-range values are rejected before
                        image processing or credit reservation.
                  x-apidog-orders:
                    - image1
                    - image2
                    - image3
                    - prompt
                    - negative_prompt
                    - steps
                    - seed
                    - flow_shift
                    - denoise
                  required:
                    - image1
                    - prompt
                  description: Input parameters for Qwen Image Edit.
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
              model: Qubico/qwen-image
              task_type: image-edit
              input:
                image1: >-
                  https://storage.theapi.app/images/playground/20250925/o9p630o1nbo.jpeg
                image2: >-
                  https://storage.theapi.app/images/playground/20250925/wwbydnvvg2.jpeg
                image3: >-
                  https://storage.theapi.app/images/playground/20250925/eo26tcgry1.jpeg
                prompt: >-
                  man in image1 wear a red shirt in image2 and a blue trouser in
                  image3. change the background to a sea beach. Add a title
                  'ZARA' as a advertisement
                negative_prompt: ''
                seed: -1
                steps: 8
                flow_shift: 3
                denoise: 1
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
                          - pending
                          - staged
                          - processing
                          - completed
                          - failed
                          - retry
                          - canceled
                          - unknown
                        x-apidog-enum:
                          - value: pending
                            name: ''
                            description: ''
                          - value: staged
                            name: ''
                            description: ''
                          - value: processing
                            name: ''
                            description: ''
                          - value: completed
                            name: ''
                            description: ''
                          - value: failed
                            name: ''
                            description: ''
                          - value: retry
                            name: ''
                            description: ''
                          - value: canceled
                            name: ''
                            description: ''
                          - value: unknown
                            name: ''
                            description: ''
                        description: >-
                          Task status; values are lowercase. Poll pending or
                          processing tasks; read the result when completed.
                      input:
                        type: object
                        properties: {}
                        x-apidog-orders: []
                        x-apidog-ignore-properties: []
                      output:
                        oneOf:
                          - type: 'null'
                          - type: object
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
                                enum:
                                  - point
                                x-apidog-enum:
                                  - value: point
                                    name: ''
                                    description: ''
                              frozen:
                                type: integer
                                description: >-
                                  Reserved points: 250000 while a newly accepted
                                  edit is pending, and 0 after successful
                                  completion.
                              consume:
                                type: integer
                                description: >-
                                  Consumed points: 0 while pending, and 250000
                                  after successful completion (\$0.025).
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
          headers: {}
          x-apidog-name: Success
      security: []
      x-apidog-folder: Endpoints/Qwen Image
      x-apidog-status: released
      x-run-in-apidog: https://app.apidog.com/web/project/675356/apis/api-21882220-run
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
