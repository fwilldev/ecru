#!/usr/bin/env node
// Writes providers/comfyui-local/fixtures/*.json, the router replay fixtures of the ComfyUI package
// (`pnpm check:specs`). Response shapes follow ComfyUI server.py / execution.py and the output nodes
// listed in docs/providers/comfyui-local.md. Usage: node scripts/gen-comfyui-fixtures.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
const root = join(import.meta.dirname, "..", "providers", "comfyui-local");
const B = process.argv[2] ?? "http://127.0.0.1:8188";
const graph = JSON.parse(readFileSync(`${root}/workflows/checkpoint-t2i.json`, "utf8"));
graph["6"].inputs.text = "a paper boat on a river";
graph["7"].inputs.text = "blurry";
graph["3"].inputs.seed = 42;
const H = {};
const T = { authorization: "Bearer <COMFYUI_TOKEN>" };
const PID = "6f0c9f2e-0000-4000-8000-000000000001";
// Ecru's websocket client id (router env COMFYUI_CLIENT_ID), sent with every prompt.
const CID = "ecru-fixture";
const submit = (input, pid = PID, headers = H) => ({
  step: "submit",
  request: { method: "POST", url: `${B}/prompt`, headers, body: { prompt: input, client_id: CID } },
  response: { status: 200, headers: {}, body: { prompt_id: pid, number: 3, node_errors: {} } },
});
const poll = (body, pid = PID) => ({
  step: "poll",
  request: { method: "GET", url: `${B}/history/${pid}` },
  response: { status: 200, headers: {}, body },
});
const hist = (outputs, status, pid = PID) => ({
  [pid]: { prompt: [3, pid, {}, {}, Object.keys(outputs)], outputs, status, meta: {} },
});
const ok = {
  status_str: "success",
  completed: true,
  messages: [
    ["execution_start", { prompt_id: PID }],
    ["execution_success", { prompt_id: PID }],
  ],
};
const write = (name, { env, ...f }) =>
  writeFileSync(
    `${root}/fixtures/${name}.json`,
    JSON.stringify({ env: { COMFYUI_URL: B, COMFYUI_CLIENT_ID: CID, ...env }, ...f }, null, 2) +
      "\n",
  );

write("t2i-image", {
  env: { COMFYUI_URL: B, COMFYUI_TOKEN: "placeholder-not-a-token" },
  source:
    "ComfyUI server.py response shapes (scripts/mock-comfyui.mjs); history empty while queued; with the optional token as Bearer",
  model: "sd15-t2i",
  input: graph,
  exchanges: [
    submit(graph, PID, T),
    poll({}),
    poll(
      hist(
        {
          9: { images: [{ filename: "ecru_00001_.png", subfolder: "", type: "output" }] },
          12: { images: [{ filename: "ComfyUI_temp_x_00001_.png", subfolder: "", type: "temp" }] },
        },
        ok,
      ),
    ),
  ],
  expect: { outputs: [`${B}/view?filename=ecru_00001_.png&subfolder=&type=output`] },
});

const vgraph = JSON.parse(readFileSync(`${root}/workflows/wan22-5b-t2v.json`, "utf8"));
const saveVideo = Object.keys(vgraph).find((k) => vgraph[k].class_type === "SaveVideo");
write("t2v-savevideo", {
  source:
    "core SaveVideo output (comfy_extras/nodes_video.py: ui images + animated), shape from ComfyUI source",
  model: "wan22-5b-t2v",
  input: vgraph,
  exchanges: [
    submit(vgraph),
    poll(
      hist(
        {
          [saveVideo]: {
            images: [{ filename: "ecru_00001_.mp4", subfolder: "video", type: "output" }],
            animated: [true],
          },
        },
        ok,
      ),
    ),
  ],
  expect: { outputs: [`${B}/view?filename=ecru_00001_.mp4&subfolder=video&type=output`] },
});

write("video-vhs-combine", {
  source:
    "VideoHelperSuite VHS_VideoCombine output (`gifs`), shape from its videohelpersuite/nodes.py",
  model: "custom-vhs",
  input: graph,
  exchanges: [
    submit(graph),
    poll(
      hist(
        {
          20: {
            gifs: [
              {
                filename: "AnimateDiff_00001.mp4",
                subfolder: "",
                type: "output",
                format: "video/h264-mp4",
                frame_rate: 16,
                workflow: "AnimateDiff_00001.png",
                fullpath: "/srv/ComfyUI/output/AnimateDiff_00001.mp4",
              },
            ],
          },
        },
        ok,
      ),
    ),
  ],
  expect: { outputs: [`${B}/view?filename=AnimateDiff_00001.mp4&subfolder=&type=output`] },
});

write("execution-error", {
  source: "ComfyUI history after an execution_error (out of memory)",
  model: "sd15-t2i",
  input: graph,
  exchanges: [
    submit(graph),
    poll(
      hist(
        {},
        {
          status_str: "error",
          completed: false,
          messages: [
            ["execution_start", { prompt_id: PID }],
            [
              "execution_error",
              {
                prompt_id: PID,
                node_id: "3",
                node_type: "KSampler",
                executed: [],
                exception_message: "Allocation on device ",
                exception_type: "torch.OutOfMemoryError",
                traceback: [],
                current_inputs: {},
                current_outputs: {},
              },
            ],
          ],
        },
      ),
    ),
  ],
  expect: { error: "GPU ran out of memory" },
});

const bad = structuredClone(graph);
bad["4"].inputs.ckpt_name = "missing.safetensors";
write("missing-model", {
  source: "ComfyUI POST /prompt validation failure (execution.py validate_prompt)",
  model: "sd15-t2i",
  input: bad,
  exchanges: [
    {
      step: "submit",
      request: {
        method: "POST",
        url: `${B}/prompt`,
        headers: H,
        body: { prompt: bad, client_id: CID },
      },
      response: {
        status: 400,
        headers: {},
        body: {
          error: {
            type: "prompt_outputs_failed_validation",
            message: "Prompt outputs failed validation",
            details:
              "Value not in list: ckpt_name: 'missing.safetensors' not in ['v1-5-pruned-emaonly-fp16.safetensors']",
            extra_info: {},
          },
          node_errors: {
            4: {
              errors: [
                {
                  type: "value_not_in_list",
                  message: "Value not in list",
                  details:
                    "ckpt_name: 'missing.safetensors' not in ['v1-5-pruned-emaonly-fp16.safetensors']",
                  extra_info: { input_name: "ckpt_name", received_value: "missing.safetensors" },
                },
              ],
              dependent_outputs: ["9"],
              class_type: "CheckpointLoaderSimple",
            },
          },
        },
      },
    },
  ],
  expect: { error: "not on this server" },
});

write("upload", {
  source:
    "ComfyUI POST /upload/image (server.py image_upload): multipart `image`, answer {name, subfolder, type}",
  upload: { file_name: "frame.png", mime: "image/png" },
  exchanges: [
    {
      step: "upload",
      request: { method: "POST", url: `${B}/upload/image`, headers: H },
      response: {
        status: 200,
        headers: {},
        body: { name: "frame.png", subfolder: "", type: "input" },
      },
    },
  ],
  expect: { reference: "frame.png" },
});
