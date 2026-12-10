/**
 * MCP library CRUD — reads/writes the app SQLite database.
 * Global MCP changes are written to editor configs by global_sync.ts.
 */
import db from "../db.ts";
import { syncGlobalConfig } from "./global_sync.ts";
import { parseJsonArray, parseJsonMap, now } from "../utils.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

// ─── Row → object helpers ────────────────────────────────────────────────────

function rowToMcp(row: Record<string, unknown>) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    type: row.type,
    command: row.command ?? null,
    args: parseJsonArray(row.args as string | null),
    url: row.url ?? null,
    headers: parseJsonMap(row.headers as string | null),
    env: parseJsonMap(row.env as string | null),
    icon: row.icon ?? null,
    tags: parseJsonArray(row.tags as string | null),
    source: row.source ?? "manual",
    sourcePath: row.source_path ?? null,
    isEnabledGlobal: Boolean(row.is_enabled_global),
    isFavorite: Boolean(row.is_favorite),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ─── Handlers ────────────────────────────────────────────────────────────────

/**
 * Import ~/.claude.json mcpServers not yet in the library as global MCPs, and give every
 * mcps row flagged global a global_mcps row. Idempotent and read-only: it never writes
 * ~/.claude.json and does not sync. A name already in mcps is skipped, so a removal stays removed.
 */
export const importClaudeJsonMcps = db.transaction(() => {
  const claudeJsonPath = join(process.env.HOME || homedir(), ".claude.json");
  if (existsSync(claudeJsonPath)) {
    try {
      const data = JSON.parse(readFileSync(claudeJsonPath, "utf8"));
      const mcps = data.mcpServers ?? {};
      for (const [name, cfg] of Object.entries(mcps as Record<string, Record<string, unknown>>)) {
        const existing = db.query("SELECT id FROM mcps WHERE name=?").get(name);
        if (existing) continue;
        const type = cfg.type === "sse" || cfg.type === "http" ? cfg.type : "stdio";
        db.prepare(`
          INSERT INTO mcps (name, type, command, args, url, env, source, is_enabled_global)
          VALUES (?, ?, ?, ?, ?, ?, 'claude_json', 1)
        `).run(
          name,
          type,
          (cfg.command as string) ?? null,
          cfg.args ? JSON.stringify(cfg.args) : null,
          (cfg.url as string) ?? null,
          cfg.env ? JSON.stringify(cfg.env) : null,
        );
      }
    } catch { /* malformed claude.json */ }
  }
  // Give every row flagged global (new imports, and older rows that missed it) a global_mcps row.
  db.prepare(`
    INSERT OR IGNORE INTO global_mcps (mcp_id)
    SELECT id FROM mcps WHERE is_enabled_global=1 AND id NOT IN (SELECT mcp_id FROM global_mcps)
  `).run();
});

export function getAllMcps() {
  importClaudeJsonMcps();
  const rows = db.query("SELECT * FROM mcps ORDER BY name ASC").all();
  return rows.map(rowToMcp);
}

export function getMcp(args: { id: number }) {
  const row = db.query("SELECT * FROM mcps WHERE id = ?").get(args.id) as Record<string, unknown> | null;
  if (!row) throw new Error(`MCP id=${args.id} not found`);
  return rowToMcp(row);
}

