---
name: hip-agy-codex
description: 通过本机 MCP 调用 Codex/GPT（Codex、ChatGPT、GPT、Astra、Sol、Terra、Luna）。
---

# hip-agy-codex

直接调 `hip-agy-codex_mcp`（勿用终端 `codex exec`）：
- `info`：`models|quota|account|threads|read|config`
- `chat`：新建 / `threadId` 续聊 / `forkFrom` 分叉
- `review`：只读评审（`uncommitted|baseBranch|commit|custom`）
- `control`：`status|wait|steer|interrupt|compact|revert|close|archive|delete|config_set|reset_guardrails`
- `respond`：审批（须传 `decision`）或回复反问
- `settings`：打开面板

说明：
1. 模型/深度/审批/沙盒/等待等默认继承面板与本机配置，无需重复传参；需按轮指定或切换模型/深度时，先调 `info(models)` 确认有效 ID 与 `efforts` 后传入。
2. 返回 `inProgress` 表示后台仍在运行，可继续 `control(wait)` 等待；若长时间无进展或卡住，用 `control(steer/interrupt)` 干预或中断。
3. 对话不再使用时调用 `control(close)` 释放收尾。
