import { spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface CodexInvocation {
  command: string;
  args: string[];
  shell: boolean;
  env: NodeJS.ProcessEnv;
  resolvedFrom: string;
}

/**
 * 规范化工作目录路径。
 * Windows 下统一盘符大写，避免 thread/list 按 cwd 过滤时因大小写不一致漏匹配。
 */
export function normalizeCwd(inputPath: string): string {
  const resolved = path.resolve(inputPath);
  if (process.platform === "win32" && /^[a-z]:/.test(resolved)) {
    return resolved[0].toUpperCase() + resolved.slice(1);
  }
  return resolved;
}

export function cwdEquals(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false;
  const na = normalizeCwd(a);
  const nb = normalizeCwd(b);
  return process.platform === "win32" ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

/**
 * 为 macOS/Linux GUI 启动场景补齐常见用户 PATH（Homebrew / Volta / fnm / nvm / ~/.local/bin）。
 */
function buildAugmentedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (process.platform === "win32") {
    return env;
  }

  const home = os.homedir();
  const extraDirs: string[] = [
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    path.join(home, ".local", "bin"),
    path.join(home, ".volta", "bin"),
    path.join(home, ".npm-global", "bin"),
    path.join(home, ".fnm", "current", "bin"),
    path.join(home, ".asdf", "shims"),
    path.join(home, ".mise", "shims"),
  ];

  // 扫描 nvm 最新版本 bin 目录（不依赖 login shell）
  const nvmDir = path.join(home, ".nvm", "versions", "node");
  if (fs.existsSync(nvmDir)) {
    try {
      const versions = fs
        .readdirSync(nvmDir)
        .filter((v) => v.startsWith("v"))
        .sort()
        .reverse();
      for (const v of versions.slice(0, 3)) {
        extraDirs.push(path.join(nvmDir, v, "bin"));
      }
    } catch {
      // 忽略目录不可读
    }
  }

  const existing = (env.PATH || "").split(path.delimiter).filter(Boolean);
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const dir of [...existing, ...extraDirs]) {
    if (dir && !seen.has(dir) && fs.existsSync(dir)) {
      seen.add(dir);
      merged.push(dir);
    }
  }
  env.PATH = merged.join(path.delimiter);
  return env;
}

function resolveWinShimJs(shimPath: string): string | null {
  const candidate = path.join(path.dirname(shimPath), "node_modules", "@openai", "codex", "bin", "codex.js");
  return fs.existsSync(candidate) ? candidate : null;
}

function wrapBinary(binPath: string, args: string[], env: NodeJS.ProcessEnv, source: string): CodexInvocation {
  if (process.platform !== "win32") {
    return { command: binPath, args, shell: false, env, resolvedFrom: source };
  }

  const ext = path.extname(binPath).toLowerCase();
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
    return { command: process.execPath, args: [binPath, ...args], shell: false, env, resolvedFrom: source };
  }
  if (ext === ".cmd" || ext === ".bat") {
    const jsEntry = resolveWinShimJs(binPath);
    if (jsEntry) {
      return { command: process.execPath, args: [jsEntry, ...args], shell: false, env, resolvedFrom: `${source}->js` };
    }
    return { command: binPath, args, shell: true, env, resolvedFrom: source };
  }
  return { command: binPath, args, shell: false, env, resolvedFrom: source };
}

/**
 * 跨平台解析本地 codex 可执行入口（Windows 穿透 .cmd shim，macOS 补齐 GUI 缺失的 PATH）。
 */
export function resolveCodexInvocation(args: string[], explicitBin?: string): CodexInvocation {
  const env = buildAugmentedEnv();

  // 1. 优先使用配置显式指定路径或 CODEX_BIN 环境变量
  const override = (explicitBin || process.env.CODEX_BIN || "").trim();
  if (override && fs.existsSync(override)) {
    return wrapBinary(override, args, env, "override");
  }

  if (process.platform === "win32") {
    const probe = spawnSync("where", ["codex"], { encoding: "utf8", windowsHide: true, env });
    if (probe.status === 0 && probe.stdout) {
      const matches = probe.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const exeMatch = matches.find((m) => m.toLowerCase().endsWith(".exe"));
      if (exeMatch) return wrapBinary(exeMatch, args, env, "PATH(.exe)");
      const cmdMatch = matches.find((m) => /\.(cmd|bat)$/i.test(m));
      if (cmdMatch) return wrapBinary(cmdMatch, args, env, "PATH(.cmd)");
    }

    const winCandidates: string[] = [];
    if (process.env.APPDATA) {
      winCandidates.push(path.join(process.env.APPDATA, "npm", "node_modules", "@openai", "codex", "bin", "codex.js"));
    }
    winCandidates.push(path.join(os.homedir(), ".local", "bin", "codex.exe"));
    for (const candidate of winCandidates) {
      if (fs.existsSync(candidate)) {
        return wrapBinary(candidate, args, env, "win-fallback");
      }
    }
    return { command: "codex", args, shell: true, env, resolvedFrom: "fallback" };
  }

  // macOS / Linux
  const probe = spawnSync("which", ["codex"], { encoding: "utf8", env });
  if (probe.status === 0 && probe.stdout.trim()) {
    const found = probe.stdout.trim().split(/\r?\n/)[0].trim();
    if (found) return wrapBinary(found, args, env, "PATH");
  }

  const unixDirs = (env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of unixDirs) {
    const candidate = path.join(dir, "codex");
    if (fs.existsSync(candidate)) {
      return wrapBinary(candidate, args, env, "unix-scan");
    }
  }

  return { command: "codex", args, shell: false, env, resolvedFrom: "fallback" };
}

export function detectCodexVersion(explicitBin?: string): {
  available: boolean;
  version: string | null;
  binary: string;
  resolvedPath: string;
} {
  const inv = resolveCodexInvocation(["--version"], explicitBin);
  const resolvedPath =
    inv.command === process.execPath && inv.args.length > 0 && inv.args[0] !== "--version"
      ? inv.args[0]
      : inv.command;
  const res = spawnSync(inv.command, inv.args, {
    encoding: "utf8",
    shell: inv.shell,
    windowsHide: true,
    env: inv.env,
    timeout: 8000,
  });
  const text = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim();
  const match = text.match(/codex-cli\s+[\w.-]+/i);
  if (res.status === 0) {
    return {
      available: true,
      version: match ? match[0] : text.split(/\r?\n/).pop() || "unknown",
      binary: inv.resolvedFrom,
      resolvedPath,
    };
  }
  return { available: false, version: null, binary: inv.resolvedFrom, resolvedPath };
}

/**
 * 彻底关闭子进程（Windows 使用 taskkill /T /F 防止孤儿进程残留）。
 */
export function killProcessTree(child: ChildProcess | null | undefined): void {
  if (!child || !child.pid || child.killed) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
        timeout: 3000,
      });
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    // 忽略已退出进程
  }
}
