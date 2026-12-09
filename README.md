<!--
  Ecru README: landing-page draft.
  TODO before publishing:
  - KOFI_URL below: replace with the real Ko-fi page
  - Screenshots: add LoRA training (and maybe Library) once there are good ones
  - GitHub repo settings: description + topics (below), social preview = docs/assets/readme/banner.jpg

  Repo description (About):
    Free, open-source desktop studio for AI images and videos. Use Flux, Kling, Seedream, Veo and more from 40+ providers with your own API keys.
  Topics:
    ai-image-generation, ai-video-generation, text-to-image, image-to-video, lora-training,
    ai-art, comfyui, openrouter, fal-ai, replicate, flux, kling, desktop-app, tauri, byok,
    open-generative-ai-alternative, muapi-alternative, midjourney-alternative, krea-alternative, higgsfield-alternative, leonardo-ai-alternative
-->

<p align="center">
  <img src="docs/assets/readme/banner.jpg" alt="Ecru: open-source AI image and video studio" width="100%">
</p>

<h3 align="center">One studio for every AI image and video model.</h3>

<p align="center">
  Ecru is a free, open-source desktop app for AI image and video generation.<br>
  You plug in your own API keys and pay the providers directly.
</p>

<p align="center">
  <a href="https://github.com/fwilldev/ecru/releases/latest"><img src="https://img.shields.io/badge/Download-macOS_·_Windows_·_Linux-fcf1d0?style=for-the-badge" alt="Download Ecru for macOS, Windows and Linux"></a>
  <a href="KOFI_URL"><img src="https://img.shields.io/badge/Support_on_Ko--fi-010736?style=for-the-badge&logo=kofi&logoColor=fcf1d0" alt="Support Ecru on Ko-fi"></a>
</p>

<p align="center">
  <a href="https://github.com/fwilldev/ecru/releases"><img src="https://img.shields.io/github/v/release/fwilldev/ecru?style=flat-square&color=22396f&label=release" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-22396f?style=flat-square" alt="MIT license"></a>
  <a href="https://github.com/fwilldev/ecru/stargazers"><img src="https://img.shields.io/github/stars/fwilldev/ecru?style=flat-square&color=22396f" alt="GitHub stars"></a>
</p>

---

## What is Ecru?

**Ecru is a free, open-source desktop studio for generating AI images and videos.** It connects to more than 40 AI providers, among them OpenRouter, fal, Replicate, Kling, Runway, Luma, Black Forest Labs and a local ComfyUI, and puts their models in one app. Because you use your own API keys, you pay each provider its normal price. Ecru charges nothing on top and has no subscription.

You can generate and edit images, turn them into videos, upscale them, build consistent characters and train LoRAs. Everything you make is saved in a library on your own computer.

<p align="center">
  <img src="docs/assets/readme/timeline.jpg" alt="Ecru studio: the composer with model, prompt and references on the left, and the timeline with all generated images connected by reference threads" width="100%">
</p>

## Features

- Hundreds of models from 40+ providers, including Flux, Seedream, Nano Banana, GPT Image, Kling, Wan, Veo, Recraft and Ideogram. If several providers offer the same model, Ecru marks the cheapest one.
- Text-to-image, image editing, and image-to-video with start and end frames.
- A price estimate before you hit generate, and a running total of what you spent today and this month.
- An endless timeline that holds all your images and videos and draws a line from each result to the image it was made from.
- A character studio: set up a face, body and outfits once, then use that character in any prompt with any model.
- LoRA training on a provider, on a rented GPU or on your own machine. A finished LoRA is ready to use straight away.
- A prompt assistant that can improve your prompt, describe an image or suggest prompts that fit your character and references.
- Lip sync, upscaling and background removal with any provider model that offers them.
- Free local video tools: trim, join clips, change the aspect ratio, grab a frame, add a logo or swap the sound. Chains run several generations in a row, for example image → video → next clip → final cut.
- A built-in image editor for light, colour and crop, and a vector studio that turns prompts into SVG graphics.
- Local models next to the cloud ones: ComfyUI, Ollama and LM Studio.
- Your library, keys and history stay on your computer. Ecru has no user accounts and sends no telemetry.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/assets/readme/inspector.jpg" alt="Ecru inspector showing an AI image with its prompt, model, provider and parameters, plus Remix, Upscale, Remove background and Vectorize actions"></td>
    <td width="50%"><img src="docs/assets/readme/characters.jpg" alt="Ecru character studio with face, body, three-quarter and back views of a consistent AI character and a cost estimate per image"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Inspector:</b> prompt, model and settings of every result, one click to remix, upscale or remove the background</sub></td>
    <td align="center"><sub><b>Character studio:</b> face, body and outfit views for a consistent character, with the price before each image</sub></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="docs/assets/readme/vector.jpg" alt="Ecru vector studio editing an SVG logo: create SVGs with a text or vector model, vectorize images, change colours, text and elements" width="50%"></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><sub><b>Vector studio:</b> make SVGs with a text or vector model, vectorize images, then change colours, text and elements</sub></td>
  </tr>
