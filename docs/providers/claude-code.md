# Claude Code (local)

Package: `providers/claude-code/` (`provider.yaml` with `auth: none`, `llm.yaml` with `api: claude-code` and a static model list). Text only. Logic in `src-tauri/src/claude_code.rs`.

## What it is

The user installs the official Claude Code CLI and signs in with their own Claude subscription (`claude auth login`). Ecru never reads or copies `~/.claude`; it runs the unmodified `claude` binary as a request-scoped text client. Anthropic's terms (https://code.claude.com/docs/en/legal-and-compliance, "Authentication and credential use"): third parties may not offer Claude.ai login or route requests through plan credentials, but an end user may sign in to the unmodified Claude Code binary with their own subscription. Off by default; enabling shows a neutral notice with a terms link. No Anthropic logos.

## One request

```
claude -p --model <alias|id> --input-format stream-json --output-format stream-json --verbose
  --include-partial-messages --tools "" --system-prompt <system> --setting-sources "" --strict-mcp-config
  --mcp-config '{"mcpServers":{}}' --disable-slash-commands --max-turns 1 --permission-mode dontAsk
  --no-session-persistence
stdin: one {"type":"user","message":{"role":"user","content":[text…, image(base64)…]}} frame
stdout: text_delta events → prompt-AI deltas; the `result` event ends the request
```

- Locating: the path set in Settings › Local, else PATH, then `~/.local/bin`, `~/.claude/local`, `~/.npm-global/bin`, `~/.bun/bin`, `~/.volta/bin`, `~/bin`, `/opt/homebrew/bin`, `/usr/local/bin`. State from `claude auth status` (JSON `loggedIn`, `subscriptionType`); nothing else of it is read.
- Child hygiene (from the Hermes plugin): `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, Foundry/Bedrock/Vertex switches, `CLAUDE_CODE_OAUTH_TOKEN` and every key name Ecru's key store knows are removed from the child env; `USER`/`LOGNAME` are set; auto-update and feedback are off; own process group, the whole tree is killed on cancel, timeout or error; working directory is an empty temp folder.
- Errors: not installed, logged out (`claude auth login`), unknown model (`claude update`), plan limit, otherwise the CLI's own text.
- Models: aliases `haiku`, `sonnet`, `opus` and the pinned ids of the plugin's `model_catalog.py` (Fable and the access-gated Mythos are left out: Fable bills usage credits on Pro).
