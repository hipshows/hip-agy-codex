<p align="center">
  <img src="assets/logo.svg" width="56" height="56" alt="hip-agy-codex" />
</p>

<h1 align="center">hip-agy-codex</h1>

<p align="center">
  Google Antigravity 原生 <code>codex app-server</code> MCP 插件，支持 Windows 与 macOS。
</p>

<p align="center">
  <a href="https://github.com/hipshows/hip-agy-codex/releases"><img src="https://img.shields.io/github/v/release/hipshows/hip-agy-codex?label=release" alt="Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg" alt="Node 20+" />
</p>

<p align="center">
  <a href="README.md">English</a> | <strong>简体中文</strong>
</p>

---

通过单长驻 `codex app-server --stdio` 进程让 Antigravity 直接调用本机 Codex / GPT 模型：复用你本机的 `codex login` 与 `~/.codex/config.toml`，无需额外填 API Key，附带热加载设置面板，常驻上下文仅约 60 Tokens/轮。

<table>
  <tr>
    <td><img src="assets/preview-dark.png" alt="常规面板（深色）" /></td>
    <td><img src="assets/preview-light.png" alt="权限与保护（浅色）" /></td>
  </tr>
</table>

<p align="center">
  <img src="assets/preview-system.png" alt="环境检测与更新" width="52%" />
</p>

## 前置环境

- Node.js 20+
- 已安装 Codex CLI 并登录：
  ```bash
  npm install -g @openai/codex
  codex login
  ```
- Google Antigravity

## 安装

### 方式一：直接发给 Antigravity Agent 自动安装（最省事）

复制下面这段话发给 Antigravity 即可：

```text
请帮我安装 Antigravity 插件 hip-agy-codex（仓库 https://github.com/hipshows/hip-agy-codex）：
按当前系统执行仓库里的 scripts/install.ps1（Windows）或 scripts/install.sh（macOS/Linux），安装到 ~/.gemini/config/plugins/hip-agy-codex，装完检查 node 和 codex 是否可用并提示我启用插件。
```

### 方式二：终端一行命令安装

**macOS / Linux：**
```bash
curl -fsSL https://raw.githubusercontent.com/hipshows/hip-agy-codex/main/scripts/install.sh | bash
```

**Windows（PowerShell）：**
```powershell
irm https://raw.githubusercontent.com/hipshows/hip-agy-codex/main/scripts/install.ps1 | iex
```

### 方式三：手动解压或源码安装

- **手动解压**：从 [Releases](https://github.com/hipshows/hip-agy-codex/releases/latest) 下载 `hip-agy-codex.zip`，解压到 `~/.gemini/config/plugins/hip-agy-codex/`（Windows 为 `%USERPROFILE%\.gemini\config\plugins\hip-agy-codex\`）。
- **源码构建**：
  ```bash
  git clone https://github.com/hipshows/hip-agy-codex.git
  cd hip-agy-codex
  npm ci && npm run build && npm run install-local
  ```

## MCP 工具（`hip-agy-codex_mcp`）

对主模型仅暴露 6 个工具（面板与更新工具均标记 `visibility: ["app"]`，主模型 0 Token 占用）：

| 工具 | 作用 |
| :--- | :--- |
| `info` | 查可用模型 `models`、5h/周额度 `quota`、`account`、历史会话 `threads`、读对话 `read`、热配置 `config`。 |
| `chat` | 新建会话、按 `threadId` 续聊（保留原 `cwd`）、或按 `forkFrom` 分叉会话。 |
| `review` | 原生只读代码评审（`uncommitted` / `baseBranch` / `commit` / `custom`，支持指定 `model` 与 `effort`）。 |
| `control` | 会话控制（`status` / `wait` / `steer` / `interrupt` / `compact` / `revert` / `archive`）及热改配置（`config_set` / `reset_guardrails`）。 |
| `respond` | 响应待审批请求（须显式传 `decision`）或回复反问。 |
| `settings` | 打开 **hip-agy-codex** 可视化设置面板。 |

## 设置面板与默认行为

在 Antigravity 侧边栏打开 **hip-agy-codex**（4 个分类，自动适配深浅色）：

- **常规**：5h / 周额度条与重置倒计时、账号邮箱默认隐藏（眼睛切换）、默认跟随本机 `config.toml` 的模型/思考深度/速度。
- **权限与保护**：自动审批 / 手动审批、沙盒模式、低额度提醒（快捷档 `5% / 10% / 20%`，默认关闭，绝不半路硬断任务）。
- **提示词**：可编辑的 Codex 追加提示词（默认关闭以保持原版行为，内置 5 条防过度防御/防过拟合规则可一键开启，保存后同线程下一轮通过 `thread/inject_items` 热生效）与长任务回报间隔。
- **环境与更新**：4 项本机环境检测、版本检查、SHA-256 校验一键更新与可选静默自动更新（默认关闭）。

个人配置保存在 `${PLUGIN_DATA}/config.json`，插件升级不会覆盖你的配置。

## 更新

- 在面板 **环境与更新 → 版本与更新** 点 **检查更新**（直连 `release-manifest.json`，6 小时缓存，不触发 GitHub API 限流）。
- 或在终端执行 `npm run update` / 重跑上方一行安装命令。

## 开发与打包

```bash
npm run typecheck     # TypeScript 检查
npm run build         # 打包 dist/server.mjs 与 dist/settings-app.html
npm test              # 运行协议、打包与更新器测试
npm run pack-release  # 生成发布包、ZIP、release-manifest.json 与 SHA256SUMS
```

## 开源协议

[MIT](LICENSE)
