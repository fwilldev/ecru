# Google - Nano Banana 3 Segment

## OpenAPI Specification

```yaml
openapi: 3.0.1
info:
  title: ""
  description: ""
  version: 1.0.0
paths:
  /api/v1/jobs/createTask:
    post:
      summary: Google - Nano Banana 3 Segment
      deprecated: false
      description: >-
        Cut out objects from an image with Google's Nano Banana 3. Each object
        is returned as its own transparent PNG. Describe the objects in
        `objects`, mark the target on a copy of the image with
        `marked_image_url`, or use both. The model uses the parameter `"model":
        "nano-banana-3-segment"`.


        ## Output


        - `resultJson.resultUrls` contains one transparent PNG per item in
        `objects`, in the same order as the items. With `marked_image_url`
        alone, it contains one image of the marked object.

        - The output resolution is set by `resolution` (default `1K`), and the
        layout by `placement` (default `original`).


        ### Placement


        - `original`: each result has the same aspect ratio as the source image,
        sized by `resolution`, with the object at its original position and
        everything else transparent. To overlay a result on the source image,
        first scale it to the source image's size.

        - `centered`: the object is centered and tightly cropped, and each
        result can have a different size. The object is redrawn as a cleaner
        version of the same kind of object; use `original` when the result needs
        to stay faithful to the source.


        ::: tip[]

        Billing is based on the number of output images. See
        [Pricing](https://kie.ai/pricing).

        :::


        ## Query Task Status


        After submitting a task, use the unified query endpoint to check
        progress and retrieve results:


        <Card title="Get Task Details" icon="lucide-list-checks"
        href="/market/common/get-task-detail">
          Learn how to query task status and retrieve generation results
        </Card>


        ::: tip[]

        For production use, we recommend using the `callBackUrl` parameter to
        receive automatic notifications when generation completes, rather than
        polling the status endpoint.

        :::


        ## Related Resources


        <CardGroup cols={2}>
          <Card title="Market Overview" icon="lucide-store" href="/market/quickstart">
            Explore all available models
          </Card>
          <Card title="Common API" icon="lucide-cog" href="/common-api/get-account-credits">
            Check credits and account usage
          </Card>
        </CardGroup>
      operationId: nano-banana-3-segment
      tags:
        - docs/en/Market/Image    Models/Google
      parameters: []
      requestBody:
        content:
          application/json:
            schema:
              type: object
              required:
                - model
                - input
              properties:
                model:
                  type: string
                  description: |-
                    The model name to use for this task. Required field.

                    - Must be `nano-banana-3-segment` for this endpoint
                  enum:
                    - nano-banana-3-segment
                  default: nano-banana-3-segment
                  examples:
                    - nano-banana-3-segment
                callBackUrl:
                  type: string
                  format: uri
                  description: >-
                    The URL to receive task completion updates. Optional but
                    recommended for production use.


                    - System will POST task status and results to this URL when
                    the task completes

                    - Callback includes generated content URLs and task
                    information

                    - Your callback endpoint should accept POST requests with
                    JSON payload containing results

                    - Alternatively, use the Get Task Details endpoint to poll
                    task status

                    - To ensure callback security, see [Webhook Verification
                    Guide](/common-api/webhook-verification) for signature
                    verification implementation
                  examples:
                    - https://your-domain.com/api/callback
                input:
                  type: object
                  description: Input parameters for the task
                  required:
                    - image_url
                  properties:
                    image_url:
                      type: string
                      format: uri
                      description: >-
                        URL of the source image. Required.


                        - Exactly 1 image

                        - Accepted types: PNG, JPEG; max 50 MB

                        - Must be a publicly accessible URL; pass the file URL
                        (after upload), not file contents
                    objects:
                      type: array
                      items:
                        type: string
                        minLength: 1
                        maxLength: 200
                      minItems: 1
                      maxItems: 6
                      description: >-
                        Objects to cut out, one item per object. At least one of
                        `objects` and `marked_image_url` is required.


                        - 1 to 6 items; each item is 1 to 200 characters and
                        cannot be blank

                        - One transparent PNG is returned per item, in the same
                        order as the items

                        - To get several objects of the same kind in one image,
                        describe them in one item (for example, the two pine
                        trees on the left)


                        Related parameters:

                        - `marked_image_url`: when both are set, the items
                        describe the marked objects
                    marked_image_url:
                      type: string
                      format: uri
                      description: >-
                        URL of a marked copy of the source image. At least one
                        of `objects` and `marked_image_url` is required.


                        - A copy of `image_url` with the same width and height,
                        with the target object marked by a red box or circle

                        - Useful when an object is hard to describe in words, or
                        when the image contains several similar objects

                        - When used without `objects`, one image of the marked
                        object is returned

                        - The marks do not appear in the results

                        - Accepted types: PNG, JPEG; max 50 MB
                    placement:
                      type: string
                      enum:
                        - original
                        - centered
                      default: original
                      description: >-
                        How each object is placed in its result. Optional.


                        - `original`: same aspect ratio as the source image,
                        with the object at its original position and everything
                        else transparent; scale the result to the source image's
                        size before overlaying it

                        - `centered`: the object is centered and tightly
                        cropped, and each result can have a different size; the
                        object is redrawn as a cleaner version of the same kind
                        of object. Use `original` to stay faithful to the source

                        - Default: `original`
                    resolution:
                      type: string
                      enum:
                        - 1K
                        - 2K
                        - 4K
                        - 8K
                      default: 1K
                      description: |-
                        Resolution of each output image. Optional.

                        - `1K`, `2K`, `4K`, or `8K`
                        - Default: `1K`
                    prompt:
                      type: string
                      maxLength: 500
                      description: |-
                        Additional instructions for the cutout. Optional.

                        - For example: exclude the reflection in the water
                        - Up to 500 characters
                  x-apidog-orders:
                    - image_url
                    - objects
                    - marked_image_url
                    - placement
                    - resolution
                    - prompt
                  x-apidog-ignore-properties: []
              x-apidog-orders:
                - model
                - callBackUrl
                - input
              x-apidog-ignore-properties: []
            example:
              model: nano-banana-3-segment
              callBackUrl: https://your-domain.com/api/callback
              input:
                image_url: https://example.com/images/photo.jpg
                objects:
                  - the mint green bicycle
                  - the glass greenhouse
                placement: original
                resolution: 1K
      responses:
        "200":
          description: Request successful.
          content:
            application/json:
              schema:
                type: object
                required:
                  - data
                properties:
                  code:
                    type: integer
                    description: >-
                      Status code of the request. The HTTP status is 200 even
                      when the request fails, so always check this field: 200
                      means success; any other value means the request failed
                      and msg describes the reason. Common values: 401 invalid
                      or missing API key; 402 insufficient credits; 429 rate
                      limit exceeded; 422 or 500 the request could not be
                      processed (read msg and check your parameters before
                      retrying).
                    enum:
                      - 200
                      - 401
                      - 402
                      - 404
                      - 422
                      - 429
                      - 433
                      - 455
                      - 500
                      - 501
                      - 505
                  msg:
                    type: string
                    description: Response message, error description upon failure
                    examples:
                      - success
                  data:
                    type: object
                    required:
                      - taskId
                    properties:
                      taskId:
                        type: string
                        description: >-
                          The task ID can be used with the "Get Task Details"
                          endpoint to query the task status.
                        examples:
                          - e2a7c4f9b05d4718a3c6f1d8e9b2047c
                    x-apidog-orders:
                      - taskId
                    x-apidog-ignore-properties: []
                x-apidog-orders:
                  - code
                  - msg
                  - data
                x-apidog-ignore-properties: []
              example:
                code: 200
                msg: success
                data:
                  taskId: e2a7c4f9b05d4718a3c6f1d8e9b2047c
          headers: {}
          x-apidog-name: Success
        "500":
          description: Server error.
          content:
            application/json:
              schema:
                type: object
                properties:
                  code:
                    type: integer
                    description: >-
                      Response status code


                      - **200**: Success - Request has been processed
                      successfully

                      - **401**: Unauthorized - Authentication credentials are
                      missing or invalid

                      - **402**: Insufficient Credits - Account does not have
                      enough credits to perform the operation

                      - **404**: Not Found - The requested resource or endpoint
                      does not exist

                      - **408**: Timeout - No result has been returned for over
                      10 minutes.

                      - **422**: Validation Error - The request parameters
                      failed validation checks

                      - **429**: Rate Limited - Request limit has been exceeded
                      for this resource

                      - **455**: Service Unavailable - System is currently
                      undergoing maintenance

                      - **500**: Server Error - An unexpected error occurred
                      while processing the request

                      - **501**: Generation Failed - Content generation task
                      failed

                      - **505**: Feature Disabled - The requested feature is
                      currently disabled
                  msg:
                    type: string
                    description: Response message, error description when failed
                  data:
                    type: object
                    properties: {}
                    x-apidog-orders: []
                    x-apidog-ignore-properties: []
                x-apidog-orders:
                  - code
                  - msg
                  - data
                required:
                  - code
                  - msg
                  - data
                x-apidog-ignore-properties: []
              example:
                code: 500
                msg: >-
                  Server Error - An unexpected error occurred while processing
                  the request
                data: null
          headers: {}
          x-apidog-name: Error
      security:
        - BearerAuth: []
          x-apidog:
            required: true
            schemeGroups:
              - id: _K68pFi7DJw9f1w8M0nIP
                schemeIds:
                  - BearerAuth
            use:
              id: _K68pFi7DJw9f1w8M0nIP
      callbacks:
        onImageGenerated:
          "{$request.body#/callBackUrl}":
            post:
              summary: Image Segmentation Callback
              description: Sent when the task succeeds or fails.
              requestBody:
                required: true
                content:
                  application/json:
                    schema:
                      type: object
                      properties:
                        code:
                          type: integer
                          description: >-
                            200: success. 501: failure; see data.failCode and
                            data.failMsg.
                          enum:
                            - 200
                            - 501
                        msg:
                          type: string
                          description: Status message
                          example: Playground task completed successfully.
                        data:
                          type: object
                          properties:
                            taskId:
                              type: string
                              description: Task ID
                              example: e2a7c4f9b05d4718a3c6f1d8e9b2047c
                            model:
                              type: string
                              description: Model used for the task
                              example: nano-banana-3-segment
                            state:
                              type: string
                              enum:
                                - success
                                - fail
                              description: Task status
                              example: success
                            param:
                              type: string
                              description: >-
                                Parameters submitted when creating the task, in
                                JSON string format
                              example: >-
                                {"input":"{\"image_url\":\"https://example.com/images/photo.jpg\",\"objects\":[\"the
                                mint green bicycle\",\"the glass
                                greenhouse\"],\"placement\":\"original\",\"resolution\":\"1K\"}","callBackUrl":"https://your-domain.com/api/callback","model":"nano-banana-3-segment"}
                            resultJson:
                              type: string
                              description: >-
                                Result in JSON string format. Present only when
                                state is success. After parsing, resultUrls
                                contains one transparent PNG per item in
                                objects, in the same order as the items.
                              example: >-
                                {"resultUrls":["https://example.com/results/nb3-segment-1.png","https://example.com/results/nb3-segment-2.png"]}
                            completeTime:
                              type: integer
                              format: int64
                              description: >-
                                Task completion time, represented as a Unix
                                timestamp in milliseconds
                            createTime:
                              type: integer
                              format: int64
                              description: >-
                                Task creation time, represented as a Unix
                                timestamp in milliseconds
                            costTime:
                              type: integer
                              description: >-
                                Processing time in seconds. Present on both
                                success and failure callbacks.
                            creditsConsumed:
                              type: number
                              format: double
                              description: >-
                                Credits consumed by the task; 0 for failed
                                tasks.
                            updateTime:
                              type: integer
                              format: int64
                              description: >-
                                Use completeTime as the completion time;
                                updateTime may equal createTime.
                            failCode:
                              type: string
                              description: >-
                                Failure code, a numeric string such as "400" or
                                "500". Present only when state is fail.
                              example: "500"
                            failMsg:
                              type: string
                              description: Failure reason. Present only when state is fail.
                              example: <error detail>
                    examples:
                      success:
                        summary: Success
                        value:
                          code: 200
                          msg: Playground task completed successfully.
                          data:
                            taskId: e2a7c4f9b05d4718a3c6f1d8e9b2047c
                            model: nano-banana-3-segment
                            state: success
                            param: >-
                              {"input":"{\"image_url\":\"https://example.com/images/photo.jpg\",\"objects\":[\"the
                              mint green bicycle\",\"the glass
                              greenhouse\"],\"placement\":\"original\",\"resolution\":\"1K\"}","callBackUrl":"https://your-domain.com/api/callback","model":"nano-banana-3-segment"}
                            resultJson: >-
                              {"resultUrls":["https://example.com/results/nb3-segment-1.png","https://example.com/results/nb3-segment-2.png"]}
                      failure:
                        summary: Failure
                        value:
                          code: 501
                          msg: Playground task failed.
                          data:
                            taskId: e2a7c4f9b05d4718a3c6f1d8e9b2047c
                            model: nano-banana-3-segment
                            state: fail
                            param: >-
                              {"input":"{\"image_url\":\"https://example.com/images/photo.jpg\",\"objects\":[\"the
                              mint green bicycle\",\"the glass
                              greenhouse\"],\"placement\":\"original\",\"resolution\":\"1K\"}","callBackUrl":"https://your-domain.com/api/callback","model":"nano-banana-3-segment"}
                            failCode: "500"
                            failMsg: <error detail>
                            creditsConsumed: 0
              responses:
                "200":
                  description: Callback received successfully
      x-apidog-folder: docs/en/Market/Image    Models/Google
      x-apidog-status: released
      x-run-in-apidog: https://app.apidog.com/web/project/1184766/apis/api-48381938-run
components:
  schemas: {}
  securitySchemes:
    BearerAuth:
      type: bearer
      scheme: bearer
      bearerFormat: API Key
      description: >-
        All API requests require a Bearer Token. Add the header `Authorization:
        Bearer YOUR_API_KEY` to authenticate requests.
    BearerAuth1:
      type: bearer
      scheme: bearer
      bearerFormat: API Key
      description: >-
        所有 API 请求都需要 Bearer Token。请在请求头中添加 `Authorization: Bearer YOUR_API_KEY`
        进行身份验证。
servers:
  - url: https://api.kie.ai
    description: 正式环境
security:
  - BearerAuth: []
    x-apidog:
      schemeGroups:
        - id: kn8M4YUlc5i0A0179ezwx
          schemeIds:
            - BearerAuth
      required: true
      use:
        id: kn8M4YUlc5i0A0179ezwx
      scopes:
        kn8M4YUlc5i0A0179ezwx:
          BearerAuth: []
```
