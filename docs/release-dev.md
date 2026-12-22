# Dev test builds (`scripts/release-dev`)

One command builds Ecru for macOS (Apple Silicon) and Windows x64, verifies everything and publishes it tailnet-only from the Mac mini. Test devices install the first build from the index page and update themselves afterwards.

```sh
scripts/release-dev --note "What is new, what to test, known limits"
scripts/release-dev --note-file notes.md
scripts/release-dev --mac-only --note "…"      # skip Windows (latest.json lists only darwin-aarch64)
scripts/release-dev --any-branch --note "…"    # build a branch other than main
scripts/release-dev --dry-run --any-branch     # print every command (incl. the Windows PowerShell script), build nothing
```

Builds are served at `https://<mac-mini>.<tailnet>.ts.net:8445/dev/` (index page) with the update manifest at `…/dev/latest.json`. The host name is read from `tailscale status` at build time, so no tailnet address lives in the repo.

## What it does

1. **Pre-flight:** clean working tree, branch `main` (unless `--any-branch`), `~/.ecru-secrets/updater.env` present and `updater.key.pub` equal to the pubkey in `tauri.conf.json`.
2. **Checks:** `pnpm lint/format:check/typecheck/test`, `cargo fmt --check/clippy/test` (the macOS test run from handover section I).
3. **Version:** `<tauri.conf.json version>-dev.<N>`, N = last published N + 1. Passed as a config overlay; nothing is committed.
4. **macOS:** `tauri build --bundles app` with `ECRU_CHANNEL=dev`, `ECRU_COMMIT`, the updater endpoint and `createUpdaterArtifacts`, then a DMG via `hdiutil` (Tauri's `bundle_dmg.sh` drives Finder over AppleScript and times out headless). Signing/notarization/stapling: see [signing-setup.md](signing-setup.md). Without `signing.env` the build is ad-hoc signed, flagged "unsigned" and a big warning is printed.
5. **Windows:** on terra-pc over SSH, else GitHub Actions (below). The NSIS installer embeds the WebView2 bootstrapper.
6. **Updater signatures:** the macOS update archive is signed by `tauri build`; the Windows installer is signed afterwards on the Mac with `tauri signer sign --app-version`. Both are verified (`scripts/lib/updater-sig.mjs`, same check as the plugin including `requireSignedVersion`) before anything is published.
7. **Publish:** artifacts are collected in `~/ecru-builds/dev/.staging-<version>/`, renamed to `builds/<version>/`, then `history.json`, `index.html` and finally `latest.json` are replaced by atomic renames. The last 5 builds are kept. Afterwards the served `latest.json` is fetched over the tailnet and checked.

Any failure removes the staging dir; `latest.json` and the index keep pointing at the previous build.

## Layout

```
~/ecru-builds/dev/
  index.html          current build, test note, checklist, download links, older builds
  latest.json         updater manifest (darwin-aarch64, windows-x86_64)
  history.json        last 5 builds (source for index.html)
  builds/<version>/   Ecru_<v>_aarch64.dmg, Ecru_<v>_aarch64.app.tar.gz(.sig), Ecru_<v>_x64-setup.exe(.sig)
```

## One-time setup (done on the Mac mini)

- **Updater key:** `~/.ecru-secrets/updater.key` (password-protected) + `updater.key.pub`, password and path in `~/.ecru-secrets/updater.env` (`TAURI_SIGNING_PRIVATE_KEY_PATH`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`), all mode 0600. The public key is in `src-tauri/tauri.conf.json`. **Losing the private key means installed builds can no longer update** (reinstall needed); back it up in the password manager.
- **Build server:** `scripts/install-build-server` installs the LaunchAgent `de.wss.ecru-builds` (`python3 -m http.server` on `127.0.0.1:8446`, plist template in `scripts/launchd/`) and runs `tailscale serve --bg --https=8445 http://127.0.0.1:8446`. Idempotent. Other serve ports (443, 8443) are not touched; **never** `tailscale funnel`. Remove with `launchctl bootout gui/$(id -u)/de.wss.ecru-builds` and `tailscale --socket=/var/run/tailscaled.socket serve --https=8445 off`.

## Windows build

### Primary: terra-pc over SSH

Configured in `~/.ecru-secrets/windows.env` (defaults shown):

```sh
ECRU_WIN_HOST=<tailscale name or ip>
ECRU_WIN_USER=fabian
ECRU_WIN_SSH_KEY=/Users/<you>/.ssh/ecru_terra
ECRU_WIN_DIR=C:/ecru-build
```

The script ships the exact commit as a `git bundle` via `scp` (no GitHub token on the PC, unpushed commits work), uploads a generated `build.ps1` and runs it: fetch the bundle into `C:\ecru-build\ecru`, check out the commit, `pnpm install --frozen-lockfile`, `pnpm test`, `fetch-router x86_64-pc-windows-msvc`, `cargo test`, `pnpm tauri build --bundles nsis`, and copies the installer back. See it with `--dry-run`.

terra-pc needs: OpenSSH Server (default shell cmd or PowerShell), the public key of `~/.ssh/ecru_terra` in `authorized_keys` (for admin users: `C:\ProgramData\ssh\administrators_authorized_keys`), Git, Node 24 + pnpm (`corepack enable`), Rust (MSVC) and the Visual Studio Build Tools ("Desktop development with C++"). WebView2 is part of Windows 11.

### Fallback: GitHub Actions

When terra-pc does not answer within 10 s, `release-dev` dispatches `.github/workflows/windows-build.yml` (`workflow_dispatch` only, `windows-latest`), waits with `gh run watch` and fetches the installer with `gh run download`. Requirements: the workflow file is on the default branch (GitHub only dispatches workflows that exist there), the commit is pushed, `gh` is logged in. **No secret is needed:** the installer is signed for the updater on the Mac mini, so the private key never leaves it (deviation from handover J, which planned the key as a GitHub secret).

## Rolling back

The updater only moves forward to a higher version. To revert a broken build, publish the last good commit again:

```sh
git checkout <good-commit>
scripts/release-dev --any-branch --note "Rollback to <old version>: <reason>"
```

It gets the next `dev.N` and every device updates to it. Older installers stay downloadable from the index page (last 5 builds). Caveat: once Ecru has real `app.db` migrations, a rollback must not drop below the schema the broken build already migrated to.

## Data across updates

The installers only replace the app (`/Applications/Ecru.app`, `%LOCALAPPDATA%\Ecru`); the app data dir (`~/Library/Application Support/de.wss.ecru`, `%APPDATA%\de.wss.ecru`) with `app.db`, keys file and router home is never touched by an update. `app.db` migrates itself. When the pinned router version changes, the core copies the router home to `<app-data>/router-backups/<old version>-<unix time>/` before starting the new router, and the UI shows where (`RouterStatus.backup`). If that copy fails, the router is not started.
