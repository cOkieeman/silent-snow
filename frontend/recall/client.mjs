// The worker is local and lazy. Keep at most one session per game host.
// Loading failures, stalled workers and cancellation never hold a turn open.
export function createRecallClient(spawn) {
  let current;
  let nextId = 0;
  let idle;
  let retryAfter = 0;
  const pending = new Map();
  function stop(failed = false) {
    const worker = current;
    current = undefined;
    clearTimeout(idle);
    if (failed) retryAfter = Date.now() + 60_000;
    for (const entry of pending.values()) {
      entry.clean();
      entry.reject(new Error('Local recall unavailable'));
    }
    pending.clear();
    worker?.terminate();
  }
  function release() {
    if (pending.size) return;
    current?.unref?.();
    idle = setTimeout(() => stop(), 90_000);
    idle.unref?.();
  }
  function start() {
    const worker = spawn();
    current = worker;
    const fail = () => { if (current === worker) stop(true); };
    function receive(message) {
      if (worker !== current) return;
      const entry = pending.get(message?.id);
      if (!entry) return;
      if (message.error || !Array.isArray(message.vectors)) return fail();
      pending.delete(message.id);
      entry.clean();
      entry.resolve(message.vectors);
      release();
    }
    if (typeof worker.on === 'function') {
      worker.on('message', receive);
      worker.on('error', fail);
      worker.on('exit', fail);
    } else {
      worker.onmessage = event => receive(event.data);
      worker.onmessageerror = fail;
      worker.onerror = fail;
    }
  }
  return {
    close: () => stop(),
    async encode(texts, signal) {
      if (signal?.aborted || Date.now() < retryAfter) throw new Error('Local recall unavailable');
      clearTimeout(idle);
      if (!current) start();
      current.ref?.();
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const cancel = () => {
          if (!pending.delete(id)) return;
          clean();
          reject(new Error('Local recall cancelled'));
          release();
        };
        const timer = setTimeout(() => stop(true), 8_000);
        function clean() {
          clearTimeout(timer);
          signal?.removeEventListener('abort', cancel);
        }
        signal?.addEventListener('abort', cancel, { once: true });
        pending.set(id, { resolve, reject, clean });
        try { current.postMessage({ id, texts }); }
        catch { stop(true); }
      });
    }
  };
}
