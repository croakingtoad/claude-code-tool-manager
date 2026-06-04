/**
 * Subagents — stored in SQLite + synced to ~/.claude/agents/ as .md files.
 */
import db from "../db.ts";
import { parseJsonArray, now } from "../utils.ts";
import { join } from "node:path";
import { homedir } from "node:os";
import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdirSync, readdirSync } from "node:fs";

const AGENTS_DIR = join(homedir(), ".claude", "agents");

function rowToSubAgent(row: Record<string, unknown>) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? "",
    content: row.content,
    tools: parseJsonArray(row.tools as string | null),
    model: row.model ?? null,
    permissionMode: row.permission_mode ?? null,
    skills: parseJsonArray(row.skills as string | null),
    tags: parseJsonArray(row.tags as string | null),
    source: row.source ?? "manual",
    sourcePath: row.source_path ?? null,
    isFavorite: Boolean(row.is_favorite),
    disallowedTools: parseJsonArray(row.disallowed_tools as string | null),
    maxTurns: row.max_turns ?? null,
    memory: row.memory ?? null,
    background: row.background != null ? Boolean(row.background) : null,
    effort: row.effort ?? null,
    isolation: row.isolation ?? null,
    hooks: row.hooks ?? null,
    mcpServers: row.mcp_servers ?? null,
    initialPrompt: row.initial_prompt ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function writeAgentFile(name: string, content: string): string {
  mkdirSync(AGENTS_DIR, { recursive: true });
  const safeName = name.replace(/[^a-z0-9_-]/gi, "_").toLowerCase();
  const filePath = join(AGENTS_DIR, `${safeName}.md`);
  writeFileSync(filePath, content, "utf-8");
  return filePath;
}

