# Ming Image Text to Image

Source: https://docs.novita.ai/api-reference/model-apis-ming-image-txt2img

Generate images from a text prompt with ming-image-0.1-design using the OpenAI image generations protocol, setting size, png or jpeg output, and watermark.

`POST https://api.novita.ai/openai/v1/images/generations`

Ming Image — an image generation model family. `ming-image-0.1-design` supports text-to-image generation using the OpenAI Image generations protocol.

- `ming-image-0.1-design`: Supports text-to-image, using the OpenAI Image generations protocol.
- `ming-image-0.1-design-layer`: Only supports layer decoupling, using the OpenAI Image edits protocol (see the [Ming Image Layer Decoupling](/api-reference/model-apis-ming-image-layer) API).

## Request Headers

**Content-Type** `string` _required_

Supports: `application/json`

**Authorization** `string` _required_

Bearer authentication format, for example: Bearer \{\{API Key}}.

## Request Body

**model** `enum` _required_

The model name. Available values: `ming-image-0.1-design`

**prompt** `string` _required_

The text description of the image.

**output_format** `string` (default: png)

The output image format. Must be one of `png` or `jpeg`.

**response_format** `string` (default: b64_json)

The form in which the image is returned, default is `b64_json`. Available values: `url`, `b64_json`. Note: `url` is valid for 24 hours.

**size** `string` (default: auto)

The output image size, default `auto` selects automatically based on the model. Format `"{w}x{h}"`, e.g. `"1024x1024"`.

`ming-image-0.1-design` size only supports 1k and above, e.g. `"1024x1024"`, `"2048x2048"`.

**watermark** `boolean` (default: false)

Controls whether a watermark is added to the AI-generated image. `true`: enables the explicit watermark and implicit digital watermark on AI-generated images, complying with policy requirements. `false`: disables all watermarks.

## Response

**created** `integer` _required_
