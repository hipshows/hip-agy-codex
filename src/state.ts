import type { CodexAppServerClient, RpcId } from "./app-server.js";
import { extractProjectName, type TurnMetricRecord } from "./usage-ledger.js";

export type TurnRuntimeStatus =
  | "idle"
  | "inProgress"
  | "waiting_approval"
  | "completed"
  | "interrupted"
  | "failed";

export interface PendingServerRequest {
  requestId: string;
  rpcId: RpcId;
  method: string;
  threadId: string;
  turnId: string | null;
  kind: "command" | "file_change" | "permissions" | "user_input";
  summary: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface CompactTokenUsage {
  input: number;
  cached: number;
  output: number;
  total: number;
  contextTokens?: number;
  contextWindow?: number | null;
}

interface RawUsageSnapshot {
  input: number;
  cached: number;
  output: number;
  reasoning: number;
  total: number;
}

export interface ThreadRuntime {
  threadId: string;
  cwd: string;
  model: string;
  effort: string | null;
  serviceTier: string | null;
  loaded: boolean;
  appliedGuardrailsHash: string | null;
  initializedTurnId: string | null;
  activeTurnId: string | null;
  lastTurnId: string | null;
  status: TurnRuntimeStatus;
  agentTextByItem: Map<string, { text: string; origLen: number }>;
  fileChangePathsByItem: Map<string, string[]>;
  lastReply: string;
  lastReplyOrigLen: number;
  reviewOutput: string | null;
  reviewOutputOrigLen: number;
  changedFiles: Set<string>;
  recentActions: string[];
  tokenUsage: CompactTokenUsage | null;
  rawTotalUsage: RawUsageSnapshot | null;
  rawLastUsage: RawUsageSnapshot | null;
  turnStartedAt: number | null;
  turnFirstDeltaAt: number | null;
  turnBaseUsage: RawUsageSnapshot | null;
  turnHasUsageUpdate: boolean;
  isReviewTurn: boolean;
  activeToolIds: Set<string>;
  pauseStartedAt: number | null;
  turnPausedMs: number;
  lastError: string | null;
  pendingRequests: Map<string, PendingServerRequest>;
  updatedAt: number;
}

interface Waiter {
  matches: (completedThreadId?: string, closedThreadId?: string) => boolean;
  finish: (settled: boolean) => void;
}

const MAX_ITEM_TEXT_CHARS = 12_000;
const MAX_RECENT_ACTIONS = 8;
const MAX_IDLE_UNLOADED_THREADS = 40;
const VERIFY_HINT = "按源码核验是否存在过度防御、局部视野或过拟合后再采纳";

function truncateText(text: string, limit: number, origLen = text.length): { text: string; truncated: boolean } {
  const fullLen = Math.max(text.length, origLen);
  if (fullLen <= limit) return { text, truncated: false };
  return {
    text: `${text.slice(0, limit)}\n...[已截断，原长 ${fullLen} 字符；可用 info(action="read", fullReply=true) 查看完整记录]`,
    truncated: true,
  };
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function extractFilesFromDiff(diff: string, target: Set<string>): void {
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      const p = line.slice(6).trim();
      if (p && p !== "/dev/null") target.add(p);
    } else if (line.startsWith("+++ ") && !line.startsWith("+++ /dev/null")) {
      const p = line.slice(4).trim();
      if (p) target.add(p);
    }
  }
}

export class ThreadStateManager {
  private threads = new Map<string, ThreadRuntime>();
  private knownSubthreadIds = new Set<string>();
  private requestIndex = new Map<string, string>(); // requestId -> threadId
  private waiters = new Set<Waiter>();
  private inFlightStarts = 0;
  private sessionTokens = { input: 0, cached: 0, output: 0, total: 0 };
  private onRateLimitsUpdate?: (rateLimits: Record<string, unknown>) => void;
  private onTurnCompleted?: (record: TurnMetricRecord, meta: { isReviewTurn: boolean }) => void;
  private onThreadDeleted?: (threadId: string) => void;
  private onThreadUnloaded?: (threadId: string) => void;
  private onTurnSettled?: (threadId: string, turnId: string | null) => void;
  private onSubthreadStarted?: (parentThreadId: string, childThreadId: string) => void;

  constructor(opts?: {
    onRateLimitsUpdate?: (rateLimits: Record<string, unknown>) => void;
    onTurnCompleted?: (record: TurnMetricRecord, meta: { isReviewTurn: boolean }) => void;
    onThreadDeleted?: (threadId: string) => void;
    onThreadUnloaded?: (threadId: string) => void;
    onTurnSettled?: (threadId: string, turnId: string | null) => void;
    onSubthreadStarted?: (parentThreadId: string, childThreadId: string) => void;
  }) {
    this.onRateLimitsUpdate = opts?.onRateLimitsUpdate;
    this.onTurnCompleted = opts?.onTurnCompleted;
    this.onThreadDeleted = opts?.onThreadDeleted;
    this.onThreadUnloaded = opts?.onThreadUnloaded;
    this.onTurnSettled = opts?.onTurnSettled;
    this.onSubthreadStarted = opts?.onSubthreadStarted;
  }

  private rememberSubthread(childThreadId: string, parentThreadId?: string | null): void {
    this.knownSubthreadIds.add(childThreadId);
    if (this.knownSubthreadIds.size > 500) {
      const oldest = this.knownSubthreadIds.values().next().value;
      if (oldest) this.knownSubthreadIds.delete(oldest);
    }
    if (parentThreadId) {
      this.onSubthreadStarted?.(parentThreadId, childThreadId);
    }
  }

  beginTurnStart(): void {
    this.inFlightStarts += 1;
  }

  endTurnStart(): void {
    this.inFlightStarts = Math.max(0, this.inFlightStarts - 1);
  }

  private syncPauseInterval(st: ThreadRuntime, now = Date.now()): void {
    const paused = st.activeToolIds.size > 0 || st.pendingRequests.size > 0;
    if (paused) {
      if (st.pauseStartedAt === null) st.pauseStartedAt = now;
    } else if (st.pauseStartedAt !== null) {
      st.turnPausedMs += Math.max(0, now - st.pauseStartedAt);
      st.pauseStartedAt = null;
    }
  }

