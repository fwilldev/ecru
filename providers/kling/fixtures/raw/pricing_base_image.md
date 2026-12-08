> ## Documentation Index
>
> Fetch the complete documentation index at: https://kling.ai/document-api/llms.txt
> Use this file to discover all available pages before exploring further.

# Image

> Source: https://kling.ai/document-api/pricing/base/image
> Locale: en
> This content is optimized for LLMs. UI-only controls are omitted.

Resource package deduction rules for image generation, image editing, and virtual try-on capabilities.

When Kling Image 4.0 generates images with reference images or reference elements, both input reference images and reference elements are billed. Earlier models do not charge for these inputs.

Kling Image 4.0 Pricing: Total cost = Reference images and elements × Input unit price + Output images × Output unit price

For example: A Kling Image 4.0 generation task uses 2 reference images and 1 reference element to generate an Image Set of 4 images at 2K resolution. Total Cost: $0.003 × 3 (input cost) + $0.063 × 4 (output cost) = $0.261

## Pricing Table

| Model | Function | Billing Method | Reference Image/Element Input Price | Output Specs - Length | Output Specs - Resolution | Output Price |
| --- | --- | --- | --- | --- | --- | --- |
| Kling Image 4.0 | Single Image (Text-to-Image, Image-to-Image) | Total cost = Reference images and elements × Input unit price + Output images × Output unit price | 0.8 Units ($0.003) / image (1 reference element = 1 reference image) | - | 2K | 16 Units ($0.063) / image |
| Kling Image 4.0 | Single Image (Text-to-Image, Image-to-Image) | Total cost = Reference images and elements × Input unit price + Output images × Output unit price | 0.8 Units ($0.003) / image (1 reference element = 1 reference image) | - | 4K | 24 Units ($0.094) / image |
| Kling Image 4.0 | Single Image (Text-to-Image, Image-to-Image) | Total cost = Reference images and elements × Input unit price + Output images × Output unit price | 0.8 Units ($0.003) / image (1 reference element = 1 reference image) | - | 8K | 40 Units ($0.157) / image |
| Kling Image 4.0 | Image Series (Text-to-Image, Image-to-Image) | Total cost = Reference images and elements × Input unit price + Output images × Output unit price | 0.8 Units ($0.003) / image (1 reference element = 1 reference image) | - | 2K | 16 Units ($0.063) / image |
| Kling Image 4.0 | Image Series (Text-to-Image, Image-to-Image) | Total cost = Reference images and elements × Input unit price + Output images × Output unit price | 0.8 Units ($0.003) / image (1 reference element = 1 reference image) | - | 4K | 24 Units ($0.094) / image |
| Kling Image 4.0 | Image Series (Text-to-Image, Image-to-Image) | Total cost = Reference images and elements × Input unit price + Output images × Output unit price | 0.8 Units ($0.003) / image (1 reference element = 1 reference image) | - | 8K | 40 Units ($0.157) / image |
| Kling Image 4.0 | Long Image · Webpage Design (Text-to-Image, Image-to-Image) | Total cost = Reference images and elements × Input unit price + Output images × Output unit price | 0.8 Units ($0.003) / image (1 reference element = 1 reference image) | - | 1K | 140 Units ($0.549) / image |
| Kling Image 4.0 | Long Image · Webpage Design (Text-to-Image, Image-to-Image) | Total cost = Reference images and elements × Input unit price + Output images × Output unit price | 0.8 Units ($0.003) / image (1 reference element = 1 reference image) | - | 2K | 152 Units ($0.596) / image |
| Kling Image 4.0 | Long Image · E-commerce Detail Page (Image-to-Image only) | Total cost = Reference images and elements × Input unit price + Output images × Output unit price | 0.8 Units ($0.003) / image (1 reference element = 1 reference image) | Short | 1K | 60 Units ($0.235) / image |
| Kling Image 4.0 | Long Image · E-commerce Detail Page (Image-to-Image only) | Total cost = Reference images and elements × Input unit price + Output images × Output unit price | 0.8 Units ($0.003) / image (1 reference element = 1 reference image) | Short | 2K | 72 Units ($0.282) / image |
| Kling Image 4.0 | Long Image · E-commerce Detail Page (Image-to-Image only) | Total cost = Reference images and elements × Input unit price + Output images × Output unit price | 0.8 Units ($0.003) / image (1 reference element = 1 reference image) | Medium | 1K | 120 Units ($0.470) / image |
| Kling Image 4.0 | Long Image · E-commerce Detail Page (Image-to-Image only) | Total cost = Reference images and elements × Input unit price + Output images × Output unit price | 0.8 Units ($0.003) / image (1 reference element = 1 reference image) | Medium | 2K | 140 Units ($0.549) / image |
| Kling Image 4.0 | Long Image · E-commerce Detail Page (Image-to-Image only) | Total cost = Reference images and elements × Input unit price + Output images × Output unit price | 0.8 Units ($0.003) / image (1 reference element = 1 reference image) | Long | 1K | 200 Units ($0.784) / image |
| Kling Image 4.0 | Long Image · E-commerce Detail Page (Image-to-Image only) | Total cost = Reference images and elements × Input unit price + Output images × Output unit price | 0.8 Units ($0.003) / image (1 reference element = 1 reference image) | Long | 2K | 220 Units ($0.862) / image |
| Kling Image 3.0 | Text-to-Image, Image-to-Image | Total cost = Output images × Output unit price | - | - | 1K、2K | 8 Units ($0.028) / image |
| Kling Image 3.0 Omni | Text-to-Image, Image-to-Image | Total cost = Output images × Output unit price | - | - | 1K、2K | 8 Units ($0.028) / image |
| Kling Image 3.0 Omni | Text-to-Image, Image-to-Image | Total cost = Output images × Output unit price | - | - | 4K | 16 Units ($0.056) / image |
| Kling Image O1 | Text-to-Image, Image-to-Image | Total cost = Output images × Output unit price | - | - | 1K、2K | 8 Units ($0.028) / image |
| Kling Image 2.1 | Text-to-Image | Total cost = Output images × Output unit price | - | - | 1K、2K | 4 Units ($0.014) / image |
| Kling Image 2.1 | Image-to-Image | Total cost = Output images × Output unit price | - | - | 1K、2K | 8 Units ($0.028) / image |
| Kling Image 2.1 | Multi-image to Image | Total cost = Output images × Output unit price | - | - | 1K、2K | 16 Units ($0.056) / image |
| General | AI Multi-Shot | Billed per call | - | - | 1K | 20 Units ($0.07) / call |
| General | Outpainting | Total cost = Output images × Output unit price | - | - | 1K | 8 Units ($0.028) / image |
