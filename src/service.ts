import { CodexAppServerClient } from "./app-server.js";
import { cwdEquals, detectCodexVersion, normalizeCwd } from "./codex-path.js";
import {
  buildEffectiveDeveloperInstructions,
  clampWaitSeconds,
  ConfigStore,
  DEFAULT_GUARDRAILS,
  toSandboxPolicy,
  type ApprovalPolicy,
  type ApprovalsReviewer,
  type CodexControlConfig,
  type OutputVerbosity,
  type SandboxMode,
  type ServiceTier,
} from "./config.js";
import { ThreadStateManager } from "./state.js";
import { readPluginMeta } from "./update.js";

export interface EnvironmentCheckItem {
  key: string;
  label: string;
  ok: boolean;
  value: string;
  hint?: string;
  tooltip?: string;
}

export interface CompactModelInfo {
  id: string;
  displayName: string;
  isDefault: boolean;
  defaultEffort: string;
  efforts: string[];
  tiers: string[];
  description?: string;
}

export interface CodexLiveConfig {
  model: string | null;
  effort: string | null;
  verbosity: string | null;
  serviceTier: string | null;
  approvalPolicy: string | null;
  approvalsReviewer: string | null;
  sandbox: string | null;
}

export interface QuotaWindowInfo {
  key: string;
  label: string;
  windowMins: number | null;
  usedPercent: number;
  remainingPercent: number;
  resetsAt?: string;
  resetsIn?: string;
}

export interface QuotaAlert {
  triggered: boolean;
  mode: "warn" | "block";
  windows: Array<{
    key: string;
    label: string;
    remainingPercent: number;
    usedPercent: number;
    thresholdPercent: number;
    resetsIn?: string;
  }>;
  message: string;
}

export interface QuotaSnapshot {
  planType?: string;
  ordinaryUsageAllowed?: boolean | null;
  limitReached?: string | null;
  windows: QuotaWindowInfo[];
  credits?: {
    hasCredits: boolean;
    unlimited: boolean;
    balance?: string | null;
  };
  todayTokens?: number | null;
  lifetimeTokens?: number | null;
  sessionTokens: { input: number; cached: number; output: number; total: number };
  quotaGuard: {
    enabled: boolean;
    mode: "warn" | "block";
    threshold5h: number;
    thresholdWeekly: number;
  };
  quotaAlert?: QuotaAlert;
}

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

