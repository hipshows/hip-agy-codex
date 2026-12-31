import { spawn, type ChildProcess } from "node:child_process";
import { killProcessTree, resolveCodexInvocation } from "./codex-path.js";

export type RpcId = string | number;

interface PendingRpc {
  method: string;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export type NotificationHandler = (method: string, params: Record<string, unknown>) => void;
export type ServerRequestHandler = (id: RpcId, method: string, params: Record<string, unknown>) => void;

const STDERR_RING_LIMIT = 40;

/**
 * 长驻 codex app-server --stdio JSON-RPC 2.0 客户端，支持懒启动、异常自愈与干净销毁。
 */
export class CodexAppServerClient {
  private child: ChildProcess | null = null;
  private ready = false;
  private activeBinKey = "";
  private connecting: Promise<void> | null = null;
  private nextId = 1;
  private pending = new Map<string, PendingRpc>();
  private stdoutBuf = "";
  private stderrRing: string[] = [];
  private onNotification: NotificationHandler;
  private onServerRequest: ServerRequestHandler;
  private onDisconnect: (reason: string) => void;

  constructor(opts: {
    onNotification: NotificationHandler;
    onServerRequest: ServerRequestHandler;
    onDisconnect?: (reason: string) => void;
  }) {
    this.onNotification = opts.onNotification;
    this.onServerRequest = opts.onServerRequest;
    this.onDisconnect = opts.onDisconnect ?? (() => {});
  }

  isRunning(): boolean {
    return Boolean(this.child && this.ready && !this.child.killed && this.child.exitCode === null);
  }

  getRecentStderr(): string[] {
    return [...this.stderrRing];
  }

  async ensureConnected(explicitBin?: string): Promise<void> {
    const binKey = (explicitBin || "").trim();
    if (this.connecting) {
      if (this.activeBinKey === binKey) {
        return this.connecting;
      }
      await this.connecting.catch(() => {});
    }
    if (this.isRunning() && this.activeBinKey === binKey) {
      return;
    }
    if (this.child && this.activeBinKey !== binKey) {
      this.close();
    }

    this.connecting = this.startAndHandshake(binKey).finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async startAndHandshake(binKey: string): Promise<void> {
    this.stderrRing = [];
    this.stdoutBuf = "";
    this.ready = false;

    const inv = resolveCodexInvocation(["app-server", "--stdio"], binKey || undefined);
    const child = spawn(inv.command, inv.args, {
      stdio: ["pipe", "pipe", "pipe"],
      shell: inv.shell,
      windowsHide: true,
      env: inv.env,
    });

    this.child = child;
    this.activeBinKey = binKey;

    child.stdin?.on("error", (err) => {
      this.handleProcessClosed(child, `codex app-server stdin 写入失败: ${err.message}`);
    });

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => this.handleStdoutChunk(chunk));

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      for (const line of chunk.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        this.stderrRing.push(trimmed);
        if (this.stderrRing.length > STDERR_RING_LIMIT) {
          this.stderrRing.shift();
        }
      }
    });

    child.on("error", (err) => {
      const msg = `codex app-server 启动失败 (${inv.resolvedFrom}): ${err.message}`;
      this.handleProcessClosed(child, msg);
    });

    child.on("exit", (code, signal) => {
      const detail = this.stderrRing.slice(-5).join(" | ");
      const msg = `codex app-server 已退出 (code=${code}, signal=${signal})${detail ? `: ${detail}` : ""}`;
      this.handleProcessClosed(child, msg);
    });

