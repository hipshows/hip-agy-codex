import os from "node:os";
import path from "node:path";
import { CodexAppServerClient } from "./app-server.js";
import { cwdEquals, detectCodexVersionAsync, normalizeCwd } from "./codex-path.js";
import {
  buildEffectiveDeveloperInstructions,
  clampWaitSeconds,
  ConfigStore,
  DEFAULT_GUARDRAILS,
  DEFAULT_SKILL_MD,
  readSkillMarkdown,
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
import { extractProjectName, matchesScope, projectKey, UsageLedger, type UsageLedgerSummary } from "./usage-ledger.js";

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
  rateLimitsFailed?: boolean;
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

function isLikelyProjectCwd(rawCwd: string): boolean {
  const norm = normalizeCwd(rawCwd);
  if (!norm) return false;
  const parsed = path.parse(norm);
  if (norm === parsed.root || norm === parsed.root.replace(/[\\/]+$/, "")) return false;
  const home = normalizeCwd(os.homedir());
  if (home && cwdEquals(norm, home)) return false;
  const lower = norm.toLowerCase().replace(/\\/g, "/");
  if (
    lower.includes("/.gemini/config/plugins/") ||
    lower.includes("/antigravity/") ||
    lower.includes("/appdata/") ||
    lower.includes("/program files") ||
    lower.startsWith("c:/windows") ||
    lower.startsWith("/applications/") ||
    lower.startsWith("/system/") ||
    lower.startsWith("/usr/")
  ) {
    return false;
  }
  return true;
}

function extractEffortFromRpc(res: Record<string, unknown>): string | null {
  return asStr(res.reasoningEffort) || null;
}

const FULL_RATE_LIMITS_TTL_MS = 15_000;

type CodexVersionInfo = Awaited<ReturnType<typeof detectCodexVersionAsync>>;

export class CodexBridgeService {
  readonly configStore: ConfigStore;
  readonly ledger: UsageLedger;
  readonly state: ThreadStateManager;
  readonly client: CodexAppServerClient;
  private readonly runningPluginVersion = readPluginMeta().version;
  private lastRateLimitsRaw: Record<string, unknown> | null = null;
  private lastOrdinaryUsageAllowed: boolean | null = null;
  private lastRateLimitsAt = 0;
  private lastFullRateLimitsAt = 0;
  private cachedVersion: { bin: string; at: number; info: CodexVersionInfo } | null = null;
  private versionInFlight = new Map<string, Promise<CodexVersionInfo>>();
  private threadLocks = new Map<string, Promise<void>>();
  private hostRootCwds: string[] = [];
  private lastActiveCwd: string | null = null;
  private cachedPanelData: {
    at: number;
    account: Record<string, unknown> | null;
    models: CompactModelInfo[];
    codexLiveConfig: CodexLiveConfig | null;
    environment: EnvironmentCheckItem[];
    version: CodexVersionInfo;
  } | null = null;
  private cachedRemoteThreads: Array<{
    threadId: string;
    title: string;
    project: string;
    cwd: string;
    model: string;
    effort?: string;
    loaded: boolean;
    active: boolean;
    status: string;
    turns: number;
    totalTokens: number;
    totalDurationMs: number;
    avgTtftMs: number | null;
    cacheRate: number | null;
    avgTokPerSec: number | null;
    updatedAt: number;
  }> | null = null;

  constructor(configStore?: ConfigStore) {
    this.configStore = configStore ?? new ConfigStore();
    this.ledger = new UsageLedger(this.configStore.dataDir);
    this.state = new ThreadStateManager({
      onRateLimitsUpdate: (rl) => this.handleLiveRateLimits(rl),
      onTurnCompleted: (rec) => this.ledger.record(rec),
      onThreadDeleted: (threadId) => {
        if (this.cachedRemoteThreads) {
          this.cachedRemoteThreads = this.cachedRemoteThreads.filter((t) => t.threadId !== threadId);
        }
      },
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

  async ensureConnected(): Promise<void> {
    const cfg = this.configStore.load();
    await this.client.ensureConnected(cfg.codexBin || undefined);
  }

  setHostRoots(cwds: string[]): void {
    const unique: string[] = [];
    for (const raw of cwds) {
      const norm = normalizeCwd(raw);
      if (norm && !unique.some((u) => cwdEquals(u, norm))) {
        unique.push(norm);
      }
    }
    this.hostRootCwds = unique;
  }

  private noteActiveCwd(cwd?: string | null): void {
    if (!cwd || !cwd.trim()) return;
    const norm = normalizeCwd(cwd);
    if (norm) this.lastActiveCwd = norm;
  }

  resolveWorkspaceScope(): { cwd: string | null; project: string | null; source: "roots" | "recent" | "cwd" | "ledger" | "none" } {
    if (this.hostRootCwds.length === 1) {
      const cwd = this.hostRootCwds[0];
      return { cwd, project: extractProjectName(cwd), source: "roots" };
    }
    if (this.hostRootCwds.length > 1) {
      const matched = this.lastActiveCwd ? this.hostRootCwds.find((r) => cwdEquals(r, this.lastActiveCwd!)) : undefined;
      const cwd = matched || this.hostRootCwds[0];
      return { cwd, project: extractProjectName(cwd), source: "roots" };
    }
    if (this.lastActiveCwd) {
      return { cwd: this.lastActiveCwd, project: extractProjectName(this.lastActiveCwd), source: "recent" };
    }
    const procCwd = process.cwd();
    if (isLikelyProjectCwd(procCwd)) {
      const norm = normalizeCwd(procCwd);
      return { cwd: norm, project: extractProjectName(norm), source: "cwd" };
    }
    const ledgerCwd = this.ledger.latestCwd();
    if (ledgerCwd) {
      const norm = normalizeCwd(ledgerCwd);
      return { cwd: norm, project: extractProjectName(norm), source: "ledger" };
    }
    return { cwd: null, project: null, source: "none" };
  }

  /**
   * 纯内存读取最新额度快照（0 RPC、0 外网开销），供侧栏轻量自动刷新同步额度条。
   */
  getQuotaCachedSnapshot(): QuotaSnapshot | null {
    if (!this.lastRateLimitsRaw) return null;
    const cfg = this.configStore.load();
    const rl = asObj(this.lastRateLimitsRaw);
    const windows = parseQuotaWindows(rl);
    if (windows.length === 0) return null;
    const allowed =
      Date.now() - this.lastFullRateLimitsAt < FULL_RATE_LIMITS_TTL_MS ? this.lastOrdinaryUsageAllowed : null;
    const quotaAlert = evaluateQuotaAlert(windows, cfg, allowed);
    return {
      planType: asStr(rl.planType) || undefined,
      ordinaryUsageAllowed: allowed,
      windows,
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

  private async withThreadLock<T>(threadId: string, fn: () => Promise<T>): Promise<T> {
    const key = threadId.trim();
    if (!key) return fn();
    const prev = this.threadLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    this.threadLocks.set(key, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.threadLocks.get(key) === tail) {
        this.threadLocks.delete(key);
      }
    }
  }

  private async syncThreadGuardrails(
    threadId: string,
    devInstr: { text: string | null; hash: string }
  ): Promise<boolean> {
    const existing = this.state.get(threadId);
    const prevHash = existing?.appliedGuardrailsHash ?? null;
    const shouldInject = prevHash !== null ? prevHash !== devInstr.hash : devInstr.text !== null;
    if (shouldInject) {
      const injectText = devInstr.text
        ? `Updated developer instructions (supersede any earlier custom developer instructions in this thread):\n${devInstr.text}`
        : "Updated developer instructions: previous custom developer guardrails are disabled; follow default Codex behavior and user requests.";
      await this.rpc("thread/inject_items", {
        threadId,
        items: [
          {
            type: "message",
            role: "developer",
            content: [{ type: "input_text", text: injectText }],
          },
        ],
      });
    }
    this.state.getOrCreate(threadId, {
      loaded: true,
      appliedGuardrailsHash: devInstr.hash,
    });
    return shouldInject;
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
    let rateLimitsFailed = false;
    const cacheFresh =
      !opts?.forceRefresh && this.lastRateLimitsRaw && Date.now() - this.lastFullRateLimitsAt < FULL_RATE_LIMITS_TTL_MS;

    const rlStartedAt = Date.now();
    const rlPromise = cacheFresh
      ? Promise.resolve<Record<string, unknown>>({
          rateLimits: this.lastRateLimitsRaw,
          ...(this.lastOrdinaryUsageAllowed !== null ? { ordinaryUsageAllowed: this.lastOrdinaryUsageAllowed } : {}),
        })
      : this.rpc<Record<string, unknown>>("account/rateLimits/read", {})
          .then((res) => {
            if (res && res.rateLimits && typeof res.rateLimits === "object") {
              const now = Date.now();
              // 若请求在途期间已收到更新鲜的实时额度推送，不回写旧快照覆盖实时低额度
              if (this.lastRateLimitsAt <= rlStartedAt) {
                this.lastRateLimitsRaw = res.rateLimits as Record<string, unknown>;
                this.lastRateLimitsAt = now;
              }
              this.lastOrdinaryUsageAllowed =
                typeof res.ordinaryUsageAllowed === "boolean" ? res.ordinaryUsageAllowed : null;
              this.lastFullRateLimitsAt = now;
            }
            return res;
          })
          .catch(() => {
            rateLimitsFailed = true;
            return null;
          });

    const usagePromise =
      opts?.includeUsageHistory !== false
        ? this.rpc<Record<string, unknown>>("account/usage/read", {}).catch(() => null)
        : Promise.resolve(null);

    const [rlFetched, usageRes] = await Promise.all([rlPromise, usagePromise]);
    rlRes =
      !cacheFresh && this.lastRateLimitsRaw && this.lastRateLimitsAt > rlStartedAt
        ? {
            rateLimits: this.lastRateLimitsRaw,
            ...(this.lastOrdinaryUsageAllowed !== null ? { ordinaryUsageAllowed: this.lastOrdinaryUsageAllowed } : {}),
          }
        : rlFetched;

    const rl = asObj(rlRes?.rateLimits);
    const windows = parseQuotaWindows(rl);
    const ordinaryUsageAllowed =
      typeof rlRes?.ordinaryUsageAllowed === "boolean" ? rlRes.ordinaryUsageAllowed : null;
    const limitReached = asStr(rl.rateLimitReachedType) || null;
    const quotaAlert = evaluateQuotaAlert(windows, cfg, ordinaryUsageAllowed);

    let todayTokens: number | null = null;
    let lifetimeTokens: number | null = null;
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
      ...(rateLimitsFailed ? { rateLimitsFailed: true } : {}),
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
    if (cfg.quotaGuardMode !== "block") return;
    if (quota.quotaAlert?.triggered) {
      return {
        status: "blocked_by_quota",
        error: quota.quotaAlert.message,
        quotaAlert: quota.quotaAlert,
      };
    }
    if (quota.rateLimitsFailed) {
      return {
        status: "blocked_by_quota",
        error: "低额度拦截：无法读取 Codex 实时额度，已阻止发起新轮次（可传 ignoreQuotaGuard=true 强制放行）。",
      };
    }
  }

  private async getVersionCached(codexBin?: string, force = false): Promise<CodexVersionInfo> {
    const key = codexBin || "";
    const now = Date.now();
    if (!force && this.cachedVersion && this.cachedVersion.bin === key && now - this.cachedVersion.at < 300_000) {
      return this.cachedVersion.info;
    }
    const existing = this.versionInFlight.get(key);
    if (existing && !force) return existing;
    const p = detectCodexVersionAsync(codexBin || undefined)
      .then((info) => {
        this.cachedVersion = { bin: key, at: Date.now(), info };
        return info;
      })
      .finally(() => {
        if (this.versionInFlight.get(key) === p) {
          this.versionInFlight.delete(key);
        }
      });
    this.versionInFlight.set(key, p);
    return p;
  }

  async getAccount(opts?: { includeUsageHistory?: boolean; includeVersion?: boolean }): Promise<Record<string, unknown>> {
    const cfg = this.configStore.load();
    const versionPromise =
      opts?.includeVersion === false
        ? Promise.resolve(this.cachedVersion?.info ?? { available: true, version: null, binary: "PATH", resolvedPath: "" })
        : this.getVersionCached(cfg.codexBin);
    const [versionInfo, accRes, quota] = await Promise.all([
      versionPromise,
      this.rpc<Record<string, unknown>>("account/read", { refreshToken: false }),
      this.getQuota({ includeUsageHistory: opts?.includeUsageHistory !== false, forceRefresh: true }),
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
    if (normCwd) this.noteActiveCwd(normCwd);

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
    if (explicitCwd) this.noteActiveCwd(explicitCwd);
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

    const startChatTurn = async () => {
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
        this.noteActiveCwd(effectiveCwd);
        this.state.getOrCreate(activeThreadId, {
          cwd: effectiveCwd,
          model: asStr(forkRes.model) || effectiveModel || "",
          effort: effectiveEffort ?? extractEffortFromRpc(forkRes),
          serviceTier: effectiveTier,
          loaded: true,
          appliedGuardrailsHash: devInstr.hash,
        });
      } else if (activeThreadId) {
        const existing = this.state.get(activeThreadId);
        const needsResume = !existing?.loaded;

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
          this.noteActiveCwd(effectiveCwd);
          this.state.getOrCreate(activeThreadId, {
            cwd: effectiveCwd,
            model: asStr(resumeRes.model) || effectiveModel || existing?.model || "",
            effort: effectiveEffort ?? extractEffortFromRpc(resumeRes),
            serviceTier: effectiveTier,
            loaded: true,
          });
        } else {
          effectiveCwd = explicitCwd || existing?.cwd || normalizeCwd(process.cwd());
          this.noteActiveCwd(effectiveCwd);
        }

        guardrailsHotReloaded = await this.syncThreadGuardrails(activeThreadId, devInstr);
        this.state.getOrCreate(activeThreadId, { cwd: effectiveCwd, loaded: true });
      } else {
        effectiveCwd = explicitCwd || normalizeCwd(process.cwd());
        this.noteActiveCwd(effectiveCwd);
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
          effort: effectiveEffort ?? extractEffortFromRpc(startRes),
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
        sandboxPolicy: toSandboxPolicy(effectiveSandbox, effectiveCwd!),
        serviceTier: effectiveTier === "priority" ? "priority" : null,
        serviceTierForTurn: effectiveTier === "priority" ? "priority" : "default",
      };
      if (effectiveModel) turnParams.model = effectiveModel;
      if (effectiveEffort) turnParams.effort = effectiveEffort;

      const st = this.state.getOrCreate(activeThreadId, { loaded: true });
      const prevMeta = { model: st.model, effort: st.effort, serviceTier: st.serviceTier };
      // 在发 turn/start 前写入本轮模型与档位，防止极快完成时账本记成上一轮旧模型
      if (effectiveModel) st.model = effectiveModel;
      if (effectiveEffort) st.effort = effectiveEffort;
      st.serviceTier = effectiveTier;

      try {
        const turnRes = await this.rpc<{ turn?: Record<string, unknown> }>("turn/start", turnParams);
        const turnId = asStr(asObj(turnRes.turn).id) || "pending";
        this.state.markTurnStarting(activeThreadId, turnId);
      } catch (err) {
        st.model = prevMeta.model;
        st.effort = prevMeta.effort;
        st.serviceTier = prevMeta.serviceTier;
        throw err;
      }
    };

    this.state.beginTurnStart();
    try {
      if (activeThreadId && !opts.forkFrom?.trim()) {
        await this.withThreadLock(activeThreadId, startChatTurn);
      } else {
        await startChatTurn();
      }
    } finally {
      this.state.endTurnStart();
    }

    await this.state.waitFor([activeThreadId], "all", waitSeconds);
    const summary = this.state.buildSummary(activeThreadId);
    if (guardrailsHotReloaded) {
      summary.guardrailsHotReloaded = true;
    }
    const postAlert = this.getCachedQuotaAlert(this.configStore.load());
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
    if (explicitCwd) this.noteActiveCwd(explicitCwd);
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
    let revThreadId = activeThreadId;

    const startReviewTurn = async () => {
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
        this.noteActiveCwd(effectiveCwd);
        this.state.getOrCreate(activeThreadId, {
          cwd: effectiveCwd,
          model: asStr(startRes.model) || effectiveModel || "",
          effort: effectiveEffort ?? extractEffortFromRpc(startRes),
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
          const resolvedReviewCwd = explicitCwd || (resumedCwd ? normalizeCwd(resumedCwd) : existing?.cwd || "");
          this.noteActiveCwd(resolvedReviewCwd);
          this.state.getOrCreate(activeThreadId, {
            cwd: resolvedReviewCwd,
            model: asStr(resumeRes.model) || explicitModel || existing?.model || "",
            effort: effectiveEffort ?? extractEffortFromRpc(resumeRes),
            loaded: true,
          });
        } else if (existing.cwd) {
          this.noteActiveCwd(existing.cwd);
        }
        await this.syncThreadGuardrails(activeThreadId, devInstr);
      }

      const revRes = await this.rpc<{ turn?: Record<string, unknown>; reviewThreadId?: string }>("review/start", {
        threadId: activeThreadId,
        delivery: "inline",
        target: reviewTarget,
      });
      revThreadId = asStr(revRes.reviewThreadId) || activeThreadId;
      const turnId = asStr(asObj(revRes.turn).id) || "review";
      this.state.markTurnStarting(revThreadId, turnId);
    };

    this.state.beginTurnStart();
    try {
      if (activeThreadId) {
        await this.withThreadLock(activeThreadId, startReviewTurn);
      } else {
        await startReviewTurn();
      }
    } finally {
      this.state.endTurnStart();
    }

    await this.state.waitFor([revThreadId], "all", waitSeconds);
    const summary = this.state.buildSummary(revThreadId);
    const postAlert = this.getCachedQuotaAlert(this.configStore.load());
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
      | "close"
      | "archive"
      | "delete"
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
      const ids = opts.threadIds?.length
        ? opts.threadIds
        : (() => {
            const tracked = this.state.listTracked();
            const priority = tracked.filter((t) => t.loaded || this.state.hasActiveWork(t));
            const rest = tracked.filter((t) => !t.loaded && !this.state.hasActiveWork(t)).slice(0, 15);
            return [...priority, ...rest].map((t) => t.threadId);
          })();
      return {
        appServerRunning: this.client.isRunning(),
        threads: ids.map((id) => {
          const st = this.state.get(id);
          // 列表态巡检仅对活跃/已加载线程返回截断回复，已卸载旧线程省略 reply 避免浪费主 Agent 上下文 Token
          const replyLimit = st && (st.loaded || this.state.hasActiveWork(st)) ? 1500 : 0;
          return this.state.buildSummary(id, replyLimit);
        }),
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
      const alert = this.getCachedQuotaAlert(this.configStore.load());
      return {
        settled,
        threads: ids.map((id) => this.state.buildSummary(id)),
        ...(alert ? { quotaAlert: alert } : {}),
      };
    }

    if (opts.action === "close") {
      return this.closeThreads({
        threadId: opts.threadId,
        threadIds: opts.threadIds,
        applyConfiguredAction: true,
      });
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
      const needsWait = Boolean(st && (st.status === "inProgress" || st.status === "waiting_approval"));
      const waiter = needsWait ? this.state.waitForNextCompletion(threadId, 10) : null;
      try {
        await this.rpc("turn/interrupt", { threadId, turnId });
      } catch (err) {
        waiter?.cancel();
        throw err;
      }
      if (waiter) {
        await waiter.promise;
      }
      return this.state.buildSummary(threadId);
    }

    if (opts.action === "compact") {
      const waitSeconds = clampWaitSeconds(opts.waitSeconds, cfg.defaultWaitSeconds);
      this.state.beginTurnStart();
      let st!: ReturnType<ThreadStateManager["getOrCreate"]>;
      let waiter: ReturnType<ThreadStateManager["waitForNextCompletion"]> | null = null;
      try {
        const res = await this.withThreadLock(threadId, async () => {
          let cur = this.state.get(threadId);
          if (cur && this.state.hasActiveWork(cur)) throw new Error(`线程 ${threadId} 有活动任务或待处理请求，无法压缩`);
          if (!cur?.loaded) {
            const resumed = await this.rpc("thread/resume", { threadId, excludeTurns: true });
            cur = this.state.getOrCreate(threadId, {
              loaded: true,
              cwd: asStr(asObj(resumed.thread).cwd) || asStr(resumed.cwd),
              model: asStr(resumed.model),
            });
          }
          const prevStatus = cur.status;
          cur.status = "inProgress";
          cur.lastError = null;
          const nextWaiter = waitSeconds > 0 ? this.state.waitForNextCompletion(threadId, waitSeconds) : null;
          try {
            await this.rpc("thread/compact/start", { threadId });
          } catch (err) {
            nextWaiter?.cancel();
            if (cur.status === "inProgress") cur.status = prevStatus;
            throw err;
          }
          return { st: cur, waiter: nextWaiter };
        });
        st = res.st;
        waiter = res.waiter;
      } finally {
        this.state.endTurnStart();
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
      await this.withThreadLock(threadId, async () => {
        if (!this.state.get(threadId)?.loaded) {
          await this.rpc("thread/resume", { threadId, excludeTurns: true });
          this.state.getOrCreate(threadId, { loaded: true });
        }
        await this.rpc("thread/revert", { threadId, beforeTurnId: opts.beforeTurnId });
        this.state.clearTurnSummary(threadId);
      });
      return { ok: true, threadId, revertedBeforeTurnId: opts.beforeTurnId };
    }

    if (opts.action === "archive") {
      return this.manageThread({ action: "archive", threadId });
    }

    if (opts.action === "delete") {
      return this.manageThread({ action: "delete", threadId });
    }

    throw new Error(`不支持的控制动作: ${String(opts.action)}`);
  }

  async closeThreads(opts?: {
    threadId?: string;
    threadIds?: string[];
    applyConfiguredAction?: boolean;
  }): Promise<Record<string, unknown>> {
    const explicitSingle = opts?.threadId?.trim() || "";
    const explicitList = (opts?.threadIds ?? []).map((id) => id.trim()).filter(Boolean);
    const hasExplicitTarget = Boolean(explicitSingle || explicitList.length > 0);
    const configuredAction = opts?.applyConfiguredAction ? this.configStore.load().closeThreadAction : "keep";

    if (!hasExplicitTarget && (configuredAction === "archive" || configuredAction === "delete")) {
      throw new Error(
        `当前结束对话处理方式为「${configuredAction === "delete" ? "删除" : "归档"}」，调用 control(close) 必须显式提供 threadId 或 threadIds，禁止无目标批量操作`
      );
    }

    let targets: string[];
    if (explicitSingle) {
      targets = [explicitSingle];
    } else if (explicitList.length > 0) {
      targets = [...new Set(explicitList)];
    } else {
      const idSet = new Set<string>();
      for (const st of this.state.listTracked()) {
        if (st.loaded) idSet.add(st.threadId);
      }
      if (this.client.isRunning()) {
        const loadedRes = await this.rpc<{ data?: unknown[] }>("thread/loaded/list", {}).catch(() => ({ data: [] }));
        if (Array.isArray(loadedRes.data)) {
          for (const rawId of loadedRes.data) {
            if (typeof rawId === "string" && rawId.trim()) idSet.add(rawId.trim());
          }
        }
      }
      targets = [...idSet];
    }

    const closed: string[] = [];
    const archived: string[] = [];
    const deleted: string[] = [];
    const skippedActive: string[] = [];
    const statuses: Record<string, string> = {};

    for (const id of targets) {
      await this.withThreadLock(id, async () => {
        const st = this.state.get(id);
        if (st && this.state.hasActiveWork(st)) {
          if (explicitSingle) {
            throw new Error(`线程 ${id} 有活动任务或待审批请求，请等任务结束或先 interrupt 后再关闭释放`);
          }
          skippedActive.push(id);
          return;
        }
        // 任何结束策略均先释放会话锁；真实 RPC 异常（非未加载）时中止后续归档或删除
        if (this.client.isRunning()) {
          if (configuredAction === "keep") {
            const res = await this.rpc<{ status?: string }>("thread/unsubscribe", { threadId: id });
            statuses[id] = asStr(res.status) || "unsubscribed";
          } else {
            try {
              await this.rpc("thread/unsubscribe", { threadId: id });
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              if (!/not[\s_-]*loaded|not[\s_-]*found|no[\s_-]*such/i.test(msg)) {
                throw err;
              }
            }
          }
        } else if (configuredAction === "keep") {
          statuses[id] = "notLoaded";
        }
        this.state.markUnloaded(id);

        if (configuredAction === "archive") {
          await this.rpc("thread/archive", { threadId: id });
          this.state.remove(id);
          if (this.cachedRemoteThreads) {
            this.cachedRemoteThreads = this.cachedRemoteThreads.filter((t) => t.threadId !== id);
          }
          statuses[id] = "archived";
          archived.push(id);
          closed.push(id);
          return;
        }

        if (configuredAction === "delete") {
          await this.rpc("thread/delete", { threadId: id });
          this.state.remove(id);
          if (this.cachedRemoteThreads) {
            this.cachedRemoteThreads = this.cachedRemoteThreads.filter((t) => t.threadId !== id);
          }
          statuses[id] = "deleted";
          deleted.push(id);
          closed.push(id);
          return;
        }

        closed.push(id);
      });
    }

    return {
      ok: true,
      action: "close",
      closeAction: configuredAction,
      closed,
      ...(archived.length > 0 ? { archived } : {}),
      ...(deleted.length > 0 ? { deleted } : {}),
      ...(skippedActive.length > 0 ? { skippedActive } : {}),
      ...(hasExplicitTarget || closed.length > 0 ? { statuses } : { statuses }),
    };
  }

  async manageThread(opts: {
    action: "close" | "archive" | "delete";
    threadId?: string;
    threadIds?: string[];
  }): Promise<Record<string, unknown>> {
    if (opts.action === "close") {
      return this.closeThreads({
        threadId: opts.threadId,
        threadIds: opts.threadIds,
        applyConfiguredAction: false,
      });
    }
    const threadId = opts.threadId?.trim();
    if (!threadId) throw new Error(`action='${opts.action}' 需要提供 threadId`);

    return this.withThreadLock(threadId, async () => {
      const st = this.state.get(threadId);
      if (st && this.state.hasActiveWork(st)) {
        throw new Error(`线程 ${threadId} 有活动任务或待审批请求，无法执行 ${opts.action}`);
      }

      if (opts.action === "archive") {
        await this.rpc("thread/archive", { threadId });
        this.state.remove(threadId);
        if (this.cachedRemoteThreads) {
          this.cachedRemoteThreads = this.cachedRemoteThreads.filter((t) => t.threadId !== threadId);
        }
        return { ok: true, threadId, archived: true };
      }

      if (opts.action === "delete") {
        if (this.client.isRunning()) {
          try {
            await this.rpc("thread/unsubscribe", { threadId });
            this.state.markUnloaded(threadId);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (!/not[\s_-]*loaded|not[\s_-]*found|no[\s_-]*such/i.test(msg)) {
              throw err;
            }
            this.state.markUnloaded(threadId);
          }
        }
        await this.rpc("thread/delete", { threadId });
        this.state.remove(threadId);
        if (this.cachedRemoteThreads) {
          this.cachedRemoteThreads = this.cachedRemoteThreads.filter((t) => t.threadId !== threadId);
        }
        return { ok: true, threadId, deleted: true };
      }

      throw new Error(`不支持的会话操作: ${String(opts.action)}`);
    });
  }

  private buildKnownProjects(
    fullUsage: UsageLedgerSummary,
    remoteThreads: Record<string, unknown>[] = [],
    pluginOnly = false
  ) {
    const groups = new Map<string, { name: string; paths: Map<string, string> }>();
    const add = (proj: string, cwd?: string) => {
      if (!proj || proj === "未命名工作区") return;
      const key = projectKey(proj);
      if (!groups.has(key)) groups.set(key, { name: proj, paths: new Map() });
      if (cwd) {
        const paths = groups.get(key)!.paths;
        const normalized = normalizeCwd(cwd);
        const id = projectKey(normalized);
        if (!paths.has(id)) paths.set(id, normalized);
      }
    };
    for (const rootCwd of this.hostRootCwds) add(extractProjectName(rootCwd), rootCwd);
    if (this.lastActiveCwd) add(extractProjectName(this.lastActiveCwd), this.lastActiveCwd);
    const procCwd = process.cwd();
    if (isLikelyProjectCwd(procCwd)) add(extractProjectName(procCwd), procCwd);
    for (const st of this.state.listTracked()) {
      if (st.cwd) add(extractProjectName(st.cwd), st.cwd);
    }
    for (const t of fullUsage.byThread) {
      add(t.project, t.cwd);
    }
    if (!pluginOnly) {
      for (const prev of this.cachedRemoteThreads ?? []) {
        add(prev.project, prev.cwd);
      }
      for (const row of remoteThreads) {
        const cwd = asStr(row.cwd);
        if (cwd) add(extractProjectName(cwd), cwd);
      }
    }
    const projects: string[] = [];
    const projectOptions: Array<{ key: string; label: string; cwd?: string }> = [];
    for (const { name, paths } of groups.values()) {
      projects.push(name);
      if (!paths.size) projectOptions.push({ key: name, label: name });
      for (const [key, cwd] of paths) {
        const label = paths.size > 1 ? `${name} (${path.dirname(cwd)})` : name;
        projectOptions.push({ key, label, cwd });
      }
    }
    return { projects, projectOptions };
  }

  private resolveMonitorFilter(
    opts: { project?: string; cwd?: string; currentOnly?: boolean } | undefined
  ): {
    resolved: ReturnType<CodexBridgeService["resolveWorkspaceScope"]>;
    filterProject: string | null;
    filterCwd: string | null;
  } {
    const resolved = this.resolveWorkspaceScope();
    const rawProject = opts?.project?.trim() || "";
    const rawCwd = opts?.cwd?.trim() ? normalizeCwd(opts.cwd.trim()) : "";
    if (rawProject === "__all__") {
      return { resolved, filterProject: null, filterCwd: null };
    }
    if (rawCwd) {
      return { resolved, filterProject: rawProject || extractProjectName(rawCwd), filterCwd: rawCwd };
    }
    if (rawProject) {
      return { resolved, filterProject: rawProject, filterCwd: null };
    }
    if (opts?.currentOnly) {
      return { resolved, filterProject: resolved.project, filterCwd: resolved.cwd };
    }
    return { resolved, filterProject: null, filterCwd: null };
  }

  private monitorUsage(opts?: {
    threadId?: string;
    project?: string;
    cwd?: string;
    currentOnly?: boolean;
    model?: string;
    sinceTs?: number;
    limit?: number;
  }) {
    const scope = this.resolveMonitorFilter(opts);
    const { filterProject, filterCwd } = scope;
    const hasSince = typeof opts?.sinceTs === "number" && Number.isFinite(opts.sinceTs) && opts.sinceTs > 0;
    const scoped = Boolean(filterProject || filterCwd || opts?.threadId || opts?.model || hasSince);
    const fullUsage = this.ledger.summarize({ limit: scoped ? 1 : opts?.limit });
    const usage = scoped
      ? this.ledger.summarize({
          threadId: opts?.threadId,
          project: filterProject ?? undefined,
          cwd: filterCwd ?? undefined,
          model: opts?.model,
          sinceTs: hasSince ? opts?.sinceTs : undefined,
          limit: opts?.limit,
        })
      : fullUsage;
    return { ...scope, fullUsage, usage };
  }

  async getMonitorState(opts?: {
    threadId?: string;
    project?: string;
    cwd?: string;
    currentOnly?: boolean;
    model?: string;
    sinceTs?: number;
    activeThreadsOnly?: boolean;
    pluginOnly?: boolean;
    limit?: number;
  }): Promise<{
    currentProject: string;
    activeProject: string | null;
    projectScopeSource: "roots" | "recent" | "cwd" | "ledger" | "none";
    currentCwd: string | null;
    projects: string[];
    projectOptions: Array<{ key: string; label: string; cwd?: string }>;
    connected: boolean;
    pluginOnly?: boolean;
    usage: UsageLedgerSummary;
    loadedCount: number;
    activeCount: number;
    threads: Array<{
      threadId: string;
      title: string;
      project: string;
      cwd: string;
      model: string;
      effort?: string;
      loaded: boolean;
      active: boolean;
      status: string;
      turns: number;
      totalTokens: number;
      avgTtftMs: number | null;
      cacheRate: number | null;
      avgTokPerSec: number | null;
      updatedAt: number;
    }>;
  }> {
    const { resolved, filterProject, filterCwd, fullUsage, usage } = this.monitorUsage(opts);
    const statsByThread = new Map(fullUsage.byThread.map((t) => [t.threadId, t]));
    const scopedStatsByThread = new Map(usage.byThread.map((t) => [t.threadId, t]));

    const loadedSet = new Set<string>();
    let listSucceeded = false;
    let remoteThreads: Array<Record<string, unknown>> = [];
    let discoveredRemote: Array<Record<string, unknown>> = [];

    if (this.client.isRunning()) {
      const pluginCandidateIds = new Set<string>(scopedStatsByThread.keys());
      for (const st of this.state.listTracked()) {
        if (st.loaded || this.state.hasActiveWork(st)) pluginCandidateIds.add(st.threadId);
      }

      const fetchPage = async (
        cwdParam?: string | null,
        cursor?: string | null,
        extra?: { limit?: number; includedThreadIds?: string[] }
      ) => {
        const res = await this.rpc<{ data?: Array<Record<string, unknown>>; nextCursor?: string | null }>("thread/list", {
          limit: extra?.limit ?? (cwdParam ? 20 : 25),
          ...(cwdParam ? { cwd: cwdParam } : {}),
          ...(cursor ? { cursor } : {}),
          ...(extra?.includedThreadIds?.length ? { includedThreadIds: extra.includedThreadIds } : {}),
          archived: false,
          sortKey: "updated_at",
        }).catch(() => null);
        if (!res || !Array.isArray(res.data)) return null;
        return { data: res.data, nextCursor: typeof res.nextCursor === "string" && res.nextCursor ? res.nextCursor : null };
      };

      const fetchPagedForScope = async (cwdParam?: string | null) => {
        const first = await fetchPage(cwdParam, null);
        if (!first) return null;
        const rows = [...first.data];
        if (!opts?.pluginOnly || pluginCandidateIds.size === 0 || !first.nextCursor) {
          return rows;
        }
        const seenIds = new Set<string>();
        const matched = new Set<string>();
        const targetCount = Math.min(25, pluginCandidateIds.size);
        const addRows = (batch: Array<Record<string, unknown>>) => {
          for (const r of batch) {
            const id = asStr(r.id);
            if (!id || seenIds.has(id)) continue;
            seenIds.add(id);
            rows.push(r);
            if (pluginCandidateIds.has(id)) matched.add(id);
          }
        };
        for (const r of first.data) {
          const id = asStr(r.id);
          if (id) {
            seenIds.add(id);
            if (pluginCandidateIds.has(id)) matched.add(id);
          }
        }
        if (matched.size >= targetCount) return rows;

        // 优先用索引字段 includedThreadIds 按 100 分批直查剩余候选插件会话（穿透任意数量原生会话）
        const missing = [...pluginCandidateIds].filter((id) => !matched.has(id));
        let directSupported = false;
        for (let i = 0; i < missing.length && matched.size < targetCount; i += 100) {
          const chunk = missing.slice(i, i + 100);
          const direct = await fetchPage(cwdParam, null, { limit: chunk.length, includedThreadIds: chunk });
          if (!direct) {
            directSupported = false;
            break;
          }
          directSupported = true;
          addRows(direct.data);
          // 若服务端不支持 includedThreadIds 而忽略它并返回下一页游标，退回 cursor 翻页
          if (direct.nextCursor) {
            directSupported = false;
            break;
          }
        }
        if (directSupported || matched.size >= targetCount) return rows;

        // 兼容不支持 includedThreadIds 的旧版或测试桩：按 nextCursor 翻页补齐
        let cursor: string | null = first.nextCursor;
        for (let page = 1; page < 10 && cursor && matched.size < targetCount; page++) {
          const next = await fetchPage(cwdParam, cursor, { limit: 50 });
          if (!next) break;
          addRows(next.data);
          cursor = next.nextCursor;
        }
        return rows;
      };

      const [loadedRes, listRows] = await Promise.all([
        this.rpc<{ data?: unknown[] }>("thread/loaded/list", {}).catch(() => ({ data: [] })),
        fetchPagedForScope(filterCwd),
      ]);
      if (Array.isArray(loadedRes.data)) {
        for (const id of loadedRes.data) {
          if (typeof id === "string" && id.trim()) loadedSet.add(id.trim());
        }
      }
      listSucceeded = listRows !== null;
      remoteThreads = listRows ?? [];
      discoveredRemote = remoteThreads;
      // Windows 盘符大小写差异或仅按项目名筛选时，回退拉取再本地精确匹配
      if (listSucceeded && filterCwd && remoteThreads.length === 0 && process.platform === "win32") {
        const broader = await fetchPagedForScope(null);
        if (broader === null) {
          listSucceeded = false;
        } else {
          discoveredRemote = broader;
          remoteThreads = broader.filter((row) =>
            matchesScope({ cwd: asStr(row.cwd), project: extractProjectName(asStr(row.cwd)) }, filterProject, filterCwd)
          );
        }
      }
    }

    const merged = new Map<
      string,
      {
        threadId: string;
        title: string;
        project: string;
        cwd: string;
        model: string;
        effort?: string;
        loaded: boolean;
        active: boolean;
        status: string;
        turns: number;
        totalTokens: number;
        totalDurationMs: number;
        avgTtftMs: number | null;
        cacheRate: number | null;
        avgTokPerSec: number | null;
        updatedAt: number;
      }
    >();

    for (const row of remoteThreads) {
      const id = asStr(row.id);
      if (!id) continue;
      const cwd = asStr(row.cwd);
      const st = this.state.get(id);
      const stat = statsByThread.get(id);
      const effectiveRowCwd = cwd || st?.cwd || stat?.cwd || "";
      const effectiveRowProject = stat?.project || extractProjectName(effectiveRowCwd);
      if (!matchesScope({ cwd: effectiveRowCwd, project: effectiveRowProject }, filterProject, filterCwd)) {
        continue;
      }
      const updatedSec = typeof row.updatedAt === "number" ? row.updatedAt * 1000 : 0;
      const loaded = loadedSet.has(id) || Boolean(st?.loaded);
      const active = Boolean(st && this.state.hasActiveWork(st));
      const statusObj = asObj(row.status);
      const rawStatus = st?.status && st.status !== "idle" ? st.status : asStr(statusObj.type) || asStr(row.status) || "idle";
      const effort = st?.effort || stat?.effort || asStr(row.reasoningEffort) || asStr(row.effort) || "";
      merged.set(id, {
        threadId: id,
        title: (asStr(row.name) || asStr(row.preview) || "").replace(/\s+/g, " ").slice(0, 80),
        project: effectiveRowProject,
        cwd: effectiveRowCwd,
        model: st?.model || stat?.model || "",
        ...(effort ? { effort } : {}),
        loaded,
        active,
        status: rawStatus,
        turns: stat?.turns ?? 0,
        totalTokens: stat?.totalTokens ?? st?.tokenUsage?.total ?? 0,
        totalDurationMs: stat?.totalDurationMs ?? 0,
        avgTtftMs: stat?.avgTtftMs ?? null,
        cacheRate: stat?.cacheRate ?? (st?.tokenUsage && st.tokenUsage.input > 0 ? Math.round((st.tokenUsage.cached / st.tokenUsage.input) * 1000) / 10 : null),
        avgTokPerSec: stat?.avgTokPerSec ?? null,
        updatedAt: Math.max(updatedSec, st?.updatedAt ?? 0, stat?.lastTs ?? 0),
      });
    }

    for (const st of this.state.listTracked()) {
      if (merged.has(st.threadId)) continue;
      const stat = statsByThread.get(st.threadId);
      const effCwd = st.cwd || stat?.cwd || "";
      const effProj = stat?.project || extractProjectName(effCwd);
      if (!matchesScope({ cwd: effCwd, project: effProj }, filterProject, filterCwd)) {
        continue;
      }
      const effort = st.effort || stat?.effort || "";
      merged.set(st.threadId, {
        threadId: st.threadId,
        title: "",
        project: effProj,
        cwd: effCwd,
        model: st.model || stat?.model || "",
        ...(effort ? { effort } : {}),
        loaded: st.loaded || loadedSet.has(st.threadId),
        active: this.state.hasActiveWork(st),
        status: st.status,
        turns: stat?.turns ?? 0,
        totalTokens: stat?.totalTokens ?? st.tokenUsage?.total ?? 0,
        totalDurationMs: stat?.totalDurationMs ?? 0,
        avgTtftMs: stat?.avgTtftMs ?? null,
        cacheRate: stat?.cacheRate ?? (st.tokenUsage && st.tokenUsage.input > 0 ? Math.round((st.tokenUsage.cached / st.tokenUsage.input) * 1000) / 10 : null),
        avgTokPerSec: stat?.avgTokPerSec ?? null,
        updatedAt: Math.max(st.updatedAt, stat?.lastTs ?? 0),
      });
    }

    for (const id of loadedSet) {
      if (merged.has(id)) continue;
      const stat = statsByThread.get(id);
      const effCwd = stat?.cwd || "";
      const effProj = stat?.project || "未命名工作区";
      if (!matchesScope({ cwd: effCwd, project: effProj }, filterProject, filterCwd)) {
        continue;
      }
      merged.set(id, {
        threadId: id,
        title: "",
        project: effProj,
        cwd: effCwd,
        model: stat?.model || "",
        ...(stat?.effort ? { effort: stat.effort } : {}),
        loaded: true,
        active: false,
        status: "idle",
        turns: stat?.turns ?? 0,
        totalTokens: stat?.totalTokens ?? 0,
        totalDurationMs: stat?.totalDurationMs ?? 0,
        avgTtftMs: stat?.avgTtftMs ?? null,
        cacheRate: stat?.cacheRate ?? null,
        avgTokPerSec: stat?.avgTokPerSec ?? null,
        updatedAt: stat?.lastTs ?? 0,
      });
    }

    const allSorted = [...merged.values()].sort((a, b) => {
      if (a.active !== b.active) return a.active ? -1 : 1;
      if (a.loaded !== b.loaded) return a.loaded ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
    const allTop = allSorted.slice(0, 25);

    const filteredSorted = opts?.pluginOnly
      ? allSorted
          .filter((t) => {
            if (scopedStatsByThread.has(t.threadId)) return true;
            const st = this.state.get(t.threadId);
            return Boolean(st && (st.loaded || this.state.hasActiveWork(st)));
          })
          .map((t) => {
            const stat = scopedStatsByThread.get(t.threadId);
            if (!stat) {
              return { ...t, turns: 0, totalTokens: 0, totalDurationMs: 0, avgTtftMs: null, cacheRate: null, avgTokPerSec: null };
            }
            return {
              ...t,
              turns: stat.turns,
              totalTokens: stat.totalTokens,
              totalDurationMs: stat.totalDurationMs,
              avgTtftMs: stat.avgTtftMs,
              cacheRate: stat.cacheRate,
              avgTokPerSec: stat.avgTokPerSec,
            };
          })
      : allSorted;
    const threads = filteredSorted.slice(0, 25);

    // 刷新远端线程缓存时同时保留已命中的插件会话与前 25 条远端会话，避免 Fast 快照丢失排在 25 条之后的插件会话
    if (listSucceeded && !filterProject && !filterCwd) {
      const cacheMap = new Map(threads.map((t) => [t.threadId, t]));
      for (const t of allTop) {
        if (!cacheMap.has(t.threadId)) cacheMap.set(t.threadId, t);
      }
      this.cachedRemoteThreads = [...cacheMap.values()].slice(0, 40);
    } else if (listSucceeded) {
      const otherScopes = (this.cachedRemoteThreads ?? []).filter((t) => !matchesScope(t, filterProject, filterCwd));
      const priority = new Map(threads.map((t) => [t.threadId, t]));
      const restMap = new Map<string, (typeof allTop)[number]>();
      for (const t of [...otherScopes, ...allTop]) {
        if (!priority.has(t.threadId) && !restMap.has(t.threadId)) restMap.set(t.threadId, t);
      }
      const restSorted = [...restMap.values()].sort((a, b) => b.updatedAt - a.updatedAt);
      this.cachedRemoteThreads = [...priority.values(), ...restSorted].slice(0, 40);
    }
    const effectiveUsage = opts?.activeThreadsOnly
      ? {
          ...usage,
          recent:
            threads.length > 0
              ? this.ledger.recentFiltered({
                  threadId: opts.threadId,
                  threadIds: new Set(threads.map((t) => t.threadId)),
                  project: filterProject ?? undefined,
                  cwd: filterCwd ?? undefined,
                  model: opts.model,
                  sinceTs: opts.sinceTs,
                  limit: opts.limit ?? 200,
                })
              : [],
        }
      : usage;

    return {
      currentProject: resolved.project || "",
      activeProject: filterProject,
      projectScopeSource: resolved.source,
      currentCwd: resolved.cwd,
      ...this.buildKnownProjects(fullUsage, discoveredRemote, Boolean(opts?.pluginOnly)),
      connected: this.client.isRunning(),
      ...(opts?.pluginOnly ? { pluginOnly: true } : {}),
      usage: effectiveUsage,
      loadedCount: filteredSorted.filter((t) => t.loaded).length,
      activeCount: filteredSorted.filter((t) => t.active).length,
      threads,
    };
  }

  getMonitorStateFast(opts?: {
    limit?: number;
    project?: string;
    cwd?: string;
    currentOnly?: boolean;
    sinceTs?: number;
    activeThreadsOnly?: boolean;
    pluginOnly?: boolean;
  }) {
    const { resolved, filterProject, filterCwd, fullUsage, usage } = this.monitorUsage({ ...opts, limit: opts?.limit ?? 200 });
    const statsByThread = new Map(fullUsage.byThread.map((t) => [t.threadId, t]));
    const scopedStatsByThread = new Map(usage.byThread.map((t) => [t.threadId, t]));
    const merged = new Map<
      string,
      {
        threadId: string;
        title: string;
        project: string;
        cwd: string;
        model: string;
        effort?: string;
        loaded: boolean;
        active: boolean;
        status: string;
        turns: number;
        totalTokens: number;
        totalDurationMs: number;
        avgTtftMs: number | null;
        cacheRate: number | null;
        avgTokPerSec: number | null;
        updatedAt: number;
      }
    >();

    for (const prev of this.cachedRemoteThreads ?? []) {
      if (!matchesScope(prev, filterProject, filterCwd)) continue;
      const st = this.state.get(prev.threadId);
      const stat = statsByThread.get(prev.threadId);
      const effort = st?.effort || stat?.effort || prev.effort || "";
      merged.set(prev.threadId, {
        ...prev,
        ...(effort ? { effort } : {}),
        loaded: st ? st.loaded : prev.loaded,
        active: st ? this.state.hasActiveWork(st) : false,
        status: st?.status || prev.status,
        turns: stat?.turns ?? 0,
        totalTokens: stat?.totalTokens ?? st?.tokenUsage?.total ?? 0,
        totalDurationMs: stat?.totalDurationMs ?? 0,
        avgTtftMs: stat?.avgTtftMs ?? null,
        cacheRate: stat?.cacheRate ?? null,
        avgTokPerSec: stat?.avgTokPerSec ?? null,
        updatedAt: Math.max(prev.updatedAt, st?.updatedAt ?? 0, stat?.lastTs ?? 0),
      });
    }

    for (const st of this.state.listTracked()) {
      if (merged.has(st.threadId)) continue;
      const stat = statsByThread.get(st.threadId);
      const effCwd = st.cwd || stat?.cwd || "";
      const effProj = stat?.project || extractProjectName(effCwd);
      if (!matchesScope({ cwd: effCwd, project: effProj }, filterProject, filterCwd)) continue;
      const effort = st.effort || stat?.effort || "";
      merged.set(st.threadId, {
        threadId: st.threadId,
        title: "",
        project: effProj,
        cwd: effCwd,
        model: st.model || stat?.model || "",
        ...(effort ? { effort } : {}),
        loaded: st.loaded,
        active: this.state.hasActiveWork(st),
        status: st.status,
        turns: stat?.turns ?? 0,
        totalTokens: stat?.totalTokens ?? st.tokenUsage?.total ?? 0,
        totalDurationMs: stat?.totalDurationMs ?? 0,
        avgTtftMs: stat?.avgTtftMs ?? null,
        cacheRate: stat?.cacheRate ?? null,
        avgTokPerSec: stat?.avgTokPerSec ?? null,
        updatedAt: Math.max(st.updatedAt, stat?.lastTs ?? 0),
      });
    }

    const allSorted = [...merged.values()].sort((a, b) => {
      if (a.active !== b.active) return a.active ? -1 : 1;
      if (a.loaded !== b.loaded) return a.loaded ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
    const filteredSorted = opts?.pluginOnly
      ? allSorted
          .filter((t) => {
            if (scopedStatsByThread.has(t.threadId)) return true;
            const st = this.state.get(t.threadId);
            return Boolean(st && (st.loaded || this.state.hasActiveWork(st)));
          })
          .map((t) => {
            const stat = scopedStatsByThread.get(t.threadId);
            if (!stat) {
              return { ...t, turns: 0, totalTokens: 0, totalDurationMs: 0, avgTtftMs: null, cacheRate: null, avgTokPerSec: null };
            }
            return {
              ...t,
              turns: stat.turns,
              totalTokens: stat.totalTokens,
              totalDurationMs: stat.totalDurationMs,
              avgTtftMs: stat.avgTtftMs,
              cacheRate: stat.cacheRate,
              avgTokPerSec: stat.avgTokPerSec,
            };
          })
      : allSorted;
    const threads = filteredSorted.slice(0, 25);
    const effectiveUsage = opts?.activeThreadsOnly
      ? {
          ...usage,
          recent:
            threads.length > 0
              ? this.ledger.recentFiltered({
                  threadIds: new Set(threads.map((t) => t.threadId)),
                  project: filterProject ?? undefined,
                  cwd: filterCwd ?? undefined,
                  sinceTs: opts.sinceTs,
                  limit: opts.limit ?? 200,
                })
              : [],
        }
      : usage;

    return {
      currentProject: resolved.project || "",
      activeProject: filterProject,
      projectScopeSource: resolved.source,
      currentCwd: resolved.cwd,
      ...this.buildKnownProjects(fullUsage, [], Boolean(opts?.pluginOnly)),
      connected: this.client.isRunning(),
      ...(opts?.pluginOnly ? { pluginOnly: true } : {}),
      usage: effectiveUsage,
      loadedCount: filteredSorted.filter((t) => t.loaded).length,
      activeCount: filteredSorted.filter((t) => t.active).length,
      threads,
    };
  }

  getPanelStateFast() {
    const config = this.configStore.load();
    const skill = readSkillMarkdown();
    const platform = process.platform === "win32" ? "Windows" : process.platform === "darwin" ? "macOS" : process.platform;
    const snap = this.cachedPanelData;

    return {
      pluginVersion: this.runningPluginVersion,
      platform,
      config,
      codexLiveConfig: snap?.codexLiveConfig ?? null,
      configPath: this.configStore.configPath,
      defaultGuardrails: DEFAULT_GUARDRAILS,
      skillText: skill.text,
      skillPath: skill.path,
      defaultSkillText: DEFAULT_SKILL_MD,
      version: snap?.version ?? { available: true, version: null, binary: "PATH" },
      environment: snap?.environment ?? [],
      account: snap?.account ?? null,
      models: snap?.models ?? [],
      hydrating: true,
      error: null,
    };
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

  async getPanelState(opts?: { forceVersion?: boolean; lightweight?: boolean; connectError?: string }): Promise<{
    pluginVersion: string;
    platform: string;
    config: CodexControlConfig;
    codexLiveConfig: CodexLiveConfig | null;
    configPath: string;
    defaultGuardrails: string;
    skillText: string;
    skillPath: string;
    defaultSkillText: string;
    version: CodexVersionInfo;
    environment: EnvironmentCheckItem[];
    account: Record<string, unknown> | null;
    models: CompactModelInfo[];
    hydrating?: boolean;
    error: string | null;
  }> {
    const initConfig = this.configStore.load();
    const lightweight = Boolean(opts?.lightweight);
    const versionPromise = lightweight
      ? Promise.resolve(
          this.cachedPanelData?.version ??
            this.cachedVersion?.info ?? { available: true, version: null, binary: "PATH", resolvedPath: "" }
        )
      : this.getVersionCached(initConfig.codexBin, Boolean(opts?.forceVersion));
    let account: Record<string, unknown> | null = null;
    let models: CompactModelInfo[] = [];
    let codexLiveConfig: CodexLiveConfig | null = null;
    let error = opts?.connectError ?? null;

    if (error === null) {
      try {
        [account, models, codexLiveConfig] = await Promise.all([
          this.getAccount({ includeUsageHistory: !lightweight, includeVersion: !lightweight }),
          this.getModels(),
          this.getCodexLiveConfig(),
        ]);
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    }

    const version = await versionPromise;
    // 异步 RPC 完成后重读最新配置，防止后台水合返回保存前的旧快照覆盖新配置
    const config = this.configStore.load();

    const nodeMajor = Number(process.versions.node.split(".")[0] || 0);
    const nodeOk = nodeMajor >= 20;
    const cliVerClean = version.version ? version.version.replace(/^codex-cli\s+/i, "") : "";
    const loggedIn = Boolean(account && (account as { loggedIn?: boolean }).loggedIn);
    const appServerOk = !error && this.client.isRunning();

    const environment: EnvironmentCheckItem[] = lightweight
      ? (this.cachedPanelData?.environment ?? [])
      : [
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

    if (!error) {
      const previous = this.cachedPanelData?.account;
      if (lightweight && account && previous) {
        const prevEmail = asStr(previous.email);
        const curEmail = asStr(account.email);
        const sameAccount =
          Boolean(account.loggedIn && previous.loggedIn) &&
          (prevEmail || curEmail
            ? prevEmail === curEmail
            : asStr(account.accountType) === asStr(previous.accountType));
        if (sameAccount) {
          const prevQuota = asObj(previous.quota);
          const carry: Record<string, unknown> = {};
          if (prevQuota.todayTokens !== undefined) carry.todayTokens = prevQuota.todayTokens;
          if (prevQuota.lifetimeTokens !== undefined) carry.lifetimeTokens = prevQuota.lifetimeTokens;
          account.quota = { ...carry, ...asObj(account.quota) };
        }
      }
      this.cachedPanelData = {
        at: Date.now(),
        account,
        models,
        codexLiveConfig,
        environment: environment.length > 0 ? environment : (this.cachedPanelData?.environment ?? []),
        version: version.version ? version : (this.cachedPanelData?.version ?? version),
      };
    }

    const skill = readSkillMarkdown();
    return {
      pluginVersion: this.runningPluginVersion,
      platform,
      config,
      codexLiveConfig,
      configPath: this.configStore.configPath,
      defaultGuardrails: DEFAULT_GUARDRAILS,
      skillText: skill.text,
      skillPath: skill.path,
      defaultSkillText: DEFAULT_SKILL_MD,
      version,
      environment,
      account,
      models,
      hydrating: false,
      error,
    };
  }
}
