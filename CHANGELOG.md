# 更新日志

本文件记录 **hip-agy-codex** 每个正式版本的主要变更，GitHub Release 发版工作流会自动提取对应版本章节作为发布说明。

## [0.1.4] - 2027-01-01

### 新增与优化
- **聊天侧栏项目隔离与切换**：自动按当前工作区（MCP `roots/list` → 最近活跃目录 → 进程目录 → 账本回退）过滤对话与调用详情；同名不同路径项目按绝对 `cwd` 精确隔离与区分展示，标题行支持切换其他项目或「全部项目」。
- **对话与详情高度可调**：侧栏新增可拖动分割条，支持上下调节高度、记忆比例、键盘微调与双击复位。
- **思考深度展示**：自动捕获 Codex 服务端返回的实际 `reasoningEffort`，并在侧栏对话列表与调用详情表格中展示思考深度标签。
- **自适应轻量自动刷新**：侧栏可见时按活跃 3 秒 / 空闲 10 秒自动刷新（60 秒同步远端额度），隐藏、切至快捷设置或交互拖拽/弹窗期间自动暂停。
- **调用详情 4 档响应式列宽**：按 `≥424px`、`384–423px`、`334–383px`、`<334px` 精准适配列展示与时间格式，窄栏零溢出、宽栏不留冗余空隙。
- **启动过渡页与冷启动提速**：主界面与侧栏新增 Flexoki 自适应深浅色启动过渡页，并行化连接初始化并消除侧栏首帧误闪全局对话。
- **13 寸小屏一屏适配**：优化主界面「常规」页垂直留白约 135px，保持字号不变即可一屏完整展示。
- **自动化 Release 更新日志**：升级 `.github/workflows/release.yml` 与 `scripts/extract-release-notes.mjs`，发版时自动截取本文件对应版本章节（未维护时自动回退汇总两版本间提交记录）。

### 稳定性与细节修复
- 修复重复点击已选中对话意外切回全部详情的问题（改为仅点「查看全部」重置）。
- 为工作区同步与项目范围切换加入单调序号防乱序覆盖；配置未加载完成前禁用保存按钮与快捷键，防止保存默认值覆盖磁盘配置。
- 修复 `lightweight` 刷新时同账号今日/累计用量丢失及无邮箱切换误继承问题；连接失败时跳过冗余 RPC 重试并同步更新异常状态灯。
- 修复远端新项目发现延迟、空范围缓存残留与 Windows 回退查询失败误清缓存问题；范围与右键菜单补齐视口限高/限宽与 Flexoki 深浅色细滚动条。
- 侧栏监控按对话、详情、额度拆分为独立渲染签名，减少轮询重绘开销，并补充 5 组回归单测。

## [0.1.3] - 2027-01-01

### 新增
- 双表面面板架构：全屏系统主界面（系统设置 + 数据统计 / 用量统计）与聊天框右侧栏（实时监控 + 快捷设置），支持本地快照毫秒级快开与后台异步水合。
- 本地持久化调用账本（`usage-ledger.jsonl`），逐轮记录增量 Token、首字延迟（TTFT）、缓存命中率及剔除工具/审批暂停后的生成速度（`tok/s`）。
- 新增 `control(action="close")`（`thread/unsubscribe`）及会话右键管理（释放会话锁 / 归档 / 二次确认删除），支持将空闲会话归还 Codex 桌面端。

### 修复与优化
- 守护 `process.stdout` 的 `EPIPE` / `ERR_STREAM_DESTROYED` 并幂等执行 `shutdown()`，避免 MCP 重载后残留孤儿 `codex app-server` 进程树。
- 加固 `applyUpdate` 并发去重、临时文件隔离与重载前活动任务二次复核；加固 `ConfigStore.save()` 防止写入异常截断现有配置。
- 在终止/关闭/异常/删除（`thread/deleted`）时清理 `pendingRequests`；`control(interrupt)` 覆盖 `waiting_approval` 等待；`compact` 纳入活动任务与线程锁保护。
- 修复首轮多步 Token 统计、跨桌面端续聊基线重置及重叠工具/审批暂停时长计算；替换热路径 `spawnSync` 与忙等重试，精简打包体积。

## [0.1.2] - 2027-01-01

### 新增
- 新增可配置的回复长度（精简 / 标准 / 详细，默认标准），通过 `config.model_verbosity` 透传至 `chat` 与 `review`。
- 更新 `README.md` 四图界面预览，并提供 `scripts/bump-version.mjs` 一键同步版本号。

## [0.1.1] - 2027-01-01

### 新增
- 暴露近似实时上下文占用 `usage.contextTokens`（`last.totalTokens`），与累计会话消耗 `usage.total` 区分。
- 补充 10 项高负载与长会话边界回归测试。

### 修复
- 为 `CodexAppServerClient` 补齐 `child.stdin` 异步 `error` 监听，防止子进程异常退出撞上写入时带崩 MCP Server。
- 修复长回复截断倒挂（12k 摘要 vs 4k 历史）：为 `info(action="read")` 增加 `fullReply` 参数支持读取完整回复。
- 加固 `control(action="compact")` 生命周期（拒绝活动任务线程、自动恢复未加载线程、确定性等待压缩完成或失败回报）。
- 阻止瞬态 `willRetry: true` 泄露为终态 `lastError`；拒绝非 `custom` 目标携带 `instructions` 的 `review` 调用；分离实时额度推送与完整拉取 TTL；收紧单次等待上限至 `0–150s`。

## [0.1.0] - 2027-01-01

### 新增
- 初始开源版本：基于单长驻 `codex app-server --stdio` 的 Google Antigravity 原生 MCP 插件（支持 Windows 与 macOS），全仓统一 `hip-agy-codex`。
- 复用本机 `codex login` 与 `~/.codex/config.toml`，跨平台自动探测二进制路径。
- 暴露 6 个去重 MCP 工具（`info` / `chat` / `review` / `control` / `respond` / `settings`）与零上下文占用的 `app` 专用面板工具。
- 支持跨会话复用、按 `threadId` 继承 `cwd` 续聊、分叉与同线程 `thread/inject_items` 热注入追加提示词。
- Flexoki 自适应深浅色可视化面板、5h/周双额度条与 `5%/10%/20%` 低额度提醒、SHA-256 校验静态清单自动更新与 GitHub Release 发版工作流。
