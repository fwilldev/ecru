// Building blocks shared by scripts/release-dev and scripts/release-stable.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
export const secrets = join(homedir(), ".ecru-secrets");

/** Read-only commands always run; side effects are only printed when `dry`. */
export function createRunner(name, dry) {
  const env = { ...process.env, PATH: `${homedir()}/.cargo/bin:${process.env.PATH}` };
  return {
    dry,
    env,
    log: (msg) => console.log(`\x1b[1m${name}:\x1b[0m ${msg}`),
    warn: (msg) => console.warn(`\x1b[1;33m${"!".repeat(72)}\n${msg}\n${"!".repeat(72)}\x1b[0m`),
    read: (cmd, args, o = {}) =>
      execFileSync(cmd, args, { cwd: root, encoding: "utf8", env, ...o }).trim(),
    run: (cmd, args, o = {}) => {
      console.log(`$ ${[cmd, ...args].join(" ")}`);
      if (dry) return "";
      return execFileSync(cmd, args, { cwd: root, stdio: "inherit", env, ...o });
    },
    ok: (cmd, args, o = {}) => {
      try {
        execFileSync(cmd, args, { cwd: root, stdio: "ignore", env, ...o });
        return true;
      } catch {
        return false;
      }
    },
  };
}

export const fail = (msg) => {
  throw new Error(msg);
};

export function loadEnv(name, required, doc) {
  const file = join(secrets, name);
  if (!existsSync(file)) {
    if (required) fail(`${file} missing (see ${doc})`);
    return {};
  }
  const env = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return env;
}

const SIGNING_VARS = [
  "APPLE_SIGNING_IDENTITY",
  "APPLE_API_KEY",
  "APPLE_API_KEY_PATH",
  "APPLE_API_ISSUER",
];

/** Updater key (must match the pubkey in tauri.conf.json) and optional macOS signing secrets. */
export function loadReleaseSecrets(doc) {
  const updaterFile = loadEnv("updater.env", true, doc);
  // `tauri build` only reads TAURI_SIGNING_PRIVATE_KEY (path or content), not the _PATH variant.
  const updaterEnv = {
    TAURI_SIGNING_PRIVATE_KEY: readFileSync(
      updaterFile.TAURI_SIGNING_PRIVATE_KEY_PATH ?? join(secrets, "updater.key"),
      "utf8",
    ).trim(),
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: updaterFile.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "",
  };
  const signingEnv = loadEnv("signing.env", false, doc);
  const signed = SIGNING_VARS.every((k) => signingEnv[k]);
  if (Object.keys(signingEnv).length && !signed) {
    fail(`signing.env is incomplete; it needs all of ${SIGNING_VARS.join(", ")}`);
  }
  const conf = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
  const pubkey = conf.plugins.updater.pubkey;
  if (readFileSync(join(secrets, "updater.key.pub"), "utf8").trim() !== pubkey) {
    fail("~/.ecru-secrets/updater.key.pub does not match the pubkey in tauri.conf.json");
  }
  return { conf, pubkey, updaterEnv, signingEnv, signed };
}

export const UNSIGNED_WARNING =
  "macOS signing secrets (~/.ecru-secrets/signing.env) not found.\n" +
  "This build is UNSIGNED and NOT notarized: Gatekeeper will block the first install\n" +
  "(right-click > Open, or System Settings > Privacy & Security > Open Anyway).\n" +
  "See docs/signing-setup.md.";

/** Same gates as CI on the Mac; `skip` only fetches the macOS router. */
export function runChecks(r, skip) {
  const cargo = { cwd: join(root, "src-tauri") };
  if (skip) {
    r.warn("--skip-checks: no lint, typecheck, tests or cargo checks in this build.");
    r.run("node", ["scripts/fetch-router", "aarch64-apple-darwin"]);
    return;
  }
  r.log("running checks");
  for (const s of ["lint", "format:check", "typecheck", "test"]) r.run("pnpm", ["-s", s]);
  r.run("node", ["scripts/fetch-router", "aarch64-apple-darwin"]);
  r.run("cargo", ["fmt", "--check"], cargo);
  r.run("cargo", ["clippy", "--all-targets", "--", "-D", "warnings"], cargo);
  r.run("cargo", ["test"], cargo);
}

