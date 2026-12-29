import {createHash} from 'node:crypto';

// Boundaries depend on nearby bytes, so an insertion in the launcher's ZIP
// doesn't invalidate every subsequent block.
const gear = Uint32Array.from({length:256}, (_,i) =>
  createHash('sha256').update(Buffer.from([i])).digest().readUInt32LE());
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function* blocks(bytes) {
  let start = 0;
  while (start < bytes.length) {
    const limit = Math.min(start + 131072, bytes.length);
    let end = Math.min(start + 8192, limit);
    let h = 0;
    while (end < limit) {
      h = ((h << 1) + gear[bytes[end++]]) >>> 0;
      if (!(h & 32767)) break;
    }
    yield {start, length:end-start, hash:digest(bytes.subarray(start,end))};
    start = end;
  }
}

function pair(a,b) {
  const bytes = Buffer.alloc(8);
  bytes.writeUInt32LE(a);
  bytes.writeUInt32LE(b,4);
  return bytes;
}

export function delta(previous, next) {
  const index = new Map();
  for (const block of blocks(previous)) index.set(block.hash,block.start);
  const pieces = [pair(0x31444c58,next.length)]; // ASCII XLD1
  for (const {start,length,hash} of blocks(next)) {
    const offset = index.get(hash);
    pieces.push(pair(offset ?? 0xffffffff,length));
    if (offset === undefined) pieces.push(next.subarray(start,start+length));
  }
  return Buffer.concat(pieces);
}
