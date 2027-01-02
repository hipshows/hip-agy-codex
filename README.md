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
  <img src="https://img.shields.io/badge/node-%3E%3D22.13-brightgreen.svg" alt="Node 22.13+" />
</p>

---

让 Antigravity 直接调用你本机的 Codex / GPT 模型：通过常驻 `codex app-server` 进程复用本地 `codex login` 与 `~/.codex/config.toml`，无需另填 API Key；附带左侧设置主界面与聊天右侧监控栏，主模型仅暴露 6 个工具。

> [hip-agy-context](https://github.com/hipshows/hip-agy-context) —— Antigravity 极简统计插件，可统计原始模型 ID 与原始模型编号。

<!-- screenshots-start -->
## 界面预览

### 主界面（设置与用量统计）

<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/preview-dark.png" alt="常规设置（深色）" /><br />
      <sub><b>常规</b>：5h / 周额度、默认模型、环境检测与更新</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/preview-usage.png" alt="用量统计（深色）" /><br />
      <sub><b>用量统计</b>：总览、按模型汇总、会话右键管理</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="assets/preview-light.png" alt="权限与保护（浅色）" /><br />
      <sub><b>权限与保护</b>：审批方式、沙盒权限与低额度提醒</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/preview-prompt.png" alt="提示词设置（浅色）" /><br />
      <sub><b>提示词</b>：编辑 <code>SKILL.md</code> 与 Codex 追加提示词</sub>
    </td>
  </tr>
</table>

### 聊天右侧栏（实时监控与快捷设置）

<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/preview-pane-monitor.png" width="380" alt="右侧栏实时监控（深色）" /><br />
      <sub><b>实时监控</b>：额度条、各项目对话状态与逐轮调用明细</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/preview-pane-quick.png" width="380" alt="右侧栏模型设置（浅色）" /><br />
      <sub><b>模型设置</b>：默认模型、思考深度、回复长度点选生效</sub>
    </td>
  </tr>
</table>
<!-- screenshots-end -->

## 安装

### 前置环境

- Google Antigravity
- Node.js 22.13+（推荐 24+）
- 已安装并登录 Codex CLI：
  ```bash
  npm install -g @openai/codex
  codex login
  ```

### 方式一：让 Antigravity 自动安装

把下面这段直接发给 Antigravity：

```text
请帮我安装 Antigravity 插件 hip-agy-codex（仓库 https://github.com/hipshows/hip-agy-codex）：
按当前系统执行仓库里的 scripts/install.ps1（Windows）或 scripts/install.sh（macOS/Linux），安装到 ~/.gemini/config/plugins/hip-agy-codex，装完检查 node 和 codex 是否可用并提示我启用插件。
```

### 方式二：终端一行命令

**macOS / Linux：**
```bash
curl -fsSL https://raw.githubusercontent.com/hipshows/hip-agy-codex/main/scripts/install.sh | bash
```

**Windows（PowerShell）：**
```powershell
irm https://raw.githubusercontent.com/hipshows/hip-agy-codex/main/scripts/install.ps1 | iex
```

### 方式三：手动解压或源码构建

- **手动解压**：从 [Releases](https://github.com/hipshows/hip-agy-codex/releases/latest) 下载 `hip-agy-codex.zip`，解压到 `~/.gemini/config/plugins/hip-agy-codex/`（Windows 为 `%USERPROFILE%\.gemini\config\plugins\hip-agy-codex\`）。
- **源码构建**：
  ```bash
  git clone https://github.com/hipshows/hip-agy-codex.git
  cd hip-agy-codex
  npm ci && npm run build && npm run install-local
  ```

## 主要功能

- **左侧主界面**：4 个分类（常规 / 权限与保护 / 提示词 / 用量统计），可调整模型与思考深度、审批与沙盒、低额度提醒、结束对话策略（保留 / 归档 / 删除），在线编辑 `SKILL.md` 与追加提示词（保存后热生效），并按时间范围查看或清空本地用量统计。
- **聊天右侧栏**：看当前额度、按项目切换查看对话占用状态与逐轮调用详情（耗时 / 首字 / 缓存 / 速度 / 消耗），右键可释放锁、归档或删除；也可直接切换模型参数。
- **数据存放**：个人配置（`config.json`）与本地调用账本（`usage-ledger.jsonl`）保存在 `${PLUGIN_DATA}/`，升级插件不会覆盖。

## MCP 工具（`hip-agy-codex_mcp`）

对主模型只暴露 6 个工具，面板与更新接口仅对 UI 可见（不占主模型上下文）：

| 工具 | 作用 |
| :--- | :--- |
| `info` | 查询可用模型、额度、账号、历史会话、对话内容与当前配置 |
| `chat` | 新建会话、按 `threadId` 续聊或从已有会话分叉 |
| `review` | 只读代码评审（未提交改动 / 基准分支 / 指定提交 / 自定义） |
| `control` | 会话控制（状态 / 等待 / 干预 / 中断 / 压缩 / 回滚 / 关闭 / 归档 / 删除）与热改配置 |
| `respond` | 处理待审批请求或回复反问 |
| `settings` | 打开设置与监控面板 |

## 更新

- 在主界面 **常规 → 版本与更新** 点 **检查更新**（SHA-256 校验，不覆盖个人配置与自定义 `SKILL.md`）。
- 或重跑上方一行安装命令 / 在源码目录执行 `npm run update`。

## 开发

```bash
npm run typecheck     # TypeScript 检查
npm run build         # 构建 dist/server.mjs 与 dist/settings-app.html
npm test              # 运行测试
npm run pack-release  # 生成发布包、ZIP、release-manifest.json 与 SHA256SUMS
```

## 开源协议

[MIT](https://github.com/hipshows/hip-agy-codex/blob/main/LICENSE)
