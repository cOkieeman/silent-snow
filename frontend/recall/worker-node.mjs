import { readFile } from 'node:fs/promises';
import { parentPort } from 'node:worker_threads';
import { createWorkerHandler } from './bge.mjs';

parentPort.on('message', createWorkerHandler(
  name => readFile(new URL(name, import.meta.url)),
  (message, transfer) => parentPort.postMessage(message, transfer)
));