</table>

## How Ecru compares

|                           | **Ecru**                         | Online AI studios<br><sub>Krea, Higgsfield, Freepik, Leonardo, OpenArt</sub> | Single-vendor apps<br><sub>Midjourney, Runway, Pika</sub> | Local tools<br><sub>ComfyUI, Forge, Fooocus, InvokeAI, Draw Things</sub> |
| ------------------------- | -------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------ |
| Cost                      | Free; you pay providers directly | Monthly plan or credits                                                      | Monthly plan or credits                                   | Free                                                                     |
| Models                    | 40+ providers, cloud and local   | The platform's selection                                                     | Mostly the vendor's own                                   | Whatever your GPU can run                                                |
| Needs a strong GPU        | No                               | No                                                                           | No                                                        | Yes                                                                      |
| Where your images live    | On your computer                 | In their cloud                                                               | In their cloud                                            | On your computer                                                         |
| Getting started           | Add a key and type a prompt      | Easy                                                                         | Easy                                                      | Takes a while to learn                                                   |
| Characters, LoRA training | Built in                         | Depends on the plan                                                          | Limited                                                   | Through extra tools or workflows                                         |
| Open source               | Yes (MIT)                        | No                                                                           | No                                                        | Mostly yes                                                               |

Ecru tries to be as easy to use as the online studios while letting you pick any model and pay API prices.

### Looking for an alternative?

- **Open Generative AI:** also a free, open-source studio, but every cloud model in it goes through one paid gateway, MuAPI, so you need a MuAPI key and pay MuAPI's prices. Ecru talks to 40+ providers directly, so you can pick the one that is cheapest or allows what you need, and switch at any time.
- **Midjourney:** Midjourney runs its own models on a monthly plan. Ecru doesn't include Midjourney's models, but it gives you Flux, Seedream, Nano Banana, GPT Image, Ideogram and Recraft, and you pay per image instead of per month.
- **Krea, Higgsfield, Freepik, Leonardo, OpenArt:** these also put many models in one place, but they sell access through plans and credits and keep your images in their cloud. Ecru does the same job with your own keys and a local library.
- **Runway, Kling, Luma Dream Machine:** Ecru can use Runway, Kling and Luma video models through their APIs, next to Veo, Wan, Seedance and others, all on one timeline.
- **ComfyUI, Automatic1111, Forge, Fooocus, InvokeAI, SwarmUI:** great if you have a strong GPU and like building workflows. Ecru needs neither, and it can still send jobs to your local ComfyUI.
- **Draw Things, DiffusionBee:** these run models on your Mac. Ecru also runs on Windows and Linux and adds cloud models that are too big for a laptop.
- **Civitai, Tensor.Art, SeaArt:** web generators with their own credit systems. Civitai is one of Ecru's providers, so you can generate there with your own key.

## FAQ

**Is Ecru free?**
Yes. Ecru is free and open source under the MIT license. You only pay the AI providers you use, at their normal prices.

**Which AI providers does Ecru support?**
More than 40, including OpenRouter, fal, Replicate, NanoGPT, Together AI, Runware, Kling, Runway, Luma, MiniMax, Black Forest Labs, Recraft, Ideogram, OpenAI, Google Gemini, xAI and RunPod. Local ComfyUI, Ollama and LM Studio work too.

**Do I need a powerful computer?**
No. The providers do the generating in the cloud, so a normal Mac, Windows or Linux computer is enough. You only need a strong GPU to run models or train LoRAs locally.

**Is Ecru a good alternative to Open Generative AI, Midjourney, Krea or Higgsfield?**
If you want many models in one app and would rather pay per generation than per month, yes. Unlike Open Generative AI, Ecru isn't tied to a single API gateway: you add keys for the providers you like. Ecru doesn't run Midjourney's own models, though.

**Is my data private?**
Your images, prompts and API keys are stored on your computer. Ecru has no account system and no tracking. A prompt goes only to the provider you send it to.

## Contributing

Ecru is still young, so bug reports and ideas help a lot. You can [open an issue](https://github.com/fwilldev/ecru/issues) for either. The easiest code contribution is a new provider: a provider package is mostly a folder with one config file, and you don't have to touch the app code. [CONTRIBUTING.md](CONTRIBUTING.md) explains the setup, and [Adding a provider](docs/adding-a-provider.md) walks through a provider package.

## License

[MIT](LICENSE)

<sub>Some "Create account" links in the app are partner links: Ecru may earn a commission at no extra cost to you. They do not change prices or the order of models, and you can turn them off in Settings. [Details](docs/affiliates.md)</sub>
