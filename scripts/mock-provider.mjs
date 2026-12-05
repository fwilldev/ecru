#!/usr/bin/env node
// Local mock provider for tests and docs/adding-a-provider.md: serves the catalog in
// providers/mock/fixtures/raw/catalog.json and fakes an async job API that returns a PNG.
// Usage: node scripts/mock-provider.mjs [--port 8799]
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import process from "node:process";
import { deflateSync } from "node:zlib";

const portArg = process.argv.indexOf("--port");
const port = portArg > 0 ? Number(process.argv[portArg + 1]) : 8799;
const catalog = readFileSync(
  join(import.meta.dirname, "..", "providers", "mock", "fixtures", "raw", "catalog.json"),
);

function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** 16×16 RGB PNG in one flat colour derived from the job id. */
function png(seed) {
  const [r, g, b] = [seed * 53, seed * 97, seed * 31].map((v) => 64 + (v % 160));
  const row = Buffer.from([0, ...Array.from({ length: 16 }, () => [r, g, b]).flat()]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(16, 0);
  ihdr.writeUInt32BE(16, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(Array(16).fill(row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const jobs = new Map();
let next = 1;
/** Uploads (LoRA weights through the router's [upload]) and training runs (providers/mock/training.yaml). */
let uploads = 0;
const stored = new Map();
const trainings = new Map();

/** Smallest valid .safetensors file: header length, then a JSON header without tensors. */
function safetensors() {
  const head = Buffer.from(
    JSON.stringify({ __metadata__: { format: "pt", ss_output_name: "mock" } }),
  );
  const len = Buffer.alloc(8);
  len.writeBigUInt64LE(BigInt(head.length));
  return Buffer.concat([len, head]);
}

const readBody = (req) =>
  new Promise((resolve) => {
    const parts = [];
    req.on("data", (c) => parts.push(c));
    req.on("end", () => resolve(Buffer.concat(parts)));
  });

const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
  const authed = /^Bearer \S+$/.test(req.headers.authorization ?? "");
  // OpenAI-compatible text API for the prompt AI smoke test (a stand-in for Ollama / LM Studio).
  if (req.method === "GET" && url.pathname === "/llm/v1/models") {
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ object: "list", data: [{ id: "mock-llm", object: "model" }] }));
    return;
  }
  if (req.method === "POST" && url.pathname === "/llm/v1/chat/completions") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const msgs = JSON.parse(body).messages ?? [];
      const images = msgs
        .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
        .filter(
          (p) => p.type === "image_url" && String(p.image_url?.url).startsWith("data:image/"),
        );
      const text = `mock prompt, ${msgs.length} messages, ${images.length} images`;
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const word of text.split(/(?= )/))
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: word } }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
    return;
  }
  if (req.method === "GET" && url.pathname === "/v1/models") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(catalog);
  }
  if (url.pathname === "/files/trained.safetensors") {
    return res.writeHead(200, { "content-type": "application/octet-stream" }).end(safetensors());
  }
  if (req.method === "GET" && url.pathname === "/v1/uploads") return json(res, 200, { uploads });
  // Signed storage PUT (no key, like fal's CDN upload URL); the zip must start with "PK".
  const put = url.pathname.match(/^\/storage\/put\/(\w+)$/);
  if (req.method === "PUT" && put) {
    void readBody(req).then((b) => {
      if (b.subarray(0, 2).toString() !== "PK") return json(res, 400, { error: "not a zip" });
      stored.set(put[1], b);
      json(res, 200, {});
    });
    return;
  }
  if (url.pathname.startsWith("/files/")) {
    return res
      .writeHead(200, { "content-type": "image/png" })
      .end(png(Number.parseInt(url.pathname.slice(7), 10) || 1));
  }
  if (!authed) return json(res, 401, { error: "missing bearer key" });
  if (req.method === "POST" && url.pathname === "/v1/generate") {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {
        return json(res, 400, { error: "body is not JSON" });
      }
      if (typeof parsed?.model !== "string" || typeof parsed?.input?.prompt !== "string")
        return json(res, 400, { error: "need model and input.prompt" });
      const bad = (parsed.input.loras ?? []).find(
        (l) => !/^(mock:\/\/f\/\d+|https:\/\/)/.test(String(l?.path)),
      );
      if (bad) return json(res, 400, { error: `lora path not accepted: ${bad.path}` });
      const id = String(next++);
      jobs.set(id, { polls: 0 });
      json(res, 200, { id });
    });
    return;
  }
  if (req.method === "POST" && url.pathname === "/v1/upload") {
    void readBody(req).then(() => json(res, 200, { uri: `mock://f/${++uploads}` }));
    return;
  }
  if (req.method === "POST" && url.pathname === "/storage/upload/initiate") {
    const id = String(next++);
    return json(res, 200, {
      upload_url: `http://127.0.0.1:${port}/storage/put/${id}`,
      file_url: `http://127.0.0.1:${port}/storage/files/${id}.zip`,
    });
  }
  if (req.method === "POST" && url.pathname === "/queue/mock/trainer") {
    void readBody(req).then((b) => {
      const body = JSON.parse(b.toString() || "{}");
      const zip = String(body.images_data_url ?? "").match(/\/storage\/files\/(\w+)\.zip$/);
      if (!zip || !stored.has(zip[1]))
        return json(res, 422, { detail: "images_data_url is not an uploaded zip" });
      if (!body.trigger_word) return json(res, 422, { detail: "trigger_word is required" });
      const id = `tr${next++}`;
      trainings.set(id, { polls: 0, fail: body.trigger_word === "fail" });
      const base = `http://127.0.0.1:${port}/queue/mock/trainer/requests/${id}`;
      json(res, 200, { request_id: id, status_url: `${base}/status`, response_url: base });
    });
    return;
  }
  const tr = url.pathname.match(/^\/queue\/mock\/trainer\/requests\/(\w+)(\/status)?$/);
  if (req.method === "GET" && tr) {
    const run = trainings.get(tr[1]);
    if (!run) return json(res, 404, { detail: "unknown request" });
    if (tr[2]) {
      if (run.polls++ === 0) return json(res, 202, { status: "IN_PROGRESS" });
      return json(res, 200, { status: "COMPLETED" });
    }
    // Echoes the auth header so the test can prove the key never reaches an error or event.
    if (run.fail)
      return json(res, 422, {
        detail: `training failed: too few images (${req.headers.authorization})`,
      });
    return json(res, 200, {
      diffusers_lora_file: { url: `http://127.0.0.1:${port}/files/trained.safetensors` },
      config_file: { url: `http://127.0.0.1:${port}/files/config.json` },
    });
  }
  const poll = url.pathname.match(/^\/v1\/generate\/(\w+)$/);
  if (req.method === "GET" && poll) {
    const job = jobs.get(poll[1]);
    if (!job) return json(res, 404, { error: "unknown job" });
    if (job.polls++ === 0) return json(res, 200, { status: "running" });
    return json(res, 200, {
      status: "succeeded",
      cost: 0.002,
      outputs: [`http://127.0.0.1:${port}/files/${poll[1]}.png`],
    });
  }
  json(res, 404, { error: "not found" });
});

server.listen(port, "127.0.0.1", () => console.log(`mock-provider: http://127.0.0.1:${port}`));