  private clearPendingRequests(st: ThreadRuntime, now = Date.now()): void {
    if (st.pendingRequests.size > 0) {
      for (const reqId of st.pendingRequests.keys()) {
        this.requestIndex.delete(reqId);
      }
      st.pendingRequests.clear();
    }
    this.syncPauseInterval(st, now);
  }

  private pruneIdleThreads(): void {
    const idleUnloaded: ThreadRuntime[] = [];
    for (const st of this.threads.values()) {
      if (!st.loaded && !this.hasActiveWork(st)) {
        idleUnloaded.push(st);
      }
    }
    if (idleUnloaded.length <= MAX_IDLE_UNLOADED_THREADS) return;
    idleUnloaded.sort((a, b) => a.updatedAt - b.updatedAt);
    const removeCount = idleUnloaded.length - MAX_IDLE_UNLOADED_THREADS;
    for (let i = 0; i < removeCount; i++) {
      this.remove(idleUnloaded[i].threadId);
    }
  }

  getOrCreate(threadId: string, init?: Partial<ThreadRuntime>): ThreadRuntime {
    let st = this.threads.get(threadId);
    if (!st) {
      st = {
        threadId,
        cwd: init?.cwd ?? "",
        model: init?.model ?? "",
        effort: init?.effort ?? null,
        serviceTier: init?.serviceTier ?? null,
        loaded: init?.loaded ?? false,
        appliedGuardrailsHash: init?.appliedGuardrailsHash ?? null,
        initializedTurnId: null,
        activeTurnId: null,
        lastTurnId: null,
        status: "idle",
        agentTextByItem: new Map(),
        fileChangePathsByItem: new Map(),
        lastReply: "",
        lastReplyOrigLen: 0,
        reviewOutput: null,
        reviewOutputOrigLen: 0,
        changedFiles: new Set(),
        recentActions: [],
        tokenUsage: null,
        rawTotalUsage: null,
        rawLastUsage: null,
        turnStartedAt: null,
        turnFirstDeltaAt: null,
        turnBaseUsage: null,
        turnHasUsageUpdate: false,
        isReviewTurn: false,
        activeToolIds: new Set(),
        pauseStartedAt: null,
        turnPausedMs: 0,
        lastError: null,
        pendingRequests: new Map(),
        updatedAt: Date.now(),
      };
      this.threads.set(threadId, st);
    } else if (init) {
      if (init.cwd) st.cwd = init.cwd;
      if (init.model) st.model = init.model;
      if (init.effort !== undefined) st.effort = init.effort;
      if (init.serviceTier !== undefined) st.serviceTier = init.serviceTier;
      if (init.loaded !== undefined) st.loaded = init.loaded;
      if (init.appliedGuardrailsHash !== undefined) st.appliedGuardrailsHash = init.appliedGuardrailsHash;
    }
    return st;
  }

  get(threadId: string): ThreadRuntime | undefined {
    return this.threads.get(threadId);
  }

  remove(threadId: string): void {
    const st = this.threads.get(threadId);
    if (st) {
      this.clearPendingRequests(st);
    }
    this.threads.delete(threadId);
  }

  markUnloaded(threadId: string): void {
    this.onThreadUnloaded?.(threadId);
    const st = this.threads.get(threadId);
    if (!st) return;
    st.loaded = false;
    st.activeTurnId = null;
    st.agentTextByItem.clear();
    st.fileChangePathsByItem.clear();
    st.activeToolIds.clear();
    this.clearPendingRequests(st);
    // 卸载后可能由 Codex Desktop 等外部客户端继续对话，清除原始累计基准以防续聊算错增量
    st.rawTotalUsage = null;
    st.rawLastUsage = null;
    st.turnBaseUsage = null;
    st.turnHasUsageUpdate = false;
    if (st.status === "inProgress" || st.status === "waiting_approval") {
      st.status = "idle";
    }
    st.updatedAt = Date.now();
    this.pruneIdleThreads();
  }

