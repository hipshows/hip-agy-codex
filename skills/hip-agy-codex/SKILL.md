---
name: hip-agy-codex
description: Control local Codex/GPT via app-server MCP (chat, review, models, quota, threads, config). Use when asked to use Codex, ChatGPT, GPT, Astra, or Sol.
---

# hip-agy-codex

Use `hip-agy-codex_mcp` tools directly (never shell out to `codex exec`):

- `info`: `models` | `quota` | `account` | `threads` | `read` | `config`
- `chat`: start / resume (`threadId`) / fork (`forkFrom`); unset fields inherit hot defaults
- `review`: read-only review (`uncommitted` | `baseBranch` | `commit` | `custom`), supports `model`/`effort`
- `control`: `status` | `wait` | `steer` | `interrupt` | `compact` | `revert` | `close` | `archive` | `config_set` | `reset_guardrails`
- `respond`: approve/decline pending request (explicit `decision`) or answer user input
- `settings`: open visual settings panel

## Rules

1. Call `info(models)` before picking models; never hardcode slugs or efforts.
2. Match effort to task (`low`/`medium` routine; `high`+ complex only). Avoid `persistent` unless asked.
3. Pass clear goal, call-path context, file paths, exact errors, non-goals, and acceptance checks.
4. Keep `waitSeconds` and `defaultWaitSeconds` within 0–150 seconds (<=150s per call). Use `0` for async start. Repeat `control(action="wait")` as needed. Codex keeps running in the background without a total time limit.
5. On `quotaAlert`, decide whether to downgrade effort/model, take over locally, or pause; always verify Codex diffs/claims against source.
6. Release idle locks with `control(action="close")` when a task is fully done (not mid-loop) so Codex Desktop can resume.
