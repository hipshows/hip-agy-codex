import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { cwdEquals } from "./codex-path.js";

export interface TurnMetricRecord {
  ts: number;
  threadId: string;
  turnId: string;
  cwd: string;
  project: string;
  model: string;
  effort?: string;
  serviceTier?: string;
  status: string;
  durationMs: number;
  ttftMs: number | null;
  genMs: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheRate: number | null;
  tokPerSec: number | null;
}

export interface ModelUsageStat {
  model: string;
  effort?: string;
  turns: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  totalTokens: number;
  avgTtftMs: number | null;
  cacheRate: number | null;
  avgTokPerSec: number | null;
}

export interface ThreadUsageStat {
  threadId: string;
  cwd: string;
  project: string;
  model: string;
  effort?: string;
  turns: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  totalTokens: number;
  totalDurationMs: number;
  avgTtftMs: number | null;
  cacheRate: number | null;
  avgTokPerSec: number | null;
  lastTs: number;
}

export interface UsageLedgerSummary {
  totals: {
    turns: number;
    threadCount: number;
    inputTokens: number;
    cachedTokens: number;
    outputTokens: number;
    totalTokens: number;
    avgTtftMs: number | null;
    cacheRate: number | null;
    avgTokPerSec: number | null;
  };
  byModel: ModelUsageStat[];
  byThread: ThreadUsageStat[];
  recent: TurnMetricRecord[];
  projects: string[];
}

const MAX_RECORDS = 1500;
const COMPACT_TRIGGER = 1800;
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

function sleepMs(ms: number): void {
  try {
    Atomics.wait(SLEEP_BUF, 0, 0, ms);
  } catch {
    /* 忽略 */
  }
}

export function extractProjectName(cwd: string): string {
  const cleaned = cwd.trim().replace(/[\\/]+$/, "");
  if (!cleaned) return "未命名工作区";
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cleaned;
}

export function projectKey(value: string): string {
  return process.platform === "win32" ? value.toLowerCase() : value;
}

