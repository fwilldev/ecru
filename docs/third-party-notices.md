# Third-party notices

Ecru is MIT-licensed. It bundles or downloads the components below; each keeps its own licence. The app
shows this file under Settings › About › Third-party notices.

## Bundled in the app

- ONNX Runtime 1.31.0, © Microsoft Corporation, MIT licence; linked statically through the `ort` crate 2.0.0-rc.15 (© pyke.io, MIT OR Apache-2.0) and pyke's prebuilt binaries. Runs the editor's local models.
- Windows only: `DirectML.dll` 1.15.4, © Microsoft Corporation, Microsoft Software License Terms (DirectML NuGet package), redistributed unmodified next to `ecru.exe` because pyke's Windows build of ONNX Runtime links it. Not open source.
- Real-ESRGAN ncnn-vulkan, © Xintao Wang, MIT licence; model realesrgan-x4plus, BSD-3-Clause.
- Windows only: `vcomp140.dll`, Microsoft Visual C++ redistributable (OpenMP runtime).
- Fonts under the SIL Open Font License 1.1 (texts in `public/licenses/`).
- ag-psd 34.2.6, © Agamnentzar, MIT licence, with its dependencies pako (© Andrey Tupitsin, Vitaly Puzrin; MIT and Zlib licences) and base64-js (© Jameson Little, MIT licence). Reads and writes PSD files in the image editor.

## Editor models (downloaded on first use, not bundled)

The image editor downloads these from Hugging Face, pinned to a commit and checked by SHA-256, into the app data folder. Settings › Local › Editor models lists and deletes them.

- SAM 2.1 (hiera-tiny) by Meta Platforms, Inc., Apache License 2.0; ONNX export by onnx-community. Object select.
- BiRefNet_lite by Peng Zheng et al., MIT License; ONNX export (fp16) by onnx-community. Select subject, Remove background. The authors note that the training data includes DIS5K, whose own terms are for research use.
- MODNet by Zhanghan Ke et al., Apache License 2.0; ONNX export by Xenova. Portrait subject (optional).
- MediaPipe selfie_multiclass_256x256 by Google LLC, Apache License 2.0; ONNX conversion by senty-au (weights unchanged). Face, hair, skin, clothes.
- Depth Anything V2 Small by Lihe Yang et al., Apache License 2.0; ONNX export (fp16) by onnx-community. Depth range.
- MI-GAN by Picsart AI Research, MIT License; ONNX pipeline by Andranik Sargsyan. Remove.
- LaMa (big-lama) by Samsung AI Center Moscow, Apache License 2.0; ONNX export by Carve. Remove, higher quality (optional).
- 4xNomos2 upscale models by Philip Hofmann, CC-BY-4.0 (Hires, optional).
