/**
 * Tests for the global MCP sync (sync_global_config). Run with: bun test server
 * Uses a temp HOME and a temp SQLite DB, so no real config is touched.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const tmp = mkdtempSync(join(tmpdir(), "cctm-global-sync-"));
const HOME = join(tmp, "home");
mkdirSync(HOME, { recursive: true });
process.env.HOME = HOME;
delete process.env.XDG_CONFIG_HOME;
process.env.CCTM_DB_PATH ??= join(tmp, "test.db"); // set by server/test-preload.ts under bun test

const { default: db } = await import("../db.ts");
const mcp = await import("../handlers/mcp.ts");
const sync = await import("../handlers/global_sync.ts");

const claudeJson = join(HOME, ".claude.json");
const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));

function addMcp(name: string, extra: Record<string, unknown> = {}): number {
  const created = mcp.createMcp({ name, type: "stdio", command: "npx", args: ["-y", name], ...extra } as never);
  return created.id as number;
}

function setEditors(editors: string[]) {
  db.prepare("UPDATE app_settings SET enabled_editors=? WHERE id=1").run(JSON.stringify(editors));
}

beforeEach(() => {
  db.prepare("DELETE FROM global_mcps").run();
  db.prepare("DELETE FROM mcps").run();
  setEditors(["claude_code"]);
  rmSync(HOME, { recursive: true, force: true });
  mkdirSync(HOME, { recursive: true });
  writeFileSync(claudeJson, JSON.stringify({
    numStartups: 7,
    mcpServers: { external: { command: "ext" } },
    projects: { "/x": { mcpServers: {} } },
  }, null, 2));
});

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("sync_global_config", () => {
  test("adding a global MCP writes it to ~/.claude.json and keeps unrelated config", () => {
    const id = addMcp("alpha", { env: { K: "v" } });
    mcp.addGlobalMcp({ mcpId: id });
    const cfg = readJson(claudeJson);
    expect(cfg.mcpServers.alpha).toEqual({ command: "npx", args: ["-y", "alpha"], env: { K: "v" } });
    expect(cfg.mcpServers.external).toEqual({ command: "ext" });
    expect(cfg.numStartups).toBe(7);
    expect(cfg.projects).toEqual({ "/x": { mcpServers: {} } });
    expect(existsSync(`${claudeJson}.bak`)).toBe(true);
  });

  test("disabling then re-enabling via the UI's {id, enabled} toggle", () => {
    const id = addMcp("alpha");
    mcp.addGlobalMcp({ mcpId: id });
    const gm = mcp.getGlobalMcps()[0];

    mcp.setGlobalMcpEnabled({ id: gm.id as number, enabled: false });
    sync.syncGlobalConfig();
    let cfg = readJson(claudeJson);
    expect(cfg.mcpServers.alpha).toBeUndefined();
    expect(cfg.mcpServers.external).toEqual({ command: "ext" });

    mcp.setGlobalMcpEnabled({ id: gm.id as number, enabled: true });
    sync.syncGlobalConfig();
    cfg = readJson(claudeJson);
    expect(cfg.mcpServers.alpha).toBeDefined();
  });

  test("toggle on an unknown assignment id is an error", () => {
    expect(() => mcp.setGlobalMcpEnabled({ id: 999999, enabled: true })).toThrow(/not found/);
  });

  test("removing a global MCP removes it from the config", () => {
    const id = addMcp("alpha");
    mcp.addGlobalMcp({ mcpId: id });
    mcp.removeGlobalMcp({ mcpId: id });
    const cfg = readJson(claudeJson);
    expect(cfg.mcpServers.alpha).toBeUndefined();
    expect(cfg.mcpServers.external).toEqual({ command: "ext" });
  });

  test("a library MCP that is not on the global list is never touched", () => {
    addMcp("external"); // same name as the user's own entry, not global
    sync.syncGlobalConfig();
    expect(readJson(claudeJson).mcpServers.external).toEqual({ command: "ext" });
  });

  test("an unparseable ~/.claude.json is an error and is left as is", () => {
    writeFileSync(claudeJson, "{ not json");
    const id = addMcp("alpha");
    expect(() => mcp.addGlobalMcp({ mcpId: id })).toThrow(/Refusing to overwrite/);
    expect(readFileSync(claudeJson, "utf8")).toBe("{ not json");
  });

  test("no rewrite when nothing changed", () => {
    const id = addMcp("alpha");
    mcp.addGlobalMcp({ mcpId: id });
    expect(sync.syncGlobalConfig()).toEqual([]);
  });

  test("writes other enabled editors in their own formats", () => {
    setEditors(["claude_code", "cursor", "copilot", "gemini", "opencode", "codex"]);
    mkdirSync(join(HOME, ".gemini"), { recursive: true });
    writeFileSync(join(HOME, ".gemini", "settings.json"), JSON.stringify({ theme: "dark" }));
    mkdirSync(join(HOME, ".codex"), { recursive: true });
    writeFileSync(join(HOME, ".codex", "config.toml"),
      'model = "o3"\n\n[mcp_servers.mine]\ncommand = "mine"\n\n[mcp_servers.alpha]\ncommand = "old"\n\n[mcp_servers.alpha.env]\nX = "1"\n');

    const a = addMcp("alpha");
    const h = mcp.createMcp({ name: "remote", type: "http", url: "https://r.example/mcp",
      headers: { Authorization: "$TOKEN", "X-A": "b" } } as never).id as number;
    mcp.addGlobalMcp({ mcpId: a });
    mcp.addGlobalMcp({ mcpId: h });

    expect(readJson(join(HOME, ".cursor", "mcp.json")).mcpServers.remote).toEqual({
      url: "https://r.example/mcp", headers: { Authorization: "$TOKEN", "X-A": "b" } });
    expect(readJson(join(HOME, ".copilot", "mcp-config.json")).servers.remote.requestInit.headers["X-A"]).toBe("b");
    const gem = readJson(join(HOME, ".gemini", "settings.json"));
    expect(gem.theme).toBe("dark");
    expect(gem.mcpServers.remote.httpUrl).toBe("https://r.example/mcp");
    expect(readJson(join(HOME, ".config", "opencode", "opencode.json")).mcp.alpha)
      .toEqual({ type: "local", command: ["npx", "-y", "alpha"], enabled: true });

    const toml = Bun.TOML.parse(readFileSync(join(HOME, ".codex", "config.toml"), "utf8")) as Record<string, any>;
    expect(toml.model).toBe("o3");
    expect(toml.mcp_servers.mine).toEqual({ command: "mine" });
    expect(toml.mcp_servers.alpha).toEqual({ enabled: true, command: "npx", args: ["-y", "alpha"] });
    expect(toml.mcp_servers.remote).toEqual({ enabled: true, url: "https://r.example/mcp",
      bearer_token_env_var: "TOKEN", http_headers: { "X-A": "b" } });

    mcp.removeGlobalMcp({ mcpId: a });
    const toml2 = Bun.TOML.parse(readFileSync(join(HOME, ".codex", "config.toml"), "utf8")) as Record<string, any>;
    expect(toml2.mcp_servers.alpha).toBeUndefined();
    expect(toml2.mcp_servers.mine).toEqual({ command: "mine" });
  });

  test("new editor configs are owner-only; existing files and their backups keep their mode", () => {
    setEditors(["claude_code", "cursor"]);
    chmodSync(claudeJson, 0o640);
    writeFileSync(`${claudeJson}.bak`, "stale");
    chmodSync(`${claudeJson}.bak`, 0o666);
    const id = addMcp("alpha", { env: { API_KEY: "secret" } });
    mcp.addGlobalMcp({ mcpId: id });
    expect(statSync(join(HOME, ".cursor", "mcp.json")).mode & 0o777).toBe(0o600);
    expect(statSync(claudeJson).mode & 0o777).toBe(0o640);
    expect(statSync(`${claudeJson}.bak`).mode & 0o777).toBe(0o640);
  });

  test("a managed MCP in a Codex form CCTM cannot edit is an error", () => {
    setEditors(["codex"]);
    mkdirSync(join(HOME, ".codex"), { recursive: true });
    writeFileSync(join(HOME, ".codex", "config.toml"), 'mcp_servers = { alpha = { command = "x" } }\n');
    const id = addMcp("alpha");
    expect(() => mcp.addGlobalMcp({ mcpId: id })).toThrow(/cannot update/);
  });
});
