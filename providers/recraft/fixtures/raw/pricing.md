> ## Documentation Index
>
> Fetch the complete documentation index at: https://www.recraft.ai/docs/llms.txt
> Use this file to discover all available pages before exploring further.

# Recraft API Pricing: Cost per Image and Request

> Recraft API unit packages and the price of every model and operation, per image or per request.

The Recraft API costs from \$0.007 per image (V4.1 Flash V2) to \$0.30 per Pro vector image, and tools cost from \$0.002 to \$0.25 per request. There is no subscription: you buy API units in advance, each request deducts its cost, and the `credits` field of every response shows how many units it used.

- **\$1 = 1,000 units.** Buy any number of packages.
- **No expiry.** Purchased units don't expire.
- **No free units.** New API accounts start with a zero balance.
- **Commercial use.** You own the images you create with the API and can use them commercially, except to train AI models. See [Ownership](https://www.recraft.ai/docs/trust-and-security/ownership.md). Recraft Studio's Free plan has different terms.

API unit packages are non-cancellable and non-refundable. All tokens of one account share the same balance; check it with [Get user information](https://www.recraft.ai/docs/api-reference/endpoints.md#get-user-information).

## Text-to-image models

Price per image.

### Recraft V4 Styles

Generates images in a style built from 1–10 of your reference images.

| Model                                                                              | Price   | API units |
| ---------------------------------------------------------------------------------- | ------- | --------- |
| [V4 Styles](https://www.recraft.ai/docs/api-reference/models/recraft-v4-styles.md) | \$0.035 | 35        |
| V4 Styles Vector                                                                   | \$0.05  | 50        |
| V4 Styles Pro                                                                      | \$0.10  | 100       |
| V4 Styles Pro Vector                                                               | \$0.12  | 120       |

Generating with style references also creates a style, which adds \$0.005 per request.

### Recraft V4.1

Advanced model family with built-in visual taste. Fast, cost-efficient, and optimized for everyday creative workflows.

| Model                                                                                      | Price   | API units |
| ------------------------------------------------------------------------------------------ | ------- | --------- |
| [V4.1](https://www.recraft.ai/docs/api-reference/models/recraft-v4-1.md)                   | \$0.035 | 35        |
| V4.1 Pro                                                                                   | \$0.21  | 210       |
| [V4.1 Flash V2](https://www.recraft.ai/docs/api-reference/models/recraft-v4-1-flash-v2.md) | \$0.007 | 7         |
| V4.1 Vector                                                                                | \$0.08  | 80        |
| V4.1 Pro Vector                                                                            | \$0.30  | 300       |
| V4.1 Utility                                                                               | \$0.035 | 35        |
| V4.1 Utility Pro                                                                           | \$0.21  | 210       |
| V4.1 Utility Vector                                                                        | \$0.08  | 80        |
| V4.1 Utility Pro Vector                                                                    | \$0.30  | 300       |

### Recraft V4

Advanced model with built-in visual taste and exceptional prompt understanding.

| Model                                                                | Price  | API units |
| -------------------------------------------------------------------- | ------ | --------- |
| [V4](https://www.recraft.ai/docs/api-reference/models/recraft-v4.md) | \$0.04 | 40        |
| V4 Vector                                                            | \$0.08 | 80        |
| V4 Pro                                                               | \$0.25 | 250       |
| V4 Pro Vector                                                        | \$0.30 | 300       |

### Recraft V3

Previous generation: curated styles, negative prompts, and text layout, and the only line with inpainting, outpainting, and background operations.

| Model                                                                | Price  | API units |
| -------------------------------------------------------------------- | ------ | --------- |
| [V3](https://www.recraft.ai/docs/api-reference/models/recraft-v3.md) | \$0.04 | 40        |
| V3 Vector                                                            | \$0.08 | 80        |

### Recraft V2

Lower-cost model tuned for specific creative styles.

| Model                                                                | Price   | API units |
| -------------------------------------------------------------------- | ------- | --------- |
| [V2](https://www.recraft.ai/docs/api-reference/models/recraft-v2.md) | \$0.022 | 22        |
| V2 Vector                                                            | \$0.044 | 44        |

## Image editing models

Price per image or request. Inpainting, outpainting, and background operations use Recraft V3. The image-to-image price is for V3.

### Raster

| Operation                                                                                                | Price   | API units |
| -------------------------------------------------------------------------------------------------------- | ------- | --------- |
| [Image to image](https://www.recraft.ai/docs/api-reference/tools/image-to-image.md)                      | \$0.04  | 40        |
| [Inpainting](https://www.recraft.ai/docs/api-reference/tools/inpainting.md)                              | \$0.04  | 40        |
| [Replace background](https://www.recraft.ai/docs/api-reference/tools/background.md)                      | \$0.04  | 40        |
| [Generate background](https://www.recraft.ai/docs/api-reference/tools/background.md#generate-background) | \$0.04  | 40        |
| [Style creation](https://www.recraft.ai/docs/api-reference/endpoints.md#create-style)                    | \$0.005 | 5         |
| [Vectorization](https://www.recraft.ai/docs/api-reference/tools/vectorize.md)                            | \$0.01  | 10        |
| [Background removal](https://www.recraft.ai/docs/api-reference/tools/remove-background.md)               | \$0.01  | 10        |
| [Crisp upscale](https://www.recraft.ai/docs/api-reference/tools/upscale.md)                              | \$0.004 | 4         |
| [Creative upscale](https://www.recraft.ai/docs/api-reference/tools/upscale.md#creative-upscale)          | \$0.25  | 250       |
| [Erase region](https://www.recraft.ai/docs/api-reference/tools/erase-region.md)                          | \$0.002 | 2         |

### Vector

| Operation                                                                                                | Price  | API units |
| -------------------------------------------------------------------------------------------------------- | ------ | --------- |
| [Image to image](https://www.recraft.ai/docs/api-reference/tools/image-to-image.md)                      | \$0.08 | 80        |
| [Inpainting](https://www.recraft.ai/docs/api-reference/tools/inpainting.md)                              | \$0.08 | 80        |
| [Replace background](https://www.recraft.ai/docs/api-reference/tools/background.md)                      | \$0.08 | 80        |
| [Generate background](https://www.recraft.ai/docs/api-reference/tools/background.md#generate-background) | \$0.08 | 80        |

## More tools

| Operation                                                                                        | Price           | API units |
| ------------------------------------------------------------------------------------------------ | --------------- | --------- |
| [Outpainting](https://www.recraft.ai/docs/api-reference/tools/outpainting.md), raster / vector   | \$0.04 / \$0.08 | 40 / 80   |
| [Vectorize image (Vectorizer Pro)](https://www.recraft.ai/docs/api-reference/tools/vectorize.md) | \$0.04          | 40        |
| [Enhance prompt](https://www.recraft.ai/docs/api-reference/tools/enhance-prompt.md)              | \$0.01          | 10        |
| [Remix image](https://www.recraft.ai/docs/api-reference/tools/remix.md)                          | \$0.04          | 40        |
| [Enhance details](https://www.recraft.ai/docs/api-reference/tools/enhance-details.md) (V4.1 Pro) | \$0.21          | 210       |

This documentation is built and hosted on [Mintlify](https://mintlify.com), a developer documentation platform.