/**
 * Builds Ecru.app (aarch64) with `overlayFile`, copies the signed update archive to
 * `out.update`(.sig) and creates `out.dmg`; signs, notarizes and staples when `signed`.
 */
export function buildMac(r, { overlayFile, env, signingEnv, signed, work, out }) {
  r.log("building macOS (aarch64)");
  r.run("pnpm", ["tauri", "build", "--bundles", "app", "--config", overlayFile], {
    env: { ...r.env, ...env, ...signingEnv },
  });
  const macDir = join(root, "src-tauri/target/release/bundle/macos");
  const app = join(macDir, "Ecru.app");
  r.run("cp", [join(macDir, "Ecru.app.tar.gz"), out.update]);
  r.run("cp", [join(macDir, "Ecru.app.tar.gz.sig"), `${out.update}.sig`]);
  if (!r.dry && !existsSync(join(app, "Contents/MacOS/ai-media-router")))
    fail("router sidecar missing from Ecru.app");
  if (
    !r.dry &&
    (!existsSync(join(app, "Contents/MacOS/realesrgan-ncnn-vulkan")) ||
      !existsSync(join(app, "Contents/Resources/realesrgan-models/realesrgan-x4plus.bin")))
  )
    fail("Real-ESRGAN sidecar or its model missing from Ecru.app");

  // hdiutil instead of Tauri's bundle_dmg.sh: its Finder AppleScript times out headless.
  const dmgRoot = join(work, "dmg");
  if (!r.dry) {
    mkdirSync(dmgRoot);
    symlinkSync("/Applications", join(dmgRoot, "Applications"));
  }
  r.run("ditto", [app, join(dmgRoot, "Ecru.app")]);
  const dmg = out.dmg;
  r.run("hdiutil", [
    "create",
    "-volname",
    "Ecru",
    "-srcfolder",
    dmgRoot,
    "-ov",
    "-format",
    "UDZO",
    dmg,
  ]);

  if (!signed) return;
  r.log("signing, notarizing and stapling the DMG");
  r.run("codesign", ["--sign", signingEnv.APPLE_SIGNING_IDENTITY, "--timestamp", dmg]);
  r.run("xcrun", [
    "notarytool",
    "submit",
    dmg,
    "--wait",
    "--key",
    signingEnv.APPLE_API_KEY_PATH,
    "--key-id",
    signingEnv.APPLE_API_KEY,
    "--issuer",
    signingEnv.APPLE_API_ISSUER,
  ]);
  r.run("xcrun", ["stapler", "staple", dmg]);
  r.run("xcrun", ["stapler", "validate", dmg]);
  // The update archive must contain the notarized, stapled app as well.
  const unpacked = join(work, "update");
  r.run("mkdir", ["-p", unpacked]);
  r.run("tar", ["-xzf", out.update, "-C", unpacked]);
  r.run("xcrun", ["stapler", "validate", join(unpacked, "Ecru.app")]);
  r.run("spctl", ["--assess", "--type", "execute", "--verbose", join(unpacked, "Ecru.app")]);
}

/** Signs an artifact for the updater on this Mac; the key never leaves it. */
export function signUpdate(r, file, version, updaterEnv) {
  r.run("pnpm", ["-s", "tauri", "signer", "sign", "--app-version", version, file], {
    env: { ...r.env, ...updaterEnv },
  });
}

/** Starts a workflow_dispatch run and returns its id, found by its run-name `title`. */
export function dispatchWorkflow(r, { workflow, ref, inputs, title }) {
  r.run("gh", [
    "workflow",
    "run",
    workflow,
    "--ref",
    ref,
    ...Object.entries(inputs).flatMap(([k, v]) => ["-f", `${k}=${v}`]),
  ]);
  if (r.dry) return "<run-id>";
  for (let i = 0; i < 30; i++) {
    execFileSync("sleep", ["4"]);
    const runs = JSON.parse(
      r.read("gh", [
        "run",
        "list",
        "--workflow",
        workflow,
        "--json",
        "databaseId,displayTitle",
        "--limit",
        "20",
      ]),
    );
    const id = runs.find((x) => x.displayTitle === title)?.databaseId;
    if (id) return String(id);
  }
  fail(`workflow run "${title}" did not appear`);
}

