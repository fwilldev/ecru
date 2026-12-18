<!-- Source: https://ai.google.dev/gemini-api/docs/image-generation (section "Hard mask-based editing", fetched 2026-12-18 as image-generation.md.txt). Excerpt. -->

### Hard mask-based editing {#hard-mask-editing}

Available only on Gemini Nano Banana 3 (`gemini-nano-banana-3`) on `v1beta`,
hard mask-based editing restricts edits to the white region of a binary PNG mask
while keeping unmasked black pixels preserved. Tag one input image with
`annotations: [{"type": "image_metadata", "reference_type": "base_image"}]` and
a matching-size binary PNG with `reference_type: "mask"`.

Python

```python
import base64
from google import genai

client = genai.Client(http_options={"api_version": "v1beta", "timeout": 300_000})

with open("base_photo.png", "rb") as f:
    base_b64 = base64.b64encode(f.read()).decode("utf-8")
with open("binary_mask.png", "rb") as f:
    mask_b64 = base64.b64encode(f.read()).decode("utf-8")

interaction = client.interactions.create(
    model="gemini-nano-banana-3",
    input=[
        {
            "type": "image",
            "mime_type": "image/png",
            "data": base_b64,
            "annotations": [
                {"type": "image_metadata", "reference_type": "base_image"}
            ],
        },
        {
            "type": "image",
            "mime_type": "image/png",
            "data": mask_b64,
            "annotations": [
                {"type": "image_metadata", "reference_type": "mask"}
            ],
        },
        {
            "type": "text",
            "text": (
                "Replace the cracked blue mug inside the masked area with a matte "
                "terracotta ceramic mug with a carved leaf pattern, matching the "
                "soft workshop lighting."
            ),
        },
    ],
    response_modalities=["text", "image"],
    response_format={"type": "image", "mime_type": "image/png", "image_size": "2K"},
    generation_config={"thinking_level": "medium"},
)

if interaction.output_image and interaction.output_image.data:
    with open("edited_mug.png", "wb") as f:
        f.write(base64.b64decode(interaction.output_image.data))
```

JavaScript

```javascript
import { GoogleGenAI } from "@google/genai";
import * as fs from "node:fs";

async function main() {
  const ai = new GoogleGenAI({ httpOptions: { apiVersion: "v1beta", timeout: 300_000 } });
  const baseB64 = fs.readFileSync("base_photo.png", { encoding: "base64" });
  const maskB64 = fs.readFileSync("binary_mask.png", { encoding: "base64" });

  const interaction = await ai.interactions.create({
    model: "gemini-nano-banana-3",
    input: [
      {
        type: "image",
        mime_type: "image/png",
        data: baseB64,
        annotations: [{ type: "image_metadata", reference_type: "base_image" }],
      },
      {
        type: "image",
        mime_type: "image/png",
        data: maskB64,
        annotations: [{ type: "image_metadata", reference_type: "mask" }],
      },
      {
        type: "text",
        text: "Replace the cracked blue mug inside the masked area with a matte terracotta ceramic mug with a carved leaf pattern, matching the soft workshop lighting.",
      },
    ],
    response_modalities: ["text", "image"],
    generation_config: { thinking_level: "medium" },
    response_format: { type: "image", mime_type: "image/png", image_size: "2K" },
  });

  if (interaction.output_image && interaction.output_image.data) {
    fs.writeFileSync("edited_mug.png", Buffer.from(interaction.output_image.data, "base64"));
  }
}

await main();
```

C#

