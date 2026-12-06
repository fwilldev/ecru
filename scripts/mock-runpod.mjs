#!/usr/bin/env node
// Mock RunPod (REST v2 shapes) for tests and the smoke: created pods run the real agent.py from their
// env with scripts/mock-ai-toolkit as trainer; /proxy/<pod>/… stands in for the pod's proxy URL.
// Usage: node scripts/mock-runpod.mjs [--port 8785] [--key K] [--boot-ms 600] [--orphan]
//          [--full "NVIDIA RTX A5000|COMMUNITY,…"]  (creates there answer RunPod's capacity 400)
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const port = Number(arg("--port") ?? 8785);
const key = arg("--key") ?? "rp-mock-key";
const bootMs = Number(arg("--boot-ms") ?? 600);
const root = join(import.meta.dirname, "..");
const base = `http://127.0.0.1:${port}`;
const POD_DATA = "/workspace/ecru";

/** id → { pod, agentPort, child, dir, scoped } */
const pods = new Map();
const state = { created: [], deleted: [], refused: [] };
let n = 0;

// Real catalog shape (include=AVAILABILITY&product=POD, 2026-12-06): per-cloud flags decide, the
// price of a cloud the GPU is not offered on is still set (A40 community).
const GPUS = [
  ["NVIDIA RTX A5000", "RTX A5000", 24, 0.29, 0.17, true, "LOW"],
  ["NVIDIA GeForce RTX 3090", "RTX 3090", 24, 0.46, 0.22, true, "NONE"],
  ["NVIDIA GeForce RTX 4090", "RTX 4090", 24, 0.69, 0.34, true, "LOW"],
  ["NVIDIA RTX A6000", "RTX A6000", 48, 0.49, 0.33, true, "LOW"],
  ["NVIDIA A40", "A40", 48, 0.59, 0.35, false, "MEDIUM"],
  ["NVIDIA L40S", "L40S", 48, 0.86, 0.79, true, "LOW"],
].map(([id, name, memory, secure, community, onCommunity, availability]) => ({
  id,
  name,
  manufacturer: "NVIDIA",
  memory,
  secure: true,
  community: onCommunity,
  price: { secure, community, serverless: 1.22 },
  maxCount: { secure: 8, community: onCommunity ? 4 : 0 },
  availability,
  cudaVersions: [{ version: "12.8", available: availability !== "NONE" }],
}));
const full = new Set((arg("--full") ?? "").split(",").filter(Boolean));
const CAPACITY =
  "There are no longer any instances available with the requested specifications. Please refresh and try again.";

if (process.argv.includes("--orphan"))
  pods.set("orphan1", {
    pod: { id: "orphan1", name: "ecru-train-0rphan00", status: "RUNNING", cost: 0.34 },
  });

const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body === undefined ? "" : JSON.stringify(body));
};
const readBody = (req) =>
  new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
const freePort = () =>
  new Promise((resolve) => {
    const s = netServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });

async function boot(id, env) {
  const entry = pods.get(id);
  const dir = mkdtempSync(join(tmpdir(), `mock-pod-${id}-`));
  const script = join(dir, "ecru_agent.py");
  writeFileSync(script, Buffer.from(env.ECRU_AGENT ?? "", "base64"));
  entry.dir = dir;
  entry.agentPort = await freePort();
  entry.scoped = `pod-scoped-${id}`;
  const musubi = (env.ECRU_TRAIN_CMD ?? "").includes("bash");
  // Base model and companion files come from the mock's /files instead of Hugging Face, into the
  // pod's temp folder.
  const fetch = JSON.parse(env.ECRU_FETCH ?? "[]").map((f) => ({
    ...f,
    url: `${base}/files/${f.url.split("/").pop()}`,
    path: f.path.split(POD_DATA).join(join(dir, "data")),
  }));
  entry.child = spawn("python3", ["-I", script], {
    cwd: dir,
    env: {
      // A musubi pod runs its own script (`bash <config>`) with stand-ins for git/pip/hf/python/accelerate.
      PATH: musubi
        ? `${join(root, "scripts", "mock-musubi", "bin")}:${process.env.PATH}`
        : process.env.PATH,
      ...env,
      ECRU_PORT: String(entry.agentPort),
      ECRU_DATA: join(dir, "data"),
      ECRU_WORKDIR: musubi ? join(dir, "data") : join(root, "scripts", "mock-ai-toolkit"),
      ECRU_TRAIN_CMD: musubi ? env.ECRU_TRAIN_CMD : JSON.stringify(["node", "run.py", "{config}"]),
      ECRU_TERMINATE_URL: `${base}/v2/pods/{pod_id}`,
      ECRU_FETCH: JSON.stringify(fetch),
      // A killed mock leaves no agent behind for long: idle agents delete themselves after 20 s.
      ECRU_IDLE_SECONDS: "20",
      RUNPOD_POD_ID: id,
      RUNPOD_API_KEY: entry.scoped,
    },
    stdio: "ignore",
  });
  entry.child.on("exit", () => {
    if (entry.pod.status === "RUNNING") entry.pod.status = "EXITED";
  });
  setTimeout(() => {
    if (entry.pod.status === "PROVISIONING") entry.pod.status = "STARTING";
  }, bootMs / 2);
  setTimeout(() => {
    if (entry.pod.status === "STARTING") entry.pod.status = "RUNNING";
  }, bootMs);
}

