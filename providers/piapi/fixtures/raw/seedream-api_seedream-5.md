# Seedream 5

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
      summary: Seedream 5
      deprecated: false
      description: >
        # Overview


        Seedream 5.0 provides high-quality image generation from text prompts,
        with optional image references for editing. Tasks are delivered
        synchronously (no polling required).


        ## Currently available models


        | Model | Tier | Content moderation | Sizes |

        | --- | --- | --- | --- |

        | `seedream-5-lite` | Lite | Strict | 2K (default), 3K |

        | `seedream-5-lite-less-restriction` | Lite | Less restrictive | 2K
        (default), 3K |

        | `seedream-5-pro` | Pro | Strict | 1K (default), 2K |

        | `seedream-5-pro-less-restriction` | Pro | Less restrictive | 1K
        (default), 2K |


        The `-less-restriction` variants apply a more permissive content review.
        They accept exactly the same input schema as the strict models but bill
        at a +25% markup. See Content Moderation below.


        # Pricing


        | Model | 1K | 2K | 3K |

        | --- | --- | --- | --- |

        | seedream-5-lite | — | $0.052 | $0.052 |

        | seedream-5-lite-less-restriction | — | $0.065 | $0.065 |

        | seedream-5-pro | $0.068 | $0.136 | — |

        | seedream-5-pro-less-restriction | $0.085 | $0.17 | — |


        - Lite is flat-priced: 2K and 3K cost the same within the same
        moderation tier.

        - The `-less-restriction` variants are priced at a **+25% markup** over
        the strict variant at the same size.

        - **Pro reference image surcharge**: the first reference image is free;
        each additional reference image adds **$0.003** (e.g. 3 reference images
        = +$0.006). Lite has no reference image surcharge.


        # Parameters


        ## size

        Controls output resolution.


        - Lite models: `2K` (default) or `3K`.

        - Pro models: `1K` (default) or `2K`. Pro 2K renders at roughly twice
        the pixel dimensions of 1K (e.g. 16:9 → 2560x1440 vs 1312x736).


        ## aspect_ratio

        Supported ratios: `1:1`, `16:9`, `9:16`, `4:3`, `3:4`, `3:2`, `2:3`,
        `4:5`, `5:4`, `21:9`. Default: `1:1`.


        The upstream API does not accept an `aspect_ratio` field directly; this
        engine encodes the requested ratio into the pixel dimensions sent
        upstream.


        ## output_format

        Output image format. Accepted values: `jpeg` (default), `png`, `webp`.


        ## image_urls

        Optional. Provide up to 10 image URLs to use as references for editing /
        style transfer. Use publicly accessible URLs (CDN or cloud storage);
        signed/expiring URLs may fail.


        For Pro models, the first reference image is free and each additional
        image adds $0.003 (see Pricing).


        ## sequential_image_generation (advanced, Lite only)

        `disabled` (default) or `auto`. When `auto`, supply `max_images` (1–15)
        to control batch size; the model will return multiple related images in
        a single request. **Not supported on Pro models** — these fields are
        ignored for `seedream-5-pro` and `seedream-5-pro-less-restriction`.


        # Content moderation


        - All models apply content moderation. Submissions found to contain
        disallowed content are rejected and your credits are refunded.

        - **Strict models** apply our standard content review.

        - **`-less-restriction` models** apply a more permissive content review.
        A rejection is final and is not retried — your credits are refunded and
        the task ends with a content-violation error.


        # Response


        Seedream is delivered synchronously. The response contains the generated
        image URLs directly — no polling is required.


        # Tips


        - Use publicly accessible URLs for any reference images.

        - For higher resolutions (Lite 3K, Pro 2K), expect slightly longer
        generation times.

        - The output is one or more images (not video).
      operationId: seedream-5-lite/create-task
      tags:
        - Endpoints/Seedream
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
                    - seedream
                  default: seedream
                task_type:
                  type: string
                  description: the task type
                  enum:
                    - seedream-5-lite
                    - seedream-5-lite-less-restriction
                    - seedream-5-pro
                    - seedream-5-pro-less-restriction
                input:
                  type: object
                  properties:
                    prompt:
                      type: string
                      description: >-
                        the text prompt describing the image to generate, or
                        edit instructions when used with image_urls
                    image_urls:
                      type: array
                      items:
                        type: string
                        description: reference image URL for editing
                      description: >-
                        optional array of image URLs for image editing. Maximum
                        10 images. For pro models, the first reference image is
                        free and each additional image adds $0.003.
                    aspect_ratio:
                      type: string
                      description: aspect ratio of the generated image
                      enum:
                        - '1:1'
                        - '16:9'
                        - '9:16'
                        - '4:3'
                        - '3:4'
                        - '3:2'
                        - '2:3'
                        - '4:5'
                        - '5:4'
                        - '21:9'
                      default: '1:1'
                    output_format:
                      type: string
                      description: output image format
                      enum:
                        - png
                        - jpeg
                      default: jpeg
                    size:
                      type: string
                      enum:
                        - 1K
                        - 2K
                        - 3K
                      description: >-
                        output resolution. Lite models: 2K (default) or 3K,
                        flat-priced. Pro models: 1K (default) or 2K, 2K costs 2x
                        of 1K.
                  required:
                    - prompt
                  description: the input parameters for the Seedream 5 task
                  x-apidog-orders:
                    - prompt
                    - image_urls
                    - aspect_ratio
                    - output_format
                    - size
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
              '1':
                value:
                  model: seedream
                  task_type: seedream-5-lite
                  input:
                    prompt: >-
                      A golden retriever playing in a field of sunflowers at
                      sunset
                    aspect_ratio: '16:9'
                    output_format: png
                    size: 2K
                summary: text to image
              '2':
                value:
                  model: seedream
                  task_type: seedream-5-lite
                  input:
                    prompt: Change the background to a beach sunset
                    image_urls:
                      - https://example.com/source-image.png
                    aspect_ratio: '1:1'
                    output_format: png
                    size: 2K
                summary: image edit
              '3':
                value:
                  model: seedream
                  task_type: seedream-5-pro
                  input:
                    prompt: >-
                      A serene mountain lake at sunrise with mist,
                      photorealistic
                    aspect_ratio: '16:9'
                    output_format: png
                    size: 1K
                summary: pro text to image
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
                        description: >-
                          Hover on the "Completed" option and you could see the
                          explanation of all status:
                          completed/processing/pending/failed/staged
                      input:
                        type: object
                        properties: {}
                        x-apidog-orders: []
                      output:
                        type: object
                        properties:
                          image_url:
                            type: string
                            description: the result image URL
                          image_urls:
                            type: array
                            items:
                              type: string
                              description: each result image URL
                            description: >-
                              array of result image URLs (may return multiple
                              images)
                        x-apidog-orders:
                          - image_url
                          - image_urls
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
                            description: The time when the task started processing.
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
                        type: 'null'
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
                      should follow:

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
              example:
                code: 200
                data:
                  task_id: a1b2c3d4-e5f6-7890-abcd-ef1234567890
                  model: seedream
                  task_type: seedream-5-lite
                  status: pending
                  config:
                    service_mode: ''
                    webhook_config:
                      endpoint: ''
                      secret: ''
                  input:
                    prompt: >-
                      A golden retriever playing in a field of sunflowers at
                      sunset
                    aspect_ratio: '16:9'
                    output_format: png
                    size: 2K
                  output: null
                  meta:
                    created_at: '2026-03-16T10:00:00.000000000Z'
                    started_at: '0001-01-01T00:00:00Z'
                    ended_at: '0001-01-01T00:00:00Z'
                    usage:
                      type: point
                      frozen: 0
                      consume: 520000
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
          x-apidog-name: ''
      security: []
      x-apidog-folder: Endpoints/Seedream
      x-apidog-status: released
      x-run-in-apidog: https://app.apidog.com/web/project/675356/apis/api-30873571-run
components:
  schemas: {}
  securitySchemes: {}
servers:
  - url: https://api.piapi.ai
    description: Develop Env
security: []

```
