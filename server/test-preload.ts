// Preloaded by `bun test` (see bunfig.toml). Bun shares one module cache across test files and
// keeps module mocks for the whole process, so this file owns the shared test state: one
// throwaway dir that is both the DB dir and the home dir, removed after the last test.
// - server/db.ts opens a single DB for the whole run (CCTM_DB_PATH).
// - Handlers that compute paths from homedir() at import time (claude_settings.ts, misc.ts)
//   see this one temp home, whichever test file imports them first. Bun's homedir() ignores a
//   runtime change to process.env.HOME, so node:os is mocked here, once, before any import.
// Test files must not close or delete the DB, delete this dir, or mock node:os themselves.
import { afterAll, mock } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(os.tmpdir(), "cctm-test-"));
process.env.CCTM_DB_PATH = join(dir, "cctm-app.db");
process.env.HOME = dir;
mock.module("node:os", () => ({ ...os, homedir: () => dir }));
afterAll(() => rmSync(dir, { recursive: true, force: true })); // in a preload: runs once, after every file
