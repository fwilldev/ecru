# Activity log

Every user-triggered action is one entry with steps, from the first click on: the topbar popover shows
the running ones, the history page all of them with details (steps, provider messages, the redacted
request and router trace). Small instant edits (tags, rating, review status, notes, collections,
rename) are not logged.

## Core

`src-tauri/src/activity.rs`; contract types in serde camelCase (`Activity`, `ActivityStep`,
`ActivityDetail`).

### Tables (app.db, the 18th migration in `db.rs`)

- `activities`: one row per action. `kind`, `source`, `state`, `title`, `project`, `provider`, `model`,
  `count`, `job_ids` and `outputs` (JSON arrays), `cost_usd` / `cost_estimated`, `error` / `error_step`,
  `links` (JSON `{trainingId, chainRunId, loraId}`), `dismissed`, times in unix milliseconds
  (`created_at`, `updated_at`, `finished_at`), `request` (redacted JSON as sent), `trace` (redacted
  router debug trace snapshot) and `meta` (the core's bookkeeping: per-job state, failures before a
  job existed, who finishes the entry). Indexes on `created_at` and `state`.
- `activity_steps`: the steps in order (`activity_id`, `seq`, `key`, `params` JSON, `state`,
  `started_at`, `ended_at`, `fraction`, `detail`, `job_id`); removed with their entry (`ON DELETE
  CASCADE`).

### Commands and event

| Command | Does |
| --- | --- |
| `activity_list(query?)` | Newest first; `limit` (default 200), `before` (createdAt ms), `state[]`, `kind[]`, `project`, `search` (title, model, provider, project, error, kind), `includeDismissed`. |
| `activity_get(id)` | `ActivityDetail`: `request` and `trace`, the trace live from `GET /v1/jobs/{id}?debug=true` of the first failed (else first) job while the router has it, else the stored snapshot. |
| `activity_begin(req)` | `{ kind, source, title?, project?, provider?, model?, count?, request? }` → id `act_<uuid>`. An entry begun here is finished by its jobs (rules below) or by `activity_finish`. |
| `activity_step(req)` | `{ id, key, params?, state, fraction?, detail?, jobId? }`. |
| `activity_finish(req)` | `{ id, state: done/failed/cancelled, error?, errorStep?, outputs? }`; an entry ends once, later calls are ignored. |
| `activity_dismiss(ids)` | Hides entries from the popover (kept in the history). |
| `activity_delete(ids)`, `activity_clear({ finishedOnly })` | Remove entries (no event). |

`activity-event` carries the full `Activity` (no request/trace) on every change, at most 4 a second per
entry (a delayed emit sends the latest state); the final state is always sent at once.

Step rules: a step with the same `key` and `jobId` as a running one updates it in place; a new key is
appended and closes the running steps of the same job (or of none) as done. Steps of other keys than
`budget`, `preflight`, `loraResolve`, `loraUpload`, `refsPrepare`, `refsShrink`, `submit` move an entry
without jobs from `preparing` to `running`. Ending an entry: `failed` marks the last running step
failed (or adds a `failed` step) and `errorStep` defaults to the last failed step; `cancelled` skips
running steps and adds `cancelled`. `error` and `detail` are redacted (`keys::redact`), the `router:` /
`budget:` prefix is dropped.

### Job path and multi-job rules

`JobRequest.activityId` (optional). With it:

- `job_preflight`: `loraResolve` per LoRA (param `name`), `loraUpload` when a local LoRA goes to the
  provider (params `name`, `mb`; no fraction: the router uploads it in one request, progress would need a
  router change), then `preflight` (done, `skipped` for OpenRouter image models). A refused preflight
  fails the step with the failed checks in `detail`; an error fails the running step.
- `job_submit` (`jobs::send`): the first submit shows `budget`, LoRA steps and `refsPrepare` (param `n`)
  with `refsShrink` per downscaled reference (param `name`); every submit adds `submit` (params `n`,
  `total`), which ends with the router job id (`jobId`) and links the job (`jobIds`, cost = estimate).
- Any failure before the router job exists (budget, preflight, LoRA upload, reference shrink, router
  POST) fails the running step (or adds one with that key) and counts as one failed job of the entry.
- The watcher (`jobs::watch`, also after a restart) adds per-job steps (`jobId` set): `queued` (param
  `position`, the router's `waiting` or a queue position > 0), `running` (detail: the router's status
  text), `progress` (params `step`, `total`, fraction; updated in place), `saved` (param `n`, outputs
  added), `failed` (provider error in `detail`), `cancelled`. On the end of a job it stores the router
  debug trace (failed: first failed job, 256 KB cap; done: only when none is stored, 64 KB cap).

