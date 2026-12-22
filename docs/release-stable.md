# Stable releases (`scripts/release-stable`)

Public releases live on [GitHub Releases](https://github.com/fwilldev/ecru/releases). One command on the Mac mini builds macOS (Apple Silicon) locally, Windows x64 on terra-pc over SSH (same machine and `~/.ecru-secrets/windows.env` as [release-dev](release-dev.md)) and has GitHub Actions build Linux x64, signs every update artifact on the Mac, writes the updater manifest and uploads everything as a **draft** release. A second command publishes the draft.

```sh
scripts/release-stable --dry-run --note "…"                 # print every step and command, build nothing, touch nothing on GitHub
scripts/release-stable --note-file notes.md                 # build everything, create the draft release v<version>
scripts/release-stable publish v0.1.0                       # after reviewing the draft: publish it as the latest release
```

`--skip-checks` skips the gates (lint, format, typecheck, tests, cargo fmt/clippy/test) when they already ran on the merged commit. `--windows-ci` builds Windows on GitHub Actions instead of terra-pc (pre-flight fails when terra-pc does not answer over SSH and this flag is missing). `--publish` publishes right after the draft is complete instead of waiting for the separate `publish` step.

## What it does

1. **Pre-flight:** clean working tree on `main`, `HEAD` contained in `origin/main` (the Actions run builds that exact commit), version in `src-tauri/tauri.conf.json` is a plain `x.y.z`, neither the tag `v<version>` (local or on origin) nor a release with that tag exists, `gh` is authenticated, release notes given, `~/.ecru-secrets/updater.env` present and `updater.key.pub` equal to the pubkey in `tauri.conf.json`. A dry run lists every failed check and continues.
2. **Checks:** the same gates as `release-dev` unless `--skip-checks`.
3. **Builds:** starts `.github/workflows/release.yml` for the exact commit (`gh workflow run release.yml --ref main -f commit=… -f version=… -f config=… -f platforms=linux`, `windows,linux` with `--windows-ci`), then builds macOS locally while the runner works: `tauri build --bundles app` with `ECRU_CHANNEL=stable`, `ECRU_COMMIT`, the stable updater endpoint and `createUpdaterArtifacts`, a DMG via `hdiutil`, and signing/notarization/stapling if `~/.ecru-secrets/signing.env` exists ([signing-setup.md](signing-setup.md)). Without it the build is ad-hoc signed, a big warning is printed and the release notes start with an "unsigned build" note. Then it builds the NSIS installer (embedded WebView2 bootstrapper) on terra-pc from a git bundle of the commit (tests skipped there; the gates ran on the Mac), waits for the run (`gh run watch`) and downloads the artifact `ecru-linux` (AppImage, `.deb`; built on `ubuntu-24.04`: the prebuilt ONNX Runtime does not link on 22.04, so the app needs glibc 2.39+).
4. **Updater signatures:** the macOS update archive is signed by `tauri build`; the NSIS installer, the AppImage and the `.deb` are signed on the Mac with `tauri signer sign --app-version`. The key never goes to GitHub. All four signatures are verified with `scripts/lib/updater-sig.mjs` (same check as the plugin, including `requireSignedVersion`).
5. **Manifest:** `latest.json` lists `darwin-aarch64`, `windows-x86_64`, `linux-x86_64` (AppImage) and `linux-x86_64-deb`, each with its signature and `https://github.com/fwilldev/ecru/releases/download/v<version>/<file>`.
6. **Draft release:** `gh release create v<version> --draft --target <commit>` with all files. The tag is only created when the draft is published.
7. **Publish** (`publish v<version>` or `--publish`): checks that the release is still a draft, has every expected asset and that its `latest.json` names the right version, then `gh release edit v<version> --draft=false --latest`.

If anything fails, the Actions run is cancelled and a draft created by this run is deleted, so no half-uploaded release is left behind. The temporary build folder is always removed.

## Assets

| File                                                                                                           | Purpose                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Ecru_<v>_macOS_AppleSilicon.dmg`                                                                              | macOS download                                                                                                                                                      |
| `Ecru_<v>_macOS_AppleSilicon.app.tar.gz` (+.sig)                                                               | macOS update bundle                                                                                                                                                 |
| `Ecru_<v>_Windows_x64-setup.exe` (+.sig)                                                                       | Windows download and update bundle                                                                                                                                  |
| `Ecru_<v>_Linux_x64.AppImage` (+.sig)                                                                          | Linux download and update bundle (`linux-x86_64`)                                                                                                                   |
| `Ecru_<v>_Linux_amd64.deb` (+.sig)                                                                             | Debian/Ubuntu package, update bundle for `.deb` installs                                                                                                            |
| `latest.json`                                                                                                  | updater manifest, read via `releases/latest/download/…`                                                                                                             |
| `Ecru_macOS_AppleSilicon.dmg`, `Ecru_Windows_x64-setup.exe`, `Ecru_Linux_x64.AppImage`, `Ecru_Linux_amd64.deb` | version-less copies of the downloads for the website: `https://github.com/fwilldev/ecru/releases/latest/download/<name>` always serves the newest published release |

## Update channels

The stable overlay sets the updater endpoint to `https://github.com/fwilldev/ecru/releases/latest/download/latest.json`, which always resolves to the newest published, non-prerelease release. Dev builds (`scripts/release-dev`) keep their tailnet endpoint. The channels never see each other's manifest. Even if they did, `0.1.0-dev.N < 0.1.0` in semver, so a stable build is never offered a dev build of the same version. After a stable release, bump `version` in `tauri.conf.json` so the next dev builds count up from the new version.

## Linux specifics

- Tauri 2 with `createUpdaterArtifacts: true` reuses the **AppImage itself** as the update bundle (`.AppImage` + `.AppImage.sig`, no `.tar.gz`). The updater replaces the running AppImage in place.
- An app installed from the `.deb` asks for `linux-x86_64-deb` first (the plugin tries `{os}-{arch}-{bundle}` before `{os}-{arch}`). With that entry it downloads the signed `.deb` and installs it with `pkexec dpkg -i` (graphical password prompt, falling back to `sudo`). Without it the plugin would fall back to the AppImage and fail with "not a deb". Package-manager style updates (an apt repository) are not provided.

## One-time setup

- Updater key and `~/.ecru-secrets/` as in [release-dev.md](release-dev.md#one-time-setup-done-on-the-mac-mini); macOS signing per [signing-setup.md](signing-setup.md).
- `gh auth login` on the Mac mini with access to `fwilldev/ecru` (scopes `repo`, `workflow`).
- `release.yml` must be on `main`: `workflow_dispatch` workflows can only be started once they exist on the default branch.

## While the repo is private

- Drafts and their downloads need an authenticated GitHub account; that is fine for reviewing.
- Even published releases are private: the in-app updater cannot fetch `latest.json` (it gets a 404), and the README download button only works for collaborators. Everything works as soon as the repo is public; nothing has to be rebuilt.
- Actions minutes for private repos come out of the account's included compute. Rough estimate per release: Windows 20–30 min (Windows minutes count double) and Linux 10–20 min on a cold cache, less with the Rust cache. Public repos build on standard runners for free.

## Known limits

- **Windows SmartScreen:** the installer is not Authenticode-signed (no code-signing certificate), so SmartScreen warns on first run: "More info" › "Run anyway". Updates through the app are not affected (they are verified with the updater signature).
- **macOS without `signing.env`:** Gatekeeper blocks the first open (right-click › Open, or System Settings › Privacy & Security › Open Anyway). The release notes say so automatically.
- Only Apple Silicon, Windows x64 and Linux x64 are built; no Intel Mac and no Linux arm64 build yet.
