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
  <a href="https://ko-fi.com/fwilldev"><img src="https://img.shields.io/badge/Support_on_Ko--fi-010736?style=for-the-badge&logo=kofi&logoColor=fcf1d0" alt="Support Ecru on Ko-fi"></a>
</p>

<p align="center">
  <a href="https://github.com/fwilldev/ecru/releases"><img src="https://img.shields.io/github/v/release/fwilldev/ecru?style=flat-square&color=22396f&label=release" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-22396f?style=flat-square" alt="MIT license"></a>
  <a href="https://github.com/fwilldev/ecru/stargazers"><img src="https://img.shields.io/github/stars/fwilldev/ecru?style=flat-square&color=22396f" alt="GitHub stars"></a>
</p>

---

> **Early beta:** Ecru is still young. Expect rough edges and changes between versions, and please [report what breaks](https://github.com/fwilldev/ecru/issues).

## What is Ecru?

**Ecru is a free, open-source desktop studio for generating AI images and videos.** It connects to more than 40 AI providers, among them OpenRouter, fal, Replicate, Kling, Runway, Luma, Black Forest Labs and a local ComfyUI, and puts their models in one app. Because you use your own API keys, you pay each provider its normal price. Ecru charges nothing on top and has no subscription.

You can generate images, edit them in a layer editor with AI tools, turn them into videos, upscale them, build consistent characters and train LoRAs. Everything you make is saved in a library on your own computer.

<p align="center">
  <img src="docs/assets/readme/timeline.webp" alt="Ecru studio: the composer with model, prompt and references on the left, and the timeline with all generated images connected by reference threads" width="100%">
</p>

## Getting started

1. [Download Ecru](https://github.com/fwilldev/ecru/releases/latest) for macOS, Windows or Linux.
2. Create an account with a provider and copy your API key. One provider is enough to begin with.
3. Paste the key in Settings › Providers, type a prompt and generate.

### Which provider should I start with?

| Provider                                                                     | Good for                                                                                                     |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [NanoGPT](https://nano-gpt.com/r/bwcMYpjq) \*                                | One key for hundreds of image, video and text models. New users get 5% off eligible usage through this link. |
| [CometAPI](https://www.cometapi.com/?ref=wss) \*                             | Well-known image and video models plus text models on one account                                            |
| [WaveSpeedAI](https://wavespeed.ai/?ref=wss) \*                              | Image and video models, and editor tools such as fill, erase and expand                                      |
| [RunPod](https://console.runpod.io/signup?ref=oivzn8ov&skip_onboarding=1) \* | Renting a GPU to train your own LoRAs                                                                        |
| [Novita AI](https://novita.ai/?ref=yjuwyza&utm_source=affiliate) \*          | Text models for the chat and the prompt assistant                                                            |
| [OpenRouter](https://openrouter.ai)                                          | One key for text models and a selection of image and video models                                            |
| [fal](https://fal.ai)                                                        | A wide range of image and video models, editor tools and LoRA training                                       |

\* Partner link: if you sign up through it, Ecru may earn a commission or credits, at no extra cost to you. That helps pay for development. Partner links never change the prices or the order of models in the app, and any of the other providers works too. [How partner links work](docs/affiliates.md)

If you would rather support Ecru directly, you can [buy me a coffee on Ko-fi](https://ko-fi.com/fwilldev).

## The image editor

Ecru has its own layer editor, so you can fix a result without opening another program. Select a part of the image, say what should change, and only that part changes. The editor is still in alpha.

<p align="center">
  <img src="docs/assets/readme/editor.webp" alt="Ecru image editor: a portrait with AI edits as separate layers, the tool column on the left, layers and light and colour sliders on the right, and the prompt bar with model and price at the bottom" width="100%">
</p>

- **AI on a selection:** generative fill, remove, expand, replace the background, relight, or just type "make the jacket red". You see the price first, and every result is its own layer with variants you can switch between.
- **Smart selection on your computer:** click an object to select it, or pick the subject, the background, hair, skin or clothes. These models download once, then run offline for free. Removing objects works locally too.
- **Layers:** blend modes, masks, groups, clipping, drop shadows and outlines, plus adjustment layers for curves, levels, HSL, colour balance and LUTs that you can change at any time.
- **Retouching and text:** brushes, clone stamp, healing brush, dodge and burn, liquify, and text you type directly on the image.
- **Familiar keys and files:** Photoshop's default shortcuts, PSD import and export, and export to PNG, JPEG and WebP.
- **Edit by chat:** ask the chat for a change, then open the result in the editor with its layers intact.

## The chat

In the chat you describe what you want in your own words, and Ecru works out how to make it. It looks up models, prices and your earlier work, then shows you a plan with every step, the model for it and the estimated cost. Generation starts only when you press Run.

<p align="center">
  <img src="docs/assets/readme/chat.webp" alt="Ecru AI chat: a request for a new character outfit, answered with a plan that lists the image model, prompt and price, a free step that saves the outfit, and the finished image below" width="100%">
</p>

The text model gets tools for working inside Ecru:

- **Look things up:** it can compare the models you have access to, estimate costs, search your library, and find your characters, templates, brand kits and fonts.
- **Generate and edit:** one plan can combine several steps, for example create an image, turn it into a video and upscale the result. It can also remove backgrounds, draw SVGs, trim and join clips, or change part of an image in the layer editor.
- **Design layouts:** it places text, logos and shapes on posts, stories and ads, and checks a draft before it shows you the plan. This runs on your computer and needs no image model.
- **Set up characters and templates:** it can create characters and outfits, save a layout as a template, or fill a template with new pictures and text.

You can change the prompt, format or model in the plan before you run it. Afterwards, just keep talking: "make the headline bigger" or "same as a story" changes the existing design instead of starting over. Type `@` to mention a character, template, brand kit or image, or drop files into the message.

The chat needs a text model that can use tools. That can be one from a provider such as OpenRouter or NanoGPT, or your own ChatGPT or Claude subscription. Text models billed by usage cost a little per message, and the chat shows that cost when the provider publishes prices.

To control Ecru from another AI app such as Claude or Cursor, turn on the [MCP server](docs/mcp-server.md).

## Features

- Hundreds of models from 40+ providers, including Flux, Seedream, Nano Banana, GPT Image, Kling, Wan, Veo, Recraft and Ideogram. If several providers offer the same model, Ecru marks the cheapest one.
- Text-to-image, image editing, and image-to-video with start and end frames.
- A price estimate before you hit generate, and a running total of what you spent today and this month.
- A [chat](#the-chat) that turns a description into a plan with steps, models and price, and runs it when you say so.
- Templates and brand kits for posts, stories, product shots and ads in your own colours, fonts and logo, including batches.
- An overview of the image, video and text models your providers offer, with Arena scores, notes and favourites.
- An endless timeline that holds all your images and videos and draws a line from each result to the image it was made from.
- A character studio: set up a face, body and outfits once, then use that character in any prompt with any model.
- LoRA training on a provider, on a rented GPU or on your own machine. A finished LoRA is ready to use straight away.
- A prompt assistant that can improve your prompt, describe an image or suggest prompts that fit your character and references.
- Upscaling on your own computer or in the cloud, with an optional second pass that adds fine detail.
- Lip sync and background removal with any provider model that offers them.
- Free local video tools: trim, join clips, change the aspect ratio, grab a frame, add a logo or swap the sound. Chains run several generations in a row, for example image → video → next clip → final cut.
- A vector studio that turns prompts or images into SVG graphics you can edit.
- An MCP server, so Claude, Cursor and other AI apps on your computer can generate images and search your library.
- Local models next to the cloud ones: ComfyUI, Ollama and LM Studio.
- Export and import of your whole library, to back it up or move to another computer.
- Your library, keys and history stay on your computer. Ecru has no user accounts and sends no telemetry.

## Supported providers

Ecru works with 47 providers and local tools. You only need a key for the ones you want to use. "Text" means models for the chat and the prompt assistant.

> **Not every provider is fully tested yet.** Many connections were built from the provider's public documentation, so some models or settings may still fail. If something doesn't work, please [open an issue](https://github.com/fwilldev/ecru/issues) with the provider, the model and the error message (never your API key), so it can be fixed.

### Platforms with models from many makers

| Provider                                                            | Images | Video | Text |
| ------------------------------------------------------------------- | ------ | ----- | ---- |
| [302.AI](https://302.ai)                                            | Yes    | Yes   | Yes  |
| [APIMart](https://apimart.ai/register)                              | Yes    | Yes   | Yes  |
| [Civitai](https://civitai.com/user/account)                         | Yes    | Yes   | –    |
| [CometAPI](https://www.cometapi.com/?ref=wss) \*                    | Yes    | Yes   | Yes  |
| [DeepInfra](https://deepinfra.com/signup)                           | Yes    | Yes   | Yes  |
| [fal](https://fal.ai/login)                                         | Yes    | Yes   | –    |
| [kie.ai](https://kie.ai/api-key)                                    | Yes    | Yes   | –    |
| [Makernice](https://makernice.com/sign-in/)                         | Yes    | Yes   | –    |
| [NanoGPT](https://nano-gpt.com/r/bwcMYpjq) \*                       | Yes    | Yes   | Yes  |
| [Novita AI](https://novita.ai/?ref=yjuwyza&utm_source=affiliate) \* | Yes    | Yes   | Yes  |
| [OpenRouter](https://openrouter.ai/sign-up)                         | Yes    | Yes   | Yes  |
| [PiAPI](https://piapi.ai/workspace)                                 | Yes    | Yes   | –    |
| [Pollo AI](https://api.pollo.ai/api-keys)                           | Yes    | Yes   | –    |
| [Replicate](https://replicate.com/signin)                           | Yes    | Yes   | –    |
| [Runware](https://runware.ai)                                       | Yes    | Yes   | –    |
| [Segmind](https://www.segmind.com/)                                 | Yes    | Yes   | –    |
| [SpicyAPI](https://spicyapi.ai/register)                            | Yes    | Yes   | Yes  |
| [Together AI](https://api.together.ai/signin)                       | Yes    | Yes   | Yes  |
| [Venice](https://venice.ai/settings/api)                            | Yes    | –     | Yes  |
| [Vercel AI Gateway](https://vercel.com/signup)                      | Yes    | Yes   | Yes  |
| [WaveSpeedAI](https://wavespeed.ai/?ref=wss) \*                     | Yes    | Yes   | –    |

### Directly from the model maker

| Provider                                                | Images | Video | Text |
| ------------------------------------------------------- | ------ | ----- | ---- |
| [Black Forest Labs](https://dashboard.bfl.ai/)          | Yes    | –     | –    |
| [BytePlus ModelArk](https://console.byteplus.com/ark)   | Yes    | Yes   | –    |
| [Google Gemini API](https://aistudio.google.com/apikey) | Yes    | Yes   | Yes  |
| [Ideogram](https://ideogram.ai/platform)                | Yes    | –     | –    |
| [Kling AI](https://kling.ai/dev)                        | Yes    | Yes   | –    |
| [LTX](https://console.ltx.video)                        | –      | Yes   | –    |
| [Luma](https://lumalabs.ai/api)                         | Yes    | Yes   | –    |
| [MiniMax](https://platform.minimax.io)                  | Yes    | Yes   | Yes  |
| [OpenAI](https://platform.openai.com/signup)            | Yes    | –     | Yes  |
| [PixVerse](https://platform.pixverse.ai)                | –      | Yes   | –    |
| [Recraft](https://www.recraft.ai/app/api/api-keys)      | Yes    | –     | –    |
| [Runway](https://dev.runway.com/)                       | Yes    | Yes   | –    |
| [Vidu](https://platform.vidu.com/)                      | Yes    | Yes   | –    |
| [xAI (Grok)](https://console.x.ai)                      | Yes    | Yes   | Yes  |

### Text models only

- With an API key: [Anthropic (Claude)](https://platform.claude.com/), [DeepSeek](https://platform.deepseek.com/), [Groq](https://console.groq.com/keys), [Hugging Face](https://huggingface.co/join), [Mistral AI](https://console.mistral.ai/)
- With a subscription you already have: [ChatGPT](docs/providers/chatgpt.md) through your OpenAI sign-in, and Claude through [Claude Code](docs/providers/claude-code.md) on your computer

### On your own computer

- [ComfyUI](https://www.comfy.org) for images and video
- [Ollama](https://ollama.com) and [LM Studio](https://lmstudio.ai) for text models
- [ai-toolkit](https://github.com/ostris/ai-toolkit) for LoRA training

### LoRA training in the cloud

- [fal](https://fal.ai/login) with its own trainers
- [RunPod](https://console.runpod.io/signup?ref=oivzn8ov&skip_onboarding=1) \* on a GPU you rent

\* Partner link, [explained here](docs/affiliates.md). Is your provider missing? [Adding one](docs/adding-a-provider.md) mostly takes a config file.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/assets/readme/inspector.jpg" alt="Ecru inspector showing an AI image with its prompt, model, provider and parameters, plus Remix, Upscale, Remove background and Vectorize actions"></td>
    <td width="50%"><img src="docs/assets/readme/characters.webp" alt="Ecru character studio with face, body, three-quarter and back views of a consistent AI character and a cost estimate per image"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Inspector:</b> prompt, model and settings of every result, one click to remix, upscale or remove the background</sub></td>
    <td align="center"><sub><b>Character studio:</b> face, body and outfit views for a consistent character, with the price before each image</sub></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="docs/assets/readme/vector.webp" alt="Ecru vector studio: create SVGs with a text or vector model, vectorize an image or open an SVG file to edit it" width="50%"></td>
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
| Layer editor with AI      | Built in (alpha)                 | Depends on the platform                                                      | Limited                                                   | Some, e.g. InvokeAI                                                      |
| Characters, LoRA training | Built in                         | Depends on the plan                                                          | Limited                                                   | Through extra tools or workflows                                         |
| Open source               | Yes (MIT)                        | No                                                                           | No                                                        | Mostly yes                                                               |

## FAQ

**Is Ecru free?**
Yes. Ecru is free and open source under the MIT license. You only pay the AI providers you use, at their normal prices.

**Which AI providers does Ecru support?**
More than 40, including OpenRouter, fal, Replicate, NanoGPT, Together AI, Runware, Kling, Runway, Luma, MiniMax, Black Forest Labs, Recraft, Ideogram, OpenAI, Google Gemini, xAI and RunPod. Local ComfyUI, Ollama and LM Studio work too. The [full list](#supported-providers) shows what each one offers.

**Can Ecru edit images like Photoshop?**
For many everyday edits, yes. Ecru has layers, masks, selections, adjustment layers, retouching brushes, text and PSD import and export, plus AI fill and remove. It doesn't cover everything Photoshop does, and the editor is still in alpha.

**Which computers does Ecru run on?**
Macs with Apple Silicon, Windows (x64) and Linux (x64, as AppImage or .deb; Ubuntu 24.04, Debian 13 or newer).

**Do I need a powerful computer?**
No. The providers do the generating in the cloud, so a normal Mac, Windows or Linux computer is enough. You only need a strong GPU to run image and video models or train LoRAs locally.

**Is there an open-source alternative to Midjourney, Krea or Higgsfield?**
Ecru is one. It is a desktop app that works with your own API keys, so you pay the providers per generation instead of a monthly plan, and your library stays on your computer. Midjourney's own models are not available in Ecru.

**Is my data private?**
Your images, prompts and API keys are stored on your computer. Ecru has no account system and no tracking. A prompt goes only to the provider you send it to.

## Contributing

Ecru is still young, so bug reports and ideas help a lot. You can [open an issue](https://github.com/fwilldev/ecru/issues) for either. The easiest code contribution is a new provider: a provider package is mostly a folder with one config file, and you don't have to touch the app code. [CONTRIBUTING.md](CONTRIBUTING.md) explains the setup, and [Adding a provider](docs/adding-a-provider.md) walks through a provider package.

## License

[MIT](LICENSE)

<sub>Some sign-up links in the app and in this README are partner links: Ecru may earn a commission or credits at no extra cost to you. They do not change prices or the order of models. [Details](docs/affiliates.md)</sub>