export function createMcp(args: {
  name: string;
  description?: string | null;
  type: string;
  command?: string | null;
  args?: string[] | null;
  url?: string | null;
  headers?: Record<string, string> | null;
  env?: Record<string, string> | null;
  icon?: string | null;
  tags?: string[] | null;
}) {
  const stmt = db.prepare(`
    INSERT INTO mcps (name, description, type, command, args, url, headers, env, icon, tags)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const result = stmt.run(
    args.name,
    args.description ?? null,
    args.type ?? "stdio",
    args.command ?? null,
    args.args ? JSON.stringify(args.args) : null,
    args.url ?? null,
    args.headers ? JSON.stringify(args.headers) : null,
    args.env ? JSON.stringify(args.env) : null,
    args.icon ?? null,
    args.tags ? JSON.stringify(args.tags) : null,
  );
  return getMcp({ id: result.lastInsertRowid as number });
}

export function updateMcp(args: {
  id: number;
  name?: string;
  description?: string | null;
  type?: string;
  command?: string | null;
  args?: string[] | null;
  url?: string | null;
  headers?: Record<string, string> | null;
  env?: Record<string, string> | null;
  icon?: string | null;
  tags?: string[] | null;
}) {
  const existing = getMcp({ id: args.id }) as Record<string, unknown>;
  db.prepare(`
    UPDATE mcps SET
      name=?, description=?, type=?, command=?, args=?, url=?, headers=?, env=?, icon=?, tags=?, updated_at=?
    WHERE id=?
  `).run(
    args.name ?? existing.name,
    "description" in args ? (args.description ?? null) : existing.description,
    args.type ?? existing.type,
    "command" in args ? (args.command ?? null) : existing.command,
    "args" in args ? (args.args ? JSON.stringify(args.args) : null) : (existing.args ? JSON.stringify(existing.args) : null),
    "url" in args ? (args.url ?? null) : existing.url,
    "headers" in args ? (args.headers ? JSON.stringify(args.headers) : null) : (existing.headers ? JSON.stringify(existing.headers) : null),
    "env" in args ? (args.env ? JSON.stringify(args.env) : null) : (existing.env ? JSON.stringify(existing.env) : null),
    "icon" in args ? (args.icon ?? null) : existing.icon,
    "tags" in args ? (args.tags ? JSON.stringify(args.tags) : null) : (existing.tags ? JSON.stringify(existing.tags) : null),
    now(),
    args.id,
  );
  return getMcp({ id: args.id });
}

export function deleteMcp(args: { id: number }) {
  const row = db.query("SELECT name FROM mcps WHERE id=?").get(args.id) as { name: string } | null;
  if (!row) return;
  db.prepare("DELETE FROM global_mcps WHERE mcp_id=?").run(args.id);
  db.prepare("DELETE FROM mcps WHERE id=?").run(args.id);
  // Take the name out of ~/.claude.json too, or the next list would import it again.
  syncGlobalConfig({ removed: [row.name] });
}

export function toggleMcpFavorite(args: { id: number }) {
  db.prepare("UPDATE mcps SET is_favorite = NOT is_favorite, updated_at=? WHERE id=?").run(now(), args.id);
  return getMcp({ id: args.id });
}

// ─── Global MCP management ────────────────────────────────────────────────────

export function getGlobalMcps() {
  importClaudeJsonMcps();
  const rows = db.query(`
    SELECT gm.id, gm.mcp_id, gm.is_enabled, gm.env_overrides, gm.display_order,
           m.id as m_id, m.name, m.description, m.type, m.command, m.args,
           m.url, m.headers, m.env, m.icon, m.tags, m.source, m.source_path,
           m.is_enabled_global, m.is_favorite, m.created_at, m.updated_at
    FROM global_mcps gm JOIN mcps m ON gm.mcp_id = m.id
    ORDER BY gm.display_order ASC
  `).all() as Record<string, unknown>[];

  return rows.map((r) => ({
    id: r.id,
    mcpId: r.mcp_id,
    isEnabled: Boolean(r.is_enabled),
    envOverrides: parseJsonMap(r.env_overrides as string | null),
    mcp: {
      id: r.m_id,
      name: r.name,
      description: r.description ?? null,
      type: r.type,
      command: r.command ?? null,
      args: parseJsonArray(r.args as string | null),
      url: r.url ?? null,
      headers: parseJsonMap(r.headers as string | null),
      env: parseJsonMap(r.env as string | null),
      icon: r.icon ?? null,
      tags: parseJsonArray(r.tags as string | null),
      source: r.source ?? "manual",
      sourcePath: r.source_path ?? null,
      isEnabledGlobal: Boolean(r.is_enabled_global),
      isFavorite: Boolean(r.is_favorite),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    },
  }));
}

export function addGlobalMcp(args: { mcpId: number }) {
  db.prepare("INSERT OR IGNORE INTO global_mcps (mcp_id) VALUES (?)").run(args.mcpId);
  db.prepare("UPDATE mcps SET is_enabled_global=1, updated_at=? WHERE id=?").run(now(), args.mcpId);
  syncGlobalConfig();
}

export function removeGlobalMcp(args: { mcpId: number }) {
  const row = db.query("SELECT m.name FROM global_mcps gm JOIN mcps m ON gm.mcp_id = m.id WHERE gm.mcp_id=?")
    .get(args.mcpId) as { name: string } | null;
  db.prepare("DELETE FROM global_mcps WHERE mcp_id=?").run(args.mcpId);
  db.prepare("UPDATE mcps SET is_enabled_global=0, updated_at=? WHERE id=?").run(now(), args.mcpId);
  // The row is gone, so name the MCP explicitly or the sync would not touch it.
  syncGlobalConfig({ removed: row ? [row.name] : [] });
}

/** Enable or disable a global MCP assignment by its global_mcps id (what the UI sends). */
export function setGlobalMcpEnabled(args: { id: number; enabled: boolean }) {
  const res = db.prepare("UPDATE global_mcps SET is_enabled=? WHERE id=?").run(args.enabled ? 1 : 0, args.id);
  if (res.changes === 0) throw new Error(`Global MCP assignment id=${args.id} not found`);
}

export function toggleGlobalMcpAssignment(args: { mcpId: number }) {
  const row = db.query("SELECT id FROM global_mcps WHERE mcp_id=?").get(args.mcpId);
  if (row) {
    removeGlobalMcp({ mcpId: args.mcpId });
  } else {
    addGlobalMcp({ mcpId: args.mcpId });
  }
}

// ─── Project MCP assignments ──────────────────────────────────────────────────

export function assignMcpToProject(args: { projectId: number; mcpId: number; isEnabled?: boolean }) {
  db.prepare("INSERT OR IGNORE INTO project_mcps (project_id, mcp_id, is_enabled) VALUES (?, ?, ?)").run(
    args.projectId, args.mcpId, args.isEnabled !== false ? 1 : 0
  );
}

export function removeMcpFromProject(args: { projectId: number; mcpId: number }) {
  db.prepare("DELETE FROM project_mcps WHERE project_id=? AND mcp_id=?").run(args.projectId, args.mcpId);
}

export function toggleProjectMcpAssignment(args: { projectId: number; mcpId: number }) {
  const row = db.query("SELECT id, is_enabled FROM project_mcps WHERE project_id=? AND mcp_id=?").get(args.projectId, args.mcpId) as { is_enabled: number } | null;
  if (!row) {
    assignMcpToProject(args);
  } else {
    db.prepare("UPDATE project_mcps SET is_enabled=? WHERE project_id=? AND mcp_id=?").run(row.is_enabled ? 0 : 1, args.projectId, args.mcpId);
  }
}
