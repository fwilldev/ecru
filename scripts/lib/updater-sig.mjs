// Verifies a Tauri updater signature (minisign format, base64-wrapped) the way
// tauri-plugin-updater does, plus the signed app version (`requireSignedVersion`).
import { createHash, createPublicKey, verify } from "node:crypto";

const b64 = (s) => Buffer.from(s.trim(), "base64");
const lines = (s) => b64(s).toString("utf8").split("\n");

function publicKey(pubkeyB64) {
  const raw = b64(lines(pubkeyB64)[1]);
  if (raw.length !== 42 || raw.subarray(0, 2).toString() !== "Ed") {
    throw new Error("malformed updater public key");
  }
  const key = createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: raw.subarray(10).toString("base64url") },
    format: "jwk",
  });
  return { keyId: raw.subarray(2, 10), key };
}

/** Throws unless `signatureB64` is a valid signature of `data` for `version`. */
export function verifyUpdaterSignature({ pubkey, signature, data, version }) {
  const { keyId, key } = publicKey(pubkey);
  const [, sigLine, trustedLine, globalLine] = lines(signature);
  const sig = b64(sigLine ?? "");
  if (sig.length !== 74) throw new Error("malformed signature");
  const alg = sig.subarray(0, 2).toString();
  if (!sig.subarray(2, 10).equals(keyId)) throw new Error("signed with a different key");
  const message = alg === "ED" ? createHash("blake2b512").update(data).digest() : data;
  if (!verify(null, message, key, sig.subarray(10))) throw new Error("signature does not match");

  const prefix = "trusted comment: ";
  if (!trustedLine?.startsWith(prefix)) throw new Error("missing trusted comment");
  const trusted = trustedLine.slice(prefix.length);
  const global = Buffer.concat([sig.subarray(10), Buffer.from(trusted)]);
  if (!verify(null, global, key, b64(globalLine ?? ""))) {
    throw new Error("trusted comment signature does not match");
  }
  const signed = trusted.split("\t").find((f) => f.startsWith("version:"));
  if (version !== undefined && signed !== `version:${version}`) {
    throw new Error(`signed for ${signed ?? "no version"}, expected ${version}`);
  }
}
