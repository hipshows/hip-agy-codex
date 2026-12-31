# Changelog

All notable changes to **hip-agy-codex** will be documented in this file.

## [0.1.1] - 2027-01-01

### Fixed
- Guard `child.stdin` async `error` events (`write EOF` / `EPIPE`) in `CodexAppServerClient` so child process exit during writes never crashes the MCP server.
- Fix long-reply truncation inversion (`12k` summary vs `4k` history): add `fullReply?: boolean` to `info(action="read")` for retrieving untruncated turn replies.
- Harden `control(action="compact")` lifecycle: reject compacting threads with active turns/approvals, auto-resume unloaded threads, wait deterministically for next completion or fatal error, and surface error messages on failure.
- Prevent transient `willRetry: true` notices from leaking into `lastError` on completed turns, and clear `lastError` on non-failed completion.
- Reject `review` calls that combine non-`custom` targets with `instructions` before creating/resuming a thread.
- Separate `lastFullRateLimitsAt` from sparse live `account/rateLimits/updated` notifications so stale `ordinaryUsageAllowed: false` is never extended past 15s, and stop re-attaching stale pre-turn quota alerts.
- Clamp single-call `waitSeconds` and panel presets (`0 / 30 / 60 / 120 / 150s`) under Antigravity's 3-minute MCP hard timeout.

### Added
- Expose approximate live context occupancy as `usage.contextTokens` (`last.totalTokens`) alongside cumulative `usage.total` and `contextWindow`.
- Add 10 focused regression tests covering all high-load and long-session edge cases.

## [0.1.0] - 2027-01-01

### Added
- Native `codex app-server --stdio` MCP bridge for Google Antigravity (Windows & macOS), unified under `hip-agy-codex`.
- Local `codex login` and `~/.codex/config.toml` reuse with cross-platform binary discovery.
- 6 deduplicated model-facing MCP tools (`info`, `chat`, `review`, `control`, `respond`, `settings`) with standard `readOnlyHint` annotations and zero-token `app`-only panel tools.
- Cross-session thread reuse (`threads`, `read`, `threadId` resume with inherited `cwd`, `forkFrom`, `steer`, `interrupt`, `compact`, `revert`, `archive`) and mid-thread `developerInstructions` hot-reload via `thread/inject_items`.
- 4-tab Flexoki Light/Dark MCP App panel (`常规`, `权限与保护`, `提示词`, `环境与更新`) with dual-window quota bars, `5% / 10% / 20%` alert presets, privacy-masked account toggle, single-line environment check, and exact field-level dirty tracking.
- Rate-limit-free `release-manifest.json` update check (6h cache), SHA-256 verified atomic updater with deferred `plugin.json` write, rollback on failure, active-task protection, and CI + tag-driven GitHub Release workflows.
