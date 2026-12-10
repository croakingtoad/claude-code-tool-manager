import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import { join } from "node:path";

// CLAUDE_JSON_PATH is computed from homedir() at import time. Bun's homedir() ignores a
// runtime change to process.env.HOME, so mock node:os before the handler is imported.
// Never let these tests reach the real ~/.claude.json.
const home = mkdtempSync(join(os.tmpdir(), "cctm-claude-json-"));
process.env.HOME = home;
const realHomedir = os.homedir;
mock.module("node:os", () => ({ ...os, homedir: () => home }));
const path = join(home, ".claude.json");

let h: typeof import("./handlers/claude_settings");
beforeAll(async () => {
  expect((await import("node:os")).homedir()).toBe(home);
  h = await import("./handlers/claude_settings");
});
beforeEach(() => rmSync(path, { force: true }));
// Bun keeps module mocks for the whole `bun test` process, and mock.restore() does not undo
// mock.module(). Re-mock node:os with the real homedir() so later test files are not pointed
// at this file's temp dir. Modules already imported here (claude_settings) keep the temp path.
afterAll(() => {
  mock.module("node:os", () => ({ ...os, homedir: realHomedir }));
  rmSync(home, { recursive: true, force: true });
});

const writers = {
  add: () => h.addMcpToClaudeJson({ projectPath: "", mcpName: "x", mcpConfig: { command: "x" } }),
  remove: () => h.removeMcpFromClaudeJson({ projectPath: "", mcpName: "a" }),
  toggle: () => h.toggleMcpInClaudeJson({ projectPath: "", mcpName: "x", mcpConfig: { command: "x" } }),
};

describe("refuses to overwrite a bad ~/.claude.json", () => {
  const bad = {
    truncated: '{"mcpServers": {',
    array: "[]",
    "mcpServers not an object": '{"mcpServers": [], "keep": 1}',
  };
  for (const [kind, content] of Object.entries(bad)) {
    for (const [name, write] of Object.entries(writers)) {
      test(`${name} with ${kind}`, () => {
        writeFileSync(path, content);
        expect(write).toThrow(/refusing to overwrite/);
        expect(readFileSync(path, "utf-8")).toBe(content);
      });
    }
  }
});

describe("valid ~/.claude.json", () => {
  const seed = () =>
    writeFileSync(path, JSON.stringify({ keep: { deep: [1, 2] }, other: "v", mcpServers: { a: { command: "a" } } }));
  const read = () => JSON.parse(readFileSync(path, "utf-8"));

  test("add keeps other keys", () => {
    seed();
    writers.add();
    expect(read()).toEqual({ keep: { deep: [1, 2] }, other: "v", mcpServers: { a: { command: "a" }, x: { command: "x" } } });
  });

  test("remove keeps other keys", () => {
    seed();
    writers.remove();
    expect(read()).toEqual({ keep: { deep: [1, 2] }, other: "v", mcpServers: {} });
  });

  test("toggle adds then removes, keeps other keys", () => {
    seed();
    writers.toggle();
    expect(read().mcpServers).toEqual({ a: { command: "a" }, x: { command: "x" } });
    writers.toggle();
    expect(read()).toEqual({ keep: { deep: [1, 2] }, other: "v", mcpServers: { a: { command: "a" } } });
  });

  test("add creates a missing file", () => {
    writers.add();
    expect(existsSync(path)).toBe(true);
    expect(read()).toEqual({ mcpServers: { x: { command: "x" } } });
  });

  test("add treats a whitespace-only file as empty", () => {
    writeFileSync(path, "  \n");
    writers.add();
    expect(read()).toEqual({ mcpServers: { x: { command: "x" } } });
  });
});
