---
title: "Inpainting: What it is and how to edit part of an image | Runware Docs"
url: https://runware.ai/docs/learn/image-inpainting
description: Regenerates only the masked area, so you can remove or replace one thing and keep the rest of the image as it was.
relatedDocuments:
  - https://runware.ai/docs/learn/image-outpainting
  - https://runware.ai/docs/learn/image-to-image
---

## Introduction

**Inpainting** is a powerful image editing technique that allows you to **selectively modify specific areas** of an image while preserving the rest intact. Unlike standard [image-to-image](https://runware.ai/docs/learn/image-to-image.md) which transforms the entire image, inpainting focuses only on masked regions, making it ideal for targeted edits like object removal, replacement, or enhancement.

![Colorful landscape with a lake, flowers, and butterfly-shaped cutouts](https://runware.ai/docs/assets/hero.CZUHCRuK_Z1Ju9x.jpg)

> **Prompt**: Colorful landscape with a lake, flowers, and butterfly-shaped cutouts. Vibrant digital art, cinematic lighting

This guide covers everything you need to know about inpainting with the Runware API, from basic concepts to advanced techniques for achieving natural-looking edits.

## Basic request example

Here's a simple inpainting request to get you started:

**TypeScript**:

```typescript
import { createClient } from "@runware/sdk";

const client = await createClient({ apiKey: process.env.RUNWARE_API_KEY });

const [result] = await client.run({
  positivePrompt: "wall",
  seedImage: "2b591bbd-2b86-4085-a2d5-60e3eb337b44",
  maskImage: "b533db85-8479-4dbc-a464-4f5851a52005",
  model: "<model-air>",
  width: 1024,
  height: 1024,
  strength: 0.8,
  steps: 40,
});
```

**Python**:

```python
import asyncio
import os

from runware import Runware

async def main():
    async with Runware(api_key=os.environ["RUNWARE_API_KEY"]) as client:
        results = await client.run({
            "positivePrompt": "wall",
            "seedImage": "2b591bbd-2b86-4085-a2d5-60e3eb337b44",
            "maskImage": "b533db85-8479-4dbc-a464-4f5851a52005",
            "model": "<model-air>",
            "width": 1024,
            "height": 1024,
            "strength": 0.8,
            "steps": 40
        })

asyncio.run(main())
```

**cURL**:

```bash
curl https://api.runware.ai/v1 \
  -H "Authorization: Bearer $RUNWARE_API_KEY" \
  -H "Content-Type: application/json" \
  -d '[
    {
      "taskType": "imageInference",
      "taskUUID": "3738f7ee-392d-4fae-927d-604abf2de01b",
      "positivePrompt": "wall",
      "seedImage": "2b591bbd-2b86-4085-a2d5-60e3eb337b44",
      "maskImage": "b533db85-8479-4dbc-a464-4f5851a52005",
      "model": "<model-air>",
      "width": 1024,
      "height": 1024,
      "strength": 0.8,
      "steps": 40
    }
  ]'
```

**CLI**:

```bash
runware run "<model-air>" \
  positivePrompt=wall \
  seedImage=2b591bbd-2b86-4085-a2d5-60e3eb337b44 \
  maskImage=b533db85-8479-4dbc-a464-4f5851a52005 \
  width=1024 \
  height=1024 \
  strength=0.8 \
  steps=40
```

**JSON**:

```json
{
  "taskType": "imageInference",
  "taskUUID": "3738f7ee-392d-4fae-927d-604abf2de01b",
  "positivePrompt": "wall",
  "seedImage": "2b591bbd-2b86-4085-a2d5-60e3eb337b44",
  "maskImage": "b533db85-8479-4dbc-a464-4f5851a52005",
  "model": "<model-air>",
  "width": 1024,
  "height": 1024,
  "strength": 0.8,
  "steps": 40
}
```

This request replaces (or just removes) a framed picture defined by the mask. The high strength value (0.8) ensures the masked area is almost completely regenerated according to the prompt.

## How inpainting works

Inpainting lets you modify specific parts of an image using a **mask** to define what should change and a **text prompt** to describe what should appear.

The process begins by converting the original image into a **[latent](https://runware.ai/docs/learn/glossary.md#latent) representation**, a compressed version where visual features are encoded as abstract data rather than raw pixels. The model then applies the **mask** in this [latent space](https://runware.ai/docs/learn/glossary.md#latent-space), identifying which regions to regenerate and which to leave untouched.

During generation, the model progressively refines the masked area using three key inputs: the **semantic meaning of your prompt**, the **surrounding unmasked content**, and the **overall structure and style** of the image. This helps ensure the new content blends naturally with the original.

![Cozy bedroom with a neatly made bed featuring white and beige bedding, flanked by wooden nightstands with lamps, a framed picture above the headboard, light curtains over a window, and a soft rug on a wooden floor](https://runware.ai/docs/assets/source-bedroom.DmUAKZ3m_Zi8TC4.jpg)

_Original_

> **Prompt**: Cozy bedroom with a neatly made bed featuring white and beige bedding, flanked by wooden nightstands with lamps, a framed picture above the headboard, light curtains over a window, and a soft rug on a wooden floor

![Black and white mask image](https://runware.ai/docs/assets/mask-bedroom.kRfH3zGa_Z1OG9xp.jpg)

_Mask_

**Original**:

![Bedroom with framed picture](https://runware.ai/docs/assets/source-bedroom.DmUAKZ3m_Zi8TC4.jpg)

**Inpainted**:

![Bedroom with picture removed](https://runware.ai/docs/assets/output-bedroom.CaIlw6NF_ZsoecV.jpg)

Inpainting involves solving complex visual challenges like maintaining **consistent lighting**, **texture alignment**, and **structural continuity**. Models trained specifically for inpainting are better at handling edge transitions and reducing artifacts, as they've learned to generate content that fits neatly into partially observed images.

The success of inpainting depends heavily on how you use it. **Smaller, well-placed masks** are easier to blend than large areas. Images with **simpler backgrounds** tend to yield better results. And the more your **prompt aligns with the existing image**, the more convincing the outcome will be.

## Key parameters

### Seed and mask image: The foundation

The foundation of inpainting is the combination of a seed image and a mask. The `seedImage` provides the base image to be edited, just like in image-to-image. The `maskImage` defines which areas to modify from the seed image.

In the mask image:

- **White areas (255,255,255)** indicate regions to be modified according to your prompt.
- **Black areas (0,0,0)** indicate regions to preserve from the original image.
- **Gray values** create partial modification, with lighter grays modified more than darker ones. This helps in blending the generated content with the existing image.

You can create these mask images using any image editing software like **Photoshop, GIMP, Krita**, or even online editors. The process typically involves:

1. Opening your original image in your editor of choice.
2. Creating a new layer that will serve as your mask.
3. Using painting tools with **white color** to mark areas you want to modify.
4. Filling the rest of the layer with **black** to indicate areas to preserve.
5. Optionally using blur or gradient tools to create **smooth transitions** at boundaries.
6. Exporting just the mask layer as a separate grayscale image.

For simple masks, even basic applications can work well. The important part is creating a **clear distinction** between areas to modify (white) and areas to preserve (black). Once created, you can upload both your original image and the mask to Runware using the [Media Storage API](https://runware.ai/docs/models-api/media-storage.md) to use them in inpainting requests.

If you prefer an automated approach, check out our [automatic mask generation](https://runware.ai/docs/learn/image-inpainting#automatic-mask-generation) section below for tools that can create masks for you based on detected objects, faces, or other elements.

### Strength: Controlling transformation intensity

The `strength` parameter controls the intensity of changes within the masked area, ranging from 0.0 to 1.0 as in image-to-image requests.

For most inpainting tasks, higher strength values produce better results since **the goal is typically to replace content** rather than modify it subtly.

![A chubby raccoon holding a sparkly star-shaped balloon against a night sky with fireworks](https://runware.ai/docs/assets/source-strength.tvUb64B6_1QJWjS.jpg)

_Original_

> **Prompt**: A chubby raccoon holding a sparkly balloon shaped like a star, standing in front of a night sky filled with fireworks

![Black and white mask highlighting the raccoon area for inpainting](https://runware.ai/docs/assets/mask-strength.BCSJHlad_Vx73s.jpg)

_Mask_

> **Prompt**: A chubby tiger holding a sparkly balloon shaped like a star, standing in front of a night sky filled with fireworks

**Strength: 0.1**

![Inpainting result at strength 0.1, minimal change from original](https://runware.ai/docs/assets/strength-01.D-jHM0BE_ZlWQvD.jpg)

**Strength: 0.2**

![Inpainting result at strength 0.2](https://runware.ai/docs/assets/strength-02.C4vipKnC_1V7Ak0.jpg)

**Strength: 0.3**

![Inpainting result at strength 0.3](https://runware.ai/docs/assets/strength-03.3qOj-_oe_Z1gwXXk.jpg)

**Strength: 0.4**

![Inpainting result at strength 0.4](https://runware.ai/docs/assets/strength-04.CUYfjBGr_1QYm0W.jpg)

**Strength: 0.5**

![Inpainting result at strength 0.5](https://runware.ai/docs/assets/strength-05.BzJnX4Mr_ZxoHPC.jpg)

**Strength: 0.6**

![Inpainting result at strength 0.6, tiger starting to appear](https://runware.ai/docs/assets/strength-06.XIMFzdCm_Z16sSJX.jpg)

**Strength: 0.7**

![Inpainting result at strength 0.7, tiger clearly visible](https://runware.ai/docs/assets/strength-07.B68Zk1u2_19H8Tx.jpg)

**Strength: 0.8**

![Inpainting result at strength 0.8, tiger well defined](https://runware.ai/docs/assets/strength-08.BotBmVzq_ZHTclz.jpg)

**Strength: 0.9**

![Inpainting result at strength 0.9, strong tiger presence](https://runware.ai/docs/assets/strength-09.BE0PlEYc_Z2nL8fd.jpg)

**Strength: 1**

![Inpainting result at strength 1.0, full replacement](https://runware.ai/docs/assets/strength-10.CnHLV_4J_DucG3.jpg)

The tiger starts to appear at around **0.7–0.8 strength**. A lower strength value is not enough to steer generation toward the desired outcome, while a higher strength value leads to the tiger appearing in a different style and not fully aligned with the original composition. This highlights the importance of finding the right strength range, one that allows the prompt to take control without completely discarding the structural context of the input image.

> [!NOTE]
> **Dedicated inpainting models do not take `strength` at all.** They derive how far to depart from the original from the mask and the surrounding context, so the parameter has nothing to set.

### Mask margin: Enhancing detail

The `maskMargin` parameter activates a **detail-focused inpainting mode** that significantly enhances the quality of specific areas by effectively zooming into the masked region during processing.

From a technical perspective, `maskMargin` works by:

1. **Cropping the original image** to include just the masked area plus the specified margin in pixels.
2. **Performing inpainting at a higher effective resolution** on this cropped region.
3. **Blending the enhanced region** back into the original image.

This approach improves detail quality by **concentrating the model's full resolution capacity on a smaller area**. The value you specify (in pixels) determines how much surrounding context the model considers during generation. Values between 32-64 pixels typically provide optimal results for most cases.

![A woman standing in a field at a distance, her dress blowing in the wind under an overcast sky](https://runware.ai/docs/assets/source-maskmargin.OdHDB2yo_Z1pGXcz.jpg)

_Original image_

> **Prompt**: A woman standing in a field, looking at the camera from a distance, her dress blowing in the wind under a soft, overcast sky

![Close-up of a woman's face from the original image](https://runware.ai/docs/assets/maskmargin-1.lmGbROVF_Z1xGKPD.jpg)

_Original image - zoomed in_

> **Prompt**: A woman standing in a field, looking at the camera from a distance, her dress blowing in the wind under a soft, overcast sky

![Close-up of a woman's face after inpainting with enhanced detail](https://runware.ai/docs/assets/maskmargin-2.DgPaVtBa_Z2kIpOK.jpg)

_Inpainted (maskMargin: 32) - zoomed in_

> **Prompt**: A woman standing in a field, looking at the camera from a distance, her dress blowing in the wind under a soft, overcast sky

![Close-up of a woman's face after inpainting and upscaling with high detail](https://runware.ai/docs/assets/maskmargin-3.B9TscDJX_Z2uMeft.jpg)

_Inpainted (maskMargin: 32) - upscaled - zoomed in_

> **Prompt**: A woman standing in a field, looking at the camera from a distance, her dress blowing in the wind under a soft, overcast sky

The `maskMargin` parameter works well when combined with our [automatic mask generation](https://runware.ai/docs/learn/image-inpainting#automatic-mask-generation) feature. For example, when using face detection to create a mask, adding a `maskMargin` allows the model to **enhance facial features** with high detail.

This technique is ideal for targeted improvements like enhancing specific objects, refining facial details, or upgrading small text, especially when you want to maintain the overall composition while improving particular elements.

> [!WARNING]
> `maskMargin` is not universal either. A dedicated inpainting model decides its own working area, so it does not accept the parameter.

### Model: Specialized inpainting models

The `model` parameter determines which AI model performs the inpainting task.

Different model architectures handle inpainting with varying levels of specialization:

- **Base checkpoints** support inpainting, but since they are trained primarily for general image generation, they may struggle with precise consistency between original and generated content, especially when using a high strength value.
- **Inpainting-specific models** are fine-tuned versions that have undergone additional training with masked images. This specialized training improves their boundary handling capabilities and context awareness, making them better at preserving the coherence between modified and unmodified regions.
- **Dedicated inpainting models** are trained for this task alone and take a different approach. Instead of exposing `strength` and `maskMargin` for you to tune, they read the image and the mask and settle those decisions themselves. You trade granular control for a result that usually needs less adjustment on a complex scene.

![A smiling axolotl in a cozy underwater reading nook with coral bookshelves and glowing jellyfish lamps](https://runware.ai/docs/assets/source-model.DnwDVOv4_PqtaY.jpg)

_Original image_

> **Prompt**: A smiling axolotl in a cozy underwater reading nook, surrounded by coral bookshelves and glowing jellyfish lamps

![Black and white mask highlighting a region of the axolotl image](https://runware.ai/docs/assets/mask-model.CZNvpmiQ_Z1ll9up.jpg)

_Mask_

**FLUX Dev at strength 0.85**: Not enough influence to generate the astronaut.

![Axolotl underwater reading nook, inpainted with FLUX Dev at strength 0.85, first variation](https://runware.ai/docs/assets/model-085-1.CuvqEGa1_10vfDP.jpg)

> **Prompt**: an astronaut knocking on the window

![Axolotl underwater reading nook, inpainted with FLUX Dev at strength 0.85, second variation](https://runware.ai/docs/assets/model-085-2.2G0gLBJ-_Z6SJ2b.jpg)

> **Prompt**: an astronaut knocking on the window

**FLUX Dev at strength 0.9**: Too much strength causing integration problems with surroundings.

![Axolotl underwater reading nook with an astronaut visible outside, FLUX Dev strength 0.9, first variation](https://runware.ai/docs/assets/model-090-1.C39IeqIh_1TehP5.jpg)

> **Prompt**: an astronaut knocking on the window

![Axolotl underwater reading nook with an astronaut visible outside, FLUX Dev strength 0.9, second variation](https://runware.ai/docs/assets/model-090-2.BlDw9BUX_Z1O4BHB.jpg)

> **Prompt**: an astronaut knocking on the window

**FLUX Fill**: Right balance between prompt following and blending with surroundings.

![Axolotl underwater reading nook with a well-integrated astronaut outside, FLUX Fill, first variation](https://runware.ai/docs/assets/model-fill-1.Dl1iuTNI_Z1e46z4.jpg)

> **Prompt**: an astronaut knocking on the window

![Axolotl underwater reading nook with a well-integrated astronaut outside, FLUX Fill, second variation](https://runware.ai/docs/assets/model-fill-2.BpBp7fpT_Z15xM7G.jpg)

> **Prompt**: an astronaut knocking on the window

Your choice of model has a direct impact on inpainting quality. Base models are flexible and perform well for stylistic changes or **simple edits where seamless edges aren't critical**. In contrast, **inpainting-specific models** are fine-tuned to handle masks more intelligently, producing smoother transitions and better preserving surrounding details.

### Other critical parameters

The [`positivePrompt`](https://runware.ai/docs/learn/prompts.md) parameter for inpainting works differently than in standard image generation. You only need to **describe what you want to appear in the masked area** rather than the entire scene.

For small inpainting zones **your prompt can be very simple**, just name the object or texture you want ("brick wall", "blue sky", "wooden table"). The model will automatically derive stylistic information and lighting conditions from the surrounding unmasked areas, helping to ensure coherent integration.

However, for more precise control or large areas, you can include additional details about style, materials, or specific elements you want in the masked region. This matters most when using the `maskMargin` parameter, which effectively **zooms the model into the masked area**. With `maskMargin` enabled, the model has less surrounding context visible, so your prompt needs to provide more complete [guidance](https://runware.ai/docs/learn/glossary.md#guidance) about style and contextual elements.

**Standard inpainting**: "A red apple" might be sufficient.

**With `maskMargin`**: "A glossy red apple with subtle highlights and a small leaf stem, natural lighting from the upper right" would work better.

The model parameter also affects how strictly the `positivePrompt` is followed. Standard models may require more detailed prompts to achieve specific results, while a dedicated inpainting model is often better at interpreting simpler prompts in context.

For inpainting, both the [`steps`](https://runware.ai/docs/learn/steps.md) and [`CFGScale`](https://runware.ai/docs/learn/cfg-scale.md) parameters work together to control the quality and precision of your generated content.

The `steps` parameter controls **how many iterations** the model performs when generating content in the masked area. Higher step counts (30-50) produce **better boundary integration** and **detail consistency** in modified areas. This is because the model needs sufficient iterations to establish structure, develop appropriate textures, and **refine the critical transitions** between generated and original content. Without enough steps, these transitions may appear abrupt or mismatched in texture, lighting, or color.

Meanwhile, the `CFGScale` parameter determines **how strictly the model follows your prompt guidance**. For inpainting tasks, slightly higher CFG values often work well to ensure specific elements are generated as described. This matters when you need **precise control over replacement content**, such as generating specific objects, materials, or styles within masked regions.

The interaction between these parameters is crucial for successful inpainting. Higher steps give the model more time to refine details and transitions, while appropriate CFG values ensure it follows your creative direction while still integrating naturally with the surrounding image. Finding the right balance is essential for results that both **match your intent and maintain visual coherence**.

Unlike in standard image generation, inpainting often benefits from both higher step counts and elevated CFG values because the process requires more precision to blend new content with existing elements.

> [!NOTE]
> CFG Scale behavior across models
>
> FLUX architecture models, including FLUX Fill, can handle significantly higher CFG Scale values (up to 50) without the image degradation typically seen in other architectures. This is partly due to their distillation-based design which processes prompt guidance differently. When using SDXL or SD-based models, keep CFG values below 10-15 to avoid prompt overfitting.

The [`scheduler`](https://runware.ai/docs/learn/schedulers.md) parameter can significantly impact how well your inpainted content blends with the surrounding original image.

Different scheduler algorithms handle the generation of masked areas with varying approaches, each with distinct advantages for inpainting tasks.

Stochastic schedulers like Euler Ancestral (`EulerAncestralDiscreteScheduler`) or `DPM++ 2M SDE` introduce helpful randomness that often creates more **natural-looking textures** and organic elements. This makes them excellent choices for creative inpainting tasks like replacing natural elements, generating organic textures, or when working with large masked areas. Their tendency to introduce variation helps avoid the "too perfect" look that can make inpainted regions stand out.

Deterministic schedulers like `DDIM` or `DPM++ 2M Karras` typically produce more **consistent and predictable results**. These schedulers often excel at preserving sharp details and precise structures, making them ideal for architectural elements, text, or scenes where exact precision is required.

For most inpainting tasks, `DPM++ 2M SDE` offers an excellent balance between detail preservation and natural integration, making it a reliable default choice. This scheduler demonstrates good performance across various inpainting scenarios, from small object removals to larger creative replacements.

When working with challenging inpainting tasks involving complex textures or intricate boundaries, experimenting with different schedulers can yield noticeably different results in how they handle the integration between original and generated content.

## Advanced features

Beyond the core parameters, several advanced features can significantly enhance your image-to-image generations.

### Automatic mask generation

Our Image Masking API can **automatically detect and create masks** for specific elements in your images, making the inpainting workflow more efficient and precise.

The Image Masking API supports a wide range of detection models for various subjects, allowing you to create targeted masks without manual work:

- **Face detection models** for generating masks around faces with varying levels of precision.
- **Facial feature models** for isolating specific elements like eyes, nose, or lips.
- **Body part detection** for hands and full-person segmentation.

![A man in scorched robes raises his hand with obsidian shards floating around him, crackling with red lightning](https://runware.ai/docs/assets/source-masking.B7-kIHJV_NDPXd.jpg)

_Original image_

> **Prompt**: A man in scorched robes raises his hand, and shards of obsidian float around him in a slow orbit, each one crackling with red lightning

![Black and white full-person mask generated from the original image](https://runware.ai/docs/assets/mask-masking.BPV-mBV0_ZMmD3Q.jpg)

_Full-person mask_

When combined with the `maskMargin` parameter, this automated approach works well for **enhancing specific features** with high detail. For example, automatically detecting and masking a face, then using inpainting with `maskMargin` to refine just the facial features while preserving identity.

**TypeScript**:

```typescript
import { createClient } from "@runware/sdk";

const client = await createClient({ apiKey: process.env.RUNWARE_API_KEY });

const [result] = await client.run({
  model: "<mask-model-air>",
  inputImage: "482b0bb2-b724-4033-989f-1b08d0f769f3",
});
```

**Python**:

```python
import asyncio
import os

from runware import Runware

async def main():
    async with Runware(api_key=os.environ["RUNWARE_API_KEY"]) as client:
        results = await client.run({
            "model": "<mask-model-air>",
            "inputImage": "482b0bb2-b724-4033-989f-1b08d0f769f3"
        })

asyncio.run(main())
```

**cURL**:

```bash
curl https://api.runware.ai/v1 \
  -H "Authorization: Bearer $RUNWARE_API_KEY" \
  -H "Content-Type: application/json" \
  -d '[
    {
      "taskType": "imageMasking",
      "taskUUID": "144e528b-1501-448f-ad35-bbbe9f64d942",
      "model": "<mask-model-air>",
      "inputImage": "482b0bb2-b724-4033-989f-1b08d0f769f3"
    }
  ]'
```

**CLI**:

```bash
runware run "<mask-model-air>" inputImage=482b0bb2-b724-4033-989f-1b08d0f769f3
```

**JSON**:

```json
{
  "taskType": "imageMasking",
  "taskUUID": "144e528b-1501-448f-ad35-bbbe9f64d942",
  "model": "<mask-model-air>",
  "inputImage": "482b0bb2-b724-4033-989f-1b08d0f769f3"
}
```

This approach offers **fine-grained control** over the detection process through parameters like confidence thresholds, detection limits, and mask refinement options. This allows you to precisely tune how aggressively the system identifies features and how the resulting masks are formatted. The API's advanced detection capabilities make it ideal for large-scale batch processing operations. It **eliminates hours of manual masking work** while providing consistent, high-quality results that directly integrate with your inpainting workflow.

## Common use cases

Inpainting is useful in several common scenarios.

### Object removal

Inpainting excels at **removing unwanted elements** from images by replacing them with appropriate background content. Create a precise mask over only the unwanted object and focus your prompt on describing the background that should replace it (e.g. "white wall"). The model will **automatically understand the surrounding context**, including lighting and textures. However, if using the `maskMargin` parameter, your prompt should be more detailed since the model loses broader context when zooming into the masked area.

![A cheeseburger with bacon and fries on a wooden board next to a can of cola](https://runware.ai/docs/assets/source-removal.B-5i8aZR_2jUv3Q.jpg)

_Original_

> **Prompt**: A juicy cheeseburger with bacon, fries on a wooden board, next to a cold can of Zuno Cola, soft natural lighting

![Black and white mask covering the cola can area](https://runware.ai/docs/assets/mask-removal.8qr5J8QA_1PzizM.jpg)

_Mask_

**Original**:

![Cheeseburger with cola can](https://runware.ai/docs/assets/source-removal.B-5i8aZR_2jUv3Q.jpg)

**Inpainted**:

![Cheeseburger with cola can removed](https://runware.ai/docs/assets/output-removal.tENddTO2_hmTF8.jpg)

**Inpainting prompt**: black wall and wood table.

**Recommended settings**:

- If the object is small, you can use a base [checkpoint](https://runware.ai/docs/learn/glossary.md#checkpoint) model.
- High strength.
- High CFGScale.
- High steps.

### Background modification

Inpainting is well suited for **transforming backgrounds** while preserving foreground subjects. Create a mask covering only the background areas, leaving foreground elements untouched. Don't worry about perfect masking precision, if you accidentally include small portions of the foreground object in your mask, the model will regenerate them very similarly to the original.

For efficient workflow, you can use our Image Masking API with automatic detection and then **invert the mask** to target only the background. You can also use any third-party segmentation tools that separate foreground from background automatically.

The model will maintain proper lighting and perspective relationships with foreground subjects regardless of how you create the mask. For extensive background replacements, **consider using multiple smaller masks** rather than one large mask for better control.

![Product photo of matte black wireless headphones on a white background](https://runware.ai/docs/assets/source-background.CVvXzZPZ_Z1j6YtP.jpg)

_Original_

> **Prompt**: A high-quality product photo of a matte black wireless headphone set, centered composition, soft shadows, white background with slight depth, subtle gradient lighting for a professional look

![Black and white mask covering the background around the headphones](https://runware.ai/docs/assets/mask-background.Dh7gS4vt_Z1lzNML.jpg)

_Mask_

**Original**:

![Headphones on white background](https://runware.ai/docs/assets/source-background.CVvXzZPZ_Z1j6YtP.jpg)

**Inpainted**:

![Headphones on wooden desk with neon lights](https://runware.ai/docs/assets/output-background.uPLXoHwD_2m1UTC.jpg)

**Inpainting prompt**: a wood desktop with plants and blue neon lights on the wall, product photography.

**Recommended settings**:

- A dedicated inpainting model.
- High strength.
- High CFGScale.
- High steps.
- [Multi-stage inpainting](https://runware.ai/docs/learn/image-inpainting#multi-stage-inpainting) is very useful here.

### Clothing and appearance changes

Transform a subject's **clothing, accessories, or physical attributes** while maintaining their identity and pose. Create precise masks around just the elements you want to modify and use specific prompts describing the desired changes. This technique works exceptionally well with the `maskMargin` parameter, which allows the model to focus on generating high-quality details for clothing textures, jewelry, or makeup while preserving the person's identity.

![A woman wearing a plain white t-shirt and jeans, standing outdoors in soft daylight](https://runware.ai/docs/assets/source-clothing.DsRtikro_1GJcXu.jpg)

_Original_

> **Prompt**: A full-body photo of a woman wearing a plain white t-shirt and jeans, standing outdoors in soft daylight, looking at the camera

![Black and white mask covering the clothing area](https://runware.ai/docs/assets/mask-clothing.CbSs4OF2_2pAbYW.jpg)

_Mask_

**Original**:

![Woman in white t-shirt and jeans](https://runware.ai/docs/assets/source-clothing.DsRtikro_1GJcXu.jpg)

**Inpainted**:

![Woman in elegant dark blue dress](https://runware.ai/docs/assets/output-clothing.zWgBW8Nq_ZY0zS8.jpg)

**Inpainting prompt**: wearing an elegant dark blue dress with a golden belt.

**Recommended settings**:

- A dedicated inpainting model.
- Moderate to high strength.
- Moderate CFGScale .
- Moderate to high steps.
- `maskMargin` for detailed changes.

### Adding new elements

Introduce entirely **new objects or elements** to an existing scene by creating masks in empty areas or over regions you want to replace. Your prompt should describe just the new element itself. This approach is effective for adding products to promotional images or enhancing scenes with additional compositional elements.

![A modern living room with a sofa and coffee table, clean and minimal with sunlight from the side](https://runware.ai/docs/assets/source-adding.D_OXwAvy_14BwQb.jpg)

_Original_

> **Prompt**: A modern living room with a sofa and coffee table, clean and minimal layout, sunlight coming in from the side

![Black and white mask covering the wall area above the sofa](https://runware.ai/docs/assets/mask-adding.BRPdfNIJ_1Cp4xt.jpg)

_Mask_

**Original**:

![Living room with empty wall](https://runware.ai/docs/assets/source-adding.D_OXwAvy_14BwQb.jpg)

**Inpainted**:

![Living room with Great Wave painting](https://runware.ai/docs/assets/output-adding.D7GJvCOb_1JMAiY.jpg)

**Inpainting prompt**: The Great Wave Off Kanagawa painting with a black frame.

**Recommended settings**:

- All models should be able to produce a good result.
- Medium to high strength, depending on how much the new background differs from the original.
- Medium to moderate CFGScale.
- Moderate to high steps.

## Advanced techniques

Inpainting can be powerful, but it often requires more than just masking and prompting. These advanced techniques help you control edits more precisely and maintain consistency.

### Multi-stage inpainting

Rather than attempting perfect results in a single pass, complex edits benefit from a **progressive approach** with multiple targeted inpainting operations.

Begin with broad structural changes using a larger mask and higher strength to establish fundamental elements. Then create more precise masks for refinement passes that enhance specific details or fix problem areas. When necessary, create **specialized boundary masks** targeting just the transition zones where integration issues often appear.

This iterative strategy gives you critical **evaluation opportunities between stages**, allowing you to make informed adjustments based on intermediate results. For challenging scenarios like replacing complex objects in detailed environments or making edits with significant lighting implications, this approach provides substantially better control than attempting everything at once.

### Context-aware prompting

When using inpainting, the model automatically considers the unmasked areas as context, so you typically **don't need to describe elements that are already visible** outside the mask. Your prompt should focus primarily on what should appear in the masked area.

However, context-aware prompting becomes valuable in two specific scenarios:

1. When you've accidentally included important elements in your mask that you want to preserve.
2. When using `maskMargin`, which limits the model's ability to see the broader context.

For example, if you're replacing a sofa but accidentally included part of the wooden floor in your mask, a context-aware prompt like "a red leather sofa with wooden floor" helps maintain consistency. Similarly, with `maskMargin` enabled, including details about surrounding elements ("red leather sofa in a room with warm lighting") becomes important since the model has less visual context to work with.

This approach helps the model create content that integrates naturally with elements both inside and outside the mask, especially when perfect masking isn't possible or when zoom-focused inpainting is required.

## Common challenges and solutions

Even with proper technique, inpainting sometimes presents specific challenges. Here are the most common issues you might encounter and how to address them effectively.

### Visible boundaries

One of the most frequent challenges in inpainting is **noticeable seams where the generated content meets the original image**. These boundaries can appear as subtle color shifts, texture inconsistencies, or abrupt transitions that draw unwanted [attention](https://runware.ai/docs/learn/glossary.md#attention).

This issue typically occurs because the model struggles to perfectly match lighting conditions, textures, or structural elements across the boundary. To mitigate this problem, try **softening your mask edges** with a slight feather effect (4-8 pixels) to create a gradual transition zone rather than a hard edge. This gives the model **more room to blend** the new content with the original.

For stubborn boundary issues, reach for a **dedicated inpainting model**, which is trained on exactly these transition zones. Adjusting your generation parameters can also help: try lowering the strength value slightly while increasing the step count to give the model more refinement iterations. In extreme cases, a follow-up inpainting pass focused solely on problematic boundary areas can smooth out remaining inconsistencies.

### Lighting inconsistency

Another common challenge is when the **lighting in the inpainted area** doesn't match the rest of the image. This can manifest as shadows pointing in different directions, highlights appearing in illogical places, or an overall brightness mismatch that makes the edit obvious.

The key to solving lighting issues lies primarily in your prompt. Take time to **explicitly describe the lighting conditions** from the original image in your prompt. Mention the direction of light, its quality (harsh, soft, diffused), color temperature, and how it interacts with surfaces. For example, instead of simply requesting "a red vase", specify "a red ceramic vase with soft shadows on the left side and subtle highlights on the right rim, matching the warm afternoon lighting of the room".

Including **references to surrounding colors and materials** also helps the model maintain lighting consistency. For scenes with complex lighting, a dedicated inpainting model usually holds up better, since preserving the surrounding light is what it was trained for.

### Style mismatch

When the artistic style of your inpainted area doesn't match the original image, it creates a jarring visual disconnect. This commonly happens when working with images that have distinct artistic styles, filters, or post-processing effects.

To address style mismatches, **incorporate specific style descriptors** in your prompt that match the original image's aesthetic. If the original has a watercolor effect, include "watercolor style" in your prompt. For images with unique processing like film grain, vignetting, or color grading, mention these characteristics explicitly.

Another effective approach is to **adjust your strength parameter** slightly downward to retain more of the original image's stylistic elements while still allowing content changes. Increasing your CFG scale can also help the model adhere more strictly to your style directives, ensuring the new content maintains visual consistency with the surrounding areas.

### Missing details

Sometimes **inpainted areas lack the fine details and texture** present in the rest of the image, resulting in patches that appear overly smooth or simplified compared to their surroundings.

The most effective solution for this issue is using the `maskMargin` parameter, which essentially zooms the model into the masked area, allowing it to **dedicate more resolution to generating fine details**. Values between 32-64 pixels typically work well for most cases, though you may need to experiment based on your specific image.

Increasing the step count also gives the model more refinement iterations to develop detailed textures.

Lastly, when writing your prompt, include terms that emphasize detail. Specify textures, materials, and small elements you want to see. For example, instead of "a leather chair", try "a leather chair with visible grain texture, subtle creasing at the seams, and small brass rivets".
