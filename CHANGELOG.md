# Changelog

All notable changes to **hip-agy-codex** will be documented in this file.

## [0.1.0] - 2027-01-01

### Added
- Native `codex app-server --stdio` MCP bridge for Google Antigravity (Windows & macOS), unified under `hip-agy-codex`.
- Local `codex login` and `~/.codex/config.toml` reuse with cross-platform binary discovery.
- 6 deduplicated model-facing MCP tools (`info`, `chat`, `review`, `control`, `respond`, `settings`) with standard `readOnlyHint` annotations and zero-token `app`-only panel tools.
- Cross-session thread reuse (`threads`, `read`, `threadId` resume with inherited `cwd`, `forkFrom`, `steer`, `interrupt`, `compact`, `revert`, `archive`) and mid-thread `developerInstructions` hot-reload via `thread/inject_items`.
- 4-tab Flexoki Light/Dark MCP App panel (`常规`, `权限与保护`, `提示词`, `环境与更新`) with dual-window quota bars, `5% / 10% / 20%` alert presets, privacy-masked account toggle, single-line environment check, and exact field-level dirty tracking.
- Rate-limit-free `release-manifest.json` update check (6h cache), SHA-256 verified atomic updater with deferred `plugin.json` write, rollback on failure, active-task protection, and CI + tag-driven GitHub Release workflows.
