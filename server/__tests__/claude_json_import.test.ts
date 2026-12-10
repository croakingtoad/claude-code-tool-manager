/**
 * Tests for importing ~/.claude.json MCPs into the global list (MAINT-200). Run with: bun test server
 * Uses a temp HOME and a temp SQLite DB, so no real config is touched.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const tmp = mkdtempSync(join(tmpdir(), "cctm-claude-json-import-"));
const HOME = join(tmp, "home");
mkdirSync(HOME, { recursive: true });
process.env.HOME = HOME;
delete process.env.XDG_CONFIG_HOME;
process.env.CCTM_DB_PATH = join(tmp, "test.db");

const { default: db } = await import("../db.ts");
const mcp = await import("../handlers/mcp.ts");

const claudeJson = join(HOME, ".claude.json");
const writeServers = (servers: Record<string, unknown>) =>
  writeFileSync(claudeJson, JSON.stringify({ numStartups: 3, mcpServers: servers }, null, 2));
const count = (table: string) => (db.query(`SELECT COUNT(*) as c FROM ${table}`).get() as { c: number }).c;
const globalNames = () => mcp.getGlobalMcps().map((g) => g.mcp.name).sort();

beforeEach(() => {
  db.prepare("DELETE FROM global_mcps").run();
  db.prepare("DELETE FROM mcps").run();
  db.prepare("UPDATE app_settings SET enabled_editors=? WHERE id=1").run(JSON.stringify(["claude_code"]));
  writeServers({ one: { command: "a" }, two: { type: "http", url: "https://x" } });
});

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("importClaudeJsonMcps", () => {
  test("imports each server as an mcps row and a global_mcps row", () => {
    expect(mcp.getAllMcps().map((m) => m.name)).toEqual(["one", "two"]);
    expect(count("mcps")).toBe(2);
    expect(count("global_mcps")).toBe(2);
    expect(globalNames()).toEqual(["one", "two"]);
  });

  test("a server added to the file later is imported, without duplicates", () => {
    mcp.getAllMcps();
    writeServers({ one: { command: "a" }, two: { type: "http", url: "https://x" }, three: { command: "c" } });
    mcp.getAllMcps();
    mcp.getAllMcps();
    expect(count("mcps")).toBe(3);
    expect(count("global_mcps")).toBe(3);
    expect(globalNames()).toEqual(["one", "three", "two"]);
  });

  test("the global list imports too, when it is opened first", () => {
    expect(globalNames()).toEqual(["one", "two"]);
  });

  test("an mcps row flagged global without a global_mcps row gets one", () => {
    writeServers({});
    db.prepare("INSERT INTO mcps (name, type, command, source, is_enabled_global) VALUES ('orphan', 'stdio', 'o', 'claude_json', 1)").run();
    db.prepare("INSERT INTO mcps (name, type, command, is_enabled_global) VALUES ('local', 'stdio', 'l', 0)").run();
    mcp.importClaudeJsonMcps();
    expect(globalNames()).toEqual(["orphan"]);
  });

  test("a removed global MCP is not added back", () => {
    mcp.getAllMcps();
    const id = mcp.getAllMcps().find((m) => m.name === "one")!.id as number;
    mcp.removeGlobalMcp({ mcpId: id });
    writeServers({ one: { command: "a" }, two: { type: "http", url: "https://x" } });
    mcp.importClaudeJsonMcps();
    mcp.getAllMcps();
    expect(globalNames()).toEqual(["two"]);
    expect(count("mcps")).toBe(2);
  });

  test("never writes ~/.claude.json", () => {
    const before = readFileSync(claudeJson);
    mcp.getAllMcps();
    mcp.getGlobalMcps();
    expect(readFileSync(claudeJson).equals(before)).toBe(true);
  });
});