Entries begun by `activity_begin`, MCP, retry and chat are finished by their jobs. `count` jobs are
expected; after a failure before a job existed no more submits follow, so then the jobs that exist plus
the failures count. State: `preparing` until the first job exists, `queued` while every job waits,
`running` while any runs; at the end `done` if ≥ 1 job made output (`error` sums up the rest as
`"<n> of <total> failed: <first message>"`, `errorStep` = first failed step), `cancelled` if all were
cancelled, else `failed`. Cost = the router's USD cost per job (estimate while running or without a
reported cost, 0 for failed/cancelled jobs), summed; `costEstimated` while any part is an estimate.

### Where each action is instrumented

| Action | Where | Kind / source | Steps |
| --- | --- | --- | --- |
| Composer generate | UI begins, passes `activityId` to `job_preflight`/`job_submit` | generate / composer | as above |
| MCP `generate` | `mcp_tools::send_jobs` | generate / mcp | as above (watcher in the app) |
| Chat plan, one generate step | `mcp_tools::send_jobs` (client `Ecru chat`) | generate / chat | as above |
| Chat plan, character / template / brand step | `chat::run_plan` | chat / chat | `toolRun` (param `tool`) |
| Chat plan, local edit / SVG | `chat::run_plan` | edit / chat, chat / chat | `render`, `toolRun` |
| Chains, templates, multi-step chat plans | `chains::spawn` (`chain_start`, `chain_resume`, `template_run`, chat) | chain / chain or chat | `chainStep` per step (params `n`, `total`, `name`), the steps of each child job; `links.chainRunId`; outputs and cost from the run |
| Retry | `jobs::job_retry` | generate / retry | `budget`, `submit`, job steps |
| Local upscale | `upscale_local::local_upscale` | upscale / library | `render` |
| Media tool | `tools::media_tool` | mediaTool / tools | `toolRun` (param `tool`) |
| LoRA training | `training::training_start` + every `training-event` (`training::ctx`) | training / loras | `preflight` (checks), `podPhase` (param `phase`, one row each), `upload` (fraction), `queued`, `trainStep` (params `step`, `total`, fraction, in place), `download`, `saved`; ends with the run; `links.trainingId`, `links.loraId` |
| Data export / import | `data_transfer::data_export`, `data_import_apply` | export / library, import / library | `export` / `import` (param `n`, fraction, detail = part) |
| Library ZIP export | `organize::assets_export_zip` | export / library | `export` (param `n`) |
| Dataset export / ZIP import | `training::dataset_export`, `dataset_zip_import` | dataset / loras | `export` (param `n`), `import` |
| Editor save | `editor::asset_edit_save` | edit / editor | `render` |
| Video layers save | `video_layers::video_layers_save` | edit / editor | `render` |
| File import | `library::asset_import` | import / library | `import` (param `n`) |

Commands that do an action of their own begin and finish their entry and take an optional
`activityId` (raw-body commands: header `x-activity-id`) to use the UI's entry instead; they then
finish that entry. Tools, local upscales and edits inside a chain are covered by the chain's entry. Auto-tagging
runs in the UI, so its entries (kind `autoTag`) are the UI's to begin and finish.

### Redaction

`request` and `trace` go through one JSON redactor: values of secret fields (`authorization`,
`cookie`, `key`, `token`, `password`, `secret`, `*api_key`, `*_token`, `*_secret`, …) and `Bearer`/`Basic`
strings become `[REDACTED]`, stored keys are replaced (`keys::redact`), base64 and `data:` strings over
2 KB become `[<n> bytes of base64]`, long strings are cut. A trace over its cap keeps shorter strings,
then the first step and as many of the last ones as fit (`{ "omitted": n }` between). Requests are
capped at 64 KB.

### Retention and recovery

- Setting `activity.retentionDays` (string, default `"30"`, `"0"` keeps everything) through
  `setting_set` / `settings_get`. The core prunes finished entries older than that at startup and every
  6 h, and always keeps at most the newest 5000 entries (running ones are never pruned).
- Once the router is healthy after a start (`jobs::resume`): entries of the earlier run still
  `preparing`/`queued`/`running` get the end state of jobs that finished meanwhile; ones whose router
  job still runs keep being updated by its watcher; trainings follow their row (resumed runs keep
  updating it); everything else (and every chain or tool entry, which nothing drives any more) ends as
  failed with the step `interrupted`.
- The log is device state: `.ecru` data exports leave `activities` and `activity_steps` out.
