import * as ort from './ort.wasm.bundle.min.mjs';
import { createTokenizer } from './tokenizer.mjs';

async function load(read) {
  const decoder = new TextDecoder();
  const manifest = JSON.parse(decoder.decode(await read('recall-ready.json')));
  if (manifest.format !== 1 || manifest.model !== 'bge-small-zh-v1.5-int8' || manifest.dimensions !== 512) {
    throw new Error('Unsupported recall assets');
  }
  // Supply the bytes ourselves. No CDN, proxy worker or shared memory is
  // needed, including in a WebView served under a custom Capacitor scheme.
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmBinary = await read('ort-wasm-simd-threaded.wasm');
  try {
    const tokenize = createTokenizer(decoder.decode(await read('vocab.txt')));
    const session = await ort.InferenceSession.create(await read('model.onnx'), { executionProviders: ['wasm'] });
    return { session, tokenize };
  } finally {
    delete ort.env.wasm.wasmBinary;
  }
}

async function encode({ session, tokenize }, text) {
  // Dynamic INT8 quantization uses a common activation range per run. Keep
  // embeddings cacheable regardless of their neighbours or padding length.
  const ids = BigInt64Array.from(tokenize(text), BigInt);
  const dims = [1, ids.length];
  const { last_hidden_state: hidden } = await session.run({
    input_ids: new ort.Tensor('int64', ids, dims),
    attention_mask: new ort.Tensor('int64', new BigInt64Array(ids.length).fill(1n), dims),
    token_type_ids: new ort.Tensor('int64', new BigInt64Array(ids.length), dims)
  });
  try {
    if (hidden.type !== 'float32' || hidden.dims.join() !== [...dims, 512].join()) {
      throw new Error('Unexpected BGE output');
    }
    // Each CLS must have its own buffer before crossing the worker boundary.
    const vector = hidden.data.slice(0, 512);
    const norm = Math.hypot(...vector);
    if (!Number.isFinite(norm) || !norm) throw new Error('Invalid BGE embedding');
    for (let j = 0; j < vector.length; j++) vector[j] /= norm;
    return vector;
  } finally {
    hidden.dispose();
  }
}

export function createWorkerHandler(read, send) {
  let model;
  let queue = Promise.resolve();
  return message => {
    const { id, texts } = message ?? {};
    // The WASM session has one execution thread. Queue concurrent messages
    // rather than retaining intermediate tensors from overlapping batches.
    queue = queue.then(async () => {
      try {
        if (!Array.isArray(texts) || !texts.length || texts.length > 8 || texts.some(t => typeof t !== 'string')) {
          throw new Error('Invalid batch');
        }
        model ??= await load(read);
        const vectors = [];
        for (const text of texts) vectors.push(await encode(model, text));
        send({ id, vectors }, vectors.map(v => v.buffer));
      } catch {
        send({ id, error: true });
      }
    });
  };
}