    try {
      // 发送 initialize 握手，开启 experimentalApi 以支持完整 v2 能力
      await this.sendRawRequest(
        "initialize",
        {
          clientInfo: {
            name: "hip-agy-codex",
            title: "hip-agy-codex",
            version: "0.1.1",
          },
          capabilities: {
            experimentalApi: true,
          },
        },
        20_000
      );

      if (this.child !== child || child.killed || child.exitCode !== null) {
        throw new Error("codex app-server 在握手完成前已退出");
      }
      this.writeJson({ jsonrpc: "2.0", method: "initialized", params: {} });
      this.ready = true;
    } catch (err) {
      if (this.child === child) {
        this.close();
      }
      throw err;
    }
  }

  private handleProcessClosed(child: ChildProcess, reason: string): void {
    if (this.child !== child) return;
    this.child = null;
    this.ready = false;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    this.pending.clear();
    this.onDisconnect(reason);
  }

  private handleStdoutChunk(chunk: string): void {
    this.stdoutBuf += chunk;
    let nl = this.stdoutBuf.indexOf("\n");
    while (nl !== -1) {
      const rawLine = this.stdoutBuf.slice(0, nl).trim();
      this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
      if (rawLine) {
        this.dispatchLine(rawLine);
      }
      nl = this.stdoutBuf.indexOf("\n");
    }
  }

  private dispatchLine(line: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      // 忽略 app-server 启动期偶发的非 JSON 文本行
      this.stderrRing.push(`[non-json stdout] ${line.slice(0, 200)}`);
      if (this.stderrRing.length > STDERR_RING_LIMIT) this.stderrRing.shift();
      return;
    }

    const hasId = msg.id !== undefined && msg.id !== null;
    const hasMethod = typeof msg.method === "string";

    if (hasId && !hasMethod) {
      // ClientRequest 的响应
      const key = String(msg.id);
      const entry = this.pending.get(key);
      if (!entry) return;
      this.pending.delete(key);
      clearTimeout(entry.timer);
      if (msg.error && typeof msg.error === "object") {
        const errObj = msg.error as { code?: number; message?: string; data?: unknown };
        const extra = errObj.data ? ` (${JSON.stringify(errObj.data).slice(0, 300)})` : "";
        entry.reject(new Error(`RPC ${entry.method} failed [${errObj.code ?? -1}]: ${errObj.message ?? "unknown"}${extra}`));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    if (hasId && hasMethod) {
      // 服务端发来的双向请求（审批 / 反问等）
      const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<string, unknown>;
      this.onServerRequest(msg.id as RpcId, msg.method as string, params);
      return;
    }

    if (!hasId && hasMethod) {
      // 服务端通知事件
      const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<string, unknown>;
      this.onNotification(msg.method as string, params);
    }
  }

  private writeJson(payload: Record<string, unknown>): void {
    if (!this.child?.stdin || this.child.stdin.destroyed) {
      throw new Error("codex app-server stdin 不可写");
    }
    this.child.stdin.write(JSON.stringify(payload) + "\n", "utf8");
  }

  private sendRawRequest<T = unknown>(method: string, params: unknown, timeoutMs: number): Promise<T> {
    const id = this.nextId++;
    const key = String(id);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(new Error(`RPC ${method} 超时 (${timeoutMs}ms)`));
      }, timeoutMs);

      this.pending.set(key, {
        method,
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });

      try {
        this.writeJson({
          jsonrpc: "2.0",
          id,
          method,
          ...(params !== undefined ? { params } : {}),
        });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(key);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async request<T = Record<string, unknown>>(
    method: string,
    params?: unknown,
    opts?: { timeoutMs?: number; explicitBin?: string }
  ): Promise<T> {
    await this.ensureConnected(opts?.explicitBin);
    return this.sendRawRequest<T>(method, params, opts?.timeoutMs ?? 60_000);
  }

  notify(method: string, params?: unknown): void {
    if (!this.isRunning()) return;
    this.writeJson({
      jsonrpc: "2.0",
      method,
      ...(params !== undefined ? { params } : {}),
    });
  }

  respondToServerRequest(id: RpcId, result: unknown): void {
    if (!this.isRunning()) {
      throw new Error("codex app-server 未运行，无法回包");
    }
    this.writeJson({
      jsonrpc: "2.0",
      id,
      result,
    });
  }

  rejectServerRequest(id: RpcId, code: number, message: string): void {
    if (!this.isRunning()) return;
    this.writeJson({
      jsonrpc: "2.0",
      id,
      error: { code, message },
    });
  }

  close(): void {
    const child = this.child;
    this.child = null;
    this.ready = false;
    const reason = "codex app-server 客户端已主动关闭";
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    this.pending.clear();
    if (child) {
      killProcessTree(child);
      this.onDisconnect(reason);
    }
  }
}
