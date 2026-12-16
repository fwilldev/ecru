# MCP server

Ecru runs its own [Model Context Protocol](https://modelcontextprotocol.io) server, so AI programs on the same computer (Claude Desktop, Claude Code, Cursor, Hermes, …) can generate images and videos, search the library, use characters and check costs. Results land in Studio, timeline and library like any Composer job, and the open window updates live.

The router's own MCP endpoint is never exposed: the server lives in Ecru's Rust core and knows Ecru's concepts (catalog, characters, projects, budgets, the spend ledger).

## Turning it on

Settings › Integrations › **MCP server** (off by default):

| Setting                                 | Default | Meaning                                                                                                     |
| --------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------- |
| Let AI apps control Ecru                | off     | Starts the server on `127.0.0.1:<port>`.                                                                    |
| Port                                    | 7457    | 1024 to 65535. Clients need a new configuration after a change.                                             |
| Ask in Ecru before each paid generation | off     | Ecru shows a dialog per paid MCP generation; no answer within two minutes means no.                         |
| Token                                   | —       | Show, copy, renew. Kept in the OS keychain (or the file key store), never in `app.db`. Renew drops clients. |

The section also shows the status (running, port, error such as "port in use"), the clients connected since Ecru started and the last calls (tool, client, duration; never arguments).

## Connecting a client

"Connect an agent or client" is one read-only prompt with Copy (shown whenever the section is loaded). The user sends it to their agent or MCP client, which adds the server to its own configuration: it names the server, URL, transport and auth header with the token, asks the agent to keep other servers, reload and report what it changed, and carries the forms below (Claude Code command, Codex with `--bearer-token-env-var ECRU_MCP_TOKEN`, the HTTP `mcpServers` JSON for Cursor and others, the `mcp-stdio` command form for Claude Desktop). The token is masked on screen unless shown; Copy includes it. The prompt reloads after a port change or a token renewal (`mcp_client_config("any")`). The per-client configurations below stay available from the core (`mcp_client_config("claude-desktop" | "claude-code" | "cursor")`) but have no buttons any more.

**Claude Code** (Streamable HTTP):

```sh
claude mcp add --transport http ecru http://127.0.0.1:7457/mcp --header "Authorization: Bearer <token>"
```

**Claude Desktop** (`claude_desktop_config.json`; Claude Desktop starts a stdio process, which is Ecru's own binary in bridge mode):

```json
{
  "mcpServers": {
    "ecru": {
      "command": "/Applications/Ecru.app/Contents/MacOS/ecru",
      "args": ["mcp-stdio"],
      "env": { "ECRU_MCP_PORT": "7457", "ECRU_MCP_TOKEN": "<token>" }
    }
  }
}
```

The command is the path of the running Ecru binary (`C:\…\ecru.exe` on Windows, the AppImage/binary path on Linux). `ecru mcp-stdio` does not start the app: it forwards each JSON-RPC line to the running app's HTTP server. When Ecru is not running or the server is off, every request gets the JSON-RPC error "Ecru is not running, or its MCP server is off. Start Ecru first and turn on Settings › MCP server." instead of hanging. After an Ecru restart the bridge opens a new session by itself.

**Cursor** (`~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "ecru": {
      "url": "http://127.0.0.1:7457/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

Any other client: Streamable HTTP at `http://127.0.0.1:<port>/mcp` with `Authorization: Bearer <token>`.

## Tools

| Tool              | What it does                                                                                                                                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_models`     | Usable models (providers with a key, "Hide explicit models" applied): id `provider:model`, price, content label, tasks, accepted aspect ratios, resolutions, durations, max references. Filters `task`, `provider`, `query`, `limit`. |
| `estimate_cost`   | Price of a planned generation exactly as the Composer computes it (provider quote, else catalog), whether the budgets allow it.                                                                                                       |
| `generate`        | Prompt, `model` (or `auto`), `task`, `aspect_ratio`, `resolution`, `duration`, `negative_prompt`, `seed`, `count` (1–4), `references` (asset ids), `character` + `outfit`, `project`, `tags`, `wait` + `timeout_seconds`.             |
| `get_job`         | Status, progress, cost, result assets (with path) of a job.                                                                                                                                                                           |
| `search_library`  | Words in prompt, tags, notes, provider, model (plus the router's full-text search); filters `kind`, `provider`, `model`, `project`, `tags`, `from`/`to` (UTC dates), `sort`, paging. Trashed assets never appear.                     |
| `get_asset`       | Metadata and file path; with `preview: true` also the router's JPEG preview (≤ 512 px) as an MCP image.                                                                                                                               |
| `list_characters` | Characters with outfits and reference asset ids.                                                                                                                                                                                      |
| `list_templates`  | Templates (posts, stories, quote cards, video overlays): format, kind, slots, layer ids, brand kit, caption hint. Read-only.                                                                                                          |
| `get_template`    | One template by id or name with its steps and placeholders (`docs/templates.md`); with `vars` (and `brand`) also the `expanded` plan steps. Read-only.                                                                                |
| `get_design`      | The design behind a layout result: the original source, the ops (layers with ids) as they ran, the template and brand kit if one was used. Read-only.                                                                                 |
| `search_fonts`    | Fonts by name or description ("handwritten", "elegant serif"): installed first, then the free Fontsource catalog (open licences), with the `font` id for text ops. Read-only; fetches the catalog list at most once a week.           |
| `list_brands`     | Brand kits: handle, logos, colours, fonts, text style names. Read-only.                                                                                                                                                               |
| `get_brand`       | One brand kit by id or name with everything in it. Read-only.                                                                                                                                                                         |
| `list_fonts`      | Fonts for local edits and templates (bundled, system, user); with `query` the id a loose name resolves to ("fraunces bold" → `fraunces`, weight 700). Read-only.                                                                      |
| `list_projects`   | Projects with asset counts and budgets, and the open project.                                                                                                                                                                         |
| `tag_asset`       | Adds/removes tags on assets.                                                                                                                                                                                                          |
| `spend_status`    | Today and this month from the ledger (local days, as the top bar), budgets, whether Ecru asks before paid MCP generations.                                                                                                            |

Running a template is not an MCP tool: templates run from Ecru's Templates tab or the chat, where every plan is confirmed. There is no delete over MCP. Arguments are validated against each tool's JSON Schema (draft 2020-12); a bad argument is a JSON-RPC error naming the field.

**`model: "auto"`** takes the model last used in the Composer when it does the task (the user's latest choice), else the provider default from Settings › Providers, else the cheapest model for the task (unpriced models last). Unpriced models are treated as in the Composer: the job passes while budget is left.

## How a generation runs

```
client ── tools/call generate ──> mcp.rs (token, session, schema)
                                    │ bridge "prepare_generate" ──> window: src/features/mcp/bridge.ts
                                    │   catalog model, slots (references, character via fillFromCharacter),
                                    │   buildInput, character phrase, provider quote or estimateCost
                                    │ <── JobRequest + estimate + tags
                                    │ content rule (hidden explicit models), app budgets (as Composer),
                                    │ optional confirm dialog in the window
                                    │ jobs::preflight → jobs::send (budgets, references, POST /v1/jobs)
                                    │ app.db mcp_jobs (client, estimate, tags) → jobs::watch
                                    ▼
                    job-event to the window (timeline, library), ledger row, tags on the results
```

The window must be open (it may be hidden in the tray): when it does not answer a bridge call within 45 s, the tool fails with a clear error.

## Security

- **Loopback only**: the listener binds `127.0.0.1`. The `Host` header must be `127.0.0.1:<port>` or `localhost:<port>`, and a present `Origin` must be a loopback origin (DNS-rebinding protection as the MCP spec requires).
- **Bearer token** on every request (compared in constant time), 2 × 128 random bits, stored in the key store as a private secret (never listed, never passed to the router). The Settings page only fetches it when the user shows or copies it.
- **Sessions**: `initialize` issues an `Mcp-Session-Id`; requests without one get 400, unknown ones 404 (the client reinitializes). At most 32 sessions are kept.
- **No keys and no foreign files** over MCP: tools return library metadata and paths of Ecru's own assets (inside the router home); previews are read only from there. Trashed assets do not exist for MCP.
- **Logs** record client, tool, outcome and duration, never arguments or prompts; the token is registered for key redaction.
- **Content rules**: models come from the same filtered catalog as the Composer ("Hide explicit models"), and the core refuses an explicit model when the setting is on.
- **Costs**: no MCP-specific limits; exactly the Composer's rules (global and project budgets, preflight, estimate), plus the optional confirmation (also asked when the price is unknown). Every MCP job is recorded in `app.db` `mcp_jobs`; the spend ledger reports its client as `source`, and the Inspector shows "Started by <client> (MCP)".

## Protocol details

Streamable HTTP, responses are always `application/json` (the server never opens an SSE stream; `GET` answers 405). Protocol versions `2025-11-25`, `2025-06-18`, `2025-03-26` (the client's when listed, else the newest). Methods: `initialize`, `ping`, `tools/list`, `tools/call`; notifications are accepted with 202. Batches are refused. Tool failures come back as results with `isError: true` and a readable message (`budget:`, `declined:`, `preflight:`, `router:` prefixes).

Code: `src-tauri/src/mcp.rs` (transport, auth, sessions, stdio bridge, commands), `src-tauri/src/mcp_tools.rs` (tools), `src/features/mcp/` (bridge, confirm dialog), `src/features/settings/McpServer.tsx`.