  listTracked(): ThreadRuntime[] {
    return [...this.threads.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  hasActiveWork(thread?: ThreadRuntime): boolean {
    if (!thread && this.inFlightStarts > 0) return true;
    for (const st of thread ? [thread] : this.threads.values()) {
      if (st.status === "inProgress" || st.status === "waiting_approval" || st.pendingRequests.size > 0) {
        return true;
      }
    }
    return false;
  }

  /**
   * 幂等初始化轮次状态：同一 turnId 仅重置一次，防止同块 stdout 中先到达的 turn/completed 终态被覆盖。
   */
  markTurnStarting(threadId: string, turnId: string): void {
    const st = this.getOrCreate(threadId);
    if (turnId && st.initializedTurnId === turnId) {
      return;
    }
    st.loaded = true;
    // 若当前活跃轮次仅绑定了占位符（pending/review），升级为真实 turnId 而不清空已采集的计时与流式数据
    if (
      turnId &&
      st.activeTurnId !== null &&
      (st.initializedTurnId === "pending" || st.initializedTurnId === "review")
    ) {
      st.initializedTurnId = turnId;
      st.activeTurnId = turnId;
      st.lastTurnId = turnId;
      return;
    }
    const now = Date.now();
    st.initializedTurnId = turnId || null;
    st.activeTurnId = turnId;
    st.lastTurnId = turnId;
    st.status = "inProgress";
    st.agentTextByItem.clear();
    st.fileChangePathsByItem.clear();
    st.lastReply = "";
    st.lastReplyOrigLen = 0;
    st.reviewOutput = null;
    st.reviewOutputOrigLen = 0;
    st.changedFiles.clear();
    st.recentActions = [];
    st.turnStartedAt = now;
    st.turnFirstDeltaAt = null;
    st.turnBaseUsage = st.rawTotalUsage ? { ...st.rawTotalUsage } : null;
    st.turnHasUsageUpdate = false;
    st.isReviewTurn = turnId === "review";
    st.activeToolIds.clear();
    st.pauseStartedAt = null;
    st.turnPausedMs = 0;
    st.lastError = null;
    st.updatedAt = now;
  }

  private noteFirstResponse(st: ThreadRuntime, now = Date.now()): void {
    if (st.turnStartedAt !== null && st.turnFirstDeltaAt === null) {
      st.turnFirstDeltaAt = now;
    }
  }

  applyExternalTurnUsage(
    threadId: string,
    usage: { inputTokens: number; cachedTokens: number; outputTokens: number; totalTokens: number }
  ): void {
    if (usage.totalTokens <= 0) return;
    this.sessionTokens.input += usage.inputTokens;
    this.sessionTokens.cached += usage.cachedTokens;
    this.sessionTokens.output += usage.outputTokens;
    this.sessionTokens.total += usage.totalTokens;
    const st = this.threads.get(threadId);
    if (!st) return;
    const prev = st.tokenUsage;
    st.tokenUsage = {
      input: (prev?.input ?? 0) + usage.inputTokens,
      cached: (prev?.cached ?? 0) + usage.cachedTokens,
      output: (prev?.output ?? 0) + usage.outputTokens,
      total: (prev?.total ?? 0) + usage.totalTokens,
      contextTokens: usage.totalTokens,
      contextWindow: prev?.contextWindow ?? null,
    };
  }

  clearTurnSummary(threadId: string): void {
    const st = this.threads.get(threadId);
    if (!st) return;
    st.initializedTurnId = null;
    st.activeTurnId = null;
    st.lastTurnId = null;
    st.status = "idle";
    st.appliedGuardrailsHash = null;
    st.agentTextByItem.clear();
    st.fileChangePathsByItem.clear();
    st.activeToolIds.clear();
    this.clearPendingRequests(st);
    st.rawTotalUsage = null;
    st.rawLastUsage = null;
    st.turnBaseUsage = null;
    st.turnHasUsageUpdate = false;
    st.isReviewTurn = false;
    st.lastReply = "";
    st.lastReplyOrigLen = 0;
    st.reviewOutput = null;
    st.reviewOutputOrigLen = 0;
    st.changedFiles.clear();
    st.recentActions = [];
    st.lastError = null;
    st.updatedAt = Date.now();
  }

  onDisconnect(reason: string): void {
    for (const st of this.threads.values()) {
      if (st.turnHasUsageUpdate) {
        const d = this.computeTurnTokenDelta(st);
        if (d.totalTokens > 0) {
          this.sessionTokens.input += d.inputTokens;
          this.sessionTokens.cached += d.cachedTokens;
          this.sessionTokens.output += d.outputTokens;
          this.sessionTokens.total += d.totalTokens;
        }
      }
      st.loaded = false;
      st.agentTextByItem.clear();
      st.fileChangePathsByItem.clear();
      st.activeToolIds.clear();
      st.pauseStartedAt = null;
      st.rawTotalUsage = null;
      st.rawLastUsage = null;
      st.turnBaseUsage = null;
      st.turnHasUsageUpdate = false;
      if (st.status === "inProgress" || st.status === "waiting_approval") {
        st.status = "failed";
        st.activeTurnId = null;
        st.lastError = reason;
      }
      st.pendingRequests.clear();
    }
    this.requestIndex.clear();
    this.pruneIdleThreads();
    // 普通等待可读取断线后的失败状态，压缩等待没有收到完成通知。
    for (const waiter of this.waiters) waiter.finish(waiter.matches());
  }

  private pushAction(st: ThreadRuntime, action: string): void {
    st.recentActions.push(action);
    if (st.recentActions.length > MAX_RECENT_ACTIONS) {
      st.recentActions.shift();
    }
  }

  handleNotification(method: string, params: Record<string, unknown>): void {
    if (method === "account/rateLimits/updated") {
      const rl = params.rateLimits;
      if (rl && typeof rl === "object") {
        this.onRateLimitsUpdate?.(rl as Record<string, unknown>);
      }
      return;
    }

    const threadId = asString(params.threadId) ?? asString((params.thread as Record<string, unknown> | undefined)?.id);

    if (method === "serverRequest/resolved") {
      const reqId = params.requestId !== undefined ? String(params.requestId) : null;
      if (reqId) {
        const ownerId = this.requestIndex.get(reqId) ?? threadId;
        this.requestIndex.delete(reqId);
        if (ownerId) {
          const st = this.threads.get(ownerId);
          if (st) {
            st.pendingRequests.delete(reqId);
            if (st.status === "waiting_approval" && st.pendingRequests.size === 0 && st.activeTurnId) {
              st.status = "inProgress";
            }
            this.syncPauseInterval(st);
            st.updatedAt = Date.now();
          }
        }
        this.notifyWaiters();
      }
      return;
    }

    if (!threadId) return;
    // 卸载可能晚于 RPC 返回。终态通知不得重新创建已移除的主会话或子会话。
    if (method === "thread/closed") {
      this.markUnloaded(threadId);
      this.notifyWaiters(undefined, threadId);
      return;
    }
    if (method === "thread/status/changed" && (params.status as { type?: string } | undefined)?.type === "notLoaded") {
      const existing = this.get(threadId);
      if (!existing || !this.hasActiveWork(existing)) this.markUnloaded(threadId);
      return;
    }
    if (method === "thread/archived" || method === "thread/deleted") {
      this.knownSubthreadIds.delete(threadId);
      this.remove(threadId);
      this.onThreadDeleted?.(threadId);
      this.notifyWaiters(threadId, threadId);
      return;
    }
    if (method === "thread/started") {
      const t = params.thread as Record<string, unknown> | undefined;
      const parentId = asString(t?.parentThreadId);
      const srcObj = t?.source && typeof t.source === "object" ? (t.source as Record<string, unknown>) : null;
      const isSubAgent = Boolean(parentId || (srcObj && ("subAgent" in srcObj || "subagent" in srcObj)));
      if (isSubAgent) {
        this.rememberSubthread(threadId, parentId);
        if (!this.threads.has(threadId)) return;
      }
    } else if (this.knownSubthreadIds.has(threadId) && !this.threads.has(threadId)) {
      return;
    }

    const st = this.getOrCreate(threadId);
    st.updatedAt = Date.now();

    switch (method) {
      case "thread/started": {
        const t = params.thread as Record<string, unknown> | undefined;
        st.loaded = true;
        if (asString(t?.cwd)) st.cwd = asString(t?.cwd)!;
        if (!st.model && asString(t?.model)) st.model = asString(t?.model)!;
        if (!st.effort && asString(t?.reasoningEffort)) st.effort = asString(t?.reasoningEffort)!;
        break;
      }

      case "thread/settings/updated": {
        const ts = params.threadSettings as Record<string, unknown> | undefined;
        if (ts && typeof ts === "object") {
          if (!st.model && asString(ts.model)) st.model = asString(ts.model)!;
          if (!st.effort && asString(ts.effort)) st.effort = asString(ts.effort)!;
        }
        break;
      }

      case "turn/started": {
        const turn = params.turn as Record<string, unknown> | undefined;
        const turnId = asString(turn?.rootTurnId) ?? asString(turn?.id);
        if (turnId) {
          // 外层轮次已在运行期间（如 review 或自动审批派生内部子轮次），不重置当前轮次的计时与流式状态
          if (
            st.activeTurnId !== null &&
            st.initializedTurnId !== null &&
            st.initializedTurnId !== "pending" &&
            st.initializedTurnId !== "review"
          ) {
            break;
          }
          this.markTurnStarting(threadId, turnId);
        } else if (st.status === "idle") {
          st.status = "inProgress";
        }
        break;
      }

      case "item/started": {
        const item = params.item as Record<string, unknown> | undefined;
        if (!item) break;
        const itemType = asString(item.type);
        const itemId = asString(item.id);
        if (itemType === "enteredReviewMode") {
          st.isReviewTurn = true;
        } else if (itemType && itemType !== "userMessage") {
          this.noteFirstResponse(st);
        }
        if (itemType === "fileChange" && itemId && Array.isArray(item.changes)) {
          const paths = (item.changes as Array<Record<string, unknown>>)
            .map((c) => asString(c?.path))
            .filter((p): p is string => Boolean(p));
          if (paths.length > 0) st.fileChangePathsByItem.set(itemId, paths);
        } else if ((itemType === "commandExecution" || itemType === "mcpToolCall") && itemId) {
          st.activeToolIds.add(itemId);
          this.syncPauseInterval(st);
        }
        break;
      }

      case "item/reasoning/textDelta":
      case "item/reasoning/summaryTextDelta":
      case "item/plan/delta": {
        this.noteFirstResponse(st);
        break;
      }

      case "item/agentMessage/delta": {
        this.noteFirstResponse(st);
        const itemId = asString(params.itemId) ?? "_default";
        const delta = typeof params.delta === "string" ? params.delta : "";
        if (delta) {
          const prev = st.agentTextByItem.get(itemId) ?? { text: "", origLen: 0 };
          const origLen = prev.origLen + delta.length;
          const text =
            prev.text.length < MAX_ITEM_TEXT_CHARS
              ? (prev.text + delta).slice(0, MAX_ITEM_TEXT_CHARS)
              : prev.text;
          st.agentTextByItem.set(itemId, { text, origLen });
          st.lastReply = text;
          st.lastReplyOrigLen = origLen;
        }
        break;
      }

      case "item/completed": {
        const item = params.item as Record<string, unknown> | undefined;
        if (!item) break;
        const itemType = asString(item.type);
        if (itemType === "enteredReviewMode" || itemType === "exitedReviewMode") {
          st.isReviewTurn = true;
        }
        if (itemType && itemType !== "userMessage" && itemType !== "enteredReviewMode") {
          this.noteFirstResponse(st);
        }
        const itemIdForTiming = asString(item.id);
        if (itemIdForTiming && st.activeToolIds.delete(itemIdForTiming)) {
          this.syncPauseInterval(st);
        }
        if (itemType === "agentMessage") {
          const text = typeof item.text === "string" ? item.text : "";
          const id = asString(item.id) ?? "_default";
          if (text) {
            const capped = text.slice(0, MAX_ITEM_TEXT_CHARS);
            st.agentTextByItem.set(id, { text: capped, origLen: text.length });
            st.lastReply = capped;
            st.lastReplyOrigLen = text.length;
          }
        } else if (itemType === "fileChange") {
          const status = asString(item.status);
          const itemId = asString(item.id);
          if (itemId) st.fileChangePathsByItem.delete(itemId);
          const changes = Array.isArray(item.changes) ? item.changes : [];
          if (!status || status === "completed") {
            for (const c of changes) {
              const p = asString((c as Record<string, unknown>)?.path);
              if (p) {
                st.changedFiles.add(p);
                this.pushAction(st, `edit: ${p}`);
              }
            }
          } else {
            this.pushAction(st, `edit (${status})`);
          }
        } else if (itemType === "commandExecution") {
          const cmd = asString(item.command) ?? "";
          const exitCode = typeof item.exitCode === "number" ? item.exitCode : null;
          if (cmd) {
            const shortCmd = cmd.replace(/\s+/g, " ").slice(0, 70);
            this.pushAction(st, `cmd: ${shortCmd}${exitCode !== null ? ` (exit ${exitCode})` : ""}`);
          }
        } else if (itemType === "exitedReviewMode") {
          const review = asString(item.review);
          if (review) {
            const capped = review.slice(0, MAX_ITEM_TEXT_CHARS);
            st.reviewOutput = capped;
            st.reviewOutputOrigLen = review.length;
            if (!st.lastReply) {
              st.lastReply = capped;
              st.lastReplyOrigLen = review.length;
            }
          }
        }
        break;
      }

      case "turn/diff/updated": {
        const diff = typeof params.diff === "string" ? params.diff : "";
        if (diff) extractFilesFromDiff(diff, st.changedFiles);
        break;
      }

      case "thread/tokenUsage/updated": {
        const usage = params.tokenUsage as Record<string, unknown> | undefined;
        const total = (usage?.total ?? usage?.last) as Record<string, unknown> | undefined;
        const last = usage?.last as Record<string, unknown> | undefined;
        if (total && typeof total === "object") {
          const rawTotal: RawUsageSnapshot = {
            input: Number(total.inputTokens ?? 0),
            cached: Number(total.cachedInputTokens ?? 0),
            output: Number(total.outputTokens ?? 0),
            reasoning: Number(total.reasoningOutputTokens ?? 0),
            total: Number(total.totalTokens ?? 0),
          };
          const rawLast: RawUsageSnapshot | null =
            last && typeof last === "object"
              ? {
                  input: Number(last.inputTokens ?? 0),
                  cached: Number(last.cachedInputTokens ?? 0),
                  output: Number(last.outputTokens ?? 0),
                  reasoning: Number(last.reasoningOutputTokens ?? 0),
                  total: Number(last.totalTokens ?? 0),
                }
              : null;
          st.rawTotalUsage = rawTotal;
          st.rawLastUsage = rawLast;
          const hasCompleteLast = Boolean(
            last &&
              typeof last === "object" &&
              typeof last.inputTokens === "number" &&
              typeof last.outputTokens === "number"
          );
          if (st.turnBaseUsage === null) {
            // 新线程首步 total === last 自动得 0 基线；恢复旧线程首步按完整 last 反推本轮前累计基线，多步工具调用不漏算
            st.turnBaseUsage =
              hasCompleteLast && rawLast
                ? {
                    input: Math.max(0, rawTotal.input - rawLast.input),
                    cached: Math.max(0, rawTotal.cached - rawLast.cached),
                    output: Math.max(0, rawTotal.output - rawLast.output),
                    reasoning: Math.max(0, rawTotal.reasoning - rawLast.reasoning),
                    total: Math.max(0, rawTotal.total - rawLast.total),
                  }
                : { input: 0, cached: 0, output: 0, reasoning: 0, total: 0 };
          }
          st.turnHasUsageUpdate = true;

          const contextTokens = rawLast?.total;
          st.tokenUsage = {
            input: rawTotal.input,
            cached: rawTotal.cached,
            output: rawTotal.output,
            total: rawTotal.total,
            ...(typeof contextTokens === "number" && Number.isFinite(contextTokens) ? { contextTokens } : {}),
            contextWindow: typeof usage?.modelContextWindow === "number" ? usage.modelContextWindow : null,
          };
        }
        break;
      }

      case "turn/completed": {
        const turn = params.turn as Record<string, unknown> | undefined;
        const status = asString(turn?.status);
        const rawTurnId = asString(turn?.id);
        const rootTurnId = asString(turn?.rootTurnId);
        const turnId = rootTurnId ?? rawTurnId;
        if (turnId && st.initializedTurnId === turnId && !st.loaded) break;
        st.loaded = true;
        // 若是嵌套子轮次结束而外层根轮次仍在运行，等待外层根轮次完成再结算
        if (rootTurnId && rawTurnId && rootTurnId !== rawTurnId && st.activeTurnId === rootTurnId) {
          break;
        }
        // 仅在当前无活跃轮次（完成通知早于 turn/started 到达）时清理上一轮遗留回复，保留本轮已到达的 tokenUsage 更新
        if (st.activeTurnId === null && turnId && st.initializedTurnId !== turnId) {
          st.agentTextByItem.clear();
          st.fileChangePathsByItem.clear();
          st.lastReply = "";
          st.lastReplyOrigLen = 0;
          st.reviewOutput = null;
          st.reviewOutputOrigLen = 0;
          st.changedFiles.clear();
          st.recentActions = [];
          st.turnStartedAt = null;
          st.turnFirstDeltaAt = null;
          st.turnPausedMs = 0;
        }
        if (turnId) {
          st.initializedTurnId = turnId;
          st.lastTurnId = turnId;
        }
        st.activeTurnId = null;
        this.clearPendingRequests(st);
        if (status !== "failed") st.lastError = null;
        if (status === "interrupted") {
          st.status = "interrupted";
        } else if (status === "failed") {
          st.status = "failed";
          const errObj = turn?.error as Record<string, unknown> | undefined;
          st.lastError = asString(errObj?.message) ?? "turn failed";
        } else {
          st.status = "completed";
        }
        // 从最终 turn.items 兜底提取 agentMessage / exitedReviewMode
        if (Array.isArray(turn?.items)) {
          for (const it of turn.items as Array<Record<string, unknown>>) {
            if (it?.type === "enteredReviewMode" || it?.type === "exitedReviewMode") {
              st.isReviewTurn = true;
            }
            if (!st.lastReply && it?.type === "agentMessage" && typeof it.text === "string" && it.text.trim()) {
              st.lastReply = it.text.slice(0, MAX_ITEM_TEXT_CHARS);
              st.lastReplyOrigLen = it.text.length;
            } else if (it?.type === "exitedReviewMode" && typeof it.review === "string" && it.review.trim()) {
              const capped = it.review.slice(0, MAX_ITEM_TEXT_CHARS);
              if (!st.reviewOutput) {
                st.reviewOutput = capped;
                st.reviewOutputOrigLen = it.review.length;
              }
              if (!st.lastReply) {
                st.lastReply = capped;
                st.lastReplyOrigLen = it.review.length;
              }
            }
          }
        }
        const serverDurationMs =
          typeof turn?.durationMs === "number" && Number.isFinite(turn.durationMs) && turn.durationMs > 0
            ? Math.round(turn.durationMs)
            : typeof turn?.startedAt === "number" &&
                typeof turn?.completedAt === "number" &&
                turn.completedAt > turn.startedAt
              ? Math.round((turn.completedAt - turn.startedAt) * 1000)
              : 0;
        st.agentTextByItem.clear();
        st.fileChangePathsByItem.clear();
        this.emitTurnMetric(st, turnId || st.lastTurnId || "", serverDurationMs);
        this.onTurnSettled?.(threadId, st.lastTurnId);
        this.notifyWaiters(threadId);
        break;
      }

      case "error": {
        if (params.willRetry !== false) break;
        const err = params.error as Record<string, unknown> | undefined;
        const msg = asString(err?.message) ?? asString(params.message);
        if (msg) st.lastError = msg;
        this.clearPendingRequests(st);
        st.activeToolIds.clear();
        st.pauseStartedAt = null;
        st.status = "failed";
        st.activeTurnId = null;
        this.onTurnSettled?.(threadId, st.lastTurnId);
        this.notifyWaiters(threadId);
        break;
      }
    }
  }

  handleServerRequest(client: CodexAppServerClient, rpcId: RpcId, method: string, params: Record<string, unknown>): void {
    const requestId = String(rpcId);
    const threadId = asString(params.threadId) ?? asString(params.conversationId);
    const turnId = asString(params.turnId);

    let kind: PendingServerRequest["kind"] | null = null;
    let summary = "";
    const details: Record<string, unknown> = {};

    if (method === "item/commandExecution/requestApproval" || method === "execCommandApproval") {
      kind = "command";
      const cmd =
        asString(params.command) ??
        (Array.isArray(params.command) ? (params.command as string[]).join(" ") : "");
      const cwd = asString(params.cwd);
      const reason = asString(params.reason);
      const netCtx =
        params.networkApprovalContext && typeof params.networkApprovalContext === "object"
          ? (params.networkApprovalContext as Record<string, unknown>)
          : null;
      const host = asString(netCtx?.host);
      summary = `请求执行命令: ${cmd.slice(0, 160)}${host ? ` | 网络: ${host}` : ""}${reason ? ` | 原因: ${reason}` : ""}`;
      details.command = cmd;
      if (cwd) details.cwd = cwd;
      if (reason) details.reason = reason;
      if (netCtx) details.networkApprovalContext = netCtx;
      if (params.additionalPermissions) details.additionalPermissions = params.additionalPermissions;
      if (params.proposedExecpolicyAmendment) details.proposedExecpolicyAmendment = params.proposedExecpolicyAmendment;
    } else if (method === "item/fileChange/requestApproval" || method === "applyPatchApproval") {
      kind = "file_change";
      const reason = asString(params.reason);
      const grantRoot = asString(params.grantRoot);
      const itemId = asString(params.itemId);
      const stPrev = threadId ? this.threads.get(threadId) : undefined;
      const fromMap =
        params.fileChanges && typeof params.fileChanges === "object"
          ? Object.keys(params.fileChanges as Record<string, unknown>)
          : [];
      const fromStarted = itemId && stPrev ? (stPrev.fileChangePathsByItem.get(itemId) ?? []) : [];
      const files = fromMap.length > 0 ? fromMap : fromStarted;
      summary = `请求修改文件${files.length ? `: ${files.slice(0, 5).join(", ")}` : ""}${grantRoot ? ` (目录: ${grantRoot})` : ""}${reason ? ` | ${reason}` : ""}`;
      if (files.length) details.files = files;
      if (grantRoot) details.grantRoot = grantRoot;
      if (reason) details.reason = reason;
      if (itemId) details.itemId = itemId;
    } else if (method === "item/permissions/requestApproval") {
      kind = "permissions";
      const reason = asString(params.reason);
      const permStr = params.permissions ? JSON.stringify(params.permissions).slice(0, 160) : "";
      summary = `请求额外权限${permStr ? `: ${permStr}` : ""}${reason ? ` | ${reason}` : ""}`;
      details.permissions = params.permissions ?? {};
      if (reason) details.reason = reason;
    } else if (method === "item/tool/requestUserInput") {
      kind = "user_input";
      const questions = Array.isArray(params.questions) ? params.questions : [];
      const firstQ = questions[0] as Record<string, unknown> | undefined;
      summary = `Codex 请求用户输入: ${asString(firstQ?.question) ?? `${questions.length} 个问题`}`;
      details.questions = questions;
    }

    if (!kind || !threadId) {
      client.rejectServerRequest(rpcId, -32601, `Unsupported client request method: ${method}`);
      return;
    }

    const st = this.getOrCreate(threadId, { loaded: true });
    const req: PendingServerRequest = {
      requestId,
      rpcId,
      method,
      threadId,
      turnId,
      kind,
      summary,
      details,
      createdAt: new Date().toISOString(),
    };
    st.pendingRequests.set(requestId, req);
    this.requestIndex.set(requestId, threadId);
    st.status = "waiting_approval";
    this.syncPauseInterval(st);
    st.updatedAt = Date.now();
    this.notifyWaiters();
  }

  respondPending(
    client: CodexAppServerClient,
    opts: {
      requestId?: string;
      threadId?: string;
      decision?: "accept" | "acceptForSession" | "decline" | "cancel";
      answer?: string;
      answers?: Record<string, string[]>;
    }
  ): PendingServerRequest {
    let target: PendingServerRequest | undefined;

    if (opts.requestId) {
      const ownerId = this.requestIndex.get(opts.requestId);
      if (ownerId) {
        target = this.threads.get(ownerId)?.pendingRequests.get(opts.requestId);
      }
    } else if (opts.threadId) {
      const st = this.threads.get(opts.threadId);
      const list = st ? [...st.pendingRequests.values()] : [];
      if (list.length > 1) {
        throw new Error(`线程 ${opts.threadId} 存在 ${list.length} 个待处理请求，必须显式传入 requestId`);
      }
      target = list[0];
    } else {
      const all: PendingServerRequest[] = [];
      for (const st of this.threads.values()) {
        all.push(...st.pendingRequests.values());
      }
      if (all.length > 1) {
        throw new Error(`当前存在 ${all.length} 个待处理请求，必须显式传入 requestId`);
      }
      target = all[0];
    }

    if (!target) {
      throw new Error("未找到匹配的待处理审批/反问请求，请先用 control(action='status') 查看 requestId");
    }

    let result: Record<string, unknown>;

    if (target.method === "item/tool/requestUserInput") {
      const formatted: Record<string, { answers: string[] }> = {};
      if (opts.answers && Object.keys(opts.answers).length > 0) {
        for (const [qid, list] of Object.entries(opts.answers)) {
          formatted[qid] = { answers: Array.isArray(list) ? list : [String(list)] };
        }
      } else {
        const questions = Array.isArray(target.details.questions)
          ? (target.details.questions as Array<Record<string, unknown>>)
          : [];
        if (opts.answer === undefined) {
          throw new Error("回复用户输入请求必须提供 answer 或 answers");
        }
        for (const q of questions) {
          const qid = asString(q.id);
          if (qid) formatted[qid] = { answers: [opts.answer] };
        }
      }
      result = { answers: formatted };
    } else {
      // 审批类请求必须显式声明 decision，严禁默认放行 accept
      if (!opts.decision) {
        throw new Error(
          `审批请求 (${target.kind}, requestId=${target.requestId}) 必须显式传入 decision (accept/acceptForSession/decline/cancel)`
        );
      }
      const decision = opts.decision;
      if (target.method === "item/commandExecution/requestApproval" || target.method === "item/fileChange/requestApproval") {
        result = { decision };
      } else if (target.method === "execCommandApproval" || target.method === "applyPatchApproval") {
        const legacy =
          decision === "accept"
            ? "approved"
            : decision === "acceptForSession"
              ? "approved_for_session"
              : decision === "cancel"
                ? "abort"
                : "denied";
        result = { decision: legacy };
      } else if (target.method === "item/permissions/requestApproval") {
        const granted = decision === "accept" || decision === "acceptForSession";
        result = {
          permissions: granted ? (target.details.permissions ?? {}) : {},
          scope: decision === "acceptForSession" ? "session" : "turn",
        };
      } else {
        throw new Error(`未知服务端请求类型: ${target.method}`);
      }
    }

    client.respondToServerRequest(target.rpcId, result);
    this.requestIndex.delete(target.requestId);
    const st = this.threads.get(target.threadId);
    if (st) {
      st.pendingRequests.delete(target.requestId);
      if (st.status === "waiting_approval" && st.pendingRequests.size === 0) {
        st.status = st.activeTurnId ? "inProgress" : "idle";
      }
      this.syncPauseInterval(st);
      st.updatedAt = Date.now();
    }
    return target;
  }

  private computeTurnTokenDelta(st: ThreadRuntime): {
    inputTokens: number;
    cachedTokens: number;
    outputTokens: number;
    totalTokens: number;
  } {
    let inputTokens = 0;
    let cachedTokens = 0;
    let outputRaw = 0;
    let reasoningRaw = 0;
    let totalTokens = 0;

    if (st.turnHasUsageUpdate) {
      if (st.turnBaseUsage && st.rawTotalUsage && st.rawTotalUsage.total >= st.turnBaseUsage.total) {
        inputTokens = Math.max(0, st.rawTotalUsage.input - st.turnBaseUsage.input);
        cachedTokens = Math.max(0, st.rawTotalUsage.cached - st.turnBaseUsage.cached);
        outputRaw = Math.max(0, st.rawTotalUsage.output - st.turnBaseUsage.output);
        reasoningRaw = Math.max(0, st.rawTotalUsage.reasoning - st.turnBaseUsage.reasoning);
        totalTokens = Math.max(0, st.rawTotalUsage.total - st.turnBaseUsage.total);
      } else if (st.rawLastUsage) {
        inputTokens = Math.max(0, st.rawLastUsage.input);
        cachedTokens = Math.max(0, st.rawLastUsage.cached);
        outputRaw = Math.max(0, st.rawLastUsage.output);
        reasoningRaw = Math.max(0, st.rawLastUsage.reasoning);
        totalTokens = Math.max(0, st.rawLastUsage.total);
      } else if (st.rawTotalUsage) {
        inputTokens = Math.max(0, st.rawTotalUsage.input);
        cachedTokens = Math.max(0, st.rawTotalUsage.cached);
        outputRaw = Math.max(0, st.rawTotalUsage.output);
        reasoningRaw = Math.max(0, st.rawTotalUsage.reasoning);
        totalTokens = Math.max(0, st.rawTotalUsage.total);
      }
    }

    // 避免把已含在 outputTokens 内的 reasoningOutputTokens 重复相加导致速度虚高
    const outputTokens =
      inputTokens + outputRaw === totalTokens
        ? outputRaw
        : Math.max(outputRaw, Math.min(outputRaw + reasoningRaw, Math.max(0, totalTokens - inputTokens)));

    return { inputTokens, cachedTokens, outputTokens, totalTokens };
  }

  private emitTurnMetric(st: ThreadRuntime, turnId: string, serverDurationMs = 0): void {
    const now = Date.now();
    if (st.pauseStartedAt !== null) {
      st.turnPausedMs += Math.max(0, now - st.pauseStartedAt);
      st.pauseStartedAt = null;
    }
    st.activeToolIds.clear();
    const isReviewTurn = st.isReviewTurn;
    st.isReviewTurn = false;
    if (st.turnStartedAt === null && !st.turnHasUsageUpdate && serverDurationMs <= 0) return;

    const localDurationMs = st.turnStartedAt !== null ? Math.max(0, now - st.turnStartedAt) : 0;
    const durationMs = localDurationMs > 0 ? localDurationMs : serverDurationMs;
    const ttftMs =
      st.turnStartedAt !== null && st.turnFirstDeltaAt !== null
        ? Math.max(0, st.turnFirstDeltaAt - st.turnStartedAt)
        : null;
    const genMs = durationMs > 0 ? Math.max(200, durationMs - st.turnPausedMs) : 0;

    const { inputTokens, cachedTokens, outputTokens, totalTokens } = this.computeTurnTokenDelta(st);

    if (totalTokens === 0 && !st.lastReply && !st.reviewOutput && st.status === "completed") {
      return;
    }

    if (totalTokens > 0) {
      this.sessionTokens.input += inputTokens;
      this.sessionTokens.cached += cachedTokens;
      this.sessionTokens.output += outputTokens;
      this.sessionTokens.total += totalTokens;
    }

    if (this.onTurnCompleted) {
      const cacheRate =
        inputTokens > 0 ? Math.round(Math.max(0, Math.min(100, (cachedTokens / inputTokens) * 100)) * 10) / 10 : null;
      const tokPerSec =
        outputTokens > 0 && genMs > 0 ? Math.round((outputTokens / (genMs / 1000)) * 10) / 10 : null;

      this.onTurnCompleted(
        {
          ts: now,
          threadId: st.threadId,
          turnId,
          cwd: st.cwd,
          project: extractProjectName(st.cwd),
          model: st.model || "unknown",
          ...(st.effort ? { effort: st.effort } : {}),
          ...(st.serviceTier ? { serviceTier: st.serviceTier } : {}),
          status: st.status,
          durationMs,
          ttftMs,
          genMs,
          inputTokens,
          cachedTokens,
          outputTokens,
          totalTokens,
          cacheRate,
          tokPerSec,
        },
        { isReviewTurn }
      );
    }

    st.turnStartedAt = null;
    st.turnFirstDeltaAt = null;
    st.turnBaseUsage = st.rawTotalUsage ? { ...st.rawTotalUsage } : null;
    st.turnHasUsageUpdate = false;
    st.turnPausedMs = 0;
  }

  private isSettled(threadId: string): boolean {
    const st = this.threads.get(threadId);
    if (!st) return true;
    return st.status !== "inProgress";
  }

  private matchesWait(threadIds: string[], mode: "all" | "any"): boolean {
    if (threadIds.length === 0) return true;
    return mode === "any"
      ? threadIds.some((id) => this.isSettled(id))
      : threadIds.every((id) => this.isSettled(id));
  }

  private notifyWaiters(completedThreadId?: string, closedThreadId?: string): void {
    for (const waiter of this.waiters) {
      if (waiter.matches(completedThreadId, closedThreadId)) waiter.finish(true);
    }
  }

  private registerWaiter(matches: Waiter["matches"], waitSeconds: number) {
    let waiter: Waiter;
    const promise = new Promise<boolean>((resolve) => {
      waiter = {
        matches,
        finish: (settled) => {
          clearTimeout(timer);
          this.waiters.delete(waiter);
          resolve(settled);
        },
      };
      const timer = setTimeout(() => waiter.finish(false), waitSeconds * 1000);
      this.waiters.add(waiter);
    });
    return { promise, cancel: () => waiter.finish(false) };
  }

  waitForNextCompletion(threadId: string, waitSeconds: number) {
    return this.registerWaiter((completedThreadId) => completedThreadId === threadId, waitSeconds);
  }

  waitForUnload(threadId: string, waitSeconds: number) {
    return this.registerWaiter((_, closedId) => closedId === threadId, waitSeconds);
  }

  async waitFor(threadIds: string[], mode: "all" | "any", waitSeconds: number): Promise<boolean> {
    const matches = () => this.matchesWait(threadIds, mode);
    if (matches()) return true;
    if (waitSeconds <= 0) return false;
    return this.registerWaiter(matches, waitSeconds).promise;
  }

  getSessionTokenTotals(): { input: number; cached: number; output: number; total: number } {
    let input = this.sessionTokens.input;
    let cached = this.sessionTokens.cached;
    let output = this.sessionTokens.output;
    let total = this.sessionTokens.total;
    for (const st of this.threads.values()) {
      if (st.turnHasUsageUpdate) {
        const d = this.computeTurnTokenDelta(st);
        input += d.inputTokens;
        cached += d.cachedTokens;
        output += d.outputTokens;
        total += d.totalTokens;
      }
    }
    return { input, cached, output, total };
  }

  /**
   * 生成极简低 Token 的线程状态快照。
   */
  buildSummary(threadId: string, maxReplyChars = 12_000): Record<string, unknown> {
    const st = this.threads.get(threadId);
    if (!st) {
      return { threadId, status: "unknown" };
    }
    const useReview = Boolean(st.reviewOutput);
    const replyRaw = useReview ? st.reviewOutput! : st.lastReply;
    const replyOrigLen = useReview ? st.reviewOutputOrigLen : st.lastReplyOrigLen;
    const { text: reply, truncated } =
      maxReplyChars > 0 ? truncateText(replyRaw, maxReplyChars, replyOrigLen) : { text: "", truncated: false };
    const pending = [...st.pendingRequests.values()].map((r) => ({
      requestId: r.requestId,
      kind: r.kind,
      summary: r.summary,
      details: r.details,
      ...(r.kind === "user_input" ? { questions: r.details.questions } : {}),
    }));

    const out: Record<string, unknown> = {
      threadId: st.threadId,
      turnId: st.activeTurnId ?? st.lastTurnId,
      status: st.status,
      ...(st.cwd ? { cwd: st.cwd } : {}),
      model: st.model || undefined,
      effort: st.effort || undefined,
      serviceTier: st.serviceTier || undefined,
    };

    if (reply) {
      out.reply = reply;
      if (truncated) out.replyTruncated = true;
    }
    if (st.changedFiles.size > 0) {
      out.changedFiles = [...st.changedFiles];
    }
    if (st.status === "inProgress" && st.recentActions.length > 0) {
      out.recentActions = st.recentActions;
    }
    if (pending.length > 0) {
      out.pendingRequests = pending;
    }
    if (st.lastError) {
      out.error = st.lastError;
    }
    if (st.tokenUsage) {
      out.usage = st.tokenUsage;
    }
    if (st.status === "completed" && (reply || st.changedFiles.size > 0)) {
      out.verify = VERIFY_HINT;
    }
    return out;
  }
}
