export function createRecallClient(spawn: () => Worker): {
  close(): void;
  encode(texts: readonly string[], signal?: AbortSignal): Promise<readonly Float32Array[]>;
};
