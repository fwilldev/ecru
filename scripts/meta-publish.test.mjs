import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyUpdaterSignature } from "./lib/updater-sig.mjs";

const run = promisify(execFile);
const root = new URL("..", import.meta.url).pathname;
const local = JSON.parse(readFileSync(join(root, "src/data/model-notes.json"), "utf8")).version;
const tmp = mkdtempSync(join(tmpdir(), "ecru-meta-"));
const key = join(tmp, "throwaway.key");
let published = null;
const server = createServer((_, res) => {
  if (published === null) res.writeHead(404).end();
  else res.end(JSON.stringify({ version: published }));
});
let url;

beforeAll(async () => {
  await run("pnpm", ["-s", "tauri", "signer", "generate", "--ci", "-p", "", "-w", key], {
    cwd: root,
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${server.address().port}/model-notes.json`;
}, 60_000);
afterAll(() => server.close());

const publish = (out, metaUrl = url) =>
  run("node", ["scripts/meta-publish.mjs", "--out", out], {
    cwd: root,
    env: {
      ...process.env,
      TAURI_SIGNING_PRIVATE_KEY_PATH: key,
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "",
      ECRU_META_URL: metaUrl,
      ECRU_META_PUBKEY: readFileSync(`${key}.pub`, "utf8"),
    },
  });

describe("pnpm meta:publish", () => {
  it("validates, signs and writes the three files when nothing is published yet", async () => {
    published = null;
    const out = join(tmp, "first");
    const { stdout } = await publish(out);
    expect(stdout).toMatch(/git push/);
    const data = readFileSync(join(out, "model-notes.json"));
    expect(data.equals(readFileSync(join(root, "src/data/model-notes.json")))).toBe(true);
    expect(readFileSync(join(out, "README.md"), "utf8")).toMatch(/CC BY 4\.0[\s\S]*Spicy Lab/);
    expect(() =>
      verifyUpdaterSignature({
        pubkey: readFileSync(`${key}.pub`, "utf8"),
        signature: readFileSync(join(out, "model-notes.json.sig"), "utf8"),
        data,
      }),
    ).not.toThrow();
  }, 60_000);

  it("refuses a version that is not higher than the published one", async () => {
    published = local;
    const out = join(tmp, "same");
    await expect(publish(out)).rejects.toMatchObject({ stderr: /not higher/ });
    expect(existsSync(join(out, "model-notes.json"))).toBe(false);
  }, 60_000);

  it("warns and continues when the repo cannot be reached", async () => {
    const out = join(tmp, "offline");
    const { stderr } = await publish(out, "http://127.0.0.1:9/model-notes.json");
    expect(stderr).toMatch(/could not read/);
    expect(existsSync(join(out, "model-notes.json.sig"))).toBe(true);
  }, 60_000);
});
