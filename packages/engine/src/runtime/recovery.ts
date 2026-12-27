import { ZodError } from "zod";
import type { RuntimeErrorDto } from "@xueluo/contracts";
import { ModelError } from "../providers/index.js";
import { failure } from "./projection.js";

// Never put a driver message (which may include SQL, paths or user text) in diagnostics.
const sqliteKinds = {
  BUSY: 5, LOCKED: 6, READONLY: 8, IOERR: 10, CORRUPT: 11, FULL: 13,
  CANTOPEN: 14, CONSTRAINT: 19, NOTADB: 26,
} as const;

export function sqliteFault(error: unknown) {
  if (!error || typeof error !== "object") return;
  const { code, errcode, message } = error as Record<string, unknown>;
  for (const [kind, number] of Object.entries(sqliteKinds)) {
    if (code === "SQLITE_" + kind || (typeof code === "string" && code.startsWith("SQLITE_" + kind + "_")) ||
        (code === "ERR_SQLITE_ERROR" && typeof errcode === "number" && (errcode & 255) === number)) return kind;
  }
  // Some mobile drivers only supply the native SQLite message.
  if (typeof message === "string" && /^(?:database (?:table |schema )?is locked\b|SQLITE_(?:BUSY|LOCKED)\b)/i.test(message)) return "BUSY";
  if (code === "ERR_SQLITE_ERROR") return "OTHER";
}

// Only for reads, operations guarded by receipts and generation commits guarded by claim tokens.
// Never retry the narrator, model transport, migrations, imports or an arbitrary transaction.
export async function retryBusy<T>(work: () => Promise<T>): Promise<T> {
  for (let n = 0; ; n++) {
    try { return await work(); }
    catch (error) {
      const kind = sqliteFault(error);
      if (n >= 2 || (kind !== "BUSY" && kind !== "LOCKED")) throw error;
      await new Promise<void>(resolve => setTimeout(resolve, n ? 120 : 35));
    }
  }
}

export function isStoryFailure(error: unknown) {
  return error instanceof ModelError ? error.internalReason?.startsWith("story context source: ") :
    error instanceof Error && ["STORY_SOURCE_UNAVAILABLE", "STORY_SECTION_NOT_FOUND", "INVALID_STORY_SOURCE"].includes(error.message);
}

export function runtimeFailure(error: unknown, stage: "open" | "command" | "runtime" | "claim" | "commit" | "narration"): RuntimeErrorDto {
  if (isStoryFailure(error)) {
    console.warn("[xueluo]", stage, "story_source");
    return { ...failure("GENERATION_FAILED"), recovery: "none",
      message: "无法读取剧本。请完全退出游戏，重新打开一次后再试。使用自定义剧本时请检查分册是否完整。" };
  }
  const kind = sqliteFault(error);
  const reason = kind ?? (error instanceof ZodError ? "schema" : error instanceof SyntaxError ? "parse" : "unexpected");
  console.warn("[xueluo]", stage, reason);
  const detail = failure("STORAGE_ERROR");
  if (kind === "BUSY" || kind === "LOCKED") return { ...detail, message: "存档仍被占用，请稍后同步进度。" };
  if (kind === "CORRUPT" || kind === "NOTADB" || kind === "READONLY" || kind === "FULL" || kind === "CANTOPEN") {
    return { ...detail, retryable: false, recovery: "none", message:
      kind === "FULL" ? "存储空间不足，请腾出空间后重新打开游戏。" :
      kind === "READONLY" || kind === "CANTOPEN" ? "无法打开或写入存档，请检查存档目录的访问权限。" :
      "存档数据库未通过完整性检查。请保留原文件，先备份并联系开发者。" };
  }
  if (!kind) return { ...detail, message: "本地引擎未能确认本次操作。请先同步进度，若仍失败请导出诊断日志。" };
  return detail;
}
