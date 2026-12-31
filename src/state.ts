import type { CodexAppServerClient, RpcId } from "./app-server.js";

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
  agentTextByItem: Map<string, string>;
  fileChangePathsByItem: Map<string, string[]>;
  lastReply: string;
  reviewOutput: string | null;
  changedFiles: Set<string>;
  recentActions: string[];
  tokenUsage: CompactTokenUsage | null;
  lastError: string | null;
  pendingRequests: Map<string, PendingServerRequest>;
  updatedAt: number;
}

interface Waiter {
  matches: (completedThreadId?: string) => boolean;
  finish: (settled: boolean) => void;
}

const MAX_ITEM_TEXT_CHARS = 180_000;
const MAX_RECENT_ACTIONS = 8;
const VERIFY_HINT = "按源码核验是否存在过度防御、局部视野或过拟合后再采纳";

function truncateText(text: string, limit: number): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  return {
    text: `${text.slice(0, limit)}\n...[已截断，原长 ${text.length} 字符；可用 info(action="read", fullReply=true) 查看完整记录]`,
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
  private requestIndex = new Map<string, string>(); // requestId -> threadId
  private waiters = new Set<Waiter>();
  private onRateLimitsUpdate?: (rateLimits: Record<string, unknown>) => void;

  constructor(opts?: { onRateLimitsUpdate?: (rateLimits: Record<string, unknown>) => void }) {
    this.onRateLimitsUpdate = opts?.onRateLimitsUpdate;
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
        reviewOutput: null,
        changedFiles: new Set(),
        recentActions: [],
        tokenUsage: null,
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

  listTracked(): ThreadRuntime[] {
    return [...this.threads.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  hasActiveWork(thread?: ThreadRuntime): boolean {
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
    const st = this.getOrCreate(threadId, { loaded: true });
    if (turnId && st.initializedTurnId === turnId) {
      return;
    }
    st.initializedTurnId = turnId || null;
    st.activeTurnId = turnId;
    st.lastTurnId = turnId;
    st.status = "inProgress";
    st.agentTextByItem.clear();
    st.fileChangePathsByItem.clear();
    st.lastReply = "";
    st.reviewOutput = null;
    st.changedFiles.clear();
    st.recentActions = [];
    st.lastError = null;
    st.updatedAt = Date.now();
  }

  clearTurnSummary(threadId: string): void {
    const st = this.threads.get(threadId);
    if (!st) return;
    st.initializedTurnId = null;
    st.activeTurnId = null;
    st.lastTurnId = null;
    st.status = "idle";
    st.agentTextByItem.clear();
    st.fileChangePathsByItem.clear();
    st.lastReply = "";
    st.reviewOutput = null;
    st.changedFiles.clear();
    st.recentActions = [];
    st.lastError = null;
    st.updatedAt = Date.now();
  }

  onDisconnect(reason: string): void {
    for (const st of this.threads.values()) {
      st.loaded = false;
      if (st.status === "inProgress" || st.status === "waiting_approval") {
        st.status = "failed";
        st.activeTurnId = null;
        st.lastError = reason;
      }
      st.pendingRequests.clear();
    }
    this.requestIndex.clear();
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
            st.updatedAt = Date.now();
          }
        }
        this.notifyWaiters();
      }
      return;
    }

    if (!threadId) return;
    const st = this.getOrCreate(threadId);
    st.updatedAt = Date.now();

    switch (method) {
      case "thread/started": {
        const t = params.thread as Record<string, unknown> | undefined;
        st.loaded = true;
        if (asString(t?.cwd)) st.cwd = asString(t?.cwd)!;
        break;
      }

      case "thread/closed":
      case "thread/archived": {
        st.loaded = false;
        break;
      }

      case "turn/started": {
        const turn = params.turn as Record<string, unknown> | undefined;
        const turnId = asString(turn?.id);
        if (turnId) {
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
        if (itemType === "fileChange" && itemId && Array.isArray(item.changes)) {
          const paths = (item.changes as Array<Record<string, unknown>>)
            .map((c) => asString(c?.path))
            .filter((p): p is string => Boolean(p));
          if (paths.length > 0) st.fileChangePathsByItem.set(itemId, paths);
        }
        break;
      }

      case "item/agentMessage/delta": {
        const itemId = asString(params.itemId) ?? "_default";
        const delta = typeof params.delta === "string" ? params.delta : "";
        if (delta) {
          const prev = st.agentTextByItem.get(itemId) ?? "";
          if (prev.length < MAX_ITEM_TEXT_CHARS) {
            const next = (prev + delta).slice(0, MAX_ITEM_TEXT_CHARS);
            st.agentTextByItem.set(itemId, next);
            st.lastReply = next;
          }
        }
        break;
      }

      case "item/completed": {
        const item = params.item as Record<string, unknown> | undefined;
        if (!item) break;
        const itemType = asString(item.type);
        if (itemType === "agentMessage") {
          const text = typeof item.text === "string" ? item.text : "";
          const id = asString(item.id) ?? "_default";
          if (text) {
            st.agentTextByItem.set(id, text.slice(0, MAX_ITEM_TEXT_CHARS));
            st.lastReply = text.slice(0, MAX_ITEM_TEXT_CHARS);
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
            st.reviewOutput = review;
            if (!st.lastReply) st.lastReply = review;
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
        if (total && typeof total === "object") {
          const contextTokens = (usage?.last as Record<string, unknown> | undefined)?.totalTokens;
          st.tokenUsage = {
            input: Number(total.inputTokens ?? 0),
            cached: Number(total.cachedInputTokens ?? 0),
            output: Number(total.outputTokens ?? 0),
            total: Number(total.totalTokens ?? 0),
            ...(typeof contextTokens === "number" && Number.isFinite(contextTokens) ? { contextTokens } : {}),
            contextWindow: typeof usage?.modelContextWindow === "number" ? usage.modelContextWindow : null,
          };
        }
        break;
      }

      case "turn/completed": {
        const turn = params.turn as Record<string, unknown> | undefined;
        const status = asString(turn?.status);
        const turnId = asString(turn?.id);
        // 若完成通知先于 turn/started 到达，先按 turnId 幂等初始化，避免把上一轮回复/文件遗留到本轮
        if (turnId && st.initializedTurnId !== turnId) {
          this.markTurnStarting(threadId, turnId);
        }
        if (turnId) {
          st.initializedTurnId = turnId;
          st.lastTurnId = turnId;
        }
        st.activeTurnId = null;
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
        // 从最终 turn.items 兜底提取 agentMessage（防止漏收 delta）
        if (!st.lastReply && Array.isArray(turn?.items)) {
          for (const it of turn.items as Array<Record<string, unknown>>) {
            if (it?.type === "agentMessage" && typeof it.text === "string" && it.text.trim()) {
              st.lastReply = it.text;
            } else if (it?.type === "exitedReviewMode" && typeof it.review === "string" && it.review.trim()) {
              st.reviewOutput = it.review;
              st.lastReply = it.review;
            }
          }
        }
        this.notifyWaiters(threadId);
        break;
      }

      case "error": {
        if (params.willRetry !== false) break;
        const err = params.error as Record<string, unknown> | undefined;
        const msg = asString(err?.message) ?? asString(params.message);
        if (msg) st.lastError = msg;
        if (st.status === "inProgress") {
          st.status = "failed";
          st.activeTurnId = null;
          this.notifyWaiters(threadId);
        }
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
      st.updatedAt = Date.now();
    }
    return target;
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

  private notifyWaiters(completedThreadId?: string): void {
    for (const waiter of this.waiters) {
      if (waiter.matches(completedThreadId)) waiter.finish(true);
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

  async waitFor(threadIds: string[], mode: "all" | "any", waitSeconds: number): Promise<boolean> {
    const matches = () => this.matchesWait(threadIds, mode);
    if (matches()) return true;
    if (waitSeconds <= 0) return false;
    return this.registerWaiter(matches, waitSeconds).promise;
  }

  getSessionTokenTotals(): { input: number; cached: number; output: number; total: number } {
    let input = 0;
    let cached = 0;
    let output = 0;
    let total = 0;
    for (const st of this.threads.values()) {
      if (st.tokenUsage) {
        input += st.tokenUsage.input;
        cached += st.tokenUsage.cached;
        output += st.tokenUsage.output;
        total += st.tokenUsage.total;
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
    const replyRaw = st.reviewOutput || st.lastReply;
    const { text: reply, truncated } = truncateText(replyRaw, maxReplyChars);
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
