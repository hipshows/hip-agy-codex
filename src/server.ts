import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { RootsListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { DEFAULT_GUARDRAILS, DEFAULT_SKILL_MD, readSkillMarkdown, resetSkillMarkdown, saveSkillMarkdown } from "./config.js";
import { CodexBridgeService } from "./service.js";
import { applyUpdate, checkForUpdate, readPluginMeta } from "./update.js";

const SETTINGS_APP_URI = "ui://hip-agy-codex/settings.html";
const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function readSettingsAppHtml(): Promise<string> {
  const override = process.env.HIP_AGY_CODEX_APP_HTML;
  const candidates = [
    override,
    path.join(__dirname, "settings-app.html"),
    path.resolve(__dirname, "../dist/settings-app.html"),
  ].filter((p): p is string => Boolean(p));

  for (const filePath of candidates) {
    try {
      return await fs.promises.readFile(filePath, "utf8");
    } catch {
      /* 尝试下一路径 */
    }
  }
  return "<!doctype html><html><body><p>settings-app.html 未找到，请先运行 npm run build。</p></body></html>";
}

function toPanelMonitorPayload<T extends { usage: { byThread?: unknown; projects?: unknown; recent: unknown[] } }>(
  monitor: T | null,
  includeRecent = true
) {
  if (!monitor) return null;
  const { byThread: _bt, projects: _pr, ...restUsage } = monitor.usage;
  return {
    ...monitor,
    usage: {
      ...restUsage,
      recent: includeRecent ? restUsage.recent : [],
    },
  };
}

function toTextResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  };
}

function toErrorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: JSON.stringify({ error: message }) }],
  };
}

const service = new CodexBridgeService();
const pluginMeta = readPluginMeta();

const server = new McpServer({
  name: "hip-agy-codex",
  version: pluginMeta.version,
});

let rootsSyncSeq = 0;
async function syncHostRoots(): Promise<void> {
  try {
    const caps = server.server.getClientCapabilities();
    if (!caps?.roots) return;
    const seq = ++rootsSyncSeq;
    const res = await server.server.listRoots();
    if (seq !== rootsSyncSeq) return;
    const cwds: string[] = [];
    for (const r of res?.roots ?? []) {
      const uri = typeof r?.uri === "string" ? r.uri : "";
      if (!uri) continue;
      if (uri.startsWith("file://")) {
        try {
          cwds.push(fileURLToPath(uri));
        } catch {
          /* 忽略异常 URI */
        }
      } else if (!uri.includes("://")) {
        cwds.push(uri);
      }
    }
    service.setHostRoots(cwds);
  } catch {
    /* 宿主未启用 roots/list 时静默回退 */
  }
}

server.server.oninitialized = () => {
  void syncHostRoots();
};
server.server.setNotificationHandler(RootsListChangedNotificationSchema, () => {
  void syncHostRoots();
});

// ---------------------------------------------------------------------------
// 1. info：查询模型清单、登录/限额、历史线程、读取对话记录、当前热配置
// ---------------------------------------------------------------------------
server.registerTool(
  "info",
  {
    title: "Codex info",
    description: "Query models/efforts, quota/usage, account, local threads, thread history, or hot config & guardrails.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      action: z.enum(["models", "quota", "account", "threads", "read", "config"]),
      cwd: z.string().optional(),
      searchTerm: z.string().optional(),
      archived: z.boolean().optional(),
      limit: z.number().int().min(1).max(50).optional(),
      threadId: z.string().optional(),
      lastTurns: z.number().int().min(1).max(20).optional(),
      fullReply: z.boolean().optional(),
      includeHidden: z.boolean().optional(),
    },
  },
  async (args) => {
    try {
      if (args.action === "models") {
        const models = (await service.getModels({ includeHidden: args.includeHidden })).map((m) => ({
          id: m.id,
          ...(m.isDefault ? { default: true } : {}),
          defaultEffort: m.defaultEffort,
          efforts: m.efforts,
          ...(m.tiers.length > 0 ? { tiers: m.tiers } : {}),
        }));
        return toTextResult({ models });
      }
      if (args.action === "quota") {
        return toTextResult(await service.getQuota({ includeUsageHistory: true, forceRefresh: true }));
      }
      if (args.action === "account") {
        return toTextResult(await service.getAccount());
      }
      if (args.action === "threads") {
        const threads = await service.listThreads({
          cwd: args.cwd,
          searchTerm: args.searchTerm,
          archived: args.archived,
          limit: args.limit,
        });
        return toTextResult({ threads });
      }
      if (args.action === "read") {
        if (!args.threadId) throw new Error("action='read' 需要提供 threadId");
        return toTextResult(await service.readThread(args.threadId, args.lastTurns, args.fullReply));
      }
      const cfg = service.configStore.load();
      const liveDefaults = service.client.isRunning() ? await service.getCodexLiveConfig().catch(() => null) : null;
      const usingDefaultGuardrails = cfg.guardrailsText === DEFAULT_GUARDRAILS;
      return toTextResult({
        configPath: service.configStore.configPath,
        config: cfg,
        usingDefaultGuardrails,
        ...(liveDefaults ? { liveDefaults } : {}),
        ...(!usingDefaultGuardrails ? { defaultGuardrails: DEFAULT_GUARDRAILS } : {}),
      });
    } catch (err) {
      return toErrorResult(err);
    }
  }
);

