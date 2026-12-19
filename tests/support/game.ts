import { randomUUID } from "node:crypto";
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

function storySourceFor(version: string): StorySourceLoader {
  const original = fileURLToPath(new URL(`../../哀鸿·雪落无声_${version}/`, import.meta.url));
  function sourcePath(file: string): string {
    const path = resolve(original, file);
    if (!path.startsWith(resolve(original) + sep)) {
      throw new Error("Story source is outside its read-only directory");
    }
    return path;
  }

  return {
    readText: (path) => readFile(sourcePath(path), "utf8"),
    readBytes: (path) => readFile(sourcePath(path)),
  };
}

export const storySource = storySourceFor(STORY_VERSION);
export const legacyStorySource = storySourceFor("v26.5");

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
