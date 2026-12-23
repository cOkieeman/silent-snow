import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, vi } from "vitest";

import {
  PlayerCommandSchema,
  PlayerSnapshotSchema,
  STORY_VERSION,
  TurnDetailSchema,
  type GameRuntimePort,
  type PlayerCommand,
  type PlayerSnapshot,
  type TurnDetail,
} from "@xueluo/contracts";
import type { HttpTransport, SecretStore, StorySourceLoader } from "@xueluo/contracts/ports";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

function gitTagExists(tag: string): boolean {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`], {
      cwd: repoRoot, stdio: "ignore", windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

export function readGitBlob(gitRef: string, file: string): Buffer {
  const normalized = file.replace(/\\/gu, "/").replace(/^\/+/u, "");
  if (normalized.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("Story source is outside its read-only directory");
  }
  try {
    return execFileSync("git", ["cat-file", "blob", `${gitRef}:${normalized}`], {
      cwd: repoRoot, maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
  } catch {
    throw Object.assign(new Error(`ENOENT: ${gitRef}:${normalized}`), { code: "ENOENT" });
  }
}

function storySourceFor(version: string, gitTag?: string): StorySourceLoader {
  const original = fileURLToPath(new URL(`../../哀鸿·雪落无声_${version}/`, import.meta.url));
  const useDisk = existsSync(original);
  const blobCache = new Map<string, Buffer | null>();

  function sourcePath(file: string): string {
    const path = resolve(original, file);
    if (!path.startsWith(resolve(original) + sep)) {
      throw new Error("Story source is outside its read-only directory");
    }
    return path;
  }

  function readCachedBlob(file: string): Buffer {
    const normalized = file.replace(/\\/gu, "/").replace(/^\/+/u, "");
    if (!blobCache.has(normalized)) {
      if (!gitTag || !gitTagExists(gitTag)) {
        blobCache.set(normalized, null);
      } else {
        try {
          blobCache.set(normalized, readGitBlob(gitTag, normalized));
        } catch {
          blobCache.set(normalized, null);
        }
      }
    }
    const found = blobCache.get(normalized);
    if (!found) {
      throw Object.assign(new Error(`ENOENT: ${version}/${normalized}`), { code: "ENOENT" });
    }
    return found;
  }

  return {
    readText: async (path) => useDisk ? readFile(sourcePath(path), "utf8") : readCachedBlob(path).toString("utf8"),
    readBytes: async (path) => useDisk ? readFile(sourcePath(path)) : Uint8Array.from(readCachedBlob(path)),
  };
}

export const storySource = storySourceFor(STORY_VERSION);
export const legacyStorySource = storySourceFor("v26.5", "script-v26.5");

// Exact historical gate openings from archived manuscript releases (v22.0–v26.5).
const HISTORICAL_GATE_OPENINGS: Record<string, string> = {
  "v22.0": "顺治六年二月初十，傍晚。你叫方知宥，今年二十五岁，头一回来北京。永定门外落着小雪，队伍才往前挪了一步，路旁木栏上又积了一层白。\n\n这几年，你在南边替人抄书、写信，得空就写自己的《狮驼国》。上半部已经写完，听说京城书坊多，你想带稿子去问问，有没有哪家肯先印这半部。\n\n扬州城破那年，你和林翩翩分别，算来已经四年。她如今在哪儿，你没有消息。偶尔想起扬州，也只是些零零碎碎的影子。\n\n《狮驼国》的手稿和你手抄的禁书《扬州十日记》分开收着。你穿一领有夹层的旧棉袍，行囊里有旧毡帽、秃笔、半块墨。盘缠够在京里住些日子，还留得出回南的路费。\n\n从山东地界过来，你身上就有些发热。风钻进领口，后颈倒是凉的。你本打算进城先找家客店，好生睡一晚。\n\n门洞里支着一张桌子。当差的问了姓名、来处，挥手放过一人。下一人脸上烧得通红，被叫到桌旁等着。前头的高个子踮脚看了看：「近来进城怎么查得这样严？」矮个子凑到他跟前，回话时声音压得很低，隔着风，你听不清。\n\n你就在他俩身后，你要不要偷听？",
  "v22.8": "顺治六年二月初十，傍晚。你叫方知宥，今年二十五岁，头一回来北京。永定门外落着小雪，队伍才往前挪了一步，路旁木栏上又积了一层白。\n\n这几年，你在南边替人抄书、写信，得空就写自己的《狮驼国》。上半部已经写完，听说京城书坊多，你想带稿子去问问，有没有哪家肯先印这半部。\n\n扬州城破那年，你和林翩翩分别，算来已经四年。她如今在哪儿，你没有消息。偶尔想起扬州，也只是些零零碎碎的影子。\n\n《狮驼国》的手稿和你手抄的禁书《扬州十日记》分开收着。你穿一领有夹层的旧棉袍，行囊里有旧毡帽、秃笔、半块墨。盘缠够在京里住些日子，还留得出回南的路费。\n\n从山东地界过来，你身上就有些发热。风钻进领口，后颈倒是凉的。你本打算进城先找家客店，好生睡一晚。\n\n门洞里支着一张桌子。当差的问过姓名、来处，伸手探了探那人的额头，挥手让他过去。轮到下一人，那只手才贴上额头，就把人叫到桌旁等着。前头的高个子踮脚看了看：「近来进城怎么查得这样严？」矮个子凑到他跟前，回话时声音压得很低，隔着风，你听不清。\n\n你要不要凑近一点偷听？",
  "v24.5": "顺治六年二月初十，傍晚。你叫方知宥，今年二十五岁，头一回来北京。永定门外落着小雪，队伍才往前挪了一步，路旁木栏上又积了一层白。\n\n这几年，你在南边替人抄书、写信，得空就写自己的《狮驼国》。上半部已经写完，听说京城书坊多，你想打听打听，有没有哪家肯先印这半部。\n\n扬州城破那年，你和林翩翩分别，算来已经四年。她如今在哪儿，你没有消息。偶尔想起扬州，也只是些零零碎碎的影子。\n\n从山东地界过来，你身上就有些发热。风钻进领口，后颈倒是凉的。你本打算进城先找家客店，好生睡一晚。\n\n门洞里支着一张桌子。当差的问过姓名、来处，伸手探了探那人的额头，挥手让他过去。轮到下一人，那只手才贴上额头，就把人叫到桌旁等着。前头的高个子踮脚看了看：「近来进城怎么查得这样严？」矮个子凑到他跟前，回话时声音压得很低，隔着风，你听不清。\n\n你要不要凑近一点偷听？",
  "v26.5": "顺治六年二月初十，傍晚。你叫方知宥，今年二十五岁，头一回来北京。永定门外落着小雪，队伍才往前挪了一步，路旁木栏上又积了一层白。\n\n这几年，你在南边替人抄书、写信，得空就写自己的《狮驼国》。上半部已经写完，听说京城书坊多，你想打听打听，有没有哪家肯先印这半部。\n\n扬州城破那年，你和林翩翩分别，算来已经四年。她如今在哪儿，你没有消息。偶尔想起扬州，也只是些零零碎碎的影子。\n\n从山东地界过来，你身上就有些发热。风钻进领口，后颈倒是凉的。你本打算进城先找家客店，好生睡一晚。\n\n门洞里支着一张桌子。当差的问过桌前那汉子的姓名、来处，伸手探了探他的额头，挥手让他过去。轮到下一人，那只手才贴上额头，就把人叫到桌旁等着。前头的高个子踮脚看了看：「近来进城怎么查得这样严？」矮个子凑到他跟前，回话时声音压得很低，隔着风，你听不清。\n\n你要不要凑近一点偷听？",
};

export function historicalGateOpening(version: string): string {
  if (version === "v22.0") return HISTORICAL_GATE_OPENINGS["v22.0"]!;
  if (version === "v22.8" || version === "v23.3" || version === "v23.4" || version === "v24.1") {
    return HISTORICAL_GATE_OPENINGS["v22.8"]!;
  }
  if (version === "v24.5" || version === "v25.1") return HISTORICAL_GATE_OPENINGS["v24.5"]!;
  if (version === "v28.1") return HISTORICAL_GATE_OPENINGS["v26.5"]!.replace("二十五岁", "二十七岁");
  if (version === "v26.5" || version === "v27.0") return HISTORICAL_GATE_OPENINGS["v26.5"]!;
  throw new Error(`Unknown historical gate opening version: ${version}`);
}

export const offlineHttp: HttpTransport = {
  request: async () => { throw new Error("Tests require an injected narrator"); },
};

export function expectPromptRepair(original: string, retry: string): string {
  const { 上一份回复未通过校验: correction, ...unchanged } = JSON.parse(retry) as { 上一份回复未通过校验: string[] };
  expect(JSON.stringify(unchanged) === original).toBe(true);
  expect(correction.length).toBeGreaterThan(0);
  return correction.join("\n");
}

export function memorySecrets(): SecretStore {
  const values = new Map<string, string>();
  return {
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => { values.set(key, value); },
    delete: async (key) => { values.delete(key); },
  };
}

export function deferred<T>() {
  let resolveValue!: (value: T) => void;
  let rejectValue!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolveValue = resolvePromise;
    rejectValue = rejectPromise;
  });
  return { promise, resolve: resolveValue, reject: rejectValue };
}

type Request<Command = PlayerCommand> = Command extends PlayerCommand
  ? Pick<Command, "command_type" | "payload">
  : never;

export function command(snapshot: PlayerSnapshot, fields: Request): PlayerCommand {
  return PlayerCommandSchema.parse({
    ...fields,
    campaign_id: snapshot.campaign_id,
    branch_id: snapshot.branch_id,
    turn_id: snapshot.turn_id ?? undefined,
    expected_state_version: snapshot.state_version,
    expected_session_revision: snapshot.session_revision,
    operation_id: randomUUID(),
  });
}

export async function submit(
  runtime: GameRuntimePort,
  snapshot: PlayerSnapshot,
  request: Request,
) {
  const result = await runtime.submitCommand(snapshot.campaign_id, command(snapshot, request));
  if (!result.ok) {
    throw new Error(`Unexpected ${result.error.code} from ${request.command_type}`);
  }
  return result;
}

export async function waitState(
  runtime: GameRuntimePort,
  campaignId: string,
  predicate: (snapshot: PlayerSnapshot) => boolean,
) {
  return vi.waitFor(async () => {
    const state = PlayerSnapshotSchema.parse(await runtime.getPlayerState(campaignId));
    if (!predicate(state)) {
      throw new Error(`Waiting for player state, current phase: ${state.turn_phase}`);
    }
    return state;
  }, { interval: 10, timeout: 1500 });
}

export async function waitTurn(
  runtime: GameRuntimePort,
  campaignId: string,
  turnId: string,
  predicate: (turn: TurnDetail) => boolean,
) {
  return vi.waitFor(async () => {
    const turn = TurnDetailSchema.parse(await runtime.getTurn(campaignId, turnId));
    if (!predicate(turn)) {
      throw new Error(`Waiting for turn, current phase: ${turn.phase}`);
    }
    return turn;
  }, { interval: 10, timeout: 1500 });
}