// ---------------------------------------------------------------------------
// 2. chat：新建会话 / 精准续聊 / 分叉，支持按轮热切模型、档位、审批、沙盒
// ---------------------------------------------------------------------------
server.registerTool(
  "chat",
  {
    title: "Codex chat",
    description: "Start, resume (threadId), or fork (forkFrom) a Codex thread. Unset fields inherit hot panel defaults.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      prompt: z.string().min(1),
      cwd: z.string().optional(),
      threadId: z.string().optional(),
      forkFrom: z.string().optional(),
      model: z.string().optional(),
      effort: z.string().optional(),
      verbosity: z.enum(["low", "medium", "high"]).optional(),
      serviceTier: z.enum(["default", "priority"]).optional(),
      sandbox: z.enum(["read-only", "workspace-write", "danger-full-access"]).optional(),
      approvalPolicy: z.enum(["on-request", "never", "untrusted"]).optional(),
      approvalsReviewer: z.enum(["auto_review", "user"]).optional(),
      developerInstructions: z.string().optional(),
      disableGuardrails: z.boolean().optional(),
      ignoreQuotaGuard: z.boolean().optional(),
      waitSeconds: z.number().min(0).max(150).optional(),
    },
  },
  async (args) => {
    try {
      return toTextResult(await service.chat(args));
    } catch (err) {
      return toErrorResult(err);
    }
  }
);

// ---------------------------------------------------------------------------
// 3. review：Codex 原生只读代码评审
// ---------------------------------------------------------------------------
server.registerTool(
  "review",
  {
    title: "Codex review",
    description: "Run native read-only Codex code review (uncommitted, baseBranch, commit, or custom).",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      cwd: z.string().optional(),
      threadId: z.string().optional(),
      target: z.enum(["uncommitted", "baseBranch", "commit", "custom"]).optional(),
      baseBranch: z.string().optional(),
      commitSha: z.string().optional(),
      commitTitle: z.string().optional(),
      instructions: z.string().optional(),
      model: z.string().optional(),
      effort: z.string().optional(),
      verbosity: z.enum(["low", "medium", "high"]).optional(),
      ignoreQuotaGuard: z.boolean().optional(),
      waitSeconds: z.number().min(0).max(150).optional(),
    },
  },
  async (args) => {
    try {
      return toTextResult(await service.review(args));
    } catch (err) {
      return toErrorResult(err);
    }
  }
);

// ---------------------------------------------------------------------------
// 4. control：线程控制 + 配置与追加提示词热更新
// ---------------------------------------------------------------------------
const configPatchSchema = z.object({
  model: z.string().optional(),
  effort: z.string().optional(),
  verbosity: z.enum(["low", "medium", "high"]).optional(),
  serviceTier: z.enum(["default", "priority"]).optional(),
  sandbox: z.enum(["read-only", "workspace-write", "danger-full-access"]).optional(),
  approvalPolicy: z.enum(["on-request", "never", "untrusted"]).optional(),
  approvalsReviewer: z.enum(["auto_review", "user"]).optional(),
  guardrailsEnabled: z.boolean().optional(),
  guardrailsText: z.string().optional(),
  quotaGuardEnabled: z.boolean().optional(),
  quotaGuardMode: z.enum(["warn", "block"]).optional(),
  quota5hMinRemainingPercent: z.number().int().min(0).max(99).optional(),
  quotaWeeklyMinRemainingPercent: z.number().int().min(0).max(99).optional(),
  defaultWaitSeconds: z.number().min(0).max(150).optional(),
  closeThreadAction: z.enum(["keep", "archive", "delete"]).optional(),
  autoUpdate: z.boolean().optional(),
});

