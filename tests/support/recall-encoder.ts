import { mkdtemp, readdir, rmdir, unlink } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RecallEncoder } from "@xueluo/contracts/ports";

// A clean checkout skips the weight-dependent tests. Nothing is downloaded.
const load = createRequire(import.meta.url);
const { verifyRecallModel } = load("../../scripts/prepare-recall-model.mjs");
export const hasRecallModel: boolean = await verifyRecallModel();

export async function withRecallEncoder(run: (encoder: RecallEncoder) => Promise<void>) {
  const { stageRecall } = load("../../frontend/recall/stage.mjs");
  const { localRecall } = load("../../frontend/server/localRecall.mjs");
  const dir = await mkdtemp(join(tmpdir(), "xueluo-bge-"));
  let client: (RecallEncoder & { close(): void }) | undefined;
  try {
    if (!await stageRecall(dir)) throw new Error("Missing BGE model");
    client = localRecall(dir);
    if (!client) throw new Error("Staged recall worker unavailable");
    await client.encode(["春雪。"]); // Keep cold start outside the turn's deadline under parallel test load.
    await run(client);
  } finally {
    client?.close();
    for (const file of await readdir(dir)) await unlink(join(dir, file));
    await rmdir(dir);
  }
}