function asStr(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function labelRateWindow(windowMins: number | null, slot: "primary" | "secondary"): { key: string; label: string } {
  if (typeof windowMins === "number" && windowMins > 0) {
    if (windowMins >= 9900 && windowMins <= 10300) return { key: "weekly", label: "周额度" };
    if (windowMins >= 285 && windowMins <= 315) return { key: "5h", label: "5 小时额度" };
    if (windowMins >= 1440 && windowMins % 1440 === 0) {
      const days = windowMins / 1440;
      return { key: `${days}d`, label: `${days} 天额度` };
    }
    if (windowMins >= 60 && windowMins % 60 === 0) {
      const hours = windowMins / 60;
      return { key: `${hours}h`, label: `${hours} 小时额度` };
    }
    return { key: `${windowMins}m`, label: `${windowMins} 分钟额度` };
  }
  return slot === "primary" ? { key: "primary", label: "当前额度" } : { key: "secondary", label: "周额度" };
}

function formatDurationUntil(epochSec: number): string {
  const diffSec = Math.max(0, Math.round(epochSec - Date.now() / 1000));
  if (diffSec < 60) return "即将重置";
  const mins = Math.floor(diffSec / 60);
  const hours = Math.floor(mins / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) {
    const remHours = hours % 24;
    return remHours > 0 ? `${days}天${remHours}小时后` : `${days}天后`;
  }
  if (hours > 0) {
    const remMins = mins % 60;
    return remMins > 0 ? `${hours}小时${remMins}分后` : `${hours}小时后`;
  }
  return `${mins}分钟后`;
}

function parseRateWindow(win: unknown, slot: "primary" | "secondary"): QuotaWindowInfo | null {
  if (!win || typeof win !== "object") return null;
  const w = win as Record<string, unknown>;
  const usedRaw = Number(w.usedPercent);
  if (!Number.isFinite(usedRaw)) return null;
  const usedPercent = Math.max(0, Math.min(100, Math.round(usedRaw)));
  const remainingPercent = Math.max(0, 100 - usedPercent);
  const windowMins = typeof w.windowDurationMins === "number" ? w.windowDurationMins : null;
  const { key, label } = labelRateWindow(windowMins, slot);
  const resetsAtSec = typeof w.resetsAt === "number" ? w.resetsAt : null;

  return {
    key,
    label,
    windowMins,
    usedPercent,
    remainingPercent,
    ...(resetsAtSec ? { resetsAt: new Date(resetsAtSec * 1000).toISOString(), resetsIn: formatDurationUntil(resetsAtSec) } : {}),
  };
}

function parseQuotaWindows(rateLimitsObj: Record<string, unknown>): QuotaWindowInfo[] {
  const list: QuotaWindowInfo[] = [];
  const p = parseRateWindow(rateLimitsObj.primary, "primary");
  const s = parseRateWindow(rateLimitsObj.secondary, "secondary");
  if (p) list.push(p);
  if (s) list.push(s);
  // 若同时有 5h 和周额度，按窗口从短到长排列（5 小时额度在前，周额度在后）
  list.sort((a, b) => (a.windowMins ?? 1e9) - (b.windowMins ?? 1e9));
  return list;
}

function thresholdForWindow(w: QuotaWindowInfo, cfg: CodexControlConfig): number {
  if (!cfg.quotaGuardEnabled) return 0;
  if (w.key === "5h" || (w.windowMins !== null && w.windowMins <= 720)) {
    return cfg.quota5hMinRemainingPercent;
  }
  return cfg.quotaWeeklyMinRemainingPercent;
}

function evaluateQuotaAlert(
  windows: QuotaWindowInfo[],
  cfg: CodexControlConfig,
  ordinaryUsageAllowed?: boolean | null
): QuotaAlert | undefined {
  if (ordinaryUsageAllowed === false) {
    return {
      triggered: true,
      mode: cfg.quotaGuardMode,
      windows: windows.map((w) => ({
        key: w.key,
        label: w.label,
        remainingPercent: w.remainingPercent,
        usedPercent: w.usedPercent,
        thresholdPercent: thresholdForWindow(w, cfg),
        ...(w.resetsIn ? { resetsIn: w.resetsIn } : {}),
      })),
      message: "Codex 普通额度已耗尽，请主 Agent 决定暂停委派或提示用户。",
    };
  }
  if (!cfg.quotaGuardEnabled) return undefined;

  const hit: QuotaAlert["windows"] = [];
  for (const w of windows) {
    const th = thresholdForWindow(w, cfg);
    if (th > 0 && w.remainingPercent <= th) {
      hit.push({
        key: w.key,
        label: w.label,
        remainingPercent: w.remainingPercent,
        usedPercent: w.usedPercent,
        thresholdPercent: th,
        ...(w.resetsIn ? { resetsIn: w.resetsIn } : {}),
      });
    }
  }
  if (hit.length === 0) return undefined;

  const desc = hit
    .map((h) => `${h.label}剩余 ${h.remainingPercent}%（阈值 ${h.thresholdPercent}%${h.resetsIn ? `，${h.resetsIn}重置` : ""}）`)
    .join("；");
  return {
    triggered: true,
    mode: cfg.quotaGuardMode,
    windows: hit,
    message:
      cfg.quotaGuardMode === "block"
        ? `低额度拦截：${desc}。已阻止发起新轮次（可传 ignoreQuotaGuard=true 强制放行）。`
        : `低额度提醒：${desc}。请主 Agent 评估是否切轻量模型、自行接手或暂停委派。`,
  };
}

const FULL_RATE_LIMITS_TTL_MS = 15_000;

export class CodexBridgeService {
  readonly configStore: ConfigStore;
  readonly state: ThreadStateManager;
  readonly client: CodexAppServerClient;
  private lastRateLimitsRaw: Record<string, unknown> | null = null;
  private lastOrdinaryUsageAllowed: boolean | null = null;
  private lastRateLimitsAt = 0;
  private lastFullRateLimitsAt = 0;

  constructor(configStore?: ConfigStore) {
    this.configStore = configStore ?? new ConfigStore();
    this.state = new ThreadStateManager({
      onRateLimitsUpdate: (rl) => this.handleLiveRateLimits(rl),
    });
    this.client = new CodexAppServerClient({
      onNotification: (method, params) => this.state.handleNotification(method, params),
      onServerRequest: (id, method, params) => this.state.handleServerRequest(this.client, id, method, params),
      onDisconnect: (reason) => this.state.onDisconnect(reason),
    });
  }

  close(): void {
    this.client.close();
  }

  private handleLiveRateLimits(rl: Record<string, unknown>): void {
    // 仅刷新最新额度缓存，绝不半路硬中断正在运行的任务，交由主 Agent 看到 quotaAlert 后自主决策
    this.lastRateLimitsRaw = rl;
    this.lastRateLimitsAt = Date.now();
  }

  private getCachedQuotaAlert(cfg: CodexControlConfig): QuotaAlert | undefined {
    if (!this.lastRateLimitsRaw) return undefined;
    const allowed =
      Date.now() - this.lastFullRateLimitsAt < FULL_RATE_LIMITS_TTL_MS ? this.lastOrdinaryUsageAllowed : null;
    return evaluateQuotaAlert(parseQuotaWindows(this.lastRateLimitsRaw), cfg, allowed);
  }

  private async rpc<T = Record<string, unknown>>(method: string, params?: unknown, timeoutMs = 60_000): Promise<T> {
    const cfg = this.configStore.load();
    return this.client.request<T>(method, params, {
      timeoutMs,
      explicitBin: cfg.codexBin || undefined,
    });
  }

  async getModels(opts?: { includeHidden?: boolean; modelProvider?: string }): Promise<CompactModelInfo[]> {
    const res = await this.rpc<{ data?: Array<Record<string, unknown>> }>("model/list", {
      includeHidden: Boolean(opts?.includeHidden),
      ...(opts?.modelProvider ? { modelProvider: opts.modelProvider } : {}),
      limit: 100,
    });

    const items = Array.isArray(res.data) ? res.data : [];
    const models: CompactModelInfo[] = [];
    for (const m of items) {
      if (!opts?.includeHidden && m.hidden === true) continue;
      const effortsRaw = Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : [];
      const efforts = effortsRaw
        .map((e) => {
          if (typeof e === "string") return e;
          const obj = asObj(e);
          return asStr(obj.reasoningEffort) || asStr(obj.effort);
        })
        .filter(Boolean);
      const tiersRaw = Array.isArray(m.serviceTiers) ? m.serviceTiers : [];
      const tiers = tiersRaw.map((t) => (typeof t === "string" ? t : asStr(asObj(t).id))).filter(Boolean);

      models.push({
        id: asStr(m.model) || asStr(m.id),
        displayName: asStr(m.displayName) || asStr(m.id),
        isDefault: Boolean(m.isDefault),
        defaultEffort: asStr(m.defaultReasoningEffort),
        efforts,
        tiers,
        ...(asStr(m.description) ? { description: asStr(m.description).slice(0, 100) } : {}),
      });
    }
    return models;
  }

  async getQuota(opts?: { includeUsageHistory?: boolean; forceRefresh?: boolean }): Promise<QuotaSnapshot> {
    const cfg = this.configStore.load();
    let rlRes: Record<string, unknown> | null = null;
    const cacheFresh =
      !opts?.forceRefresh && this.lastRateLimitsRaw && Date.now() - this.lastFullRateLimitsAt < FULL_RATE_LIMITS_TTL_MS;

    if (cacheFresh) {
      rlRes = {
        rateLimits: this.lastRateLimitsRaw,
        ...(this.lastOrdinaryUsageAllowed !== null ? { ordinaryUsageAllowed: this.lastOrdinaryUsageAllowed } : {}),
      };
    } else {
      rlRes = await this.rpc<Record<string, unknown>>("account/rateLimits/read", {}).catch(() => null);
      if (rlRes && rlRes.rateLimits && typeof rlRes.rateLimits === "object") {
        this.lastRateLimitsRaw = rlRes.rateLimits as Record<string, unknown>;
        this.lastOrdinaryUsageAllowed =
          typeof rlRes.ordinaryUsageAllowed === "boolean" ? rlRes.ordinaryUsageAllowed : null;
        this.lastRateLimitsAt = Date.now();
        this.lastFullRateLimitsAt = this.lastRateLimitsAt;
      }
    }

    const rl = asObj(rlRes?.rateLimits);
    const windows = parseQuotaWindows(rl);
    const ordinaryUsageAllowed =
      typeof rlRes?.ordinaryUsageAllowed === "boolean" ? rlRes.ordinaryUsageAllowed : null;
    const limitReached = asStr(rl.rateLimitReachedType) || null;
    const quotaAlert = evaluateQuotaAlert(windows, cfg, ordinaryUsageAllowed);

    let todayTokens: number | null = null;
    let lifetimeTokens: number | null = null;
    if (opts?.includeUsageHistory !== false) {
      const usageRes = await this.rpc<Record<string, unknown>>("account/usage/read", {}).catch(() => null);
      if (usageRes) {
        const summary = asObj(usageRes.summary);
        if (typeof summary.lifetimeTokens === "number") lifetimeTokens = summary.lifetimeTokens;
        const buckets = Array.isArray(usageRes.dailyUsageBuckets)
          ? (usageRes.dailyUsageBuckets as Array<Record<string, unknown>>)
          : [];
        if (buckets.length > 0) {
          const lastBucket = buckets[buckets.length - 1];
          if (typeof lastBucket?.tokens === "number") todayTokens = lastBucket.tokens;
        }
      }
    }

    const creditsRaw = rl.credits && typeof rl.credits === "object" ? asObj(rl.credits) : null;
    const credits = creditsRaw
      ? {
          hasCredits: Boolean(creditsRaw.hasCredits),
          unlimited: Boolean(creditsRaw.unlimited),
          balance: asStr(creditsRaw.balance) || null,
        }
      : undefined;

    return {
      planType: asStr(rl.planType) || undefined,
      ordinaryUsageAllowed,
      ...(limitReached ? { limitReached } : {}),
      windows,
      ...(credits ? { credits } : {}),
      ...(todayTokens !== null ? { todayTokens } : {}),
      ...(lifetimeTokens !== null ? { lifetimeTokens } : {}),
      sessionTokens: this.state.getSessionTokenTotals(),
      quotaGuard: {
        enabled: cfg.quotaGuardEnabled,
        mode: cfg.quotaGuardMode,
        threshold5h: cfg.quota5hMinRemainingPercent,
        thresholdWeekly: cfg.quotaWeeklyMinRemainingPercent,
      },
      ...(quotaAlert ? { quotaAlert } : {}),
    };
  }

  private async evaluateQuotaBeforeRun(
    cfg: CodexControlConfig,
    ignoreQuotaGuard?: boolean
  ): Promise<Record<string, unknown> | undefined> {
    if (ignoreQuotaGuard || !cfg.quotaGuardEnabled) return;
    const quota = await this.getQuota({ includeUsageHistory: false, forceRefresh: false });
    if (!quota.quotaAlert?.triggered || cfg.quotaGuardMode !== "block") return;
    return {
      status: "blocked_by_quota",
      error: quota.quotaAlert.message,
      quotaAlert: quota.quotaAlert,
    };
  }

  async getAccount(): Promise<Record<string, unknown>> {
    const cfg = this.configStore.load();
    const versionInfo = detectCodexVersion(cfg.codexBin || undefined);
    const [accRes, quota] = await Promise.all([
      this.rpc<Record<string, unknown>>("account/read", { refreshToken: false }),
      this.getQuota({ includeUsageHistory: true, forceRefresh: true }),
    ]);

    const account = asObj(accRes.account);
    const out: Record<string, unknown> = {
      codexVersion: versionInfo.version,
      binarySource: versionInfo.binary,
      loggedIn: Boolean(accRes.account),
      accountType: asStr(account.type) || (accRes.account ? "authenticated" : "none"),
    };
    if (asStr(account.email)) out.email = asStr(account.email);
    if (asStr(account.planType) || quota.planType) out.planType = asStr(account.planType) || quota.planType;
    out.quota = quota;
    return out;
  }

  async listThreads(opts?: {
    cwd?: string;
    searchTerm?: string;
    archived?: boolean;
    limit?: number;
  }): Promise<Array<Record<string, unknown>>> {
    const limit = Math.max(1, Math.min(50, opts?.limit ?? 10));
    const normCwd = opts?.cwd ? normalizeCwd(opts.cwd) : undefined;

    const query = async (cwdFilter?: string) => {
      const res = await this.rpc<{ data?: Array<Record<string, unknown>> }>("thread/list", {
        limit: cwdFilter ? limit : Math.max(limit, 30),
        ...(cwdFilter ? { cwd: cwdFilter } : {}),
        ...(opts?.searchTerm ? { searchTerm: opts.searchTerm } : {}),
        ...(opts?.archived !== undefined ? { archived: opts.archived } : {}),
        sortKey: "updated_at",
      });
      return Array.isArray(res.data) ? res.data : [];
    };

    let rows = await query(normCwd);
    // Windows 下若因盘符大小写差异按 cwd 未命中，回退拉取后做大小写无关匹配
    if (normCwd && rows.length === 0 && process.platform === "win32") {
      const broader = await query(undefined);
      rows = broader.filter((t) => cwdEquals(asStr(t.cwd), normCwd)).slice(0, limit);
    }

    return rows.slice(0, limit).map((t) => {
      const statusObj = asObj(t.status);
      const updatedSec = typeof t.updatedAt === "number" ? t.updatedAt : null;
      return {
        threadId: asStr(t.id),
        title: (asStr(t.name) || asStr(t.preview) || "").replace(/\s+/g, " ").slice(0, 100),
        cwd: asStr(t.cwd),
        status: asStr(statusObj.type) || asStr(t.status) || "idle",
        updatedAt: updatedSec ? new Date(updatedSec * 1000).toISOString() : undefined,
      };
    });
  }

  async readThread(threadId: string, lastTurns = 4, fullReply = false): Promise<Record<string, unknown>> {
    const res = await this.rpc<{ thread?: Record<string, unknown> }>("thread/read", {
      threadId,
      includeTurns: true,
    });
    const thread = asObj(res.thread);
    const turns = Array.isArray(thread.turns) ? (thread.turns as Array<Record<string, unknown>>) : [];
    const sliced = turns.slice(-Math.max(1, Math.min(20, lastTurns)));

    const compactTurns = sliced.map((turn) => {
      const items = Array.isArray(turn.items) ? (turn.items as Array<Record<string, unknown>>) : [];
      let userText = "";
      let replyText = "";
      const files = new Set<string>();

      for (const it of items) {
        const type = asStr(it.type);
        if (type === "userMessage" && Array.isArray(it.content)) {
          const texts = (it.content as Array<Record<string, unknown>>)
            .filter((c) => c?.type === "text" && typeof c.text === "string")
            .map((c) => String(c.text));
          if (texts.length) userText = texts.join("\n").slice(0, 600);
        } else if (type === "agentMessage" && typeof it.text === "string" && it.text.trim()) {
          replyText = it.text;
        } else if (type === "exitedReviewMode" && typeof it.review === "string" && it.review.trim()) {
          replyText = it.review;
        } else if (type === "fileChange" && Array.isArray(it.changes)) {
          for (const c of it.changes as Array<Record<string, unknown>>) {
            if (asStr(c?.path)) files.add(asStr(c.path));
          }
        }
      }

      return {
        turnId: asStr(turn.id),
        status: asStr(turn.status),
        user: userText,
        reply: !fullReply && replyText.length > 4000 ? `${replyText.slice(0, 4000)}...[已截断]` : replyText,
        ...(files.size > 0 ? { changedFiles: [...files] } : {}),
      };
    });

    return {
      threadId: asStr(thread.id) || threadId,
      title: asStr(thread.name) || asStr(thread.preview).slice(0, 100),
      cwd: asStr(thread.cwd),
      totalTurns: turns.length,
      turns: compactTurns,
    };
  }

  /**
   * 同步发送对话/任务：每次调用实时热读配置，支持额度自动熔断、新会话、已有会话热切模型/档位/审批/提示词与分叉。
   */
  async chat(opts: {
    prompt: string;
    cwd?: string;
    threadId?: string;
    forkFrom?: string;
    model?: string;
    effort?: string;
    verbosity?: OutputVerbosity;
    serviceTier?: ServiceTier;
    sandbox?: SandboxMode;
    approvalPolicy?: ApprovalPolicy;
    approvalsReviewer?: ApprovalsReviewer;
    developerInstructions?: string;
    disableGuardrails?: boolean;
    ignoreQuotaGuard?: boolean;
    waitSeconds?: number;
  }): Promise<Record<string, unknown>> {
    const cfg = this.configStore.load();
    const blocked = await this.evaluateQuotaBeforeRun(cfg, opts.ignoreQuotaGuard);
    if (blocked) return blocked;

    const explicitCwd = opts.cwd?.trim() ? normalizeCwd(opts.cwd.trim()) : undefined;
    const effectiveModel = (opts.model ?? cfg.model).trim() || undefined;
    const effectiveEffort = (opts.effort ?? cfg.effort).trim() || undefined;
    const effectiveVerbosity: OutputVerbosity = opts.verbosity ?? cfg.verbosity;
    const effectiveTier: ServiceTier = opts.serviceTier ?? cfg.serviceTier;
    const effectiveSandbox: SandboxMode = opts.sandbox ?? cfg.sandbox;
    const effectiveApprovalPolicy: ApprovalPolicy = opts.approvalPolicy ?? cfg.approvalPolicy;
    const effectiveReviewer: ApprovalsReviewer = opts.approvalsReviewer ?? cfg.approvalsReviewer;
    const waitSeconds = clampWaitSeconds(opts.waitSeconds, cfg.defaultWaitSeconds);

    const devInstr = buildEffectiveDeveloperInstructions(cfg, {
      developerInstructions: opts.developerInstructions,
      disableGuardrails: opts.disableGuardrails,
    });

    let activeThreadId = opts.threadId?.trim() || "";
    let effectiveCwd = explicitCwd;
    let guardrailsHotReloaded = false;

    if (opts.forkFrom?.trim()) {
      const forkSourceId = opts.forkFrom.trim();
      const forkRes = await this.rpc<Record<string, unknown>>("thread/fork", {
        threadId: forkSourceId,
        ...(explicitCwd ? { cwd: explicitCwd } : {}),
        ...(effectiveModel ? { model: effectiveModel } : {}),
        config: { model_verbosity: effectiveVerbosity },
        sandbox: effectiveSandbox,
        approvalPolicy: effectiveApprovalPolicy,
        approvalsReviewer: effectiveReviewer,
        ...(effectiveTier === "priority" ? { serviceTier: "priority" } : {}),
        ...(devInstr.text !== null ? { developerInstructions: devInstr.text } : {}),
        excludeTurns: true,
      });
      const threadObj = asObj(forkRes.thread);
      activeThreadId = asStr(threadObj.id);
      if (!activeThreadId) throw new Error("thread/fork 未返回有效 threadId");
      effectiveCwd =
        explicitCwd ||
        (asStr(threadObj.cwd) ? normalizeCwd(asStr(threadObj.cwd)) : undefined) ||
        this.state.get(forkSourceId)?.cwd ||
        normalizeCwd(process.cwd());
      this.state.getOrCreate(activeThreadId, {
        cwd: effectiveCwd,
        model: asStr(forkRes.model) || effectiveModel || "",
        effort: effectiveEffort ?? null,
        serviceTier: effectiveTier,
        loaded: true,
        appliedGuardrailsHash: devInstr.hash,
      });
    } else if (activeThreadId) {
      const existing = this.state.get(activeThreadId);
      const needsResume = !existing?.loaded;
      const guardrailsChanged = existing?.loaded && existing.appliedGuardrailsHash !== devInstr.hash;

      if (needsResume) {
        const resumeRes = await this.rpc<Record<string, unknown>>("thread/resume", {
          threadId: activeThreadId,
          ...(explicitCwd ? { cwd: explicitCwd } : {}),
          ...(effectiveModel ? { model: effectiveModel } : {}),
          config: { model_verbosity: effectiveVerbosity },
          sandbox: effectiveSandbox,
          approvalPolicy: effectiveApprovalPolicy,
          approvalsReviewer: effectiveReviewer,
          ...(effectiveTier === "priority" ? { serviceTier: "priority" } : {}),
          excludeTurns: true,
        });
        const resumedThread = asObj(resumeRes.thread);
        const resumedCwd = asStr(resumedThread.cwd) || asStr(resumeRes.cwd);
        effectiveCwd =
          explicitCwd ||
          (resumedCwd ? normalizeCwd(resumedCwd) : undefined) ||
          existing?.cwd ||
          normalizeCwd(process.cwd());
        this.state.getOrCreate(activeThreadId, {
          cwd: effectiveCwd,
          model: asStr(resumeRes.model) || effectiveModel || existing?.model || "",
          effort: effectiveEffort ?? existing?.effort ?? null,
          serviceTier: effectiveTier,
          loaded: true,
        });
      } else {
        effectiveCwd = explicitCwd || existing?.cwd || normalizeCwd(process.cwd());
      }

      const shouldInject =
        (needsResume && devInstr.text !== null) ||
        Boolean(guardrailsChanged);

      if (shouldInject) {
        const injectText = devInstr.text
          ? `Updated developer instructions (supersede any earlier custom developer instructions in this thread):\n${devInstr.text}`
          : "Updated developer instructions: previous custom developer guardrails are disabled; follow default Codex behavior and user requests.";
        await this.rpc("thread/inject_items", {
          threadId: activeThreadId,
          items: [
            {
              type: "message",
              role: "developer",
              content: [{ type: "input_text", text: injectText }],
            },
          ],
        });
        guardrailsHotReloaded = true;
      }

      this.state.getOrCreate(activeThreadId, {
        cwd: effectiveCwd,
        loaded: true,
        appliedGuardrailsHash: devInstr.hash,
      });
    } else {
      effectiveCwd = explicitCwd || normalizeCwd(process.cwd());
      const startRes = await this.rpc<Record<string, unknown>>("thread/start", {
        cwd: effectiveCwd,
        ...(effectiveModel ? { model: effectiveModel } : {}),
        config: { model_verbosity: effectiveVerbosity },
        sandbox: effectiveSandbox,
        approvalPolicy: effectiveApprovalPolicy,
        approvalsReviewer: effectiveReviewer,
        ...(effectiveTier === "priority" ? { serviceTier: "priority" } : {}),
        ...(devInstr.text !== null ? { developerInstructions: devInstr.text } : {}),
      });
      const threadObj = asObj(startRes.thread);
      activeThreadId = asStr(threadObj.id);
      if (!activeThreadId) throw new Error("thread/start 未返回有效 threadId");
      this.state.getOrCreate(activeThreadId, {
        cwd: effectiveCwd,
        model: asStr(startRes.model) || effectiveModel || "",
        effort: effectiveEffort ?? null,
        serviceTier: effectiveTier,
        loaded: true,
        appliedGuardrailsHash: devInstr.hash,
      });
    }

    const turnParams: Record<string, unknown> = {
      threadId: activeThreadId,
      input: [{ type: "text", text: opts.prompt }],
      cwd: effectiveCwd,
      approvalPolicy: effectiveApprovalPolicy,
      approvalsReviewer: effectiveReviewer,
      sandboxPolicy: toSandboxPolicy(effectiveSandbox, effectiveCwd),
      serviceTier: effectiveTier === "priority" ? "priority" : null,
      serviceTierForTurn: effectiveTier === "priority" ? "priority" : "default",
    };
    if (effectiveModel) turnParams.model = effectiveModel;
    if (effectiveEffort) turnParams.effort = effectiveEffort;

    const turnRes = await this.rpc<{ turn?: Record<string, unknown> }>("turn/start", turnParams);
    const turnId = asStr(asObj(turnRes.turn).id) || "pending";
    const st = this.state.getOrCreate(activeThreadId, { loaded: true });
    if (effectiveModel) st.model = effectiveModel;
    if (effectiveEffort) st.effort = effectiveEffort;
    st.serviceTier = effectiveTier;
    this.state.markTurnStarting(activeThreadId, turnId);

    await this.state.waitFor([activeThreadId], "all", waitSeconds);
    const summary = this.state.buildSummary(activeThreadId);
    if (guardrailsHotReloaded) {
      summary.guardrailsHotReloaded = true;
    }
    const postAlert = this.getCachedQuotaAlert(cfg);
    if (postAlert) {
      summary.quotaAlert = postAlert;
    }
    return summary;
  }

  async review(opts: {
    cwd?: string;
    threadId?: string;
    target?: "uncommitted" | "baseBranch" | "commit" | "custom";
    baseBranch?: string;
    commitSha?: string;
    commitTitle?: string;
    instructions?: string;
    model?: string;
    effort?: string;
    verbosity?: OutputVerbosity;
    ignoreQuotaGuard?: boolean;
    waitSeconds?: number;
  }): Promise<Record<string, unknown>> {
    const instructions = opts.instructions?.trim();
    const mode =
      opts.target ?? (opts.commitSha ? "commit" : opts.baseBranch ? "baseBranch" : instructions ? "custom" : "uncommitted");
    if (instructions && mode !== "custom") {
      throw new Error('instructions 仅支持 target="custom" 的评审');
    }
    let reviewTarget: Record<string, unknown>;
    if (mode === "baseBranch") {
      if (!opts.baseBranch) throw new Error("baseBranch 评审模式必须提供 baseBranch");
      reviewTarget = { type: "baseBranch", branch: opts.baseBranch };
    } else if (mode === "commit") {
      if (!opts.commitSha) throw new Error("commit 评审模式必须提供 commitSha");
      reviewTarget = { type: "commit", sha: opts.commitSha, ...(opts.commitTitle ? { title: opts.commitTitle } : {}) };
    } else if (mode === "custom") {
      if (!instructions) throw new Error("custom 评审模式必须提供 instructions");
      reviewTarget = { type: "custom", instructions: opts.instructions };
    } else {
      reviewTarget = { type: "uncommittedChanges" };
    }

    const cfg = this.configStore.load();
    const blocked = await this.evaluateQuotaBeforeRun(cfg, opts.ignoreQuotaGuard);
    if (blocked) return blocked;

    const explicitCwd = opts.cwd?.trim() ? normalizeCwd(opts.cwd.trim()) : undefined;
    const explicitModel = opts.model?.trim() || undefined;
    const explicitEffort = opts.effort?.trim() || undefined;
    const effectiveModel = (explicitModel ?? cfg.model).trim() || undefined;
    const effectiveEffort = (explicitEffort ?? cfg.effort).trim() || undefined;
    const effectiveVerbosity: OutputVerbosity = opts.verbosity ?? cfg.verbosity;
    const reviewConfig: Record<string, unknown> = {
      model_verbosity: effectiveVerbosity,
      ...(effectiveEffort ? { model_reasoning_effort: effectiveEffort } : {}),
    };
    const waitSeconds = clampWaitSeconds(opts.waitSeconds, cfg.defaultWaitSeconds);
    const devInstr = buildEffectiveDeveloperInstructions(cfg);

    let activeThreadId = opts.threadId?.trim() || "";
    if (!activeThreadId) {
      const effectiveCwd = explicitCwd || normalizeCwd(process.cwd());
      const startRes = await this.rpc<Record<string, unknown>>("thread/start", {
        cwd: effectiveCwd,
        ...(effectiveModel ? { model: effectiveModel } : {}),
        config: reviewConfig,
        sandbox: "read-only",
        approvalPolicy: "never",
        approvalsReviewer: cfg.approvalsReviewer,
        ...(devInstr.text !== null ? { developerInstructions: devInstr.text } : {}),
      });
      activeThreadId = asStr(asObj(startRes.thread).id);
      if (!activeThreadId) throw new Error("为 review 创建线程失败");
      this.state.getOrCreate(activeThreadId, {
        cwd: effectiveCwd,
        model: asStr(startRes.model) || effectiveModel || "",
        effort: effectiveEffort ?? null,
        loaded: true,
        appliedGuardrailsHash: devInstr.hash,
      });
    } else {
      const existing = this.state.get(activeThreadId);
      if (explicitModel && existing?.loaded && existing.model !== explicitModel) {
        throw new Error(`已有线程评审不支持覆盖 model (${explicitModel})，请省略 threadId 发起独立评审`);
      }
      if (explicitEffort && existing?.loaded && existing.effort !== explicitEffort) {
        throw new Error(`已有线程评审不支持覆盖 effort (${explicitEffort})，请省略 threadId 发起独立评审`);
      }
      if (explicitCwd && existing?.cwd && !cwdEquals(existing.cwd, explicitCwd)) {
        throw new Error(`已有线程评审不支持切换 cwd (${explicitCwd})，请省略 threadId 发起独立评审`);
      }
      if (!existing?.loaded) {
        const resumeRes = await this.rpc<Record<string, unknown>>("thread/resume", {
          threadId: activeThreadId,
          ...(explicitCwd ? { cwd: explicitCwd } : {}),
          ...(explicitModel ? { model: explicitModel } : {}),
          config: reviewConfig,
          sandbox: "read-only",
          excludeTurns: true,
        });
        const resumedThread = asObj(resumeRes.thread);
        const resumedCwd = asStr(resumedThread.cwd) || asStr(resumeRes.cwd);
        this.state.getOrCreate(activeThreadId, {
          cwd: explicitCwd || (resumedCwd ? normalizeCwd(resumedCwd) : existing?.cwd || ""),
          model: asStr(resumeRes.model) || explicitModel || existing?.model || "",
          effort: explicitEffort ?? existing?.effort ?? null,
          loaded: true,
        });
      }
    }

    const revRes = await this.rpc<{ turn?: Record<string, unknown>; reviewThreadId?: string }>("review/start", {
      threadId: activeThreadId,
      delivery: "inline",
      target: reviewTarget,
    });
    const revThreadId = asStr(revRes.reviewThreadId) || activeThreadId;
    const turnId = asStr(asObj(revRes.turn).id) || "review";
    this.state.markTurnStarting(revThreadId, turnId);

    await this.state.waitFor([revThreadId], "all", waitSeconds);
    const summary = this.state.buildSummary(revThreadId);
    const postAlert = this.getCachedQuotaAlert(cfg);
    if (postAlert) {
      summary.quotaAlert = postAlert;
    }
    return summary;
  }

  async control(opts: {
    action:
      | "status"
      | "wait"
      | "steer"
      | "interrupt"
      | "compact"
      | "revert"
      | "archive"
      | "config_set"
      | "reset_guardrails";
    threadId?: string;
    threadIds?: string[];
    waitMode?: "all" | "any";
    waitSeconds?: number;
    steerText?: string;
    beforeTurnId?: string;
    config?: Partial<CodexControlConfig>;
  }): Promise<Record<string, unknown>> {
    if (opts.action === "config_set") {
      if (!opts.config || typeof opts.config !== "object" || Object.keys(opts.config).length === 0) {
        throw new Error("action='config_set' 需要提供 config 变更字段");
      }
      const saved = this.configStore.save(opts.config);
      return {
        ok: true,
        configPath: this.configStore.configPath,
        config: saved,
      };
    }

    if (opts.action === "reset_guardrails") {
      const saved = this.configStore.resetGuardrails();
      return {
        ok: true,
        configPath: this.configStore.configPath,
        config: saved,
      };
    }

    const cfg = this.configStore.load();

    if (opts.action === "status") {
      if (opts.threadId) {
        return this.state.buildSummary(opts.threadId);
      }
      const ids = opts.threadIds?.length ? opts.threadIds : this.state.listTracked().map((t) => t.threadId);
      return {
        appServerRunning: this.client.isRunning(),
        threads: ids.map((id) => this.state.buildSummary(id, 1500)),
      };
    }

    if (opts.action === "wait") {
      const ids = opts.threadIds?.length
        ? opts.threadIds
        : opts.threadId
          ? [opts.threadId]
          : this.state.listTracked().filter((t) => t.status === "inProgress").map((t) => t.threadId);
      if (ids.length === 0) {
        return { settled: true, threads: [] };
      }
      const waitSeconds = clampWaitSeconds(opts.waitSeconds, cfg.defaultWaitSeconds);
      const settled = await this.state.waitFor(ids, opts.waitMode ?? "all", waitSeconds);
      const alert = this.getCachedQuotaAlert(cfg);
      return {
        settled,
        threads: ids.map((id) => this.state.buildSummary(id)),
        ...(alert ? { quotaAlert: alert } : {}),
      };
    }

    const threadId = opts.threadId?.trim();
    if (!threadId) throw new Error(`action='${opts.action}' 需要提供 threadId`);

    if (opts.action === "steer") {
      const st = this.state.get(threadId);
      if (!st?.activeTurnId) throw new Error(`线程 ${threadId} 当前没有运行中的轮次，可直接用 chat 发新一轮`);
      if (!opts.steerText?.trim()) throw new Error("steer 必须提供 steerText");
      const res = await this.rpc("turn/steer", {
        threadId,
        expectedTurnId: st.activeTurnId,
        input: [{ type: "text", text: opts.steerText.trim() }],
      });
      return { ok: true, threadId, turnId: st.activeTurnId, result: res };
    }

    if (opts.action === "interrupt") {
      const st = this.state.get(threadId);
      const turnId = st?.activeTurnId ?? st?.lastTurnId;
      if (!turnId) throw new Error(`线程 ${threadId} 没有可中断的轮次`);
      await this.rpc("turn/interrupt", { threadId, turnId });
      await this.state.waitFor([threadId], "all", 10);
      return this.state.buildSummary(threadId);
    }

    if (opts.action === "compact") {
      let st = this.state.get(threadId);
      if (st && this.state.hasActiveWork(st)) throw new Error(`线程 ${threadId} 有活动任务或待处理请求，无法压缩`);
      if (!st?.loaded) {
        const res = await this.rpc("thread/resume", { threadId, excludeTurns: true });
        st = this.state.getOrCreate(threadId, {
          loaded: true,
          cwd: asStr(asObj(res.thread).cwd) || asStr(res.cwd),
          model: asStr(res.model),
        });
      }
      const waitSeconds = clampWaitSeconds(opts.waitSeconds, cfg.defaultWaitSeconds);
      const waiter = waitSeconds > 0 ? this.state.waitForNextCompletion(threadId, waitSeconds) : null;
      try {
        await this.rpc("thread/compact/start", { threadId });
      } catch (err) {
        waiter?.cancel();
        throw err;
      }
      const settled = waiter ? await waiter.promise : false;
      return {
        ok: true,
        threadId,
        action: "compact",
        settled,
        status: st.status,
        ...(st.status === "failed" && st.lastError ? { error: st.lastError } : {}),
      };
    }

    if (opts.action === "revert") {
      if (!opts.beforeTurnId) throw new Error("revert 需要提供 beforeTurnId");
      if (!this.state.get(threadId)?.loaded) {
        await this.rpc("thread/resume", { threadId, excludeTurns: true });
        this.state.getOrCreate(threadId, { loaded: true });
      }
      await this.rpc("thread/revert", { threadId, beforeTurnId: opts.beforeTurnId });
      this.state.clearTurnSummary(threadId);
      return { ok: true, threadId, revertedBeforeTurnId: opts.beforeTurnId };
    }

    if (opts.action === "archive") {
      await this.rpc("thread/archive", { threadId });
      const st = this.state.get(threadId);
      if (st) st.loaded = false;
      return { ok: true, threadId, archived: true };
    }

    throw new Error(`不支持的控制动作: ${String(opts.action)}`);
  }

  async respond(opts: {
    requestId?: string;
    threadId?: string;
    decision?: "accept" | "acceptForSession" | "decline" | "cancel";
    answer?: string;
    answers?: Record<string, string[]>;
    waitSeconds?: number;
  }): Promise<Record<string, unknown>> {
    const req = this.state.respondPending(this.client, opts);
    const waitSeconds = clampWaitSeconds(opts.waitSeconds, 60);
    if (waitSeconds > 0) {
      await this.state.waitFor([req.threadId], "all", waitSeconds);
    }
    return {
      respondedRequestId: req.requestId,
      ...this.state.buildSummary(req.threadId),
    };
  }

  async getCodexLiveConfig(): Promise<CodexLiveConfig> {
    const res = await this.rpc<{ config?: Record<string, unknown> }>("config/read", {
      includeLayers: false,
    }).catch(() => null);
    const c = asObj(res?.config);
    return {
      model: asStr(c.model) || null,
      effort: asStr(c.model_reasoning_effort) || null,
      verbosity: asStr(c.model_verbosity) || null,
      serviceTier: asStr(c.service_tier) || null,
      approvalPolicy: typeof c.approval_policy === "string" ? c.approval_policy : null,
      approvalsReviewer: asStr(c.approvals_reviewer) || null,
      sandbox: asStr(c.sandbox_mode) || null,
    };
  }

  async getPanelState(): Promise<{
    pluginVersion: string;
    platform: string;
    config: CodexControlConfig;
    codexLiveConfig: CodexLiveConfig | null;
    configPath: string;
    defaultGuardrails: string;
    version: ReturnType<typeof detectCodexVersion>;
    environment: EnvironmentCheckItem[];
    account: Record<string, unknown> | null;
    models: CompactModelInfo[];
    error: string | null;
  }> {
    const config = this.configStore.load();
    const version = detectCodexVersion(config.codexBin || undefined);
    let account: Record<string, unknown> | null = null;
    let models: CompactModelInfo[] = [];
    let codexLiveConfig: CodexLiveConfig | null = null;
    let error: string | null = null;

    try {
      [account, models, codexLiveConfig] = await Promise.all([
        this.getAccount(),
        this.getModels(),
        this.getCodexLiveConfig(),
      ]);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }

    const nodeMajor = Number(process.versions.node.split(".")[0] || 0);
    const nodeOk = nodeMajor >= 20;
    const cliVerClean = version.version ? version.version.replace(/^codex-cli\s+/i, "") : "";
    const loggedIn = Boolean(account && (account as { loggedIn?: boolean }).loggedIn);
    const appServerOk = !error && this.client.isRunning();

    const environment: EnvironmentCheckItem[] = [
      {
        key: "node",
        label: "Node.js",
        ok: nodeOk,
        value: `v${process.versions.node}`,
        hint: nodeOk ? undefined : "建议升级至 Node.js 20+",
      },
      {
        key: "cli",
        label: "Codex CLI",
        ok: version.available,
        value: version.available ? `v${cliVerClean || "已安装"}` : "未检测到",
        ...(version.available
          ? { tooltip: version.resolvedPath }
          : { hint: "请运行：npm install -g @openai/codex" }),
      },
      {
        key: "auth",
        label: "登录状态",
        ok: loggedIn,
        value: loggedIn ? "已复用系统登录" : "未登录",
        ...(loggedIn ? {} : { hint: "请在终端运行：codex login" }),
      },
      {
        key: "app-server",
        label: "App-Server 引擎",
        ok: appServerOk,
        value: appServerOk ? `已连通 · ${models.length} 个模型` : "未连通",
        ...(appServerOk ? {} : { hint: error || "请检查 Codex CLI 安装" }),
      },
    ];

    const platform = process.platform === "win32" ? "Windows" : process.platform === "darwin" ? "macOS" : process.platform;
    const meta = readPluginMeta();

    return {
      pluginVersion: meta.version,
      platform,
      config,
      codexLiveConfig,
      configPath: this.configStore.configPath,
      defaultGuardrails: DEFAULT_GUARDRAILS,
      version,
      environment,
      account,
      models,
      error,
    };
  }
}