server.registerTool(
  "control",
  {
    title: "Codex control",
    description:
      "Manage threads (status/wait/steer/interrupt/compact/revert/close/archive/delete; close follows panel keep/archive/delete policy) or hot-update config & guardrails (config_set/reset_guardrails).",
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      action: z.enum([
        "status",
        "wait",
        "steer",
        "interrupt",
        "compact",
        "revert",
        "close",
        "archive",
        "delete",
        "config_set",
        "reset_guardrails",
      ]),
      threadId: z.string().optional(),
      threadIds: z.array(z.string()).optional(),
      waitMode: z.enum(["all", "any"]).optional(),
      waitSeconds: z.number().min(0).max(150).optional(),
      steerText: z.string().optional(),
      beforeTurnId: z.string().optional(),
      config: configPatchSchema.optional(),
    },
  },
  async (args) => {
    try {
      return toTextResult(await service.control(args));
    } catch (err) {
      return toErrorResult(err);
    }
  }
);

// ---------------------------------------------------------------------------
// 5. respond：响应审批或反问
// ---------------------------------------------------------------------------
server.registerTool(
  "respond",
  {
    title: "Codex respond",
    description: "Approve/decline a pending Codex request or answer user input.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      requestId: z.string().optional(),
      threadId: z.string().optional(),
      decision: z.enum(["accept", "acceptForSession", "decline", "cancel"]).optional(),
      answer: z.string().optional(),
      answers: z.record(z.array(z.string())).optional(),
      waitSeconds: z.number().min(0).max(150).optional(),
    },
  },
  async (args) => {
    try {
      return toTextResult(await service.respond(args));
    } catch (err) {
      return toErrorResult(err);
    }
  }
);

// ---------------------------------------------------------------------------
// 6. settings：打开可视化配置面板（侧边栏 + 全局入口）
// ---------------------------------------------------------------------------
server.registerTool(
  "settings",
  {
    title: "hip-agy-codex",
    description: "Open hip-agy-codex visual settings panel.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {},
    _meta: {
      ui: { resourceUri: SETTINGS_APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "hip-agy-codex", hideFloatingComposer: true },
          { type: "global", title: "hip-agy-codex" },
        ],
      },
    },
  },
  async () => {
    // 毫秒级返回本地快照，剔除面板未用大字段，避免打开面板时同步起子进程/查外网导致卡在「正在加载」
    const state = service.getPanelStateFast();
    const monitor = toPanelMonitorPayload(
      service.getMonitorStateFast({ limit: 200, pluginOnly: true, activeThreadsOnly: true }),
      true
    );
    return {
      content: [
        {
          type: "text" as const,
          text: `hip-agy-codex 面板已打开（模型: ${state.config.model || "默认"}, 深度: ${state.config.effort || "默认"}, 审批: ${state.config.approvalsReviewer}）。`,
        },
      ],
      structuredContent: {
        ...state,
        monitor,
      } as unknown as Record<string, unknown>,
    };
  }
);

