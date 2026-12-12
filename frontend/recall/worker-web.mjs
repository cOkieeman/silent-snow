import { createWorkerHandler } from './bge.mjs';

async function read(name) {
  const response = await fetch(new URL(name, import.meta.url), { redirect: 'error' });
  if (!response.ok) throw new Error('Local BGE asset unavailable');
  return new Uint8Array(await response.arrayBuffer());
}

const handle = createWorkerHandler(read, (message, transfer) => self.postMessage(message, transfer));
self.onmessage = event => handle(event.data);
