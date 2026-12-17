#!/usr/bin/env node
// Mock ComfyUI (response shapes from ComfyUI's server.py) for tests and the smoke. /object_info lists
// the node classes of the bundled templates, combos in both list and COMBO form. Prompt text "fail"
// fails at execution; video output nodes return an MP4; `--loras <dir>` adds that folder's LoRAs.
// The websocket (/ws?clientId=) streams `executing`/`progress` for each sampler and tiled upscale/VAE node, one step per
// `--step-ms` (default 120), to the prompt's client (or everyone without a client id); a prompt
// finishes in /history once its steps are through.
// Usage: node scripts/mock-comfyui.mjs [--port 8796] [--token T] [--missing A,B] [--loras dir] [--step-ms 120]
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import process from "node:process";
import { png } from "./lib/png.mjs";

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const port = Number(arg("--port") ?? 8796);
const token = arg("--token");
const missing = new Set((arg("--missing") ?? "").split(",").filter(Boolean));
const lorasDir = arg("--loras");
const loraNames = () => [
  ...FILES.lora_name,
  ...(lorasDir ? readdirSync(lorasDir).filter((f) => f.endsWith(".safetensors")) : []),
];
const root = join(import.meta.dirname, "..");
const video = readFileSync(join(root, "public", "sample", "video", "city-dusk-16x9.mp4"));

/** Model files "installed" on the mock server, per combo input name. */
const FILES = {
  ckpt_name: ["v1-5-pruned-emaonly-fp16.safetensors", "sd_xl_base_1.0.safetensors"],
  unet_name: [
    "flux1-dev.safetensors",
    "z_image_turbo_bf16.safetensors",
    "wan2.2_ti2v_5B_fp16.safetensors",
  ],
  clip_name: ["umt5_xxl_fp8_e4m3fn_scaled.safetensors", "qwen_3_4b.safetensors"],
  clip_name1: ["clip_l.safetensors"],
  clip_name2: ["t5xxl_fp16.safetensors", "t5xxl_fp8_e4m3fn.safetensors"],
  vae_name: ["ae.safetensors", "wan2.2_vae.safetensors", "wan_2.1_vae.safetensors"],
  lora_name: ["mock-style.safetensors", "characters/mock-face.safetensors"],
  sampler_name: ["euler", "euler_ancestral", "dpmpp_2m", "res_multistep", "uni_pc"],
  scheduler: ["normal", "karras", "simple", "beta"],
  weight_dtype: ["default", "fp8_e4m3fn"],
  device: ["default", "cpu"],
  type: ["stable_diffusion", "flux", "wan", "lumina2", "sd3", "qwen_image", "krea2", "chroma"],
  format: ["video/h264-mp4", "auto", "mp4"],
  codec: ["auto", "h264"],
  channel: ["alpha", "red", "green", "blue"],
  add_noise: ["enable", "disable"],
  return_with_leftover_noise: ["disable", "enable"],
  model_name: ["4xNomos2_hq_dat2.safetensors", "RealESRGAN_x4plus.pth"],
  upscale_method: ["nearest-exact", "bilinear", "area", "bicubic", "lanczos"],
  crop: ["disabled", "center"],
  color_correction_method: ["lab", "wavelet", "adain", "none"],
};
const uploads = new Set(["example.png"]);
const stepMs = Number(arg("--step-ms") ?? 120);

