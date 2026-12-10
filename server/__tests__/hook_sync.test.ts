/**
 * Tests for the global hooks sync into ~/.claude/settings.json (MAINT-216).
 * Run with: bun test server/__tests__/hook_sync.test.ts
 * Uses a temp HOME and a temp SQLite DB, so no real config is touched.
 */
import { beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import * as nodeOs from "node:os";

const realOs = { ...nodeOs };
const tmp = mkdtempSync(join(realOs.tmpdir(), "cctm-hook-sync-"));
const HOME = join(tmp, "home");
mkdirSync(join(HOME, ".claude"), { recursive: true });
process.env.HOME = HOME;
process.env.CCTM_DB_PATH = join(tmp, "test.db");

// Bun's os.homedir() ignores a HOME set at runtime: mock it before the handlers load.
mock.module("node:os", () => ({ ...realOs, default: { ...realOs, homedir: () => HOME }, homedir: () => HOME }));

const SETTINGS = join(HOME, ".claude", "settings.json");
const BROKEN = '{ "model": "x",';

const inside = (dir: string, p: string) => resolve(p).startsWith(resolve(dir) + sep);

let db: typeof import("../db").default;
let DB_PATH: string;
let hook: typeof import("../handlers/hook");

beforeAll(async () => {
  const dbModule = await import("../db");
  hook = await import("../handlers/hook");
  db = dbModule.default;
  DB_PATH = dbModule.DB_PATH;
  // Guard: never let a write reach the real ~/.claude. In a combined `bun test server/`
  // run db.ts may already be loaded with another test file's temp DB (MAINT-210).
  if (hook.SETTINGS_PATH !== SETTINGS || !inside(tmp, hook.SETTINGS_PATH) || !inside(realOs.tmpdir(), DB_PATH)) {
    throw new Error(`refusing to test against settings=${hook.SETTINGS_PATH} db=${DB_PATH}`);
  }
});

function newHook(name = `h-${Math.random()}`): number {
  return hook.createHook({ name, eventType: "Stop", hookType: "command", command: `echo ${name}` }).id as number;
}

const globalRows = () =>
  db.query("SELECT hook_id, is_enabled FROM global_hooks ORDER BY hook_id").all();
const hookRow = (id: number) => db.query("SELECT * FROM hooks WHERE id=?").get(id);

beforeEach(() => {
  db.prepare("DELETE FROM global_hooks").run();
  db.prepare("DELETE FROM hooks").run();
  rmSync(SETTINGS, { force: true });
});

describe("path guard", () => {
  test("handler settings path and DB live inside the temp dir", () => {
    expect(hook.SETTINGS_PATH).toBe(SETTINGS);
    expect(inside(tmp, hook.SETTINGS_PATH)).toBe(true);
    expect(inside(realOs.tmpdir(), DB_PATH)).toBe(true);
  });
});

describe("unreadable settings.json is refused and the DB is left as it was", () => {
  test("(a) addGlobalHook on unparseable JSON throws, file unchanged, no global_hooks row", () => {
    const id = newHook();
    writeFileSync(SETTINGS, BROKEN);
    expect(() => hook.addGlobalHook({ hookId: id })).toThrow(/refusing to overwrite/);
    expect(readFileSync(SETTINGS, "utf8")).toBe(BROKEN);
    expect(globalRows()).toEqual([]);
  });

  test("(b) removeGlobalHook on unparseable JSON throws, file and rows unchanged", () => {
    const id = newHook();
    hook.addGlobalHook({ hookId: id });
    const before = globalRows();
    writeFileSync(SETTINGS, BROKEN);
    expect(() => hook.removeGlobalHook({ hookId: id })).toThrow(/refusing to overwrite/);
    expect(readFileSync(SETTINGS, "utf8")).toBe(BROKEN);
    expect(globalRows()).toEqual(before);
  });

  test("(b) deleteHook on unparseable JSON throws, file and rows unchanged", () => {
    const id = newHook();
    hook.addGlobalHook({ hookId: id });
    const before = globalRows();
    const row = hookRow(id);
    writeFileSync(SETTINGS, BROKEN);
    expect(() => hook.deleteHook({ id })).toThrow(/refusing to overwrite/);
    expect(readFileSync(SETTINGS, "utf8")).toBe(BROKEN);
    expect(hookRow(id)).toEqual(row);
    expect(globalRows()).toEqual(before);
  });

  test("(b) updateHook on a global hook with unparseable JSON throws, file and row unchanged", () => {
    const id = newHook("orig");
    hook.addGlobalHook({ hookId: id });
    const row = hookRow(id);
    writeFileSync(SETTINGS, BROKEN);
    expect(() => hook.updateHook({ id, command: "echo changed" })).toThrow(/refusing to overwrite/);
    expect(readFileSync(SETTINGS, "utf8")).toBe(BROKEN);
    expect(hookRow(id)).toEqual(row);
  });

  test("(b) toggleGlobalHookAssignment both ways on unparseable JSON throws, rows unchanged", () => {
    const on = newHook();
    const off = newHook();
    hook.addGlobalHook({ hookId: on });
    const before = globalRows();
    writeFileSync(SETTINGS, BROKEN);
    expect(() => hook.toggleGlobalHookAssignment({ hookId: on })).toThrow(/refusing to overwrite/);
    expect(() => hook.toggleGlobalHookAssignment({ hookId: off })).toThrow(/refusing to overwrite/);
    expect(readFileSync(SETTINGS, "utf8")).toBe(BROKEN);
    expect(globalRows()).toEqual(before);
  });

  test("(c) settings.json holding a JSON array is refused the same way", () => {
    const id = newHook();
    writeFileSync(SETTINGS, "[1,2]");
    expect(() => hook.addGlobalHook({ hookId: id })).toThrow(/does not contain a JSON object/);
    expect(readFileSync(SETTINGS, "utf8")).toBe("[1,2]");
    expect(globalRows()).toEqual([]);
  });
});

describe("readable settings.json is synced", () => {
  test("(d) valid settings.json keeps other keys and gets the hooks block", () => {
    const id = newHook("keep");
    writeFileSync(SETTINGS, JSON.stringify({ model: "opus", permissions: { allow: ["Bash(ls)"] } }, null, 2));
    hook.addGlobalHook({ hookId: id });
    const s = JSON.parse(readFileSync(SETTINGS, "utf8"));
    expect(s.model).toBe("opus");
    expect(s.permissions).toEqual({ allow: ["Bash(ls)"] });
    expect(s.hooks).toEqual({ Stop: [{ command: "echo keep" }] });
    expect(globalRows()).toEqual([{ hook_id: id, is_enabled: 1 }]);
  });

  test("(e) missing settings.json is created with the hooks block", () => {
    const id = newHook("fresh");
    expect(existsSync(SETTINGS)).toBe(false);
    hook.addGlobalHook({ hookId: id });
    expect(JSON.parse(readFileSync(SETTINGS, "utf8"))).toEqual({ hooks: { Stop: [{ command: "echo fresh" }] } });
  });
});
