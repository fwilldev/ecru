# Ecru

Multi-provider AI media studio for image and video generation. Desktop app (Tauri 2) on top of [ai-media-router](https://github.com/jutsuhq/ai-media-router). Bring your own keys.

Status: early development, nothing usable yet.

## Development setup

Prerequisites:

- Rust ≥ 1.89 via [rustup](https://rustup.rs): `rustup default stable && rustup component add rustfmt clippy`
- Node.js ≥ 24 and [pnpm](https://pnpm.io) (version pinned in `package.json`, e.g. via `corepack enable`)
- Platform dependencies for Tauri: see [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

```sh
pnpm install
pnpm fetch-router          # downloads the pinned router for your host and verifies its SHA256
pnpm tauri dev             # run the app
```

`pnpm fetch-router <target-triple>` fetches a specific target (e.g. `x86_64-unknown-linux-gnu`). The router version and checksums are pinned in `scripts/router.lock.json`. Building without the sidecar in `src-tauri/binaries/` fails on purpose.

## Checks

```sh
pnpm lint && pnpm format:check && pnpm typecheck && pnpm test
cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

## Docs

- [Architecture](docs/architecture.md)

## License

MIT
