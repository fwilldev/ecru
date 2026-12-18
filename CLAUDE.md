# Ecru: project conventions

Tauri 2 desktop app (React + TypeScript + Vite frontend, Rust core in `src-tauri`) driving a pinned ai-media-router sidecar. See `docs/architecture.md`.

## Rules

- **English everywhere in the repo:** code, comments, commit messages, docs.
- **No hardcoded UI strings.** All user-facing text lives in `src/i18n/en.json` and is rendered via `t()`. ESLint (`react/jsx-no-literals`) enforces this.
- **No keys or secrets anywhere:** not in code, fixtures, logs, commits, or the frontend. No `.env`, `*.p8`, `*.p12`. Keys live only in the Rust core's key store.
- **Frontend talks only to the Rust core** via Tauri commands/events. Never directly to the router, providers, or the file system.
- **Router is pinned and unmodified.** Change the version only via `scripts/router.lock.json` (version + SHA256 per target) and `scripts/fetch-router`. Never commit binaries (`src-tauri/binaries/` is gitignored).
- **No upstream PRs** to ai-media-router or other projects. Specs and adaptations stay in this repo (`providers/`).
- **Package manager is pnpm.** Rust toolchain ≥ 1.92.
- Never trigger paid generations in tests or CI.

## Checks before committing

```sh
pnpm lint && pnpm format:check && pnpm typecheck && pnpm test
cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```
