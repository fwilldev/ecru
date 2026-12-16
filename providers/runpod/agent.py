# Ecru's training agent in a rented pod (stdlib only): dataset/config in, trainer run, progress and
# result out over HTTP behind the provider's proxy, every request with the per-run bearer token.
# Guards: after ECRU_MAX_SECONDS, or ECRU_IDLE_SECONDS idle while nothing trains, it deletes its own
# pod, so a pod never outlives Ecru. Protocol and facts: docs/providers/runpod.md.
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKEN = os.environ.get("ECRU_AGENT_TOKEN", "")
PORT = int(os.environ.get("ECRU_PORT", "8000"))
MAX_SECONDS = float(os.environ.get("ECRU_MAX_SECONDS", "14400"))
IDLE_SECONDS = float(os.environ.get("ECRU_IDLE_SECONDS", "2700"))
WORKDIR = os.environ.get("ECRU_WORKDIR", "/app/ai-toolkit")
DATA = os.environ.get("ECRU_DATA", "/workspace/ecru")
TRAIN_CMD = json.loads(os.environ.get("ECRU_TRAIN_CMD", "null") or "null")
# Files to fetch before the trainer runs: [{"url", "path", "bytes"?}] (base model, VAE, encoders).
FETCH = json.loads(os.environ.get("ECRU_FETCH", "[]") or "[]")
STARTED = time.time()
PROGRESS = re.compile(r"(\d+)/(\d+) \[")
# Only bars of the training loop count (musubi also prints caching bars); empty = every bar.
PROGRESS_MATCH = os.environ.get("ECRU_PROGRESS_MATCH", "")

lock = threading.Lock()
# One dataset write at a time: a chunk retried while the first try is still being written must not
# append twice (that broke the zip: "Bad CRC-32").
upload_lock = threading.Lock()
state = {"state": "idle", "step": None, "total": None, "tail": [], "error": None}
proc = None
last_seen = time.time()


def path(name):
    return os.path.join(DATA, name)


def set_state(**kw):
    with lock:
        state.update(kw)


def read_output(stream):
    """tqdm redraws with CR: split on CR and LF, keep the last lines, track the last N/M."""
    buf = b""
    while True:
        chunk = os.read(stream.fileno(), 4096)
        if not chunk:
            break
        buf += chunk
        parts = re.split(rb"[\r\n]", buf)
        buf = parts.pop()
        for raw in parts:
            line = raw.decode("utf-8", "replace").strip()
            if not line:
                continue
            if line.startswith("ECRU_PHASE "):
                # A marker from the run script (musubi.sh): which step before training runs now.
                set_state(phase=line.split(" ", 1)[1].strip()[:20])
                continue
            m = None
            if PROGRESS_MATCH in line:
                for m in PROGRESS.finditer(line):
                    pass
            with lock:
                if m and int(m.group(2)) > 0 and int(m.group(1)) <= int(m.group(2)):
                    state["step"], state["total"] = int(m.group(1)), int(m.group(2))
                else:
                    state["tail"] = (state["tail"] + [line[:300]])[-12:]


def fetch_files():
    total = sum(f.get("bytes") or 0 for f in FETCH) or None
    done = 0
    for f in FETCH:
        path = f["path"]
        if os.path.exists(path):
            done += os.path.getsize(path)
            continue
        os.makedirs(os.path.dirname(path), exist_ok=True)
        req = urllib.request.Request(f["url"], headers={"User-Agent": "ecru-agent"})
        civitai = f["url"].startswith("https://civitai.com/")
        token = os.environ.get("CIVITAI_API_KEY" if civitai else "HF_TOKEN")
        if token and (civitai or f["url"].startswith("https://huggingface.co/")):
            # Not repeated on the redirect to the file CDN.
            req.add_unredirected_header("Authorization", "Bearer " + token)
        try:
            r = urllib.request.urlopen(req, timeout=120)
        except urllib.error.HTTPError as e:
            if e.code in (401, 403) and civitai:
                raise Exception(
                    "Civitai refused the base model download (HTTP %d): add your Civitai API key under Civitai in Settings › Providers, or accept the model's terms on Civitai" % e.code
                ) from None
            if e.code in (401, 403):
                raise Exception(
                    "Hugging Face refused the download (HTTP %d): accept the model's license there and add HF_TOKEN under RunPod in Settings › Providers" % e.code
                ) from None
            raise
        with r, open(path + ".part", "wb") as out:
            while True:
                chunk = r.read(1 << 20)
                if not chunk:
                    break
                out.write(chunk)
                done += len(chunk)
                set_state(fetched=done, fetch_total=total)
        os.replace(path + ".part", path)