function seedSubagentsFromFilesystem() {
  const agentsDir = join(homedir(), ".claude", "agents");
  if (!existsSync(agentsDir)) return;
  for (const entry of readdirSync(agentsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const name = entry.name.replace(/\.md$/, "");
    const existing = db.query("SELECT id FROM subagents WHERE name=?").get(name);
    if (existing) continue;
    const filePath = join(agentsDir, entry.name);
    const content = readFileSync(filePath, "utf8");
    db.prepare(`
      INSERT INTO subagents (name, content, source, source_path) VALUES (?, ?, 'filesystem', ?)
    `).run(name, content, filePath);
  }
}

export function getAllSubagents() {
  const count = (db.query("SELECT COUNT(*) as c FROM subagents").get() as { c: number }).c;
  if (count === 0) seedSubagentsFromFilesystem();
  return (db.query("SELECT * FROM subagents ORDER BY name ASC").all() as Record<string, unknown>[]).map(rowToSubAgent);
}

export function createSubagent(args: {
  name: string;
  description?: string;
  content: string;
  tools?: string[] | null;
  model?: string | null;
  permissionMode?: string | null;
  skills?: string[] | null;
  tags?: string[] | null;
  disallowedTools?: string[] | null;
  maxTurns?: number | null;
  memory?: string | null;
  background?: boolean | null;
  effort?: string | null;
  isolation?: string | null;
  hooks?: string | null;
  mcpServers?: string | null;
  initialPrompt?: string | null;
}) {
  const filePath = writeAgentFile(args.name, args.content);
  const result = db.prepare(`
    INSERT INTO subagents (name, description, content, tools, model, permission_mode, skills, tags,
                           source, source_path, disallowed_tools, max_turns, memory, background,
                           effort, isolation, hooks, mcp_servers, initial_prompt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    args.name,
    args.description ?? "",
    args.content,
    args.tools ? JSON.stringify(args.tools) : null,
    args.model ?? null,
    args.permissionMode ?? null,
    args.skills ? JSON.stringify(args.skills) : null,
    args.tags ? JSON.stringify(args.tags) : null,
    filePath,
    args.disallowedTools ? JSON.stringify(args.disallowedTools) : null,
    args.maxTurns ?? null,
    args.memory ?? null,
    args.background != null ? (args.background ? 1 : 0) : null,
    args.effort ?? null,
    args.isolation ?? null,
    args.hooks ?? null,
    args.mcpServers ?? null,
    args.initialPrompt ?? null,
  );
  return rowToSubAgent(db.query("SELECT * FROM subagents WHERE id=?").get(result.lastInsertRowid as number) as Record<string, unknown>);
}

export function updateSubagent(args: { id: number } & Partial<Parameters<typeof createSubagent>[0]>) {
  const existing = db.query("SELECT * FROM subagents WHERE id=?").get(args.id) as Record<string, unknown>;
  if (!existing) throw new Error(`Subagent id=${args.id} not found`);

  const newName = args.name ?? existing.name as string;
  const newContent = args.content ?? existing.content as string;
  const filePath = writeAgentFile(newName, newContent);

  db.prepare(`
    UPDATE subagents SET name=?, description=?, content=?, tools=?, model=?, permission_mode=?, skills=?,
                         tags=?, source_path=?, disallowed_tools=?, max_turns=?, memory=?, background=?,
                         effort=?, isolation=?, hooks=?, mcp_servers=?, initial_prompt=?, updated_at=?
    WHERE id=?
  `).run(
    newName,
    "description" in args ? (args.description ?? "") : existing.description,
    newContent,
    "tools" in args ? (args.tools ? JSON.stringify(args.tools) : null) : existing.tools,
    "model" in args ? (args.model ?? null) : existing.model,
    "permissionMode" in args ? (args.permissionMode ?? null) : existing.permission_mode,
    "skills" in args ? (args.skills ? JSON.stringify(args.skills) : null) : existing.skills,
    "tags" in args ? (args.tags ? JSON.stringify(args.tags) : null) : existing.tags,
    filePath,
    "disallowedTools" in args ? (args.disallowedTools ? JSON.stringify(args.disallowedTools) : null) : existing.disallowed_tools,
    "maxTurns" in args ? (args.maxTurns ?? null) : existing.max_turns,
    "memory" in args ? (args.memory ?? null) : existing.memory,
    "background" in args ? (args.background != null ? (args.background ? 1 : 0) : null) : existing.background,
    "effort" in args ? (args.effort ?? null) : existing.effort,
    "isolation" in args ? (args.isolation ?? null) : existing.isolation,
    "hooks" in args ? (args.hooks ?? null) : existing.hooks,
    "mcpServers" in args ? (args.mcpServers ?? null) : existing.mcp_servers,
    "initialPrompt" in args ? (args.initialPrompt ?? null) : existing.initial_prompt,
    now(),
    args.id,
  );
  return rowToSubAgent(db.query("SELECT * FROM subagents WHERE id=?").get(args.id) as Record<string, unknown>);
}

export function deleteSubagent(args: { id: number }) {
  const row = db.query("SELECT source_path FROM subagents WHERE id=?").get(args.id) as { source_path: string | null } | null;
  if (row?.source_path && existsSync(row.source_path)) {
    try { unlinkSync(row.source_path); } catch { /* ignore */ }
  }
  db.prepare("DELETE FROM subagents WHERE id=?").run(args.id);
}

export function toggleSubagentFavorite(args: { id: number }) {
  db.prepare("UPDATE subagents SET is_favorite=NOT is_favorite, updated_at=? WHERE id=?").run(now(), args.id);
  return rowToSubAgent(db.query("SELECT * FROM subagents WHERE id=?").get(args.id) as Record<string, unknown>);
}

export function getGlobalSubagents() {
  const rows = db.query(`
    SELECT gsa.id, gsa.subagent_id, gsa.is_enabled, sa.*
    FROM global_subagents gsa JOIN subagents sa ON gsa.subagent_id = sa.id
    ORDER BY sa.name ASC
  `).all() as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id,
    subagentId: r.subagent_id,
    isEnabled: Boolean(r.is_enabled),
    subagent: rowToSubAgent(r),
  }));
}

export function addGlobalSubagent(args: { subagentId: number }) {
  db.prepare("INSERT OR IGNORE INTO global_subagents (subagent_id) VALUES (?)").run(args.subagentId);
}

export function removeGlobalSubagent(args: { subagentId: number }) {
  db.prepare("DELETE FROM global_subagents WHERE subagent_id=?").run(args.subagentId);
}

export function getProjectSubagents(args: { projectId: number }) {
  const rows = db.query(`
    SELECT ps.id, ps.subagent_id, ps.is_enabled, sa.*
    FROM project_subagents ps JOIN subagents sa ON ps.subagent_id = sa.id
    WHERE ps.project_id=?
    ORDER BY sa.name ASC
  `).all(args.projectId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id,
    subagentId: r.subagent_id,
    isEnabled: Boolean(r.is_enabled),
    subagent: rowToSubAgent(r),
  }));
}

export function assignSubagentToProject(args: { projectId: number; subagentId: number }) {
  db.prepare("INSERT OR IGNORE INTO project_subagents (project_id, subagent_id) VALUES (?, ?)").run(args.projectId, args.subagentId);
}

export function removeSubagentFromProject(args: { projectId: number; subagentId: number }) {
  db.prepare("DELETE FROM project_subagents WHERE project_id=? AND subagent_id=?").run(args.projectId, args.subagentId);
}

/** Scan ~/.claude/agents/ for .md files and import */
export function scanSubagentsFromFilesystem() {
  if (!existsSync(AGENTS_DIR)) return 0;
  const files = readdirSync(AGENTS_DIR).filter((f) => f.endsWith(".md"));
  let imported = 0;
  for (const file of files) {
    const filePath = join(AGENTS_DIR, file);
    const name = file.replace(/\.md$/, "");
    const existing = db.query("SELECT id FROM subagents WHERE name=?").get(name);
    if (!existing) {
      const content = readFileSync(filePath, "utf-8");
      db.prepare("INSERT INTO subagents (name, description, content, source, source_path) VALUES (?, '', ?, 'filesystem', ?)").run(name, content, filePath);
      imported++;
    }
  }
  return imported;
}
