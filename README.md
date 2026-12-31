<p align="center">
  <img src="assets/logo.svg" width="56" height="56" alt="hip-agy-codex" />
</p>

<h1 align="center">hip-agy-codex</h1>

<p align="center">
  Google Antigravity plugin that connects directly to local <code>codex app-server</code> over MCP. Windows &amp; macOS.
</p>

<p align="center">
  <a href="https://github.com/hipshows/hip-agy-codex/releases"><img src="https://img.shields.io/github/v/release/hipshows/hip-agy-codex?label=release" alt="Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg" alt="Node 20+" />
</p>

<p align="center">
  <strong>English</strong> | <a href="README.zh-CN.md">简体中文</a>
</p>

---

Runs a single persistent `codex app-server --stdio` process so Antigravity can call local Codex/GPT models directly—reusing your existing `codex login` and `~/.codex/config.toml`, with a hot-reload settings panel and ~60 tokens/turn base overhead.

<table>
  <tr>
    <td><img src="assets/preview-dark.png" alt="General panel (Dark)" /></td>
    <td><img src="assets/preview-light.png" alt="Safety and quota panel (Light)" /></td>
  </tr>
</table>

<p align="center">
  <img src="assets/preview-system.png" alt="Environment check and updates" width="52%" />
</p>

## Requirements

- Node.js 20+
- Codex CLI installed and signed in:
  ```bash
  npm install -g @openai/codex
  codex login
  ```
- Google Antigravity

## Install

### 1. Paste to Antigravity Agent (Fastest)

Copy and send this prompt to Antigravity:

```text
Install the Antigravity plugin hip-agy-codex from https://github.com/hipshows/hip-agy-codex:
Run scripts/install.ps1 (on Windows) or scripts/install.sh (on macOS/Linux) to install it into ~/.gemini/config/plugins/hip-agy-codex, check that node and codex are available, and tell me when it's ready to enable.
```

### 2. One-Line Terminal Install

**macOS / Linux:**
```bash
curl -fsSL https://raw.githubusercontent.com/hipshows/hip-agy-codex/main/scripts/install.sh | bash
```

**Windows (PowerShell):**
```powershell
irm https://raw.githubusercontent.com/hipshows/hip-agy-codex/main/scripts/install.ps1 | iex
```

### 3. Manual or From Source

- **Manual**: Download `hip-agy-codex.zip` from [Releases](https://github.com/hipshows/hip-agy-codex/releases/latest) and extract into `~/.gemini/config/plugins/hip-agy-codex/` (`%USERPROFILE%\.gemini\config\plugins\hip-agy-codex\` on Windows).
- **Source**:
  ```bash
  git clone https://github.com/hipshows/hip-agy-codex.git
  cd hip-agy-codex
  npm ci && npm run build && npm run install-local
  ```

## MCP Tools (`hip-agy-codex_mcp`)

Only 6 tools are exposed to Antigravity (panel and updater tools use `visibility: ["app"]`, costing 0 model tokens):

| Tool | What it does |
| :--- | :--- |
| `info` | List `models`, check 5h/weekly `quota`, `account`, local `threads`, `read` turns, or inspect `config`. |
| `chat` | Start a thread, resume by `threadId` (keeps original `cwd`), or `forkFrom` an existing thread. |
| `review` | Native read-only Codex code review (`uncommitted`, `baseBranch`, `commit`, or `custom`, supports `model` & `effort`). |
| `control` | Thread ops (`status`, `wait`, `steer`, `interrupt`, `compact`, `revert`, `archive`) and hot config updates (`config_set`, `reset_guardrails`). |
| `respond` | Approve/decline pending Codex requests (explicit `decision` required) or answer prompts. |
| `settings` | Open the **hip-agy-codex** settings panel. |

## Settings Panel & Defaults

Open **hip-agy-codex** in the Antigravity sidebar (4 tabs, auto Light/Dark):

- **常规**: Live 5h / weekly quota bars, hidden-by-default account email toggle, model / effort / speed synced with `~/.codex/config.toml`.
- **权限与保护**: Approval reviewer (`auto_review` / `user`), sandbox mode, low-quota alert (`5% / 10% / 20%`, off by default, never mid-turn interrupts).
- **提示词**: Optional extra `developerInstructions` sent only to Codex (off by default for clean stock Codex; ships with 5 built-in anti-over-engineering rules ready to toggle on; hot-injected mid-thread via `thread/inject_items`) and progress wait interval.
- **环境与更新**: 4-point environment check, version check, one-click SHA-256 verified update, and optional silent auto-update (off by default).

Your config is stored in `${PLUGIN_DATA}/config.json` and preserved across updates.

## Updating

- Open **hip-agy-codex → 环境与更新** and click **检查更新** (reads `release-manifest.json` with a 6h cache—no GitHub API rate limit).
- Or run `npm run update` / re-run the one-line install script.

## Development

```bash
npm run typecheck     # TypeScript check
npm run build         # Bundle dist/server.mjs & dist/settings-app.html
npm test              # Run protocol, pack & updater tests
npm run pack-release  # Build release zip, bundle, manifest & SHA256SUMS
```

## License

[MIT](LICENSE)