/** Open websockets by client id (server → client text frames only, as ComfyUI's are). */
const sockets = new Map();
function frame(text) {
  const data = Buffer.from(text);
  const head =
    data.length < 126
      ? Buffer.from([0x81, data.length])
      : Buffer.from([0x81, 126, data.length >> 8, data.length & 255]);
  return Buffer.concat([head, data]);
}
function send(clientId, type, data) {
  const targets = clientId ? [sockets.get(clientId)].filter(Boolean) : [...sockets.values()];
  for (const s of targets) s.write(frame(JSON.stringify({ type, data })));
}
const SAMPLER = /^(KSampler(?!Select)|SamplerCustom)/;
/** Tiled upscale/VAE nodes report a progress bar too (a few tiles here). */
const TILED = /^(ImageUpscaleWithModel|VAEEncodeTiled|VAEDecodeTiled)$/;
/** Runs a prompt's samplers step by step over the socket; `p.stepsDone` lets /history finish it. */
function stream(id, p) {
  const nodes = Object.entries(p.prompt)
    .filter(([, n]) => SAMPLER.test(n.class_type) || TILED.test(n.class_type))
    .map(([nid, n]) => [nid, TILED.test(n.class_type) ? 4 : Number(n.inputs.steps) || 20]);
  const queue = nodes.flatMap(([nid, max]) =>
    Array.from({ length: max }, (_, i) => [nid, i + 1, max]),
  );
  send(p.clientId, "execution_start", { prompt_id: id });
  const timer = setInterval(() => {
    if (p.state === "interrupted" || !prompts.has(id)) {
      clearInterval(timer);
      return send(p.clientId, "execution_interrupted", { prompt_id: id });
    }
    const next = queue.shift();
    if (!next) {
      clearInterval(timer);
      p.stepsDone = true;
      send(p.clientId, "executing", { node: null, prompt_id: id });
      return send(p.clientId, "execution_success", { prompt_id: id });
    }
    const [node, value, max] = next;
    if (value === 1) send(p.clientId, "executing", { node, display_node: node, prompt_id: id });
    send(p.clientId, "progress", { value, max, prompt_id: id, node });
  }, stepMs);
}

/** Every node class of the bundled templates, with an input spec derived from its values. */
function objectInfo() {
  const dir = join(root, "providers", "comfyui-local", "workflows");
  const nodes = {};
  let n = 0;
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const wf = JSON.parse(readFileSync(join(dir, f), "utf8"));
    for (const node of Object.values(wf)) {
      const info = (nodes[node.class_type] ??= {
        input: { required: {}, optional: {} },
        output: [],
        name: node.class_type,
        display_name: node.class_type,
        category: "mock",
        output_node: /^Save|VideoCombine/.test(node.class_type),
      });
      for (const [k, v] of Object.entries(node.inputs)) {
        if (Array.isArray(v)) info.input.required[k] = ["*"];
        else if (k === "image" && node.class_type.startsWith("Load"))
          info.input.required[k] = [[...uploads], { image_upload: true }];
        else if (FILES[k])
          info.input.required[k] = n++ % 2 ? [FILES[k], {}] : ["COMBO", { options: FILES[k] }];
        else if (typeof v === "number")
          info.input.required[k] = Number.isInteger(v)
            ? ["INT", { default: v, min: 0, max: 0xffffffffffff }]
            : ["FLOAT", { default: v, min: 0, max: 100, step: 0.01 }];
        else if (typeof v === "boolean") info.input.required[k] = ["BOOLEAN", { default: v }];
        else info.input.required[k] = ["STRING", { multiline: k === "text" }];
      }
    }
  }
  nodes.LoraLoader = {
    input: {
      required: {
        model: ["MODEL"],
        clip: ["CLIP"],
        lora_name: [loraNames(), {}],
        strength_model: ["FLOAT", { default: 1, min: -100, max: 100, step: 0.01 }],
        strength_clip: ["FLOAT", { default: 1, min: -100, max: 100, step: 0.01 }],
      },
    },
    output: ["MODEL", "CLIP"],
    name: "LoraLoader",
    category: "loaders",
  };
  nodes.LoraLoaderModelOnly = {
    input: {
      required: {
        model: ["MODEL"],
        lora_name: ["COMBO", { options: loraNames() }],
        strength_model: ["FLOAT", { default: 1, min: -100, max: 100, step: 0.01 }],
      },
    },
    output: ["MODEL"],
    name: "LoraLoaderModelOnly",
    category: "loaders",
  };
  return Object.fromEntries(Object.entries(nodes).filter(([k]) => !missing.has(k)));
}

const prompts = new Map();
let number = 0;

const json = (res, status, body) =>
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

const readBody = (req) =>
  new Promise((resolve) => {
    const parts = [];
    req.on("data", (c) => parts.push(c));
    req.on("end", () => resolve(Buffer.concat(parts)));
  });

const comboOf = (spec) =>
  Array.isArray(spec?.[0]) ? spec[0] : spec?.[0] === "COMBO" ? spec[1].options : null;