// ---------------------------------------------------------------------------
// App-only 面板专用工具（visibility: ["app"]，对反重力模型完全隐藏，0 Token 消耗）
// ---------------------------------------------------------------------------
server.registerTool(
  "app_get_settings",
  {
    title: "Get panel state",
    description: "App-only: fetch live Codex account, models, hot config, and usage monitor.",
    inputSchema: {
      includeRecent: z.boolean().optional(),
      currentOnly: z.boolean().optional(),
      project: z.string().optional(),
      cwd: z.string().optional(),
      sinceTs: z.number().nonnegative().optional(),
      activeThreadsOnly: z.boolean().optional(),
      pluginOnly: z.boolean().optional(),
      lightweight: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async (args) => {
    const includeRecent = args?.includeRecent !== false;
    // 先确保单长驻 app-server 握手就绪，再把账号/模型查询与线程列表彻底并行，缩短冷启动过渡时长
    const connectError = await service.ensureConnected().then(
      () => undefined,
      (err) => err instanceof Error ? err.message : String(err)
    );
    const scope = {
      limit: includeRecent ? 200 : 1,
      currentOnly: Boolean(args?.currentOnly),
      project: args?.project,
      cwd: args?.cwd,
      sinceTs: args?.sinceTs,
      activeThreadsOnly: Boolean(args?.activeThreadsOnly),
      pluginOnly: Boolean(args?.pluginOnly),
    };
    const [state, rawMonitor] = await Promise.all([
      service.getPanelState({ lightweight: Boolean(args?.lightweight), connectError }),
      connectError !== undefined
        ? service.getMonitorStateFast(scope)
        : service.getMonitorState(scope).catch(() => null),
    ]);
    const monitor = toPanelMonitorPayload(rawMonitor, includeRecent);
    return {
      content: [{ type: "text" as const, text: "ok" }],
      structuredContent: {
        ...state,
        ...(monitor ? { monitor } : {}),
      } as unknown as Record<string, unknown>,
    };
  }
);

server.registerTool(
  "app_get_monitor",
  {
    title: "Get usage & thread monitor",
    description: "App-only: fetch usage stats by model/thread, recent turn metrics, and active thread locks.",
    inputSchema: {
      threadId: z.string().optional(),
      project: z.string().optional(),
      cwd: z.string().optional(),
      currentOnly: z.boolean().optional(),
      model: z.string().optional(),
      sinceTs: z.number().nonnegative().optional(),
      activeThreadsOnly: z.boolean().optional(),
      pluginOnly: z.boolean().optional(),
      limit: z.number().int().min(1).max(200).optional(),
      includeRecent: z.boolean().optional(),
      recentOnly: z.boolean().optional(),
      includeQuotaCache: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async (args) => {
    try {
      if (args?.recentOnly && args.threadId) {
        let filterProject = args.project === "__all__" ? undefined : args.project;
        let filterCwd = args.project === "__all__" ? undefined : args.cwd;
        if (args.currentOnly && !filterCwd && !filterProject && args.project !== "__all__") {
          const resolved = service.resolveWorkspaceScope();
          filterCwd = resolved.cwd ?? undefined;
          filterProject = resolved.project ?? undefined;
        }
        const recent = service.ledger.recentFiltered({
          threadId: args.threadId,
          project: filterProject,
          cwd: filterCwd,
          model: args.model,
          sinceTs: args.sinceTs,
          limit: args.limit ?? 200,
        });
        return {
          content: [{ type: "text" as const, text: "ok" }],
          structuredContent: { usage: { recent } },
        };
      }
      const includeRecent = args?.includeRecent !== false;
      const rawMonitor = await service.getMonitorState({
        threadId: args?.threadId,
        project: args?.project,
        cwd: args?.cwd,
        currentOnly: Boolean(args?.currentOnly),
        model: args?.model,
        sinceTs: args?.sinceTs,
        activeThreadsOnly: Boolean(args?.activeThreadsOnly),
        pluginOnly: Boolean(args?.pluginOnly),
        limit: includeRecent ? (args?.limit ?? 80) : 1,
      });
      const monitor = toPanelMonitorPayload(rawMonitor, includeRecent);
      const cachedQuota = args?.includeQuotaCache ? service.getQuotaCachedSnapshot() : null;
      return {
        content: [{ type: "text" as const, text: "ok" }],
        structuredContent: {
          ...(monitor as unknown as Record<string, unknown>),
          ...(cachedQuota ? { quota: cachedQuota } : {}),
        },
      };
    } catch (err) {
      return toErrorResult(err);
    }
  }
);

server.registerTool(
  "app_manage_thread",
  {
    title: "Manage Codex thread",
    description: "App-only: close (release lock), archive, or delete a Codex thread from panel UI.",
    inputSchema: {
      action: z.enum(["close", "archive", "delete"]),
      threadId: z.string().optional(),
      threadIds: z.array(z.string()).optional(),
      includeRecent: z.boolean().optional(),
      currentOnly: z.boolean().optional(),
      project: z.string().optional(),
      cwd: z.string().optional(),
      sinceTs: z.number().nonnegative().optional(),
      activeThreadsOnly: z.boolean().optional(),
      pluginOnly: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async (args) => {
    try {
      const includeRecent = args?.includeRecent !== false;
      const res = await service.manageThread(args);
      const rawMonitor = await service
        .getMonitorState({
          limit: includeRecent ? 200 : 1,
          currentOnly: Boolean(args?.currentOnly),
          project: args?.project,
          cwd: args?.cwd,
          sinceTs: args?.sinceTs,
          activeThreadsOnly: Boolean(args?.activeThreadsOnly),
          pluginOnly: Boolean(args?.pluginOnly),
        })
        .catch(() => null);
      const monitor = toPanelMonitorPayload(rawMonitor, includeRecent);
      return {
        content: [{ type: "text" as const, text: "ok" }],
        structuredContent: {
          ...res,
          ...(monitor ? { monitor } : {}),
        } as unknown as Record<string, unknown>,
      };
    } catch (err) {
      return toErrorResult(err);
    }
  }
);

server.registerTool(
  "app_clear_usage",
  {
    title: "Clear local usage ledger",
    description: "App-only: clear local plugin usage statistics without touching Codex thread history.",
    inputSchema: {
      sinceTs: z.number().nonnegative().optional(),
      pluginOnly: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async (args) => {
    try {
      const { cleared } = service.ledger.clear();
      const rawMonitor = await service
        .getMonitorState({
          limit: 1,
          sinceTs: args?.sinceTs,
          pluginOnly: args?.pluginOnly !== false,
        })
        .catch(() => service.getMonitorStateFast({ limit: 1, sinceTs: args?.sinceTs, pluginOnly: args?.pluginOnly !== false }));
      const monitor = toPanelMonitorPayload(rawMonitor, false);
      return {
        content: [{ type: "text" as const, text: "cleared" }],
        structuredContent: {
          ok: true,
          cleared,
          ...(monitor ? { monitor } : {}),
        } as unknown as Record<string, unknown>,
      };
    } catch (err) {
      return toErrorResult(err);
    }
  }
);

server.registerTool(
  "app_save_settings",
  {
    title: "Save hot settings",
    description: "App-only: persist hip-agy-codex config with instant hot reload.",
    inputSchema: {
      model: z.string().optional(),
      effort: z.string().optional(),
      verbosity: z.enum(["low", "medium", "high"]).optional(),
      serviceTier: z.enum(["default", "priority"]).optional(),
      sandbox: z.enum(["read-only", "workspace-write", "danger-full-access"]).optional(),
      approvalPolicy: z.enum(["on-request", "never", "untrusted"]).optional(),
      approvalsReviewer: z.enum(["auto_review", "user"]).optional(),
      guardrailsEnabled: z.boolean().optional(),
      guardrailsText: z.string().optional(),
      quotaGuardEnabled: z.boolean().optional(),
      quotaGuardMode: z.enum(["warn", "block"]).optional(),
      quota5hMinRemainingPercent: z.number().int().min(0).max(99).optional(),
      quotaWeeklyMinRemainingPercent: z.number().int().min(0).max(99).optional(),
      defaultWaitSeconds: z.number().min(0).max(150).optional(),
      closeThreadAction: z.enum(["keep", "archive", "delete"]).optional(),
      skillText: z.string().optional(),
      autoUpdate: z.boolean().optional(),
      codexBin: z.string().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async (args) => {
    try {
      const { skillText, ...configPatch } = args;
      // 先写入插件目录的 SKILL.md，避免文件写入失败时 config.json 已部分生效
      const savedSkill = skillText !== undefined ? saveSkillMarkdown(skillText) : readSkillMarkdown();
      const nextPatch =
        skillText !== undefined
          ? { ...configPatch, skillCustomized: savedSkill.text !== DEFAULT_SKILL_MD }
          : configPatch;
      const saved = service.configStore.save(nextPatch);
      return {
        content: [{ type: "text" as const, text: "saved" }],
        structuredContent: {
          ok: true,
          config: saved,
          configPath: service.configStore.configPath,
          skillText: savedSkill.text,
          skillPath: savedSkill.path,
        },
      };
    } catch (err) {
      return toErrorResult(err);
    }
  }
);

server.registerTool(
  "app_reset_guardrails",
  {
    title: "Reset default guardrails",
    description: "App-only: reset Codex developerInstructions to built-in concise Chinese rules.",
    inputSchema: {},
    _meta: { ui: { visibility: ["app"] } },
  },
  async () => {
    const saved = service.configStore.resetGuardrails();
    return {
      content: [{ type: "text" as const, text: "reset" }],
      structuredContent: { ok: true, config: saved },
    };
  }
);

server.registerTool(
  "app_reset_skill",
  {
    title: "Reset default SKILL.md",
    description: "App-only: reset local SKILL.md to built-in Chinese guide.",
    inputSchema: {},
    _meta: { ui: { visibility: ["app"] } },
  },
  async () => {
    try {
      const saved = resetSkillMarkdown();
      service.configStore.save({ skillCustomized: false });
      return {
        content: [{ type: "text" as const, text: "reset" }],
        structuredContent: { ok: true, skillText: saved.text, skillPath: saved.path },
      };
    } catch (err) {
      return toErrorResult(err);
    }
  }
);

server.registerTool(
  "app_check_update",
  {
    title: "Check release update",
    description: "App-only: check latest GitHub Release (6h cache, rate-limit-free manifest).",
    inputSchema: {
      force: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async (args) => {
    const result = await checkForUpdate({
      force: Boolean(args?.force),
      dataDir: service.configStore.dataDir,
    });
    return {
      content: [{ type: "text" as const, text: result.ok ? "ok" : result.error || "error" }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  }
);

server.registerTool(
  "app_apply_update",
  {
    title: "Apply release update",
    description: "App-only: download verified release bundle, apply atomically with rollback, and trigger MCP reload.",
    inputSchema: {
      force: z.boolean().optional(),
      isAuto: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async (args) => {
    const isAuto = Boolean(args?.isAuto);
    const force = Boolean(args?.force);
    // 存在运行中或待审批任务时，禁止执行更新重载（force 仅用于版本重装，不可绕过任务保护）
    if (service.state.hasActiveWork()) {
      if (isAuto) {
        return {
          content: [{ type: "text" as const, text: "skipped_active_work" }],
          structuredContent: {
            ok: true,
            skipped: true,
            reason: "active_tasks",
            previousVersion: readPluginMeta().version,
            updatedVersion: null,
            updatedFiles: [],
            reloadScheduled: false,
          },
        };
      }
      return {
        content: [{ type: "text" as const, text: "blocked_active_work" }],
        structuredContent: {
          ok: false,
          error: "当前有运行中或待审批的 Codex 任务，请等任务结束后再更新",
          previousVersion: readPluginMeta().version,
          updatedVersion: null,
          updatedFiles: [],
          reloadScheduled: false,
        },
      };
    }
    const result = await applyUpdate({
      force,
      isAuto,
      dataDir: service.configStore.dataDir,
      canApplyNow: () => !service.state.hasActiveWork(),
    });
    const out =
      result.skipped && service.state.hasActiveWork()
        ? { ...result, reason: "active_tasks" }
        : result;
    return {
      content: [{ type: "text" as const, text: out.ok ? (out.skipped ? "skipped_active_work" : "updated") : out.error || "error" }],
      structuredContent: out as unknown as Record<string, unknown>,
    };
  }
);

// ---------------------------------------------------------------------------
// MCP App HTML 资源注册
// ---------------------------------------------------------------------------
server.registerResource(
  "hip-agy-codex-settings",
  SETTINGS_APP_URI,
  {
    title: "hip-agy-codex Settings UI",
    mimeType: "text/html;profile=mcp-app",
    _meta: {
      ui: { prefersBorder: false },
    },
  },
  async () => ({
    contents: [
      {
        uri: SETTINGS_APP_URI,
        mimeType: "text/html;profile=mcp-app",
        text: await readSettingsAppHtml(),
      },
    ],
  })
);

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  service.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.stdin.on("end", shutdown);
process.stdin.on("close", shutdown);
process.stdout.on("error", (err) => {
  const code = (err as NodeJS.ErrnoException)?.code;
  if (code === "EPIPE" || code === "ERR_STREAM_DESTROYED") {
    shutdown();
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
