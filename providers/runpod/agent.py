# Ecru's training agent inside a rented RunPod pod (Python 3 standard library only).
#
# Ecru creates the pod with this file base64-encoded in ECRU_AGENT and starts it with python3.
# It serves a small HTTP API on ECRU_PORT behind RunPod's proxy (https://<pod>-<port>.proxy.runpod.net),
# every request with `Authorization: Bearer <ECRU_AGENT_TOKEN>` (a random per-run token):
#   GET  /status            state, step/total of the trainer's progress bar, last output lines
#   PUT  /dataset?offset=N  the dataset zip in chunks (each request stays under the proxy's 100 s)
#   PUT  /config            the trainer config (YAML) Ecru filled with the pod's paths
#   POST /start             {"output": "<file>"}: unzip, run the trainer in ECRU_WORKDIR
#   GET  /result            the trained file, with Range support for chunked downloads
#   POST /stop              kill the trainer
# Guards, so a pod never runs on when Ecru is gone: after ECRU_MAX_SECONDS, or ECRU_IDLE_SECONDS
# without a request while nothing trains, the agent kills the trainer and deletes its own pod
# (DELETE ECRU_TERMINATE_URL with the pod-scoped RUNPOD_API_KEY RunPod injects), then exits.
import json
import os
import re
import subprocess
import sys
import threading
import time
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
STARTED = time.time()
PROGRESS = re.compile(r"(\d+)/(\d+) \[")

lock = threading.Lock()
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
            m = None
            for m in PROGRESS.finditer(line):
                pass
            with lock:
                if m and int(m.group(2)) > 0 and int(m.group(1)) <= int(m.group(2)):
                    state["step"], state["total"] = int(m.group(1)), int(m.group(2))
                else:
                    state["tail"] = (state["tail"] + [line[:300]])[-12:]


def train(output):
    global proc
    try:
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
            busy = state["state"] == "running"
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
        if route == "/result":
            out = state.get("output")
            if state["state"] != "done" or not out:
                return self.reply(409, {"error": "no result yet"})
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
        self.reply(404, {"error": "not found"})

    def do_PUT(self):
        if not self.authorized():
            return
        route, _, query = self.path.partition("?")
        if route == "/dataset":
            m = re.search(r"offset=(\d+)", query)
            offset = int(m.group(1)) if m else 0
            os.makedirs(DATA, exist_ok=True)
            have = os.path.getsize(path("dataset.zip")) if os.path.exists(path("dataset.zip")) else 0
            if offset not in (0, have):
                return self.reply(409, {"error": "offset", "have": have})
            data = self.body()
            with open(path("dataset.zip"), "wb" if offset == 0 else "ab") as f:
                f.write(data)
            set_state(state="uploading")
            return self.reply(200, {"have": offset + len(data)})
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
                if state["state"] in ("running", "done"):
                    return self.reply(200, {"state": state["state"]})
            try:
                output = json.loads(self.body() or b"{}").get("output") or ""
            except ValueError:
                return self.reply(400, {"error": "bad json"})
            if not os.path.exists(path("dataset.zip")) or not os.path.exists(path("config.yaml")):
                return self.reply(409, {"error": "upload the dataset and the config first"})
            set_state(state="running", output=output, step=None, total=None, error=None)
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
