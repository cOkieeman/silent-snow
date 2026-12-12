import { mkdtemp, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RealSqliteDriver } from "./real-sqlite.js";

export async function createSqliteSandbox() {
  const directory = await mkdtemp(join(tmpdir(), "xueluo-sqlite-"));
  const databasePath = join(directory, "story.sqlite");
  const drivers: RealSqliteDriver[] = [];

  return {
    databasePath,
    open(): RealSqliteDriver {
      const driver = new RealSqliteDriver(databasePath);
      drivers.push(driver);
      return driver;
    },
    async dispose(): Promise<void> {
      try {
        await Promise.all(drivers.map((driver) => driver.close()));
      } finally {
        await Promise.all(["", "-wal", "-shm", "-journal"].map((suffix) =>
          rm(databasePath + suffix, { force: true }),
        ));
        await rmdir(directory);
      }
    },
  };
}
