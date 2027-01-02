import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

class MissingBuiltinSqliteError extends Error {
  constructor() {
    super("当前 Node 缺少内置 SQLite（需 Node.js 22.13+ 或 24+）");
  }
}

// 两个驱动使用相同的查询和事务。Node 22.13+（或 24+）使用免标志内置 node:sqlite；旧版 Node 仅在 macOS 上回退系统自带 sqlite3。
async function scalar(file: string, query: string, mutation?: string): Promise<number> {
  const sqlite = process.getBuiltinModule?.("node:sqlite");
  if (!sqlite) {
    if (process.platform !== "darwin") throw new MissingBuiltinSqliteError();
    const args = ["-batch", "-bail", "-init", "/dev/null", "-cmd", ".timeout 250"];
    if (!mutation) args.push("-readonly");
    const { stdout } = await run("/usr/bin/sqlite3", [...args, file, (mutation ?? "") + query], { timeout: 3000 });
    if (!/^\d+$/.test(stdout.trim())) throw new Error("桌面目录查询未返回计数");
    return Number(stdout.trim());
  }
  const db = new sqlite.DatabaseSync(file, { readOnly: !mutation });
  try {
    db.exec("PRAGMA busy_timeout = 250");
    if (mutation) db.exec(mutation);
    return Number(db.prepare(query).get()?.n);
  } finally {
    // 事务执行中出错时，关闭连接会回滚未提交的更新。
    db.close();
  }
}

// 仅在 app-server 确认删除后执行。同步目录行与版本，不触碰 Codex 主库。
export async function syncDesktopCatalog(
  threadId: string, action: "delete" | "archive", hasPluginUsage: () => boolean
): Promise<string | undefined> {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  // 使用十六进制文本，系统 sqlite3 和内置驱动都不把外部 ID 解释成 SQL。
  const id = `CAST(X'${Buffer.from(threadId).toString("hex")}' AS TEXT)`;
  const local = `host_id='local' AND thread_id=${id} AND missing_candidate=0`;
  const matches: { file: string; where: string }[] = [];
  try {
    for (const name of ["codex.db", "codex-dev.db"]) {
      const file = path.join(home, "sqlite", name);
      if (!fs.existsSync(file)) continue;
      const mode = await scalar(file, `SELECT CASE
        WHEN NOT EXISTS (SELECT 1 FROM pragma_table_info('local_thread_catalog')) THEN 0
        WHEN EXISTS (SELECT 1 FROM pragma_table_info('local_thread_catalog') WHERE name='originator') THEN 2
        ELSE 1 END AS n`);
      if (!mode) continue;
      const where = mode === 2
        ? `${local} AND originator IN ('hip-agy-codex','agy-codex-control')`
        : local;
      if (!await scalar(file, `SELECT count(*) AS n FROM local_thread_catalog WHERE ${where}`)) continue;
      if (mode === 1 && !hasPluginUsage()) return "旧版桌面目录缺少来源，未找到插件调用记录";
      matches.push({ file, where });
    }
    if (!matches.length) return;
    if (action === "archive") return "Codex 桌面列表仍有旧条目";
    if (matches.length !== 1) return "多个桌面目录命中同一会话，未改动目录";
    const { file, where } = matches[0];
    const changed = await scalar(file, "SELECT changes() AS n", `
      BEGIN IMMEDIATE;
      UPDATE local_thread_catalog SET missing_candidate=1
        WHERE ${where} AND (SELECT count(*) FROM local_thread_catalog WHERE ${where})=1
          AND (SELECT count(*) FROM local_thread_catalog_metadata WHERE id=1)=1;
      UPDATE local_thread_catalog_metadata SET catalog_revision=catalog_revision+1
        WHERE id=1 AND changes()=1;
      COMMIT;
    `);
    if (changed !== 1 && await scalar(file, `SELECT count(*) AS n FROM local_thread_catalog WHERE ${where}`)) {
      throw new Error("桌面目录结构不匹配");
    }
  } catch (err) {
    console.error("处理 Codex 桌面列表失败", err);
    if (err instanceof MissingBuiltinSqliteError) {
      return action === "delete" ? "桌面列表同步需 Node 22.13+" : "核对桌面列表需 Node 22.13+";
    }
    return action === "delete" ? "桌面列表同步失败" : "未能核对 Codex 桌面列表";
  }
}