function remove(id, by) {
  const entry = pods.get(id);
  if (!entry) return false;
  entry.child?.kill();
  if (entry.dir) rmSync(entry.dir, { recursive: true, force: true });
  pods.delete(id);
  state.deleted.push({ id, by });
  return true;
}

/** Forwards to the pod's agent; the pod's data path becomes the agent's temp folder. */
async function proxy(req, res, id, rest) {
  const entry = pods.get(id);
  if (!entry?.agentPort || entry.pod.status !== "RUNNING")
    return json(res, 502, { error: "pod not ready" });
  let body = await readBody(req);
  if (rest.startsWith("/config") || rest.startsWith("/start"))
    body = Buffer.from(body.toString().split(POD_DATA).join(join(entry.dir, "data")));
  const out = httpRequest(
    {
      host: "127.0.0.1",
      port: entry.agentPort,
      path: rest,
      method: req.method,
      headers: { ...req.headers, "content-length": body.length, host: "127.0.0.1" },
    },
    (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    },
  );
  out.on("error", () => json(res, 502, { error: "agent not answering" }));
  out.end(body);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", base);
  const p = url.pathname;
  const px = p.match(/^\/proxy\/([\w-]+)(\/.*)$/);
  if (px) return proxy(req, res, px[1], px[2] + url.search);
  if (p === "/mock/state") return json(res, 200, state);
  // Slow enough that the download phase shows in a poll.
  if (p.startsWith("/files/"))
    return void setTimeout(() => res.writeHead(200).end("mock model file"), 1200);
  const auth = req.headers.authorization ?? "";
  const one = p.match(/^\/v2\/pods\/([\w-]+)$/);
  // The agent's pod-scoped key may delete only its own pod.
  if (one && req.method === "DELETE" && auth === `Bearer ${pods.get(one[1])?.scoped}`) {
    remove(one[1], "agent");
    return json(res, 204);
  }
  if (auth !== `Bearer ${key}`)
    return json(res, 401, { detail: "missing bearer token", status: 401, title: "Unauthorized" });
  if (p === "/v2/catalog/gpus" && req.method === "GET") {
    if (url.searchParams.has("product") && url.searchParams.get("include") !== "AVAILABILITY")
      return json(res, 400, {
        detail: "product filters are valid only with include=AVAILABILITY",
        status: 400,
        title: "Bad Request",
      });
    return json(res, 200, { gpus: GPUS });
  }
  if (p === "/v2/pods" && req.method === "GET")
    return json(res, 200, { pods: [...pods.values()].map((e) => e.pod) });
  if (p === "/v2/pods" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)).toString() || "{}");
    if (!body.name || !body.image || !body.gpu?.id)
      return json(res, 400, { detail: "name, image and gpu.id are required" });
    const gpu = GPUS.find((g) => g.id === body.gpu.id);
    if (!gpu) return json(res, 400, { detail: `unknown GPU ${body.gpu.id}` });
    const cloud = body.cloud ?? "SECURE";
    if (full.has(`${gpu.id}|${cloud}`) || (cloud === "COMMUNITY" && !gpu.community)) {
      state.refused.push({ gpu: gpu.id, cloud });
      return json(res, 400, { detail: CAPACITY, status: 400, title: "Bad Request" });
    }
    const id = `mockpod${++n}${Math.random().toString(36).slice(2, 6)}`;
    const cost = body.cloud === "COMMUNITY" ? gpu.price.community : gpu.price.secure;
    const pod = {
      id,
      name: body.name,
      status: "PROVISIONING",
      cost,
      image: body.image,
      gpu: body.gpu,
    };
    pods.set(id, { pod });
    state.created.push({
      id,
      name: body.name,
      gpu: body.gpu.id,
      cloud: body.cloud,
      ports: body.ports,
      envNames: Object.keys(body.env ?? {}).sort(),
      args: body.args,
      fetch: JSON.parse(body.env?.ECRU_FETCH ?? "[]").map((f) => f.url),
    });
    await boot(id, body.env ?? {});
    return json(res, 201, pod);
  }
  if (one && req.method === "GET") {
    const entry = pods.get(one[1]);
    return entry ? json(res, 200, entry.pod) : json(res, 404, { detail: "pod not found" });
  }
  if (one && req.method === "DELETE")
    return remove(one[1], "ecru") ? json(res, 204) : json(res, 404, { detail: "pod not found" });
  json(res, 404, { detail: "not found" });
});

const stop = () => {
  for (const id of [...pods.keys()]) remove(id, "shutdown");
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
server.listen(port, "127.0.0.1", () => console.log(`mock-runpod: ${base}`));
