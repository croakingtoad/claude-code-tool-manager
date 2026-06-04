/**
 * Rules — stored in SQLite.
 */
import db from "../db.ts";
import { parseJsonArray, now } from "../utils.ts";

function rowToRule(row: Record<string, unknown>) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    content: row.content,
    paths: parseJsonArray(row.paths as string | null),
    tags: parseJsonArray(row.tags as string | null),
    source: row.source ?? "manual",
    sourcePath: row.source_path ?? null,
    isSymlink: Boolean(row.is_symlink),
    symlinkTarget: row.symlink_target ?? null,
    isFavorite: Boolean(row.is_favorite),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function getAllRules() {
  return (db.query("SELECT * FROM rules ORDER BY name ASC").all() as Record<string, unknown>[]).map(rowToRule);
}

export function createRule(args: {
  name: string;
  description?: string | null;
  content: string;
  paths?: string[] | null;
  tags?: string[] | null;
}) {
  const result = db.prepare(`
    INSERT INTO rules (name, description, content, paths, tags)
    VALUES (?, ?, ?, ?, ?)
  `).run(
    args.name,
    args.description ?? null,
    args.content,
    args.paths ? JSON.stringify(args.paths) : null,
    args.tags ? JSON.stringify(args.tags) : null,
  );
  return rowToRule(db.query("SELECT * FROM rules WHERE id=?").get(result.lastInsertRowid as number) as Record<string, unknown>);
}

export function updateRule(args: {
  id: number;
  name?: string;
  description?: string | null;
  content?: string;
  paths?: string[] | null;
  tags?: string[] | null;
}) {
  const existing = db.query("SELECT * FROM rules WHERE id=?").get(args.id) as Record<string, unknown>;
  if (!existing) throw new Error(`Rule id=${args.id} not found`);

  db.prepare(`
    UPDATE rules SET name=?, description=?, content=?, paths=?, tags=?, updated_at=? WHERE id=?
  `).run(
    args.name ?? existing.name,
    "description" in args ? (args.description ?? null) : existing.description,
    args.content ?? existing.content,
    "paths" in args ? (args.paths ? JSON.stringify(args.paths) : null) : existing.paths,
    "tags" in args ? (args.tags ? JSON.stringify(args.tags) : null) : existing.tags,
    now(),
    args.id,
  );
  return rowToRule(db.query("SELECT * FROM rules WHERE id=?").get(args.id) as Record<string, unknown>);
}

export function deleteRule(args: { id: number }) {
  db.prepare("DELETE FROM rules WHERE id=?").run(args.id);
}

export function toggleRuleFavorite(args: { id: number }) {
  db.prepare("UPDATE rules SET is_favorite=NOT is_favorite, updated_at=? WHERE id=?").run(now(), args.id);
  return rowToRule(db.query("SELECT * FROM rules WHERE id=?").get(args.id) as Record<string, unknown>);
}

export function getGlobalRules() {
  const rows = db.query(`
    SELECT gr.id, gr.rule_id, gr.is_enabled, r.*
    FROM global_rules gr JOIN rules r ON gr.rule_id = r.id
    ORDER BY r.name ASC
  `).all() as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id,
    ruleId: r.rule_id,
    isEnabled: Boolean(r.is_enabled),
    rule: rowToRule(r),
  }));
}

export function addGlobalRule(args: { ruleId: number }) {
  db.prepare("INSERT OR IGNORE INTO global_rules (rule_id) VALUES (?)").run(args.ruleId);
}

export function removeGlobalRule(args: { ruleId: number }) {
  db.prepare("DELETE FROM global_rules WHERE rule_id=?").run(args.ruleId);
}

export function getProjectRules(args: { projectId: number }) {
  const rows = db.query(`
    SELECT pr.id, pr.rule_id, pr.is_enabled, r.*
    FROM project_rules pr JOIN rules r ON pr.rule_id = r.id
    WHERE pr.project_id=?
    ORDER BY r.name ASC
  `).all(args.projectId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id,
    ruleId: r.rule_id,
    isEnabled: Boolean(r.is_enabled),
    rule: rowToRule(r),
  }));
}

export function assignRuleToProject(args: { projectId: number; ruleId: number }) {
  db.prepare("INSERT OR IGNORE INTO project_rules (project_id, rule_id) VALUES (?, ?)").run(args.projectId, args.ruleId);
}

export function removeRuleFromProject(args: { projectId: number; ruleId: number }) {
  db.prepare("DELETE FROM project_rules WHERE project_id=? AND rule_id=?").run(args.projectId, args.ruleId);
}
