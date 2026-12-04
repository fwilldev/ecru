import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { verifyUpdaterSignature } from "./updater-sig.mjs";

const fx = (f) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url));
const base = {
  pubkey: fx("payload.pub").toString(),
  signature: fx("payload.txt.sig").toString(),
  data: fx("payload.txt"),
  version: "1.2.3-dev.4",
};

describe("verifyUpdaterSignature", () => {
  it("accepts the genuine artifact and version", () => {
    expect(() => verifyUpdaterSignature(base)).not.toThrow();
  });

  it("rejects tampered data", () => {
    expect(() => verifyUpdaterSignature({ ...base, data: Buffer.from("evil\n") })).toThrow(
      /does not match/,
    );
  });

  it("rejects a different announced version", () => {
    expect(() => verifyUpdaterSignature({ ...base, version: "9.9.9" })).toThrow(/signed for/);
  });

  it("rejects another key", () => {
    const other = readFileSync(new URL("../../src-tauri/tauri.conf.json", import.meta.url));
    const pubkey = JSON.parse(other.toString()).plugins.updater.pubkey;
    expect(() => verifyUpdaterSignature({ ...base, pubkey })).toThrow(/different key/);
  });
});