// ---------------------------------------------------------------- Windows on terra-pc

/** SSH target and options for the Windows build machine (~/.ecru-secrets/windows.env). */
export function terraTarget(winEnv) {
  const target = `${winEnv.ECRU_WIN_USER ?? "fabian"}@${winEnv.ECRU_WIN_HOST ?? "terra-pc"}`;
  const sshKey = winEnv.ECRU_WIN_SSH_KEY ?? join(homedir(), ".ssh/ecru_terra");
  return { target, sshOpts: ["-i", sshKey, "-o", "BatchMode=yes", "-o", "ConnectTimeout=10"] };
}

/**
 * Builds the NSIS installer on terra-pc and copies it to `out`. Ships the exact commit as a git
 * bundle, so terra-pc needs neither a token nor a push.
 */
export function buildWindowsOnTerra(
  r,
  { target, sshOpts, dir: dirIn, work, sha, version, overlayJson, buildEnv, out, skipTests },
) {
  const dir = (dirIn ?? "C:/ecru-build").replaceAll("\\", "/");
  const win = dir.replaceAll("/", "\\");
  r.log(`building Windows on ${target}:${dir}`);
  const bundle = join(work, "ecru.bundle");
  r.run("git", ["bundle", "create", bundle, "HEAD"]);
  const ps1 = join(work, "build.ps1");
  writeFileSync(ps1, windowsScript({ win, sha, version, overlayJson, buildEnv, skipTests }));
  if (r.dry) console.log(`--- build.ps1 ---\n${readFileSync(ps1, "utf8")}---`);
  r.run("ssh", [
    ...sshOpts,
    target,
    `powershell -NoProfile -Command "New-Item -ItemType Directory -Force -Path '${win}' | Out-Null"`,
  ]);
  r.run("scp", [...sshOpts, bundle, ps1, `${target}:${dir}/`]);
  r.run("ssh", [
    ...sshOpts,
    target,
    `powershell -NoProfile -ExecutionPolicy Bypass -File "${win}\\build.ps1"`,
  ]);
  r.run("scp", [...sshOpts, `${target}:${dir}/out/${basename(out)}`, out]);
}

function windowsScript({ win, sha, version, overlayJson, buildEnv, skipTests }) {
  return `$ErrorActionPreference = 'Stop'
function Run([string]$exe) { & $exe @args; if ($LASTEXITCODE -ne 0) { throw "$exe $args failed ($LASTEXITCODE)" } }
$root = '${win}'
$repo = "$root\\ecru"
if (-not (Test-Path "$repo\\.git")) { Run git init -q $repo }
Set-Location $repo
Run git fetch -q --force "$root\\ecru.bundle" '+HEAD:refs/ecru/build'
Run git checkout -q --force --detach ${sha}
Run git clean -ffdq
# WriteAllText writes UTF-8 without BOM (Set-Content in PowerShell 5.1 would add one).
[IO.File]::WriteAllText("$root\\overlay.json", @'
${overlayJson}
'@)
$env:ECRU_CHANNEL = '${buildEnv.ECRU_CHANNEL}'
$env:ECRU_COMMIT = '${buildEnv.ECRU_COMMIT}'
Run pnpm install --frozen-lockfile
${skipTests ? "" : "Run pnpm -s test\n"}Run node scripts/fetch-router x86_64-pc-windows-msvc
${skipTests ? "" : "Push-Location src-tauri; Run cargo test; Pop-Location\n"}Remove-Item -Recurse -Force -ErrorAction SilentlyContinue src-tauri\\target\\release\\bundle\\nsis, "$root\\out"
Run pnpm tauri build --bundles nsis --config "$root\\overlay.json"
New-Item -ItemType Directory -Force -Path "$root\\out" | Out-Null
Copy-Item "src-tauri\\target\\release\\bundle\\nsis\\Ecru_${version}_x64-setup.exe" "$root\\out\\"
`;
}