/** ComfyUI's validation: node classes exist, combo values are listed, links point at nodes. */
function validate(prompt) {
  if (!prompt || typeof prompt !== "object" || Array.isArray(prompt))
    return { type: "no_prompt", message: "No prompt provided", details: "", extra_info: {} };
  const info = objectInfo();
  const nodeErrors = {};
  let outputs = 0;
  for (const [id, node] of Object.entries(prompt)) {
    if (!node?.class_type)
      return {
        type: "invalid_prompt",
        message: `Cannot execute because a node is missing the class_type property.: Node ID '#${id}'`,
        details: "",
        extra_info: {},
      };
    const spec = info[node.class_type];
    if (!spec)
      return {
        type: "missing_node_type",
        message: `Cannot execute because node ${node.class_type} does not exist.`,
        details: `Node ID '#${id}'`,
        extra_info: { node_id: id, class_type: node.class_type, node_title: node.class_type },
      };
    if (spec.output_node) outputs++;
    const errors = [];
    for (const [k, v] of Object.entries(node.inputs ?? {})) {
      const list = comboOf(spec.input.required[k]);
      if (Array.isArray(v) && !prompt[v[0]])
        errors.push({ type: "bad_linked_input", message: "Bad linked input", details: k });
      else if (typeof v === "string" && v.includes("{{"))
        errors.push({
          type: "bad_value",
          message: "Unresolved placeholder",
          details: `${k}: ${v}`,
        });
      else if (list && !Array.isArray(v) && !list.includes(v))
        errors.push({
          type: "value_not_in_list",
          message: "Value not in list",
          details: `${k}: '${v}' not in ${JSON.stringify(list)}`,
          extra_info: { input_name: k, received_value: v },
        });
    }
    if (errors.length)
      nodeErrors[id] = { errors, dependent_outputs: [], class_type: node.class_type };
  }
  if (!outputs)
    return {
      type: "prompt_no_outputs",
      message: "Prompt has no outputs",
      details: "",
      extra_info: {},
    };
  if (Object.keys(nodeErrors).length)
    return {
      error: {
        type: "prompt_outputs_failed_validation",
        message: "Prompt outputs failed validation",
        details: Object.values(nodeErrors)
          .flatMap((n) => n.errors.map((e) => `${e.message}: ${e.details}`))
          .join("\n"),
        extra_info: {},
      },
      node_errors: nodeErrors,
    };
  return null;
}

