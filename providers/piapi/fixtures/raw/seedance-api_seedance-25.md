# Seedance 2.5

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
      summary: Seedance 2.5
      deprecated: false
      description: >-
        # Overview

        Seedance 2.5 is the flagship Seedance model family, providing
        high-quality video generation from text prompts, with optional image
        references to control subject appearance or style, plus video and audio
        references. Standard and Flash variants are available under separate
        task types.


        Currently available models:

        - seedance-2.5

        - seedance-2.5-less-restriction

        - seedance-2.5-flash

        - seedance-2.5-flash-nsfw



        # Pricing


        Price per second(USD)


        | Model | 480p | 720p | 1080p |

        | --- | --- | --- | --- |

        | seedance-2.5 | 0.15 | 0.35 | 0.80 |

        | seedance-2.5-less-restriction | 0.165 | 0.385 | 0.88 |

        | seedance-2.5-flash | 0.14 | 0.30 | — |

        | seedance-2.5-flash-nsfw | 0.15 | 0.33 | — |


        - With video references, billing is based on input video duration ×
        (price per second / 2) + output duration × price per second.

        - Video editing tasks (`omni_reference_task_type: edit`, `duration: -1`)
        let the model choose the output length. Credits are reserved from your
        source video duration when the task is submitted, then **settled against
        the duration of the video actually produced** — if the result is shorter
        than the reservation, the difference is returned to your balance.

        - 4K (2160p) is not available for seedance-2.5.

        - Draft mode: the draft is billed at the 480p price and the final video
        at the 1080p price — see Draft Mode below.


        # Note

        - Peak hours: during high-traffic periods, queue times may be extended.

        - Resolution: `480p`, `720p` or `1080p`; defaults to `720p` when
        omitted. `4K` is not supported and will be rejected.

        - Duration: any integer from 4 to 30 seconds (default 5).

        - Reference images: the API supports using one or more images as
        references in your prompts. See Using Image References for syntax.
        Maximum 30 images.

        - Video/Audio references: maximum 10 videos, maximum 10 audios; total
        audio reference duration and total video reference duration must each
        not exceed 30s. Audio-only references are allowed.

        - Aspect ratio: `16:9` (default), `9:16`, `4:3`, `3:4`, `21:9`, `1:1`,
        or `adaptive`. With `adaptive` the model selects the aspect ratio from
        the task type and the inputs. For video editing and video extension
        tasks `adaptive` is the only accepted value — see Video Editing and
        Video Extension below. For other tasks, the aspect ratio of the
        reference image takes precedence over the aspect ratio specified in the
        request parameters.


        # Seedance 2.5 Flash

        - Flash supports `480p` and `720p` output only; `1080p` is not
        supported.

        - Flash supports 4–30 second videos.

        - Reference limits for Flash are up to 10 images, 5 videos, and 5 audio
        clips.

        - Flash does not support Draft mode.

        - `seedance-2.5-flash` is the standard moderation variant;
        `seedance-2.5-flash-nsfw` is the less-restriction variant.


        # Video Editing and Video Extension

        Besides reference-guided generation, `seedance-2.5` can edit an existing
        video or extend one forward or backward. The model classifies the task
        from your prompt intent (for example "extend forward", "continue", or an
        instruction to change something in the source video), so these tasks
        have parameter requirements that differ from ordinary generation.


        Declare the task with `omni_reference_task_type` to have those
        requirements validated when the task is submitted, instead of the task
        failing later.


        | `omni_reference_task_type` | Meaning | Requirements |

        | --- | --- | --- |

        | `auto` (default) | The model infers the task from your prompt and the
        supplied references. | Parameters that do not match the task the model
        actually selects cause the task to fail after submission. |

        | `reference` | Reference-guided generation from images, videos or
        audio. | No special `aspect_ratio` or `duration` requirement. |

        | `edit` | Edits the visuals or audio of a source video. | At least one
        entry in `video_urls`; the source video must be 4–30 seconds;
        `aspect_ratio` must be `adaptive`; `duration` must be `-1`. |

        | `extend` | Extends a source video forward or backward. | At least one
        entry in `video_urls`; `aspect_ratio` must be `adaptive`. `duration` is
        the requested output length (4–30 seconds). |


        ## Why `adaptive` is required

        For editing and extension the model picks the source video to work from,
        and the output keeps that video's aspect ratio — so no fixed ratio can
        be honoured. `adaptive` is therefore the only accepted value for these
        two task types. For `edit` the output length also follows the source
        video, which is why `duration` must be `-1`.


        If you declare `edit` or `extend` and omit `aspect_ratio` (and, for
        `edit`, `duration`), the required values are filled in for you.
        Supplying a conflicting fixed value is rejected with 400 rather than
        silently overridden.


        ## Notes

        - The model re-checks the task type from the prompt while processing. If
        the task it identifies does not match the value you declared, the task
        fails — keep the prompt consistent with `omni_reference_task_type`.

        - For `seedance-2.5-less-restriction` editing requests, set
        `auto_upload_assets` to `false` so the source video URL stays directly
        readable; the source duration has to be measured to reserve credits.

        - Billing for editing follows the reservation-and-settlement rule
        described under Pricing above.


        ## Example — extend a video forward

        ```json

        {
          "model": "seedance",
          "task_type": "seedance-2.5",
          "input": {
            "prompt": "Extend @video1 forward: the camera keeps drifting over the water as the sun sets",
            "mode": "omni_reference",
            "omni_reference_task_type": "extend",
            "video_urls": ["https://example.com/source.mp4"],
            "aspect_ratio": "adaptive",
            "duration": 8,
            "resolution": "720p"
          }
        }

        ```


        ## Example — edit a video

        ```json

        {
          "model": "seedance",
          "task_type": "seedance-2.5",
          "input": {
            "prompt": "In @video1, change the lighting to a warm golden hour",
            "mode": "omni_reference",
            "omni_reference_task_type": "edit",
            "video_urls": ["https://example.com/source.mp4"],
            "aspect_ratio": "adaptive",
            "duration": -1,
            "resolution": "720p"
          }
        }

        ```


        # Draft Mode

        Draft mode is a two-step workflow for `seedance-2.5` and
        `seedance-2.5-less-restriction`. First generate a low-cost 480p draft to
        check the composition, camera movement, subject motion and prompt
        intent; then turn an approved draft into a 1080p final video that keeps
        the draft's content.


        ## Step 1 — generate a draft

        Set `draft` to `true`. `resolution` must be `480p`; any other value is
        rejected with 400. All other parameters (prompt, image/video/audio
        references, `duration`, `aspect_ratio`, `omni_reference_task_type`) work
        exactly as in a normal task. The `task_id` returned by this request is
        the draft ID used in step 2.


        ## Step 2 — generate the final video

        Create a new task with `draft_task_id` set to the draft's `task_id` and
        `resolution` set to `1080p` (the only accepted value). Use the same
        `task_type` as the draft.

        - Omit `prompt`, `image_urls`, `video_urls`, `audio_urls`, `duration`,
        `aspect_ratio`, `seed`, `audio` and `omni_reference_task_type`. They are
        reused from the draft automatically; supplying any of them — even with
        the same value — is rejected with 400.

        - `draft` and `draft_task_id` cannot be used in the same request.


        ## Requirements

        - The draft must belong to your account, use the same `task_type`, and
        have completed successfully.

        - A draft can be used for step 2 for 7 days after it was created.

        - Draft mode is available only for `seedance-2.5` and
        `seedance-2.5-less-restriction`. Other task types reject `draft` and
        `draft_task_id`.


        ## Billing

        Each step is billed separately at the per-second price of its resolution
        (see Pricing above).


        | Step | Resolution | Example: 4-second `seedance-2.5` video |

        | --- | --- | --- |

        | Step 1 — draft | 480p | \$0.60 |

        | Step 2 — final video | 1080p | \$3.20 |


        If the draft used video references, step 2 is also billed for the same
        input video duration at half the 1080p price per second. The draft video
        itself is not billed as an input.


        ## Example — step 1 (draft)

        ```json

        {
          "model": "seedance",
          "task_type": "seedance-2.5",
          "input": {
            "prompt": "A red paper boat drifts slowly across a calm pond at sunrise, gentle ripples, soft morning light.",
            "mode": "text_to_video",
            "duration": 4,
            "aspect_ratio": "16:9",
            "resolution": "480p",
            "draft": true
          }
        }

        ```


        ## Example — step 2 (final video from the draft)

        ```json

        {
          "model": "seedance",
          "task_type": "seedance-2.5",
          "input": {
            "draft_task_id": "<task_id returned by step 1>",
            "resolution": "1080p"
          }
        }

        ```


        # Using References in Prompts

        When you include media in your request, you can reference them directly
        in the text prompt using @typeN placeholders, where N is the 1-based
        position within that media type.


        ## Syntax

        - @image1, @image2, … – reference images

        - @video1, @video2, … – reference videos

        - @audio1, @audio2, … – reference audios


        You can use multiple references in a single prompt to indicate different
        subjects or transitions.


        The engine automatically converts @imageN / @videoN / @audioN to the
        upstream API format for compatibility. You may also use the Chinese
        format (@图片N / @视频N / @音频N) directly if preferred.


        ## Examples

        ### Single image reference

        The cat in @image1 walks through a garden


        ### Morphing effect

        @image1 transforms into @image2


        ### Multi-subject scene

        The whale in @image1 meets the ninja in @image2


        ### Video + Audio reference

        The character in @image1 dances to @audio1 in the scene from @video1


        ## Validation

        If your prompt references media that was not provided (e.g., you use
        @image3 but only two images are supplied), the request will be rejected
        with a 400 Bad Request error.


        # Video References

        seedance-2.5 supports video references via the `video_urls` array. You
        can provide up to 10 video URLs. The input videos are used as references
        for the generation.


        ## How it works

        - Provide video URLs in the `video_urls` array (maximum 10; MP4/MOV
        only; maximum file size 200 MB per video).

        - Total video reference duration must not exceed 30 seconds.

        - Billing: input video duration × (price per second / 2) + output
        duration × price per second.

        - You may combine video references with image references (via
        `image_urls`) and audio references (via `audio_urls`).

        - Supported video formats: MP4 and MOV; each video must be 2–30 seconds
        and no larger than 200 MB. The input video must pass a content safety
        review.


        # Audio References

        seedance-2.5 supports audio references via the `audio_urls` array. You
        can provide up to 10 audio URLs (MP3/WAV only; maximum file size 15 MB
        per audio).


        ## How it works

        - Provide audio URLs in the `audio_urls` array (maximum 10; MP3/WAV
        only; maximum file size 15 MB per audio).

        - Total audio reference duration must not exceed 30 seconds.

        - Audio-only submissions are supported; audio references do not require
        an image or video reference.

        - Supported formats: mp3, wav.


        ## Tips

        - Use publicly accessible media URLs (e.g., hosted on a CDN or cloud
        storage).

        - Keep reference media short (5–15 seconds) for best results.

        - Describe the desired output clearly in your prompt.
      operationId: seedance/seedance-2.5
      tags:
        - Endpoints/Seedance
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
                  description: the model name
                  enum:
                    - seedance
                  default: seedance
                task_type:
                  type: string
                  description: >-
                    the task_type; Seedance 2.5 Standard and Flash variants are
                    supported.
                  enum:
                    - seedance-2.5
                    - seedance-2.5-less-restriction
                    - seedance-2.5-flash
                    - seedance-2.5-flash-nsfw
                  x-apidog-enum:
                    - value: seedance-2.5
                      name: ""
                      description: ""
                    - value: seedance-2.5-less-restriction
                      name: ""
                      description: ""
                    - value: seedance-2.5-flash
                      name: ""
                      description: "Flash variant: 480p/720p only."
                    - value: seedance-2.5-flash-nsfw
                      name: ""
                      description: "Flash less-restriction variant: 480p/720p only."
                input:
                  type: object
                  properties:
                    prompt:
                      type: string
                      description: >-
                        the text prompt describing the video to generate.
                        Required, except in draft mode step 2 (`draft_task_id`),
                        where it must be omitted.
                      maxLength: 4000
                    duration:
                      type: integer
                      description: >-
                        Duration of the generated video in seconds. Any integer
                        from 4 to 30. For `omni_reference_task_type: edit` use
                        `-1`: the output length follows the source video the
                        model selects.
                      minimum: -1
                      maximum: 30
                      default: 5
                    aspect_ratio:
                      type: string
                      description: >-
                        aspect ratio of the generated video. Use `adaptive` to
                        let the model choose it from the task type and the
                        inputs; `adaptive` is required for video editing and
                        video extension tasks (see the Video Editing and Video
                        Extension section).
                      enum:
                        - "16:9"
                        - "9:16"
                        - "4:3"
                        - "3:4"
                        - "21:9"
                        - "1:1"
                        - adaptive
                      default: "16:9"
                      x-apidog-enum:
                        - value: "16:9"
                          name: ""
                          description: ""
                        - value: "9:16"
                          name: ""
                          description: ""
                        - value: "4:3"
                          name: ""
                          description: ""
                        - value: "3:4"
                          name: ""
                          description: ""
                        - value: "21:9"
                          name: ""
                          description: ""
                        - value: "1:1"
                          name: ""
                          description: ""
                        - value: adaptive
                          name: ""
                          description: >-
                            The model selects the aspect ratio from the task
                            type and inputs. Required for video editing and
                            video extension.
                    resolution:
                      type: string
                      description: >-
                        resolution of the generated video. Standard Seedance 2.5
                        supports 480p/720p/1080p; Flash variants support
                        480p/720p only. Draft mode: step 1 requires 480p and
                        step 2 requires 1080p (standard variants only).
                      enum:
                        - 480p
                        - 720p
                        - 1080p
                      default: 720p
                      x-apidog-enum:
                        - value: 480p
                          name: ""
                          description: ""
                        - value: 720p
                          name: ""
                          description: ""
                        - value: 1080p
                          name: ""
                          description: ""
                    image_urls:
                      type: array
                      items:
                        type: string
                        description: reference image url
                      description: >-
                        Reference image URLs for image-to-video or to control
                        subject appearance. Maximum 30 images for standard
                        variants; Flash variants accept up to 10 images.
                    video_urls:
                      type: array
                      items:
                        type: string
                        description: reference video url
                      description: >-
                        Video reference URLs. Maximum 10 videos for standard
                        variants and 5 videos for Flash; each video must be
                        MP4/MOV, 2–30 seconds and up to 200 MB. Total video
                        reference duration must not exceed 30 seconds. Billing:
                        input video duration × (price per second / 2) + output
                        duration × price per second.
                    audio_urls:
                      type: array
                      items:
                        type: string
                        description: reference audio url
                      description: >-
                        Audio reference URLs. Maximum 10 audios for standard
                        variants and 5 audios for Flash; each audio must be
                        MP3/WAV, 2–30 seconds and up to 15 MB. Total audio
                        reference duration must not exceed 30 seconds.
                        Audio-only references are allowed.
                    omni_reference_task_type:
                      type: string
                      description: >-
                        Declares the omni-reference subtask so its requirements
                        are validated when the task is submitted. `edit` and
                        `extend` need at least one `video_urls` entry and
                        `aspect_ratio: adaptive`; `edit` also needs `duration:
                        -1`.
                      enum:
                        - auto
                        - reference
                        - edit
                        - extend
                      default: auto
                      x-apidog-enum:
                        - value: auto
                          name: ""
                          description: >-
                            The model infers the task from the prompt and
                            references.
                        - value: reference
                          name: ""
                          description: >-
                            Reference-guided generation. No special aspect_ratio
                            or duration requirement.
                        - value: edit
                          name: ""
                          description: >-
                            Edit a source video. Requires a video reference,
                            aspect_ratio adaptive and duration -1.
                        - value: extend
                          name: ""
                          description: >-
                            Extend a source video forward or backward. Requires
                            a video reference and aspect_ratio adaptive.
                    draft:
                      type: boolean
                      default: false
                      description: >-
                        Draft mode step 1. Set to true to generate a 480p draft;
                        resolution must be 480p. Only for seedance-2.5 and
                        seedance-2.5-less-restriction; Flash variants do not
                        support Draft mode.
                    draft_task_id:
                      type: string
                      description: >-
                        Draft mode step 2. The `task_id` of a completed draft
                        from your account, created within the last 7 days.
                        `resolution` must be `1080p`; omit prompt, references,
                        duration and aspect ratio. Cannot be combined with
                        `draft`.
                  description: |
                    the input param of the seedance-2.5 task
                  x-apidog-orders:
                    - prompt
                    - duration
                    - aspect_ratio
                    - omni_reference_task_type
                    - resolution
                    - image_urls
                    - video_urls
                    - audio_urls
                    - draft
                    - draft_task_id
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
                  model: seedance
                  task_type: seedance-2.5
                  input:
                    prompt: A woman sings and strums her guitar
                    duration: 5
                    aspect_ratio: "16:9"
                    resolution: 720p
                  config:
                    webhook_config:
                      endpoint: >-
                        https://webhook.site/440dc876-c92a-4ef7-a3c5-2f4a8f528601
                      secret: ""
                summary: text to video
              "2":
                value:
                  model: seedance
                  task_type: seedance-2.5
                  input:
                    aspect_ratio: "9:16"
                    duration: 5
                    resolution: 480p
                    image_urls:
                      - https://piapi.ai/workspace/qwen/txt_output_example.png
                    prompt: A woman interviews on street
                  config:
                    webhook_config:
                      endpoint: >-
                        https://webhook.site/49ed75f4-abc7-4fea-b33c-211323a4deb9
                      secret: ""
                summary: image to video
              "3":
                value:
                  model: seedance
                  task_type: seedance-2.5
                  input:
                    prompt: >-
                      Transform this video into a cinematic scene with warm
                      golden lighting, shallow depth of field, and subtle film
                      grain
                    video_urls:
                      - >-
                        https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerMeltdowns.mp4
                    image_urls:
                      - https://piapi.ai/workspace/qwen/txt_output_example.png
                    aspect_ratio: "16:9"
                summary: video reference
              "4":
                value:
                  model: seedance
                  task_type: seedance-2.5
                  input:
                    prompt: The character in @image1 dances to @audio1
                    image_urls:
                      - https://example.com/your-character-image.jpg
                    audio_urls:
                      - https://example.com/your-music.mp3
                    duration: 10
                    aspect_ratio: "16:9"
                summary: audio + image reference
              "5":
                value:
                  model: seedance
                  task_type: seedance-2.5
                  input:
                    prompt: >-
                      A red paper boat drifts slowly across a calm pond at
                      sunrise, gentle ripples, soft morning light.
                    mode: text_to_video
                    duration: 4
                    aspect_ratio: "16:9"
                    resolution: 480p
                    draft: true
                summary: draft step 1 (480p draft)
              "6":
                value:
                  model: seedance
                  task_type: seedance-2.5
                  input:
                    draft_task_id: <task_id returned by step 1>
                    resolution: 1080p
                summary: draft step 2 (1080p final from draft)
              "7":
                value:
                  model: seedance
                  task_type: seedance-2.5-flash
                  input:
                    prompt: >-
                      A cinematic apple fruit tea advertisement with crisp
                      close-ups and a refreshing upbeat mood.
                    duration: 5
                    aspect_ratio: "16:9"
                    resolution: 720p
                summary: Flash text to video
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
                          video:
                            type: string
                            description: URL of the generated video
                        required:
                          - video
                        x-apidog-orders:
                          - video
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
                Task created (pending):
                  summary: Task created (pending)
                  value:
                    code: 200
                    data:
                      task_id: 07ed43de-465d-43b1-b62c-44249b14d818
                      model: seedance
                      task_type: seedance-2.5
                      status: pending
                      config:
                        service_mode: ""
                        webhook_config:
                          endpoint: ""
                          secret: ""
                      input:
                        prompt: A woman sings and strums her guitar
                        mode: text_to_video
                        duration: 5
                        aspect_ratio: "16:9"
                        resolution: 720p
                      output: null
                      meta:
                        created_at: "2026-02-27T13:33:26.10346684Z"
                        started_at: "0001-01-01T00:00:00Z"
                        ended_at: "0001-01-01T00:00:00Z"
                        usage:
                          type: point
                          frozen: 30000000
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
                Task completed:
                  summary: Task completed
                  value:
                    code: 200
                    data:
                      task_id: 34b90e72-778d-4066-921f-98bb88677d19
                      model: seedance
                      task_type: seedance-2.5
                      status: completed
                      config:
                        service_mode: ""
                        webhook_config:
                          endpoint: ""
                          secret: ""
                      input:
                        prompt: >-
                          A golden retriever puppy chasing autumn leaves in a
                          park, warm sunlight, cinematic
                        mode: text_to_video
                        duration: 5
                        aspect_ratio: "16:9"
                        resolution: 720p
                      output:
                        video: >-
                          https://img.theapi.app/ephemeral/beed3a95-b3fe-487e-aed0-df036bfc4c42.mp4
                      meta:
                        created_at: "2026-03-18T00:42:40.682849488Z"
                        started_at: "2026-03-18T00:42:43.09596373Z"
                        ended_at: "2026-03-18T00:49:24.009330016Z"
                        usage:
                          type: point
                          frozen: 0
                          consume: 30000000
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
      x-apidog-folder: Endpoints/Seedance
      x-apidog-status: released
      x-run-in-apidog: https://app.apidog.com/web/project/675356/apis/api-28734967-run
components:
  schemas: {}
  securitySchemes: {}
servers:
  - url: https://api.piapi.ai
    description: Develop Env
security: []
````
