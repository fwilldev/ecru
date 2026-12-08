# Text to Image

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
      summary: Text to Image
      deprecated: false
      description: >-
        Generate an image from a text prompt with Qwen Image or Qwen Image 2.1.
        This endpoint creates an asynchronous task; use the returned `task_id`
        with [Get task](./get-task) to retrieve the result.


        ## Models and pricing


        | Model | Task type | Price per image | Default steps | Maximum steps |

        | --- | --- | --- | --- | --- |

        | `Qubico/qwen-image-2.1` | `txt2img` | \$0.015 | 8 | 16 |

        | `Qubico/qwen-image` | `txt2img` | \$0.015 | 8 | 16 |


        Select the matching model variant in Body Params. Existing Qwen Image
        clients can use 2.1 by changing `model` to `Qubico/qwen-image-2.1`;
        review any explicitly supplied steps and dimensions against the limits
        below.


        ## Qwen Image 2.1 parameters


        Qwen Image 2.1 uses the Turbo model for every request, with 1–16 steps
        (default and recommended: 8). Eight steps retain the official evaluated
        sampling schedule. Steps 1–7 keep the existing service-defined shorter
        schedule. Steps 9–16 use a service-defined schedule with deterministic
        piecewise linear interpolation over the nine official sigma anchors,
        including the final zero. These custom schedules are not an officially
        evaluated recipe and may reduce image quality; 9–16 steps are not
        guaranteed to outperform the recommended 8 steps.


        - `prompt` is required. `negative_prompt` is accepted for request
        compatibility but is not applied by Turbo at any supported step count
        (no classifier-free guidance).

        - `width` and `height` default to 1024. Each dimension must be from 64
        to 4096 pixels, and `width * height` must not exceed **1,763,584 pixels
        (1328 × 1328)**. Both constraints apply: 4096 × 64 is valid, but 4096 ×
        4096 is not. Invalid dimensions are rejected before credits are
        reserved.

        - `steps` defaults to **8** when omitted or non-positive. Use 1–16;
        values above 16 are capped at 16.

        - `seed` uses a random seed when omitted or non-positive. Supply a
        positive integer to select a seed.

        - `flow_shift` and `negative_prompt` are accepted for request
        compatibility but ignored for all 2.1 requests (Turbo uses no
        classifier-free guidance).

        - Each request generates one image; `denoise` is fixed at 1.

        - Qwen Image 2.1 supports **text-to-image only**. For image editing, use
        `Qubico/qwen-image` on the [Image Edit](./image-edit) endpoint.


        ## Existing Qwen Image


        `Qubico/qwen-image` remains available. It keeps its default of 8 steps
        and maximum of 16, with an output-area limit of 1,048,576 pixels (1024 ×
        1024). Each dimension is 64–4096 pixels (default 1024), subject to that
        total-area limit: 4096 × 64 is valid, while 4096 × 4096 is not. Each
        model has its own parameter variant below. The legacy model also honors
        `flow_shift` values from 1 to 7; omission or null defaults to 1, values
        below 1 become 1, and values above 7 become 7. Set 3 explicitly if
        desired. `negative_prompt`: Accepted and encoded, but the current legacy
        workflow uses CFG=1, so negative_prompt does not provide classifier-free
        negative guidance.


        ## Task usage


        One generated image costs 150000 points (\$0.015). A newly accepted task
        can show these points as `meta.usage.frozen`; after successful
        completion they appear in `meta.usage.consume`, with no remaining frozen
        points for that task. An accepted pending-task cancellation releases the
        reserved credits without a generation charge. Omitted numeric inputs can
        be echoed as 0 in the task response; this does not change the generation
        defaults above.



        At 1 step, some outputs can be heavily blurred and lose readable text.
        Use the default 8 steps for general use.
      operationId: qwen-image/text-to-image
      tags:
        - Endpoints/Qwen Image
      parameters:
        - name: X-API-Key
          in: header
          description: Your PiAPI API key used for request authorization.
          required: true
          example: ''
          schema:
            type: string
      requestBody:
        content:
          application/json:
            schema:
              oneOf:
                - type: object
                  properties:
                    model:
                      type: string
                      enum:
                        - Qubico/qwen-image-2.1
                      x-apidog-enum:
                        - value: Qubico/qwen-image-2.1
                          name: ''
                          description: ''
                      description: Use Qubico/qwen-image-2.1 for Qwen Image 2.1.
                    task_type:
                      type: string
                      description: the task_type, currently only supports 'txt2img'
                      enum:
                        - txt2img
                      x-apidog-enum:
                        - value: txt2img
                          name: ''
                          description: ''
                    input:
                      type: object
                      properties:
                        prompt:
                          type: string
                          description: The prompt for image generation
                        negative_prompt:
                          type: string
                          description: >-
                            Accepted for request compatibility but ignored for
                            every 2.1 request (Turbo uses no classifier-free
                            guidance).
                        width:
                          type: integer
                          default: 1024
                          maximum: 4096
                          description: >-
                            Output width in pixels. Qwen Image 2.1: 64–4096 per
                            side; width * height must be <= 1763584 (1328 x
                            1328). Default 1024.
                          minimum: 64
                        height:
                          type: integer
                          default: 1024
                          maximum: 4096
                          description: >-
                            Output height in pixels. Qwen Image 2.1: 64–4096 per
                            side; width * height must be <= 1763584 (1328 x
                            1328). Default 1024.
                          minimum: 64
                        steps:
                          type: integer
                          description: >-
                            Turbo only. Default and recommended: 8. Omitted or
                            non-positive values use 8; values above 16 are
                            capped at 16. Eight retains the official evaluated
                            schedule. Steps 1–7 keep the existing
                            service-defined shorter schedule; steps 9–16 use
                            deterministic piecewise linear interpolation over
                            the nine official sigma anchors including the final
                            zero. Custom schedules are not an officially
                            evaluated recipe and may reduce image quality; 9–16
                            steps are not guaranteed to outperform the
                            recommended 8 steps. At 1 step, outputs may be
                            heavily blurred and text unreadable.
                          default: 8
                          maximum: 16
                          minimum: 1
                        seed:
                          type: integer
                          default: -1
                          description: >-
                            Random seed when omitted or non-positive; use a
                            positive integer to select a seed.
                        flow_shift:
                          type: number
                          minimum: 1
                          maximum: 7
                          default: 1
                          description: >-
                            Accepted for request compatibility but ignored for
                            every 2.1 request; it does not change the Turbo
                            sampling schedule.
                      x-apidog-orders:
                        - prompt
                        - negative_prompt
                        - width
                        - height
                        - steps
                        - seed
                        - flow_shift
                      required:
                        - prompt
                      description: >-
                        Qwen Image 2.1 input parameters. Width and height must
                        also satisfy the combined pixel limit.
                      x-apidog-ignore-properties: []
                    config: &ref_0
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
                            Webhook provides timely task notifications. Check
                            [PiAPI webhook](/docs/unified-webhook) for detail.
                          x-apidog-orders:
                            - endpoint
                            - secret
                          x-apidog-ignore-properties: []
                        service_mode:
                          type: string
                          description: >
                            This allows users to choose whether this specific
                            task will get processed under PAYG or HYA mode. If
                            unspecified, then this task will get processed under
                            whatever mode (PAYG or HYA)
                             the user chose on the workspace setting of your account.
                            - `public` means this task will be processed under
                            PAYG mode.

                            - `private` means this task will be processed under
                            HYA mode.
                          enum:
                            - public
                            - private
                      x-apidog-orders:
                        - webhook_config
                        - service_mode
                      x-apidog-ignore-properties: []
                  x-apidog-refs:
                    01J8PNX50491VGB1V6ZTHX081W: &ref_1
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
                  title: Qwen Image 2.1
                  description: >-
                    Qwen Image 2.1: Turbo text-to-image only; steps 1–16,
                    default and recommended 8; total output area at most
                    1,763,584 pixels.
                  x-apidog-ignore-properties:
                    - config
                - type: object
                  properties:
                    model:
                      type: string
                      enum:
                        - Qubico/qwen-image
                      x-apidog-enum:
                        - value: Qubico/qwen-image
                          name: ''
                          description: ''
                      description: Use the complete model identifier, including Qubico/.
                    task_type:
                      type: string
                      description: the task_type, currently only supports 'txt2img'
                      enum:
                        - txt2img
                      x-apidog-enum:
                        - value: txt2img
                          name: ''
                          description: ''
                    input:
                      type: object
                      properties:
                        prompt:
                          type: string
                          description: The prompt for image generation
                        negative_prompt:
                          type: string
                          description: >-
                            Accepted and encoded, but the current legacy
                            workflow uses CFG=1, so negative_prompt does not
                            provide classifier-free negative guidance.
                        width:
                          type: integer
                          default: 1024
                          maximum: 4096
                          description: >-
                            Output width in pixels: 64–4096 per side, default
                            1024. width * height must be <= 1048576 (1024 x
                            1024); both limits apply.
                          minimum: 64
                        height:
                          type: integer
                          default: 1024
                          maximum: 4096
                          description: >-
                            Output height in pixels: 64–4096 per side, default
                            1024. width * height must be <= 1048576 (1024 x
                            1024); both limits apply.
                          minimum: 64
                        steps:
                          type: integer
                          description: >-
                            Default 8 when omitted or non-positive. Use 1–16;
                            values above 16 are capped at 16.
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
                            Sampling shift, 1–7. Values in this range are used
                            as supplied. Omitted or null becomes 1; values below
                            1 become 1 and values above 7 are capped at 7. Set 3
                            explicitly if desired.
                      x-apidog-orders:
                        - prompt
                        - negative_prompt
                        - width
                        - height
                        - steps
                        - seed
                        - flow_shift
                      required:
                        - prompt
                      description: >-
                        Input parameters for existing Qwen Image text-to-image
                        tasks.
                      x-apidog-ignore-properties: []
                    config: *ref_0
                  x-apidog-refs:
                    01J8PNX50491VGB1V6ZTHX081W: *ref_1
                  x-apidog-orders:
                    - model
                    - task_type
                    - input
                    - 01J8PNX50491VGB1V6ZTHX081W
                  required:
                    - model
                    - task_type
                    - input
                  title: Qwen Image (existing model)
                  description: >-
                    Existing Qwen Image: default 8 steps, maximum 16; output
                    area at most 1,048,576 pixels.
                  x-apidog-ignore-properties:
                    - config
            examples:
              '1':
                value:
                  model: Qubico/qwen-image-2.1
                  task_type: txt2img
                  input:
                    prompt: >-
                      A small ceramic teapot beside a window, clean product
                      photograph, no text
                    width: 1024
                    height: 1024
                    steps: 8
                    seed: -1
                summary: Qwen Image 2.1
              '2':
                value:
                  model: Qubico/qwen-image
                  task_type: txt2img
                  input:
                    prompt: >-
                      A small ceramic teapot beside a window, clean product
                      photograph, no text
                    width: 1024
                    height: 1024
                    steps: 8
                    seed: -1
                    flow_shift: 3
                summary: Qwen Image (existing model)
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
                        description: Use this ID to retrieve the task.
                      model:
                        type: string
                        enum:
                          - Qubico/qwen-image-2.1
                          - Qubico/qwen-image
                        x-apidog-enum:
                          - value: Qubico/qwen-image-2.1
                            name: ''
                            description: ''
                          - value: Qubico/qwen-image
                            name: ''
                            description: ''
                      task_type:
                        type: string
                        enum:
                          - txt2img
                          - image-edit
                        x-apidog-enum:
                          - value: txt2img
                            name: ''
                            description: ''
                          - value: image-edit
                            name: ''
                            description: ''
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
                      config:
                        type: object
                        properties:
                          service_mode:
                            type: string
                          webhook_config:
                            type: object
                            properties:
                              endpoint:
                                type: string
                              secret:
                                type: string
                            x-apidog-orders:
                              - endpoint
                              - secret
                            x-apidog-ignore-properties: []
                        x-apidog-orders:
                          - service_mode
                          - webhook_config
                        x-apidog-ignore-properties: []
                      input:
                        type: object
                        description: >-
                          Submitted input. Omitted numeric inputs may be echoed
                          as 0; documented defaults still apply during
                          generation.
                        x-apidog-orders: []
                        properties: {}
                        x-apidog-ignore-properties: []
                      output:
                        oneOf:
                          - type: 'null'
                          - type: object
                            properties:
                              image_url:
                                type: string
                                description: >-
                                  Generated image URL, available after
                                  completion.
                              image_base64:
                                type: string
                                description: May be empty when an image URL is returned.
                            x-apidog-orders:
                              - image_url
                              - image_base64
                            x-apidog-ignore-properties: []
                      meta:
                        type: object
                        properties:
                          created_at:
                            type: string
                          started_at:
                            type: string
                          ended_at:
                            type: string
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
                                  Points reserved while the task is pending or
                                  processing.
                              consume:
                                type: integer
                                description: >-
                                  Points consumed after successful completion; a
                                  text-to-image task costs 150000 points.
                            x-apidog-orders:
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
                        x-apidog-ignore-properties: []
                      detail:
                        type: string
                      logs:
                        type: array
                        items:
                          type: string
                      error:
                        type: object
                        properties:
                          code:
                            type: integer
                          message:
                            type: string
                          detail:
                            type: string
                        x-apidog-orders:
                          - code
                          - message
                          - detail
                        x-apidog-ignore-properties: []
                    x-apidog-orders:
                      - task_id
                      - model
                      - task_type
                      - status
                      - config
                      - input
                      - output
                      - meta
                      - detail
                      - logs
                      - error
                    x-apidog-ignore-properties: []
                  message:
                    type: string
                x-apidog-orders:
                  - code
                  - data
                  - message
                x-apidog-ignore-properties: []
          headers: {}
          x-apidog-name: Success
      security: []
      x-apidog-folder: Endpoints/Qwen Image
      x-apidog-status: released
      x-run-in-apidog: https://app.apidog.com/web/project/675356/apis/api-21798234-run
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
