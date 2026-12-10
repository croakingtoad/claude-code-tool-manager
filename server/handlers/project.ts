/**
 * Projects — stored in SQLite, with filesystem checks for .mcp.json / settings.json.
 */
import db, { type Row } from "../db.ts";
import { parseJsonArray, parseJsonMap, now } from "../utils.ts";
import { releaseProjectConfig } from "./project_sync.ts";
import { join } from "node:path";
import { existsSync, readdirSync, statSync, readFileSync } from "node:fs";
import { homedir } from "node:os";

function rowToProject(row: Record<string, unknown>) {
  return {
    id: row.id,
    name: row.name,
    path: row.path,
    hasMcpFile: Boolean(row.has_mcp_file),
    hasSettingsFile: Boolean(row.has_settings_file),
    lastScannedAt: row.last_scanned_at ?? null,
    editorType: (row.editor_type as string) ?? "claude_code",
    isFavorite: Boolean(row.is_favorite),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    assignedMcps: [] as ReturnType<typeof hydrateProjectMcps>,
  };
}

function hydrateProjectMcps(projectId: number) {
  const rows = db.query(`
    SELECT pm.id, pm.mcp_id, pm.is_enabled, pm.env_overrides, pm.display_order,
           m.id as m_id, m.name, m.description, m.type, m.command, m.args,
           m.url, m.headers, m.env, m.icon, m.tags, m.source, m.source_path,
           m.is_enabled_global, m.is_favorite, m.created_at, m.updated_at
    FROM project_mcps pm JOIN mcps m ON pm.mcp_id = m.id
    WHERE pm.project_id=?
    ORDER BY pm.display_order ASC
  `).all(projectId) as Record<string, unknown>[];

  return rows.map((r) => ({
    id: r.id,
    mcpId: r.mcp_id,
    isEnabled: Boolean(r.is_enabled),
    envOverrides: parseJsonMap(r.env_overrides as string | null),
    displayOrder: r.display_order,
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

function seedProjectsFromClaudeJson() {
  const claudeJsonPath = join(homedir(), ".claude.json");
  if (!existsSync(claudeJsonPath)) return;
  try {
    const data = JSON.parse(readFileSync(claudeJsonPath, "utf8"));
    const projects = data.projects ?? {};
    for (const [projectPath] of Object.entries(projects)) {
      if (!projectPath || projectPath === "~") continue;
      const existing = db.query("SELECT id FROM projects WHERE path=?").get(projectPath);
      if (!existing && existsSync(projectPath)) {
        const name = projectPath.split("/").filter(Boolean).pop() ?? projectPath;
        addProject({ name, path: projectPath });
      }
    }
  } catch {
    // malformed claude.json — skip seeding
  }
}

function seedProjectsFromFilesystem() {
  // Scan ~/repos/ (and common project roots) for directories that look like projects
  const roots = [
    join(homedir(), "repos"),
    join(homedir(), "projects"),
    join(homedir(), "dev"),
    join(homedir(), "code"),
    join(homedir(), "work"),
  ];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const projectPath = join(root, entry.name);
        const existing = db.query("SELECT id FROM projects WHERE path=?").get(projectPath);
        if (!existing) {
          addProject({ name: entry.name, path: projectPath });
        }
      }
    } catch { /* skip unreadable dirs */ }
  }
}

export function getAllProjects() {
  // Sync from ~/.claude.json and scan filesystem roots
  seedProjectsFromClaudeJson();
  seedProjectsFromFilesystem();

  const rows = db.query("SELECT * FROM projects ORDER BY name ASC").all() as Record<string, unknown>[];
  return rows.map((row) => {
    const p = rowToProject(row);
    p.assignedMcps = hydrateProjectMcps(p.id as number);
    return p;
  });
}

export function getProject(args: { id: number }) {
  const row = db.query("SELECT * FROM projects WHERE id=?").get(args.id) as Record<string, unknown> | null;
  if (!row) throw new Error(`Project id=${args.id} not found`);
  const p = rowToProject(row);
  p.assignedMcps = hydrateProjectMcps(p.id as number);
  return p;
}

export function addProject(args: { name: string; path: string; editorType?: string }) {
  const projectPath = args.path;
  const hasMcpFile = existsSync(join(projectPath, ".mcp.json")) ? 1 : 0;
  const hasSettingsFile = existsSync(join(projectPath, ".claude", "settings.json")) ? 1 : 0;

  const result = db.prepare(`
    INSERT INTO projects (name, path, has_mcp_file, has_settings_file, editor_type)
    VALUES (?, ?, ?, ?, ?)
  `).run(args.name, projectPath, hasMcpFile, hasSettingsFile, args.editorType ?? "claude_code");

  return getProject({ id: result.lastInsertRowid as number });
}

export function removeProject(args: { id: number }) {
  // Restore the user's own MCP entries first: the delete cascades away the saved copies.
  releaseProjectConfig(args.id);
  db.prepare("DELETE FROM projects WHERE id=?").run(args.id);
}

export function updateProject(args: { id: number; name?: string; editorType?: string; isFavorite?: boolean }) {
  const existing = db.query("SELECT * FROM projects WHERE id=?").get(args.id) as Row;
  if (!existing) throw new Error(`Project id=${args.id} not found`);

  db.prepare(`
    UPDATE projects SET name=?, editor_type=?, is_favorite=?, updated_at=? WHERE id=?
  `).run(
    args.name ?? existing.name,
    args.editorType ?? existing.editor_type,
    "isFavorite" in args ? (args.isFavorite ? 1 : 0) : existing.is_favorite,
    now(),
    args.id,
  );
  return getProject({ id: args.id });
}

export function toggleProjectFavorite(args: { id: number }) {
  db.prepare("UPDATE projects SET is_favorite=NOT is_favorite, updated_at=? WHERE id=?").run(now(), args.id);
  return getProject({ id: args.id });
}

/** Scan filesystem for Claude projects under ~/.claude/projects/ */
export function scanProjects() {
  const claudeProjectsDir = join(homedir(), ".claude", "projects");
  if (!existsSync(claudeProjectsDir)) return { scanned: 0, added: 0 };

  let scanned = 0;
  let added = 0;

  const entries = readdirSync(claudeProjectsDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    scanned++;

    const folderName = entry.name;
    // Claude encodes project paths by replacing / with - in folder names
    const inferredPath = "/" + folderName.replace(/-/g, "/");

    // Only add if not already tracked and path exists
    const existing = db.query("SELECT id FROM projects WHERE path=?").get(inferredPath);
    if (!existing && existsSync(inferredPath)) {
      const projectName = inferredPath.split("/").pop() ?? folderName;
      addProject({ name: projectName, path: inferredPath });
      added++;
    }
  }

  return { scanned, added };
}

// ─── Project MCP assignments (re-exported for router convenience) ─────────────

export function getProjectMcps(args: { projectId: number }) {
  return hydrateProjectMcps(args.projectId);
}

export function assignMcpToProject(args: { projectId: number; mcpId: number; isEnabled?: boolean }) {
  db.prepare("INSERT OR IGNORE INTO project_mcps (project_id, mcp_id, is_enabled) VALUES (?, ?, ?)").run(
    args.projectId, args.mcpId, args.isEnabled !== false ? 1 : 0
  );
}

export function removeMcpFromProject(args: { projectId: number; mcpId: number }) {
  db.prepare("DELETE FROM project_mcps WHERE project_id=? AND mcp_id=?").run(args.projectId, args.mcpId);
}

export function toggleProjectMcpEnabled(args: { projectId: number; mcpId: number }) {
  const row = db.query("SELECT is_enabled FROM project_mcps WHERE project_id=? AND mcp_id=?").get(args.projectId, args.mcpId) as { is_enabled: number } | null;
  if (!row) throw new Error("Project MCP assignment not found");
  db.prepare("UPDATE project_mcps SET is_enabled=? WHERE project_id=? AND mcp_id=?").run(row.is_enabled ? 0 : 1, args.projectId, args.mcpId);
}

// ─── Browse for project (web mode: not supported) ────────────────────────────
export function browseForProject(): never {
  throw Object.assign(new Error("File dialog not available in web mode"), { status: 501 });
}
