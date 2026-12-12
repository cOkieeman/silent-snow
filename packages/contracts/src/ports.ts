export interface SqliteTx {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: unknown[]): Promise<{ changes: number; lastInsertRowid?: string | number }>;
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface SqliteDriver extends SqliteTx {
  /** Serialize writers, acquire the write reservation before reading and roll back on throw. */
  transaction<T>(fn: (tx: SqliteTx) => Promise<T>): Promise<T>;
}

export interface HttpRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface HttpTransport {
  request(req: HttpRequest): Promise<{ status: number; headers: Record<string, string>; text: string }>;
}

export interface SecretStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface StorySourceLoader {
  readText(path: string): Promise<string>;
  readBytes?(path: string): Promise<Uint8Array>;
}

/** Optional offline retrieval only. No narrative generation, storage or network access. */
export interface RecallEncoder {
  encode(texts: readonly string[], signal?: AbortSignal): Promise<readonly Float32Array[]>;
}
