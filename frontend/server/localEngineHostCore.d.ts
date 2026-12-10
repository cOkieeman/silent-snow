import type { IncomingMessage, ServerResponse } from 'node:http';

export interface LocalEngineHostOptions {
  repoRoot: string;
  dataDir?: string;
  allowFolderOverride?: boolean;
  builtinProfileFilter?: ((profile: { id: string; label: string; provider: string; model: string }) => boolean) | null;
}

export interface LocalEngineRequestHandler {
  getRuntime(forceRebuild?: boolean): Promise<Record<string, (...args: unknown[]) => unknown>>;
  handleRequest(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  close(): void;
  getAllowedBuiltinProfiles(): Array<{ id: string; label: string; provider: string; model: string }>;
}

export function createLocalEngineRequestHandler(
  options: LocalEngineHostOptions
): LocalEngineRequestHandler;
