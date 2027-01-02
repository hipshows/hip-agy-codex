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

---

通过单长驻 `codex app-server --stdio` 进程让 Antigravity 直接调用本机 Codex / GPT 模型：复用你本机的 `codex login` 与 `~/.codex/config.toml`，无需额外填 API Key，附带双表面热加载可视化面板（左侧系统主界面 + 聊天框右侧实时监控栏），常驻上下文仅约 60 Tokens/轮。

<!-- screenshots-start -->
## 界面预览

### 主界面：系统设置与用量统计

从 Antigravity 左侧插件栏打开，集中管理额度、模型参数、审批与低额度保护、Codex 提示词及全局用量统计（自动跟随深浅主题）：

<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/preview-dark.png" alt="常规设置（深色）" /><br />
      <sub><b>常规</b>：5h / 周额度、模型与回复长度、环境检测与一键更新</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/preview-usage.png" alt="用量统计（深色）" /><br />
      <sub><b>用量统计</b>：全局指标、按模型汇总、最近会话右键释放/归档/删除</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="assets/preview-light.png" alt="权限与保护（浅色）" /><br />
      <sub><b>权限与保护</b>：自动/手动审批、沙盒权限与 5%/10%/20% 低额度提醒</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/preview-prompt.png" alt="提示词与会话控制（浅色）" /><br />
      <sub><b>提示词</b>：防过度防御/防过拟合追加规则（保存后下轮热生效）</sub>
    </td>
  </tr>
</table>

### 聊天右侧栏：实时监控与模型设置

在聊天侧栏打开，专注查看当前项目本插件 Codex 对话占用状态、逐轮调用明细（时间 / 模型与深度 / 首字 / 耗时 / 缓存 / 速度 / 消耗）与高频模型参数热切换：

<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/preview-pane-monitor.png" width="380" alt="右侧栏实时监控（深色）" /><br />
      <sub><b>实时监控</b>：精简额度条、对话占用状态与逐轮调用详情</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/preview-pane-quick.png" width="380" alt="右侧栏模型设置（浅色）" /><br />
      <sub><b>模型设置</b>：默认模型、思考深度、回复长度、响应速度点选热生效</sub>
    </td>
  </tr>
</table>
<!-- screenshots-end -->

## 前置环境

- Node.js 20+（Windows 配合 Codex Desktop 在删除会话时同步清理桌面列表，需 Node.js 22.13+ 或 24+）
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
| `control` | 会话控制（`status` / `wait` / `steer` / `interrupt` / `compact` / `revert` / `close` / `archive` / `delete`）及热改配置（`config_set` / `reset_guardrails`）。 |
| `respond` | 响应待审批请求（须显式传 `decision`）或回复反问。 |
| `settings` | 打开 **hip-agy-codex** 可视化设置与监控面板。 |

## 设置面板与默认行为

提供**左侧系统主面板**（4 个分类）与**聊天框右侧监控栏**（2 个 Tab），均自动适配深浅色：

- **常规**：5h / 周额度条与重置倒计时、默认跟随本机 `config.toml` 的模型/思考深度/回复长度/响应速度，以及 4 项环境检测、SHA-256 校验一键更新与可选静默自动更新（默认关闭）。
- **权限与保护**：自动审批 / 手动审批、沙盒模式、低额度提醒（默认开启 `5%`，快捷档 `5% / 10% / 20%`，按账号实际额度窗口显示，绝不半路硬断任务）与会话控制（结束对话处理 `保留 / 归档 / 删除`、长任务回报间隔）。
- **提示词**：对称双编辑区——上方在线查看、修改与重置插件 `SKILL.md`（自动在升级时保留用户自定义版本），下方为可编辑的 Codex 追加提示词（默认关闭，内置 2 条精简中文防过拟合/防过度防御规则，保存后同线程下一轮通过 `thread/inject_items` 热生效）。
- **用量统计**：支持按今日 / 近 7 天 / 近 30 天 / 全部筛选及一键清空本地统计；展示核心总览、按「模型 + 思考深度」拆分用量与本插件最近会话（支持复制 ID、右键释放锁/归档/删除）。
- **聊天侧栏（实时监控 / 模型设置）**：顶部细额度条，上半部展示当前项目本插件对话与占用状态（可拖动分割条、悬停详情浮卡与一键复制 ID），下半部展示逐轮调用详情（含单轮耗时、渐进 7 列响应与左键展开固定卡片），模型设置点选即时热生效。

个人配置与本地调用账本保存在 `${PLUGIN_DATA}/`（`config.json` 与 `usage-ledger.jsonl`），插件升级不会覆盖你的配置。

## 更新

- 在主面板 **常规 → 版本与更新** 点 **检查更新**（直连 `release-manifest.json`，6 小时缓存，不触发 GitHub API 限流）。
- 或在终端执行 `npm run update` / 重跑上方一行安装命令。

## 开发与打包

```bash
npm run typecheck     # TypeScript 检查
npm run build         # 打包 dist/server.mjs 与 dist/settings-app.html
npm test              # 运行协议、打包与更新器测试
npm run pack-release  # 生成发布包、ZIP、release-manifest.json 与 SHA256SUMS
```

## 开源协议

[MIT](https://github.com/hipshows/hip-agy-codex/blob/main/LICENSE)