export function matchesScope(
  item: { cwd?: string; project?: string },
  filterProject: string | null,
  filterCwd: string | null
): boolean {
  if (filterCwd && item.cwd) return cwdEquals(item.cwd, filterCwd);
  if (!filterProject) return true;
  return projectKey(item.project || extractProjectName(item.cwd || "")) === projectKey(filterProject);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function computeCacheRate(cached: number, input: number): number | null {
  if (input <= 0) return null;
  return round1(Math.max(0, Math.min(100, (cached / input) * 100)));
}

function computeAvgTokPerSec(outputTokens: number, genMsSum: number): number | null {
  if (outputTokens <= 0 || genMsSum <= 0) return null;
  return round1(outputTokens / (genMsSum / 1000));
}

export class UsageLedger {
  readonly filePath: string | null;
  private cache: TurnMetricRecord[] | null = null;
  private lineCount = 0;
  private lastStatKey = "";

  private lastStatSize = 0;

  constructor(dataDir?: string) {
    this.filePath = typeof dataDir === "string" && dataDir.trim() ? path.join(dataDir, "usage-ledger.jsonl") : null;
  }

  private getFileStat(): { statKey: string; size: number } {
    if (!this.filePath) return { statKey: "", size: 0 };
    try {
      const st = fs.statSync(this.filePath);
      return { statKey: `${st.mtimeMs}:${st.size}`, size: st.size };
    } catch {
      return { statKey: "", size: 0 };
    }
  }

  private readDiskFile(): { records: TurnMetricRecord[]; lines: number; statKey: string; size: number } {
    const records: TurnMetricRecord[] = [];
    let lines = 0;
    let statKey = "";
    let size = 0;
    try {
      if (this.filePath && fs.existsSync(this.filePath)) {
        const st = fs.statSync(this.filePath);
        statKey = `${st.mtimeMs}:${st.size}`;
        size = st.size;
        const raw = fs.readFileSync(this.filePath, "utf8");
        for (const line of raw.split(/\r?\n/)) {
          if (!line.trim()) continue;
          lines += 1;
          try {
            const parsed = JSON.parse(line) as Partial<TurnMetricRecord>;
            if (typeof parsed.ts === "number" && typeof parsed.threadId === "string") {
              records.push({
                ts: parsed.ts,
                threadId: parsed.threadId,
                turnId: typeof parsed.turnId === "string" ? parsed.turnId : "",
                cwd: typeof parsed.cwd === "string" ? parsed.cwd : "",
                project: typeof parsed.project === "string" && parsed.project ? parsed.project : extractProjectName(String(parsed.cwd || "")),
                model: typeof parsed.model === "string" && parsed.model ? parsed.model : "unknown",
                ...(typeof parsed.effort === "string" && parsed.effort ? { effort: parsed.effort } : {}),
                ...(typeof parsed.serviceTier === "string" && parsed.serviceTier ? { serviceTier: parsed.serviceTier } : {}),
                status: typeof parsed.status === "string" ? parsed.status : "completed",
                durationMs: Number(parsed.durationMs) || 0,
                ttftMs: typeof parsed.ttftMs === "number" && Number.isFinite(parsed.ttftMs) ? parsed.ttftMs : null,
                genMs: Number(parsed.genMs) || 0,
                inputTokens: Number(parsed.inputTokens) || 0,
                cachedTokens: Number(parsed.cachedTokens) || 0,
                outputTokens: Number(parsed.outputTokens) || 0,
                totalTokens: Number(parsed.totalTokens) || 0,
                cacheRate: typeof parsed.cacheRate === "number" && Number.isFinite(parsed.cacheRate) ? parsed.cacheRate : null,
                tokPerSec: typeof parsed.tokPerSec === "number" && Number.isFinite(parsed.tokPerSec) ? parsed.tokPerSec : null,
              });
            }
          } catch {
            // 跳过损坏的单行，避免阻塞统计
          }
        }
      }
    } catch {
      // 文件不可读时回退空账本
    }
    return { records, lines, statKey, size };
  }

  private ensureLoaded(): TurnMetricRecord[] {
    if (this.cache) {
      if (!this.filePath) return this.cache;
      const { statKey } = this.getFileStat();
      if (statKey === this.lastStatKey) return this.cache;
    }
    const { records, lines, statKey, size } = this.readDiskFile();
    this.cache = records.length > MAX_RECORDS ? records.slice(-MAX_RECORDS) : records;
    this.lineCount = lines;
    this.lastStatKey = statKey;
    this.lastStatSize = size;
    return this.cache;
  }

  private mergeDedup(base: TurnMetricRecord[], extra: TurnMetricRecord): TurnMetricRecord[] {
    const merged = [...base];
    const keyOf = (r: TurnMetricRecord) => `${r.threadId}|${r.turnId}|${r.ts}`;
    const seen = new Set(merged.map(keyOf));
    if (!seen.has(keyOf(extra))) {
      merged.push(extra);
    }
    merged.sort((a, b) => a.ts - b.ts);
    return merged.length > MAX_RECORDS ? merged.slice(-MAX_RECORDS) : merged;
  }

  record(entry: TurnMetricRecord): void {
    const prevSize = this.lastStatSize;
    const records = this.ensureLoaded();
    const baseSize = this.lastStatSize;
    records.push(entry);
    if (records.length > MAX_RECORDS) {
      records.splice(0, records.length - MAX_RECORDS);
    }
    this.lineCount += 1;

    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const lineStr = JSON.stringify(entry) + "\n";
      if (this.lineCount >= COMPACT_TRIGGER) {
        // 仅当缓存与磁盘可能不同步时重读，避免重复读盘，同时保留其他窗口已追加的记录
        const disk = prevSize === baseSize && this.getFileStat().statKey === this.lastStatKey
          ? { records }
          : this.readDiskFile();
        const combined = this.mergeDedup(disk.records, entry);
        const tmp = `${this.filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
        const content = combined.map((r) => JSON.stringify(r)).join("\n") + "\n";
        try {
          fs.writeFileSync(tmp, content, "utf8");
          let renamed = false;
          for (let attempt = 0; attempt < 5; attempt++) {
            try {
              fs.renameSync(tmp, this.filePath);
              renamed = true;
              break;
            } catch (err) {
              const code = (err as NodeJS.ErrnoException)?.code;
              if ((code === "EPERM" || code === "EBUSY" || code === "EACCES") && attempt < 4) {
                sleepMs(20 * (attempt + 1));
                continue;
              }
              break;
            }
          }
          if (!renamed) {
            try {
              fs.unlinkSync(tmp);
            } catch {
              /* 忽略 */
            }
            fs.appendFileSync(this.filePath, lineStr, "utf8");
            this.lastStatKey = "";
          } else {
            this.cache = combined;
            this.lineCount = combined.length;
            const after = this.getFileStat();
            this.lastStatKey = after.statKey;
            this.lastStatSize = after.size;
          }
        } catch {
          try {
            fs.unlinkSync(tmp);
          } catch {
            /* 忽略 */
          }
          this.lastStatKey = "";
        }
      } else {
        const expectedSize = baseSize + Buffer.byteLength(lineStr, "utf8");
        fs.appendFileSync(this.filePath, lineStr, "utf8");
        const after = this.getFileStat();
        // 若追加后文件尺寸超出本次增量，说明期间有其他窗口追加，故意清空 statKey 让下次读取自动同步
        if (after.size === expectedSize) {
          this.lastStatKey = after.statKey;
          this.lastStatSize = after.size;
        } else {
          this.lastStatKey = "";
        }
      }
    } catch {
      // 落盘失败不影响主对话流程
    }
  }

  latestCwd(): string | null {
    const all = this.ensureLoaded();
    for (let i = all.length - 1; i >= 0; i--) {
      if (all[i].cwd && all[i].cwd.trim()) return all[i].cwd;
    }
    return null;
  }

  recentFiltered(opts?: {
    threadId?: string;
    threadIds?: Set<string>;
    project?: string;
    cwd?: string;
    model?: string;
    sinceTs?: number;
    limit?: number;
  }): TurnMetricRecord[] {
    if (opts?.threadIds && opts.threadIds.size === 0) return [];
    const all = this.ensureLoaded();
    const filterThread = opts?.threadId?.trim() || "";
    const filterCwd = opts?.cwd?.trim() || null;
    const filterProject = opts?.project?.trim() || (filterCwd ? extractProjectName(filterCwd) : null);
    const filterModel = opts?.model?.trim() || "";
    const sinceTs =
      typeof opts?.sinceTs === "number" && Number.isFinite(opts.sinceTs) && opts.sinceTs > 0 ? opts.sinceTs : 0;
    const cap = Math.max(1, Math.min(200, opts?.limit ?? 200));
    const out: TurnMetricRecord[] = [];
    for (let i = all.length - 1; i >= 0 && out.length < cap; i--) {
      const r = all[i];
      if (sinceTs > 0 && r.ts < sinceTs) continue;
      if (filterThread && r.threadId !== filterThread) continue;
      if (opts?.threadIds && !opts.threadIds.has(r.threadId)) continue;
      if (!matchesScope(r, filterProject, filterCwd)) continue;
      if (filterModel && r.model !== filterModel) continue;
      out.push(r);
    }
    return out;
  }

  recentForThread(threadId: string, limit = 200): TurnMetricRecord[] {
    const id = threadId.trim();
    if (!id) return [];
    return this.recentFiltered({ threadId: id, limit });
  }

  recentForThreads(threadIds: Set<string>, limit = 200): TurnMetricRecord[] {
    return this.recentFiltered({ threadIds, limit });
  }

  updateTurnUsage(
    match: { threadId: string; turnId: string; ts: number },
    patch: {
      inputTokens: number;
      cachedTokens: number;
      outputTokens: number;
      totalTokens: number;
      ttftMs?: number | null;
      genMs?: number;
    }
  ): TurnMetricRecord | null {
    const applyPatch = (r: TurnMetricRecord): TurnMetricRecord => {
      const effGenMs = typeof patch.genMs === "number" && patch.genMs > 0 ? patch.genMs : r.genMs;
      const effTtftMs =
        typeof patch.ttftMs === "number" && Number.isFinite(patch.ttftMs) && patch.ttftMs >= 0
          ? r.ttftMs === null
            ? Math.round(patch.ttftMs)
            : Math.min(r.ttftMs, Math.round(patch.ttftMs))
          : r.ttftMs;
      return {
        ...r,
        ttftMs: effTtftMs,
        genMs: effGenMs,
        inputTokens: patch.inputTokens,
        cachedTokens: patch.cachedTokens,
        outputTokens: patch.outputTokens,
        totalTokens: patch.totalTokens,
        cacheRate: computeCacheRate(patch.cachedTokens, patch.inputTokens),
        tokPerSec: computeAvgTokPerSec(patch.outputTokens, effGenMs),
      };
    };
    const isTarget = (r: TurnMetricRecord) =>
      r.threadId === match.threadId && r.turnId === match.turnId && r.ts === match.ts;

    const records = this.ensureLoaded();
    let updated: TurnMetricRecord | null = null;
    for (let i = records.length - 1; i >= 0; i--) {
      if (isTarget(records[i])) {
        updated = applyPatch(records[i]);
        records[i] = updated;
        break;
      }
    }
    if (!updated) return null;
    if (!this.filePath || !fs.existsSync(this.filePath)) return updated;

    try {
      const disk = this.readDiskFile();
      let diskHit = false;
      for (let i = disk.records.length - 1; i >= 0; i--) {
        if (isTarget(disk.records[i])) {
          disk.records[i] = applyPatch(disk.records[i]);
          diskHit = true;
          break;
        }
      }
      const toWrite = diskHit ? disk.records : records;
      const trimmed = toWrite.length > MAX_RECORDS ? toWrite.slice(-MAX_RECORDS) : toWrite;
      const tmp = `${this.filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
      const content = trimmed.map((r) => JSON.stringify(r)).join("\n") + "\n";
      let renamed = false;
      try {
        fs.writeFileSync(tmp, content, "utf8");
        for (let attempt = 0; attempt < 5; attempt++) {
          try {
            fs.renameSync(tmp, this.filePath);
            renamed = true;
            break;
          } catch (err) {
            const code = (err as NodeJS.ErrnoException)?.code;
            if ((code === "EPERM" || code === "EBUSY" || code === "EACCES") && attempt < 4) {
              sleepMs(20 * (attempt + 1));
              continue;
            }
            break;
          }
        }
      } finally {
        if (!renamed) {
          try {
            fs.unlinkSync(tmp);
          } catch {
            /* 忽略 */
          }
        }
      }
      if (renamed) {
        this.cache = trimmed;
        this.lineCount = trimmed.length;
        const after = this.getFileStat();
        this.lastStatKey = after.statKey;
        this.lastStatSize = after.size;
      } else {
        this.lastStatKey = "";
      }
    } catch {
      this.lastStatKey = "";
    }
    return updated;
  }

  clear(): { cleared: number } {
    const cleared = this.ensureLoaded().length;
    if (!this.filePath) {
      this.cache = [];
      this.lineCount = 0;
      this.lastStatKey = "";
      this.lastStatSize = 0;
      return { cleared };
    }
    if (!fs.existsSync(this.filePath)) {
      this.cache = [];
      this.lineCount = 0;
      this.lastStatKey = "";
      this.lastStatSize = 0;
      return { cleared };
    }
    const tmp = `${this.filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    let renamed = false;
    let lastErr: unknown = null;
    try {
      fs.writeFileSync(tmp, "", "utf8");
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          fs.renameSync(tmp, this.filePath);
          renamed = true;
          break;
        } catch (err) {
          lastErr = err;
          const code = (err as NodeJS.ErrnoException)?.code;
          if ((code === "EPERM" || code === "EBUSY" || code === "EACCES") && attempt < 4) {
            sleepMs(20 * (attempt + 1));
            continue;
          }
          break;
        }
      }
    } finally {
      if (!renamed) {
        try {
          fs.unlinkSync(tmp);
        } catch {
          /* 忽略 */
        }
      }
    }
    if (!renamed) {
      throw lastErr instanceof Error ? lastErr : new Error("清空本地用量账本失败");
    }
    this.cache = [];
    this.lineCount = 0;
    const after = this.getFileStat();
    // 若清空瞬间另一窗口已写入新记录（size > 0），使 statKey 失效以便下次读取立即同步
    if (after.size === 0) {
      this.lastStatKey = after.statKey;
      this.lastStatSize = 0;
    } else {
      this.lastStatKey = "";
      this.lastStatSize = 0;
    }
    return { cleared };
  }

  summarize(opts?: {
    threadId?: string;
    project?: string;
    cwd?: string;
    model?: string;
    sinceTs?: number;
    limit?: number;
  }): UsageLedgerSummary {
    const all = this.ensureLoaded();
    const filterThread = opts?.threadId?.trim() || "";
    const filterCwd = opts?.cwd?.trim() || null;
    const filterProject = opts?.project?.trim() || (filterCwd ? extractProjectName(filterCwd) : null);
    const filterModel = opts?.model?.trim() || "";
    const sinceTs =
      typeof opts?.sinceTs === "number" && Number.isFinite(opts.sinceTs) && opts.sinceTs > 0 ? opts.sinceTs : 0;
    const hasFilter = Boolean(filterThread || filterProject || filterCwd || filterModel || sinceTs > 0);
    const filtered = hasFilter
      ? all.filter((r) => {
          if (sinceTs > 0 && r.ts < sinceTs) return false;
          if (filterThread && r.threadId !== filterThread) return false;
          if (!matchesScope(r, filterProject, filterCwd)) return false;
          if (filterModel && r.model !== filterModel) return false;
          return true;
        })
      : all;
    const projectSet = new Set<string>();
    for (const r of all) {
      if (r.project) projectSet.add(r.project);
    }

    let inputSum = 0;
    let cachedSum = 0;
    let outputSum = 0;
    let totalSum = 0;
    let genMsSum = 0;
    let outputForSpeed = 0;
    let ttftSum = 0;
    let ttftCount = 0;
    const threadIds = new Set<string>();

    const modelMap = new Map<
      string,
      {
        model: string;
        effort: string;
        turns: number;
        input: number;
        cached: number;
        output: number;
        total: number;
        genMs: number;
        speedOut: number;
        ttftSum: number;
        ttftCount: number;
      }
    >();
    const threadMap = new Map<
      string,
      {
        cwd: string;
        project: string;
        model: string;
        effort: string;
        turns: number;
        input: number;
        cached: number;
        output: number;
        total: number;
        totalDurationMs: number;
        genMs: number;
        speedOut: number;
        ttftSum: number;
        ttftCount: number;
        lastTs: number;
      }
    >();

    for (const r of filtered) {
      threadIds.add(r.threadId);
      inputSum += r.inputTokens;
      cachedSum += r.cachedTokens;
      outputSum += r.outputTokens;
      totalSum += r.totalTokens;
      if (r.outputTokens > 0 && r.genMs > 0) {
        outputForSpeed += r.outputTokens;
        genMsSum += r.genMs;
      }
      if (r.ttftMs !== null && r.ttftMs >= 0) {
        ttftSum += r.ttftMs;
        ttftCount += 1;
      }

      const mName = r.model || "unknown";
      const mEffort = r.effort || "";
      const mKey = `${mName}\0${mEffort}`;
      let m = modelMap.get(mKey);
      if (!m) {
        m = {
          model: mName,
          effort: mEffort,
          turns: 0,
          input: 0,
          cached: 0,
          output: 0,
          total: 0,
          genMs: 0,
          speedOut: 0,
          ttftSum: 0,
          ttftCount: 0,
        };
        modelMap.set(mKey, m);
      }
      m.turns += 1;
      m.input += r.inputTokens;
      m.cached += r.cachedTokens;
      m.output += r.outputTokens;
      m.total += r.totalTokens;
      if (r.outputTokens > 0 && r.genMs > 0) {
        m.speedOut += r.outputTokens;
        m.genMs += r.genMs;
      }
      if (r.ttftMs !== null && r.ttftMs >= 0) {
        m.ttftSum += r.ttftMs;
        m.ttftCount += 1;
      }

      let t = threadMap.get(r.threadId);
      if (!t) {
        t = {
          cwd: r.cwd,
          project: r.project,
          model: mName,
          effort: mEffort,
          turns: 0,
          input: 0,
          cached: 0,
          output: 0,
          total: 0,
          totalDurationMs: 0,
          genMs: 0,
          speedOut: 0,
          ttftSum: 0,
          ttftCount: 0,
          lastTs: r.ts,
        };
        threadMap.set(r.threadId, t);
      }
      t.turns += 1;
      if (r.cwd) t.cwd = r.cwd;
      if (r.project) t.project = r.project;
      if (mName && mName !== "unknown") t.model = mName;
      if (mEffort) t.effort = mEffort;
      t.input += r.inputTokens;
      t.cached += r.cachedTokens;
      t.output += r.outputTokens;
      t.total += r.totalTokens;
      if (r.durationMs > 0) t.totalDurationMs += r.durationMs;
      if (r.outputTokens > 0 && r.genMs > 0) {
        t.speedOut += r.outputTokens;
        t.genMs += r.genMs;
      }
      if (r.ttftMs !== null && r.ttftMs >= 0) {
        t.ttftSum += r.ttftMs;
        t.ttftCount += 1;
      }
      if (r.ts >= t.lastTs) t.lastTs = r.ts;
    }

    const byModel: ModelUsageStat[] = [...modelMap.values()]
      .map((m) => ({
        model: m.model,
        ...(m.effort ? { effort: m.effort } : {}),
        turns: m.turns,
        inputTokens: m.input,
        cachedTokens: m.cached,
        outputTokens: m.output,
        totalTokens: m.total,
        avgTtftMs: m.ttftCount > 0 ? Math.round(m.ttftSum / m.ttftCount) : null,
        cacheRate: computeCacheRate(m.cached, m.input),
        avgTokPerSec: computeAvgTokPerSec(m.speedOut, m.genMs),
      }))
      .sort((a, b) => b.totalTokens - a.totalTokens || b.turns - a.turns);

    const byThread: ThreadUsageStat[] = [...threadMap.entries()]
      .map(([threadId, t]) => ({
        threadId,
        cwd: t.cwd,
        project: t.project,
        model: t.model,
        ...(t.effort ? { effort: t.effort } : {}),
        turns: t.turns,
        inputTokens: t.input,
        cachedTokens: t.cached,
        outputTokens: t.output,
        totalTokens: t.total,
        totalDurationMs: t.totalDurationMs,
        avgTtftMs: t.ttftCount > 0 ? Math.round(t.ttftSum / t.ttftCount) : null,
        cacheRate: computeCacheRate(t.cached, t.input),
        avgTokPerSec: computeAvgTokPerSec(t.speedOut, t.genMs),
        lastTs: t.lastTs,
      }))
      .sort((a, b) => b.lastTs - a.lastTs);

    const limit = Math.max(1, Math.min(200, opts?.limit ?? 80));
    const recent = filtered.slice(-limit).reverse();

    return {
      totals: {
        turns: filtered.length,
        threadCount: threadIds.size,
        inputTokens: inputSum,
        cachedTokens: cachedSum,
        outputTokens: outputSum,
        totalTokens: totalSum,
        avgTtftMs: ttftCount > 0 ? Math.round(ttftSum / ttftCount) : null,
        cacheRate: computeCacheRate(cachedSum, inputSum),
        avgTokPerSec: computeAvgTokPerSec(outputForSpeed, genMsSum),
      },
      byModel,
      byThread,
      recent,
      projects: [...projectSet].sort(),
    };
  }
}
