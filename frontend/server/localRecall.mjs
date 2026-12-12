import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { createRecallClient } from '../recall/client.mjs';

export function localRecall(directory) {
  if (!existsSync(join(directory, 'recall-ready.json'))) return undefined;
  return createRecallClient(() => new Worker(join(directory, 'worker-node.mjs'), { execArgv: [] }));
}
