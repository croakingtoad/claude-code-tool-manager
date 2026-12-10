/**
 * Tests for deleting an MCP from the library (MAINT-209). Run with: bun test server
 * Uses a temp HOME and a temp SQLite DB, so no real config is touched.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const tmp = mkdtempSync(join(tmpdir(), "cctm-delete-mcp-"));
const HOME = join(tmp, "home");
mkdirSync(HOME, { recursive: true });
process.env.HOME = HOME;
delete process.env.XDG_CONFIG_HOME;
process.env.CCTM_DB_PATH = join(tmp, "test.db");

const { default: db } = await import("../db.ts");
const mcp = await import("../handlers/mcp.ts");

const claudeJson = join(HOME, ".claude.json");
const readClaudeJson = () => JSON.parse(readFileSync(claudeJson, "utf8"));
const names = () => mcp.getAllMcps().map((m) => m.name);
const idOf = (name: string) => mcp.getAllMcps().find((m) => m.name === name)!.id as number;

beforeEach(() => {
  db.prepare("DELETE FROM global_mcps").run();
  db.prepare("DELETE FROM mcps").run();
  db.prepare("UPDATE app_settings SET enabled_editors=? WHERE id=1").run(JSON.stringify(["claude_code"]));
  rmSync(claudeJson, { force: true });
});

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("deleteMcp", () => {
  test("an MCP imported from ~/.claude.json is removed from the file and not re-imported", () => {
    writeFileSync(claudeJson, JSON.stringify({ mcpServers: { one: { command: "a" } } }, null, 2));
    expect(names()).toEqual(["one"]);
    mcp.deleteMcp({ id: idOf("one") });
    expect(names()).toEqual([]);
    expect(mcp.getGlobalMcps()).toEqual([]);
    expect(readClaudeJson().mcpServers.one).toBeUndefined();
  });

  test("other servers and other keys in ~/.claude.json are kept", () => {
    const two = { type: "http", url: "https://x" };
    writeFileSync(claudeJson, JSON.stringify({ numStartups: 3, mcpServers: { one: { command: "a" }, two } }, null, 2));
    mcp.getAllMcps();
    mcp.deleteMcp({ id: idOf("one") });
    const after = readClaudeJson();
    expect(after.numStartups).toBe(3);
    expect(Object.keys(after.mcpServers)).toEqual(["two"]);
    expect(after.mcpServers.two).toEqual(two);
    expect(names()).toEqual(["two"]);
  });

  test("deleting a manual MCP not in ~/.claude.json leaves the file unchanged", () => {
    const text = JSON.stringify({ numStartups: 3, mcpServers: {} }, null, 2);
    writeFileSync(claudeJson, text);
    const created = mcp.createMcp({ name: "local", type: "stdio", command: "l" } as Parameters<typeof mcp.createMcp>[0]);
    mcp.deleteMcp({ id: (created as { id: number }).id });
    expect(readFileSync(claudeJson, "utf8")).toBe(text);
    expect(names()).toEqual([]);
  });

  test("deleting a manual MCP with no ~/.claude.json does not create one", () => {
    const created = mcp.createMcp({ name: "local", type: "stdio", command: "l" } as Parameters<typeof mcp.createMcp>[0]);
    mcp.deleteMcp({ id: (created as { id: number }).id });
    expect(existsSync(claudeJson)).toBe(false);
  });

  test("deleting an unknown id does not throw and does not write the file", () => {
    expect(() => mcp.deleteMcp({ id: 999999 })).not.toThrow();
    expect(existsSync(claudeJson)).toBe(false);
  });
});
