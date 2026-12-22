# Contributing to Ecru

Thanks for helping. Bug reports, ideas and pull requests are all welcome. The easiest way to contribute is a **new provider package**: mostly a folder with a config file, no app code needed. See [Adding a provider](docs/adding-a-provider.md).

## Development setup

Prerequisites:

- Rust ≥ 1.92 via [rustup](https://rustup.rs): `rustup default stable && rustup component add rustfmt clippy`
- Node.js ≥ 24 and [pnpm](https://pnpm.io) (version pinned in `package.json`, e.g. via `corepack enable`)
- Platform dependencies for Tauri: see [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

```sh
pnpm install
pnpm fetch-router          # downloads the pinned router for your host and verifies its SHA256
pnpm tauri dev             # run the app
```

`pnpm fetch-router <target-triple>` fetches a specific target (e.g. `x86_64-unknown-linux-gnu`). The router version and checksums are pinned in `scripts/router.lock.json`. Building without the sidecar in `src-tauri/binaries/` fails on purpose.

Ecru runs on [ai-media-router](https://github.com/jutsuhq/ai-media-router), bundled as a pinned sidecar.

## Checks

Run these before opening a pull request:

```sh
pnpm lint && pnpm format:check && pnpm typecheck && pnpm test
cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

## Partner links

Some "Create account" buttons in Settings › Providers and in the first-run onboarding are **partner links**: when you sign up through one, the provider pays Ecru's maintainer a commission, at no extra cost to you.

- Every partner link is labelled as such. In the app they appear only in the provider settings and onboarding, never next to generated media or model lists. The README marks its partner links with an asterisk.
- Providers with a partner link carry the "Recommended" badge and come first in the provider lists. Partner status never influences prices, model order or the "cheapest" marker.
- Ecru does no tracking. Attribution happens only through the link at the provider.
- The ids live in one file, [`config/affiliates.yaml`](config/affiliates.yaml), separate from the provider packages. **Forks** replace them with their own ids or delete the entries (or the whole file's content); without an id every link is the plain one. More: [docs/affiliates.md](docs/affiliates.md).

## Docs

- [Architecture](docs/architecture.md)
- [Adding a provider](docs/adding-a-provider.md)
- [Partner links](docs/affiliates.md)
- [Stable releases](docs/release-stable.md)
