import { parentPort, workerData } from 'node:worker_threads';
import { applyXld1DeltaSync } from './deltaPatcher.mjs';

if (parentPort) {
  try {
    const result = applyXld1DeltaSync({
      ...workerData,
      onProgress: (progress) => {
        parentPort.postMessage({ type: 'progress', ...progress });
      }
    });
    parentPort.postMessage({ type: 'done', result });
  } catch (err) {
    parentPort.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : '差分补丁重建失败'
    });
  }
}
