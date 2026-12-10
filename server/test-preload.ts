// Preloaded by `bun test` (see bunfig.toml). Bun shares one module cache across test files,
// so server/db.ts opens a single DB for the whole run. This file owns it: one throwaway DB,
// removed after the last test. Test files must not close it or delete it.
import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "cctm-test-db-"));
process.env.CCTM_DB_PATH = join(dir, "cctm-app.db");
afterAll(() => rmSync(dir, { recursive: true, force: true })); // in a preload: runs once, after every file