```csharp
using Google.GenAI;
using Google.GenAI.Interactions.Models.Interactions;
using HttpOptions = Google.GenAI.Types.HttpOptions;

var client = new Client(httpOptions: new HttpOptions
{
    ApiVersion = "v1beta",
    Timeout = 300_000,
});
var baseB64 = Convert.ToBase64String(await File.ReadAllBytesAsync("base_photo.png"));
var maskB64 = Convert.ToBase64String(await File.ReadAllBytesAsync("binary_mask.png"));

var response = await client.Interactions.CreateAsync(new CreateModelInteraction
{
    Model = "gemini-nano-banana-3",
    Input = InteractionsInput.CreateArrayOfContent(new List<Content>
    {
        Content.CreateImage(new ImageContent
        {
            MimeType = ImageContentMimeType.ImagePng,
            Data = baseB64,
            Annotations = new List<ImageAnnotation>
            {
                ImageAnnotation.CreateImageMetadata(new ImageMetadata
                {
                    ReferenceType = ImageReferenceType.BaseImage,
                }),
            },
        }),
        Content.CreateImage(new ImageContent
        {
            MimeType = ImageContentMimeType.ImagePng,
            Data = maskB64,
            Annotations = new List<ImageAnnotation>
            {
                ImageAnnotation.CreateImageMetadata(new ImageMetadata
                {
                    ReferenceType = ImageReferenceType.Mask,
                }),
            },
        }),
        Content.CreateText(new TextContent
        {
            Text =
                "Replace the cracked blue mug inside the masked area with a matte " +
                "terracotta ceramic mug with a carved leaf pattern, matching the " +
                "soft workshop lighting.",
        }),
    }),
    ResponseModalities = new List<ResponseModality>
    {
        ResponseModality.Text,
        ResponseModality.Image,
    },
    GenerationConfig = new GenerationConfig { ThinkingLevel = ThinkingLevel.Medium },
    ResponseFormat = CreateModelInteractionResponseFormat.CreateResponseFormat(
        ResponseFormat.CreateImageResponseFormat(new ImageResponseFormat
        {
            MimeType = ImageResponseFormatMimeType.ImagePng,
            ImageSize = ImageResponseFormatImageSize.TwoK,
        })),
});

var data = response.Interaction?.OutputImage?.Data;
if (data != null)
{
    await File.WriteAllBytesAsync("edited_mug.png", Convert.FromBase64String(data));
}
```

REST

```bash
base64 < base_photo.png | tr -d '\n' > base.b64
base64 < binary_mask.png | tr -d '\n' > mask.b64

jq -n --rawfile base base.b64 --rawfile mask mask.b64 '{
  model: "gemini-nano-banana-3",
  input: [
    {
      type: "image",
      mime_type: "image/png",
      data: $base,
      annotations: [{type: "image_metadata", reference_type: "base_image"}]
    },
    {
      type: "image",
      mime_type: "image/png",
      data: $mask,
      annotations: [{type: "image_metadata", reference_type: "mask"}]
    },
    {
      type: "text",
      text: "Replace the cracked blue mug inside the masked area with a matte terracotta ceramic mug with a carved leaf pattern, matching the soft workshop lighting."
    }
  ],
  response_modalities: ["text", "image"],
  generation_config: {thinking_level: "medium"},
  response_format: {type: "image", mime_type: "image/png", image_size: "2K"}
}' > hard_mask_req.json

curl -sS --max-time 300 -X POST \
  "https://generativelanguage.googleapis.com/v1beta/interactions" \
  -H "x-goog-api-key: $GEMINI_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Api-Revision: 2026-05-20" \
  -d @hard_mask_req.json \
  -o hard_mask_resp.json

jq -r '[.steps[] | select(.type == "model_output") | .content[] | select(.type == "image")][0].data' \
  hard_mask_resp.json | base64 -d > edited_mug.png
```

![Hard mask-based editing example showing the original cracked blue mug on the left, the binary white-on-black PNG mask in the center, and the edited matte terracotta ceramic mug on the right with unmasked pixels preserved](https://www.gstatic.com/cloud-cms/72c9611eef878942b98e8dd901462bd0.png)

**Hard mask requirements:**

- **Lossless PNG mask with exact dimensions:** The `mask` image must be
  `image/png` (`image/jpeg` returns a `400 INVALID_ARGUMENT` error) and match
  the EXIF-oriented pixel width and height of `base_image`. Apply EXIF
  transposition before generating the mask if your base image is a camera JPEG.
- **Mask polarity:** White pixels (`> 127`) are editable; black pixels
  (`<= 127`) remain preserved. At least one white pixel is required.
- **Base image resolution limits:** `base_image` must fall between `512x512`
  and the `2K` patch budget, with at most an `8:1` aspect ratio.

### Use up to 14 reference images {#use-14-images}