def train(output):
    global proc
    try:
        if FETCH:
            set_state(state="fetching", fetched=0, fetch_total=None)
            fetch_files()
            set_state(state="running")
        set_state(phase="unpack")
        dataset = path("dataset")
        os.makedirs(dataset, exist_ok=True)
        with zipfile.ZipFile(path("dataset.zip")) as z:
            z.extractall(dataset)
        cmd = [c.replace("{config}", path("config.yaml")) for c in (TRAIN_CMD or [sys.executable, "run.py", "{config}"])]
        env = dict(os.environ, PYTHONUNBUFFERED="1")
        env.pop("ECRU_AGENT", None)
        env.pop("ECRU_AGENT_TOKEN", None)
        proc = subprocess.Popen(cmd, cwd=WORKDIR, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        read_output(proc.stdout)
        code = proc.wait()
        if state["state"] == "stopped":
            return
        if code != 0:
            set_state(state="failed", error="the trainer exited with code %d" % code)
        elif not os.path.isfile(output):
            set_state(state="failed", error="the trainer finished without " + output)
        else:
            set_state(state="done")
    except Exception as e:  # noqa: BLE001 - reported to Ecru as text
        set_state(state="failed", error=str(e)[:500])


def listing(folder, exts):
    if not folder or not os.path.isdir(folder):
        return []
    out = []
    for name in sorted(os.listdir(folder)):
        full = os.path.join(folder, name)
        if os.path.isfile(full) and name.lower().rsplit(".", 1)[-1] in exts:
            out.append({"name": name, "bytes": os.path.getsize(full)})
    return out


def terminate_self(reason):
    """Kills the trainer and deletes this pod (best effort), then exits the agent."""
    print("ecru-agent: " + reason, flush=True)
    if proc and proc.poll() is None:
        proc.kill()
    url = os.environ.get("ECRU_TERMINATE_URL", "").replace("{pod_id}", os.environ.get("RUNPOD_POD_ID", ""))
    key = os.environ.get("RUNPOD_API_KEY", "")
    if url and key and os.environ.get("RUNPOD_POD_ID"):
        req = urllib.request.Request(url, method="DELETE", headers={"Authorization": "Bearer " + key})
        try:
            urllib.request.urlopen(req, timeout=20).close()
        except Exception as e:  # noqa: BLE001
            print("ecru-agent: self-delete failed: %s" % e, flush=True)
    os._exit(0)


def guard():
    while True:
        time.sleep(5)
        now = time.time()
        if now - STARTED > MAX_SECONDS:
            terminate_self("maximum runtime reached")
        with lock:
            busy = state["state"] in ("running", "fetching")
        if not busy and now - last_seen > IDLE_SECONDS:
            terminate_self("no request from Ecru for %d s" % IDLE_SECONDS)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, code, body=None, ctype="application/json", headers=None):
        data = body if isinstance(body, bytes) else json.dumps(body or {}).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def authorized(self):
        global last_seen
        if not TOKEN or self.headers.get("Authorization") != "Bearer " + TOKEN:
            self.reply(401, {"error": "unauthorized"})
            return False
        last_seen = time.time()
        return True

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(n) if n else b""

    def do_GET(self):
        if not self.authorized():
            return
        route = self.path.split("?")[0]
        if route == "/status":
            with lock:
                out = dict(state)
            out["elapsed"] = round(time.time() - STARTED)
            out["dataset_bytes"] = os.path.getsize(path("dataset.zip")) if os.path.exists(path("dataset.zip")) else 0
            out["output_bytes"] = os.path.getsize(state.get("output") or "") if state.get("output") and os.path.exists(state["output"]) else 0
            return self.reply(200, out)
        if route == "/dataset":
            p = path("dataset.zip")
            if not os.path.exists(p):
                return self.reply(200, {"bytes": 0, "sha256": None})
            h = hashlib.sha256()
            with upload_lock, open(p, "rb") as f:
                for block in iter(lambda: f.read(1 << 20), b""):
                    h.update(block)
            return self.reply(200, {"bytes": os.path.getsize(p), "sha256": h.hexdigest()})
        if route == "/files":
            return self.reply(200, {
                "samples": listing(state.get("samples"), ("jpg", "jpeg", "png", "webp")),
                "checkpoints": listing(state.get("checkpoints"), ("safetensors",)),
            })
        if route == "/file":
            q = urllib.parse.parse_qs(self.path.partition("?")[2])
            name = os.path.basename(q.get("name", [""])[0])
            folder = state.get("samples" if q.get("kind", [""])[0] == "sample" else "checkpoints")
            if not name or not folder or not os.path.isfile(os.path.join(folder, name)):
                return self.reply(404, {"error": "no such file"})
            return self.send_file(os.path.join(folder, name))
        if route == "/result":
            out = state.get("output")
            if state["state"] != "done" or not out:
                return self.reply(409, {"error": "no result yet"})
            return self.send_file(out)
        self.reply(404, {"error": "not found"})

    def send_file(self, out):
        size = os.path.getsize(out)
        start, end = 0, size - 1
        m = re.match(r"bytes=(\d+)-(\d*)", self.headers.get("Range") or "")
        if m:
            start = int(m.group(1))
            end = min(int(m.group(2)) if m.group(2) else size - 1, size - 1)
        with open(out, "rb") as f:
            f.seek(start)
            data = f.read(max(0, end - start + 1))
        headers = {"Accept-Ranges": "bytes", "Content-Range": "bytes %d-%d/%d" % (start, end, size)}
        return self.reply(206 if m else 200, data, "application/octet-stream", headers)

    def do_PUT(self):
        if not self.authorized():
            return
        route, _, query = self.path.partition("?")
        if route == "/dataset":
            m = re.search(r"offset=(\d+)", query)
            offset = int(m.group(1)) if m else 0
            os.makedirs(DATA, exist_ok=True)
            want = int(self.headers.get("Content-Length") or 0)
            data = self.body()
            with upload_lock:
                have = os.path.getsize(path("dataset.zip")) if os.path.exists(path("dataset.zip")) else 0
                if offset not in (0, have):
                    return self.reply(409, {"error": "offset", "have": have})
                if len(data) != want:
                    # A connection cut mid-chunk: keep nothing of it, Ecru sends it again.
                    return self.reply(409, {"error": "short chunk", "have": have})
                with open(path("dataset.zip"), "wb" if offset == 0 else "ab") as f:
                    f.write(data)
                have = offset + len(data)
            set_state(state="uploading")
            return self.reply(200, {"have": have})
        if route == "/config":
            os.makedirs(DATA, exist_ok=True)
            with open(path("config.yaml"), "wb") as f:
                f.write(self.body())
            return self.reply(200, {})
        self.reply(404, {"error": "not found"})

    def do_POST(self):
        if not self.authorized():
            return
        route = self.path.split("?")[0]
        if route == "/start":
            with lock:
                if state["state"] in ("running", "fetching", "done"):
                    return self.reply(200, {"state": state["state"]})
            try:
                body = json.loads(self.body() or b"{}")
            except ValueError:
                return self.reply(400, {"error": "bad json"})
            output = body.get("output") or ""
            set_state(samples=body.get("samples"), checkpoints=body.get("checkpoints"))
            if not os.path.exists(path("dataset.zip")) or not os.path.exists(path("config.yaml")):
                return self.reply(409, {"error": "upload the dataset and the config first"})
            set_state(state="running", output=output, step=None, total=None, error=None, phase=None)
            threading.Thread(target=train, args=(output,), daemon=True).start()
            return self.reply(200, {"state": "running"})
        if route == "/stop":
            set_state(state="stopped")
            if proc and proc.poll() is None:
                proc.kill()
            return self.reply(200, {"state": "stopped"})
        self.reply(404, {"error": "not found"})


if __name__ == "__main__":
    os.makedirs(DATA, exist_ok=True)
    threading.Thread(target=guard, daemon=True).start()
    print("ecru-agent: listening on %d" % PORT, flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