function historyOf(id, p) {
  const failed = JSON.stringify(p.prompt).includes("fail");
  const outputs = {};
  let k = 0;
  for (const [nid, node] of Object.entries(p.prompt)) {
    const file = (ext) => ({
      filename: `ecru_${p.number}_${k++}.${ext}`,
      subfolder: "",
      type: "output",
    });
    if (node.class_type === "SaveImage") outputs[nid] = { images: [file("png")] };
    if (node.class_type === "PreviewImage")
      outputs[nid] = { images: [{ ...file("png"), type: "temp" }] };
    if (node.class_type === "SaveVideo") outputs[nid] = { images: [file("mp4")], animated: [true] };
    if (node.class_type === "VHS_VideoCombine")
      outputs[nid] = { gifs: [{ ...file("mp4"), format: "video/h264-mp4", frame_rate: 16 }] };
  }
  const messages = [["execution_start", { prompt_id: id, timestamp: Date.now() }]];
  if (failed)
    messages.push([
      "execution_error",
      {
        prompt_id: id,
        node_id: "3",
        node_type: "KSampler",
        exception_message: "Allocation on device ",
        exception_type: "torch.OutOfMemoryError",
        traceback: [],
      },
    ]);
  else messages.push(["execution_success", { prompt_id: id, timestamp: Date.now() }]);
  return {
    [id]: {
      prompt: [p.number, id, p.prompt, {}, Object.keys(outputs)],
      outputs: failed ? {} : outputs,
      status: { status_str: failed ? "error" : "success", completed: !failed, messages },
      meta: {},
    },
  };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
  if (token && req.headers.authorization !== `Bearer ${token}`)
    return json(res, 401, { error: "unauthorized" });
  const route = `${req.method} ${url.pathname}`;
  if (route === "GET /system_stats")
    return json(res, 200, {
      system: {
        os: "posix",
        ram_total: 68719476736,
        ram_free: 34359738368,
        comfyui_version: "0.4.0-mock",
        required_frontend_version: "1.30.0",
        python_version: "3.12.8",
        pytorch_version: "2.9.0",
        embedded_python: false,
        argv: ["main.py", "--listen"],
      },
      devices: [
        {
          name: "cuda:0 Mock RTX 4090 : cudaMallocAsync",
          type: "cuda",
          index: 0,
          vram_total: 25757220864,
          vram_free: 24000000000,
          torch_vram_total: 0,
          torch_vram_free: 0,
        },
      ],
    });
  if (route === "GET /object_info") return json(res, 200, objectInfo());
  if (route === "GET /queue") {
    const list = (state) =>
      [...prompts]
        .filter(([, p]) => p.state === state)
        .map(([id, p]) => [p.number, id, p.prompt, {}, []]);
    return json(res, 200, { queue_running: list("running"), queue_pending: list("pending") });
  }
  if (route === "POST /queue") {
    const body = JSON.parse((await readBody(req)).toString() || "{}");
    for (const id of body.delete ?? [])
      if (prompts.get(id)?.state === "pending") prompts.delete(id);
    return res.writeHead(200).end();
  }
  if (route === "POST /interrupt") {
    const body = JSON.parse((await readBody(req)).toString() || "{}");
    for (const [id, p] of prompts)
      if (p.state === "running" && (!body.prompt_id || body.prompt_id === id))
        p.state = "interrupted";
    return res.writeHead(200).end();
  }
  if (route === "POST /prompt") {
    let body;
    try {
      body = JSON.parse((await readBody(req)).toString());
    } catch {
      return json(res, 400, { error: { type: "invalid_json", message: "Invalid JSON" } });
    }
    const bad = validate(body.prompt);
    if (bad) return json(res, 400, bad.node_errors ? bad : { error: bad, node_errors: {} });
    const id = randomUUID();
    const p = {
      prompt: body.prompt,
      number: number++,
      polls: 0,
      state: "pending",
      clientId: body.client_id,
    };
    prompts.set(id, p);
    setTimeout(() => stream(id, p), 200);
    return json(res, 200, { prompt_id: id, number: number - 1, node_errors: {} });
  }
  const hist = url.pathname.match(/^\/history\/([\w-]+)$/);
  if (req.method === "GET" && hist) {
    const p = prompts.get(hist[1]);
    if (!p) return json(res, 200, {});
    // Pending on the first poll, running on the second, finished from the third on.
    p.polls++;
    if (p.state === "pending") p.state = "running";
    else if (p.state === "running" && p.polls > 2 && p.stepsDone) p.state = "done";
    if (p.state === "interrupted")
      return json(res, 200, {
        [hist[1]]: {
          prompt: [p.number, hist[1], p.prompt, {}, []],
          outputs: {},
          status: {
            status_str: "error",
            completed: false,
            messages: [
              [
                "execution_interrupted",
                { prompt_id: hist[1], node_id: "3", node_type: "KSampler" },
              ],
            ],
          },
        },
      });
    return json(res, 200, p.state === "done" ? historyOf(hist[1], p) : {});
  }
  if (route === "POST /upload/image") {
    const body = (await readBody(req)).toString("latin1");
    const name = body.match(/filename="([^"]+)"/)?.[1] ?? "upload.png";
    uploads.add(name);
    return json(res, 200, { name, subfolder: "", type: "input" });
  }
  if (route === "GET /view") {
    const f = url.searchParams.get("filename") ?? "";
    if (f.endsWith(".mp4")) return res.writeHead(200, { "content-type": "video/mp4" }).end(video);
    return res
      .writeHead(200, { "content-type": "image/png" })
      .end(png(Number.parseInt(f.replace(/\D/g, ""), 10) || 1));
  }
  json(res, 404, { error: "not found" });
});

server.on("upgrade", (req, socket) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
  if (url.pathname !== "/ws" || (token && req.headers.authorization !== `Bearer ${token}`)) {
    socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
    return;
  }
  const accept = createHash("sha1")
    .update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  const id = url.searchParams.get("clientId") || randomUUID();
  sockets.get(id)?.destroy();
  sockets.set(id, socket);
  socket.write(frame(JSON.stringify({ type: "status", data: { sid: id, status: {} } })));
  socket.on("data", () => {});
  socket.on("error", () => {});
  socket.on("close", () => sockets.get(id) === socket && sockets.delete(id));
});

server.listen(port, "127.0.0.1", () => console.log(`mock-comfyui: http://127.0.0.1:${port}`));
