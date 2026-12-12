import type { ArchiveData } from "../storage/index.js";
import { identifier, object } from "../storage/records.js";

const encoder = new TextEncoder();
const historyEncoding = "prefix-v1";
// Bound both forms of expansion before constructing the full in-memory save.
const maxJsonBytes = 128 * 1024 * 1024;
const maxHistoryCharacters = 256 * 1024 * 1024;

export class ArchiveCapacityError extends Error {}

function historySize(history: readonly string[]) {
  // Each ID occupies at least its own length plus quotes and a separator in JSON.
  let size = 0;
  for (const id of history) size += id.length + 3;
  return size;
}

function turnHistory(value: unknown): string[] {
  const history = object(value).parent_history;
  if (!Array.isArray(history)) throw new Error("Missing turn history");
  return history;
}

/** The previous row is a compression reference only. It need not be the parent
 * turn: a fork or a switch back to another route can replace the entire suffix. */
function compactHistories(data: ArchiveData) {
  let previous: string[] = [];
  const turns = data.tables.turns.map(entry => {
    const turn = object(entry.value);
    const history = turnHistory(turn);
    let shared = 0;
    while (shared < history.length && shared < previous.length && history[shared] === previous[shared]) shared++;
    previous = history;
    return { id: entry.id, value: { ...turn, parent_history: [shared, ...history.slice(shared)] } };
  });
  return { ...data, history_encoding: historyEncoding, tables: { ...data.tables, turns } };
}

function restoreHistories(raw: unknown) {
  const data = object(raw);
  if (!Object.hasOwn(data, "history_encoding")) return data;
  const turns = object(data.tables).turns;
  if (data.history_encoding !== historyEncoding || !Array.isArray(turns)) throw new Error("Invalid history encoding");
  let previous: string[] = [];
  let remaining = maxHistoryCharacters;
  for (const entry of turns) {
    const turn = object(object(entry).value);
    const delta = turn.parent_history;
    if (!Array.isArray(delta)) throw new Error("Missing history delta");
    const shared = delta[0];
    if (!Number.isSafeInteger(shared) || shared < 0 || shared > previous.length) throw new Error("Invalid history prefix");
    const history = previous.slice(0, shared);
    for (let index = 1; index < delta.length; index++) history.push(identifier(delta[index]));
    remaining -= historySize(history);
    if (remaining < 0) throw new ArchiveCapacityError();
    turn.parent_history = history;
    previous = history;
  }
  delete data.history_encoding;
  return data;
}

async function transform(bytes: Uint8Array<ArrayBuffer>, stream: CompressionStream | DecompressionStream, limit: number) {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new ArchiveCapacityError();
    }
    chunks.push(value);
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

export async function encodeArchive(data: ArchiveData, limit: number) {
  // Avoid building the quadratic JSON string when the histories alone exceed the limit.
  let histories = 0;
  for (const entry of data.tables.turns) histories += historySize(turnHistory(entry.value));
  if (histories > maxHistoryCharacters) throw new ArchiveCapacityError();
  if (histories < limit) {
    // Keep the original v1 representation for every save the old client could export.
    const json = JSON.stringify(data);
    if (json.length <= limit) {
      const plain = encoder.encode(json);
      if (plain.length <= limit) return plain;
    }
  }
  const json = JSON.stringify(compactHistories(data));
  if (json.length > maxJsonBytes) throw new ArchiveCapacityError();
  const compact = encoder.encode(json);
  if (compact.length <= limit) return compact;
  if (compact.length > maxJsonBytes || typeof CompressionStream === "undefined" || typeof DecompressionStream === "undefined") {
    throw new ArchiveCapacityError();
  }
  return transform(compact, new CompressionStream("gzip"), limit);
}

export async function decodeArchive(plain: ArrayBuffer) {
  // Only inspect the codec after AES-GCM authentication. JSON cannot start with the gzip signature.
  const bytes = new Uint8Array(plain);
  const json = bytes[0] === 0x1f && bytes[1] === 0x8b
    ? await transform(bytes, new DecompressionStream("gzip"), maxJsonBytes)
    : bytes;
  return restoreHistories(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(json)));
}
