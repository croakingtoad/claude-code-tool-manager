/**
 * Skills — stored in SQLite + synced to ~/.claude/skills/ as SKILL.md files.
 */
import db from "../db.ts";
import { parseJsonArray, now } from "../utils.ts";
import { join } from "node:path";
import { homedir } from "node:os";
import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { assertSafeName, containedPath, isInside } from "./safe_name.ts";

const SKILLS_DIR = join(homedir(), ".claude", "skills");

function rowToSkill(row: Record<string, unknown>) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    content: row.content,
    allowedTools: parseJsonArray(row.allowed_tools as string | null),
    model: row.model ?? null,
    disableModelInvocation: Boolean(row.disable_model_invocation),
    tags: parseJsonArray(row.tags as string | null),
    source: row.source ?? "manual",
    sourcePath: row.source_path ?? null,
    isFavorite: Boolean(row.is_favorite),
    context: row.context ?? null,
    agent: row.agent ?? null,
    hooks: row.hooks ?? null,
    paths: parseJsonArray(row.paths as string | null),
    shell: row.shell ?? null,
    once: row.once != null ? Boolean(row.once) : null,
    effort: row.effort ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function writeSkillFile(name: string, content: string): string {
  const skillDir = containedPath(SKILLS_DIR, name);
  mkdirSync(skillDir, { recursive: true });
  const filePath = join(skillDir, "SKILL.md");
  writeFileSync(filePath, content, "utf-8");
  return filePath;
}

function seedSkillsFromFilesystem() {
  const skillsDir = join(homedir(), ".claude", "skills");
  if (!existsSync(skillsDir)) return;
  for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const name = entry.name;
    const existing = db.query("SELECT id FROM skills WHERE name=?").get(name);
    if (existing) continue;
    // Skills are either a directory with SKILL.md or a bare .md file
    const skillFilePath = join(skillsDir, name, "SKILL.md");
    const bareFilePath = join(skillsDir, name + ".md");
    let content = "";
    let sourcePath = skillFilePath;
    if (existsSync(skillFilePath)) {
      content = readFileSync(skillFilePath, "utf8");
    } else if (existsSync(bareFilePath)) {
      content = readFileSync(bareFilePath, "utf8");
      sourcePath = bareFilePath;
    } else continue;
    db.prepare(`
      INSERT INTO skills (name, content, source, source_path) VALUES (?, ?, 'filesystem', ?)
    `).run(name, content, sourcePath);
  }
  // Also pick up bare .md files not covered above
  for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const name = entry.name.replace(/\.md$/, "");
    const existing = db.query("SELECT id FROM skills WHERE name=?").get(name);
    if (existing) continue;
    const filePath = join(skillsDir, entry.name);
    const content = readFileSync(filePath, "utf8");
    db.prepare(`
      INSERT INTO skills (name, content, source, source_path) VALUES (?, ?, 'filesystem', ?)
    `).run(name, content, filePath);
  }
}

export function getAllSkills() {
  const count = (db.query("SELECT COUNT(*) as c FROM skills").get() as { c: number }).c;
  if (count === 0) seedSkillsFromFilesystem();
  return (db.query("SELECT * FROM skills ORDER BY name ASC").all() as Record<string, unknown>[]).map(rowToSkill);
}

export function createSkill(args: {
  name: string;
  description?: string | null;
  content: string;
  allowedTools?: string[] | null;
  model?: string | null;
  disableModelInvocation?: boolean | null;
  tags?: string[] | null;
  context?: string | null;
  agent?: string | null;
  hooks?: string | null;
  paths?: string[] | null;
  shell?: string | null;
  once?: boolean | null;
  effort?: string | null;
}) {
  const filePath = writeSkillFile(assertSafeName(args.name), args.content);
  const result = db.prepare(`
    INSERT INTO skills (name, description, content, allowed_tools, model, disable_model_invocation, tags,
                        source, source_path, context, agent, hooks, paths, shell, once, effort)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    args.name,
    args.description ?? null,
    args.content,
    args.allowedTools ? JSON.stringify(args.allowedTools) : null,
    args.model ?? null,
    args.disableModelInvocation ? 1 : 0,
    args.tags ? JSON.stringify(args.tags) : null,
    filePath,
    args.context ?? null,
    args.agent ?? null,
    args.hooks ?? null,
    args.paths ? JSON.stringify(args.paths) : null,
    args.shell ?? null,
    args.once != null ? (args.once ? 1 : 0) : null,
    args.effort ?? null,
  );
  return rowToSkill(db.query("SELECT * FROM skills WHERE id=?").get(result.lastInsertRowid as number) as Record<string, unknown>);
}

export function updateSkill(args: {
  id: number;
  name?: string;
  description?: string | null;
  content?: string;
  allowedTools?: string[] | null;
  model?: string | null;
  disableModelInvocation?: boolean | null;
  tags?: string[] | null;
  context?: string | null;
  agent?: string | null;
  hooks?: string | null;
  paths?: string[] | null;
  shell?: string | null;
  once?: boolean | null;
  effort?: string | null;
}) {
  const existing = db.query("SELECT * FROM skills WHERE id=?").get(args.id) as Record<string, unknown>;
  if (!existing) throw new Error(`Skill id=${args.id} not found`);

  const newName = args.name != null ? assertSafeName(args.name) : existing.name as string;
  const newContent = args.content ?? existing.content as string;
  const filePath = writeSkillFile(newName, newContent);

  db.prepare(`
    UPDATE skills SET name=?, description=?, content=?, allowed_tools=?, model=?, disable_model_invocation=?,
                      tags=?, source_path=?, context=?, agent=?, hooks=?, paths=?, shell=?, once=?, effort=?, updated_at=?
    WHERE id=?
  `).run(
    newName,
    "description" in args ? (args.description ?? null) : existing.description,
    newContent,
    "allowedTools" in args ? (args.allowedTools ? JSON.stringify(args.allowedTools) : null) : existing.allowed_tools,
    "model" in args ? (args.model ?? null) : existing.model,
    "disableModelInvocation" in args ? (args.disableModelInvocation ? 1 : 0) : existing.disable_model_invocation,
    "tags" in args ? (args.tags ? JSON.stringify(args.tags) : null) : existing.tags,
    filePath,
    "context" in args ? (args.context ?? null) : existing.context,
    "agent" in args ? (args.agent ?? null) : existing.agent,
    "hooks" in args ? (args.hooks ?? null) : existing.hooks,
    "paths" in args ? (args.paths ? JSON.stringify(args.paths) : null) : existing.paths,
    "shell" in args ? (args.shell ?? null) : existing.shell,
    "once" in args ? (args.once != null ? (args.once ? 1 : 0) : null) : existing.once,
    "effort" in args ? (args.effort ?? null) : existing.effort,
    now(),
    args.id,
  );
  return rowToSkill(db.query("SELECT * FROM skills WHERE id=?").get(args.id) as Record<string, unknown>);
}

export function deleteSkill(args: { id: number }) {
  const row = db.query("SELECT name, source_path FROM skills WHERE id=?").get(args.id) as { name: string; source_path: string | null } | null;
  // Old rows may hold an unsafe name: skip the rm rather than touch anything outside SKILLS_DIR.
  if (row?.name && isInside(SKILLS_DIR, row.name)) {
    const skillDir = join(SKILLS_DIR, row.name);
    if (existsSync(skillDir)) {
      try { rmSync(skillDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
  db.prepare("DELETE FROM skills WHERE id=?").run(args.id);
}

export function toggleSkillFavorite(args: { id: number }) {
  db.prepare("UPDATE skills SET is_favorite=NOT is_favorite, updated_at=? WHERE id=?").run(now(), args.id);
  return rowToSkill(db.query("SELECT * FROM skills WHERE id=?").get(args.id) as Record<string, unknown>);
}

export function getGlobalSkills() {
  const rows = db.query(`
    SELECT gs.id, gs.skill_id, gs.is_enabled, s.*
    FROM global_skills gs JOIN skills s ON gs.skill_id = s.id
    ORDER BY s.name ASC
  `).all() as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id,
    skillId: r.skill_id,
    isEnabled: Boolean(r.is_enabled),
    skill: rowToSkill(r),
  }));
}

export function addGlobalSkill(args: { skillId: number }) {
  db.prepare("INSERT OR IGNORE INTO global_skills (skill_id) VALUES (?)").run(args.skillId);
}

export function removeGlobalSkill(args: { skillId: number }) {
  db.prepare("DELETE FROM global_skills WHERE skill_id=?").run(args.skillId);
}

export function getProjectSkills(args: { projectId: number }) {
  const rows = db.query(`
    SELECT ps.id, ps.skill_id, ps.is_enabled, s.*
    FROM project_skills ps JOIN skills s ON ps.skill_id = s.id
    WHERE ps.project_id=?
    ORDER BY s.name ASC
  `).all(args.projectId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id,
    skillId: r.skill_id,
    isEnabled: Boolean(r.is_enabled),
    skill: rowToSkill(r),
  }));
}

export function assignSkillToProject(args: { projectId: number; skillId: number }) {
  db.prepare("INSERT OR IGNORE INTO project_skills (project_id, skill_id) VALUES (?, ?)").run(args.projectId, args.skillId);
}

export function removeSkillFromProject(args: { projectId: number; skillId: number }) {
  db.prepare("DELETE FROM project_skills WHERE project_id=? AND skill_id=?").run(args.projectId, args.skillId);
}

// ─── Skill files ──────────────────────────────────────────────────────────────

export function getSkillFiles(args: { skillId: number }) {
  const rows = db.query("SELECT * FROM skill_files WHERE skill_id=? ORDER BY name ASC").all(args.skillId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id,
    skillId: r.skill_id,
    fileType: r.file_type,
    name: r.name,
    content: r.content,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export function createSkillFile(args: { skillId: number; fileType: string; name: string; content: string }) {
  const result = db.prepare("INSERT INTO skill_files (skill_id, file_type, name, content) VALUES (?, ?, ?, ?)").run(args.skillId, args.fileType, args.name, args.content);
  return db.query("SELECT * FROM skill_files WHERE id=?").get(result.lastInsertRowid as number);
}

export function deleteSkillFile(args: { id: number }) {
  db.prepare("DELETE FROM skill_files WHERE id=?").run(args.id);
}

/** Scan ~/.claude/skills/ for SKILL.md files and import into DB */
export function scanSkillsFromFilesystem() {
  if (!existsSync(SKILLS_DIR)) return 0;
  let imported = 0;
  const entries = readdirSync(SKILLS_DIR, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillMd = join(SKILLS_DIR, entry.name, "SKILL.md");
    if (!existsSync(skillMd)) continue;
    const existing = db.query("SELECT id FROM skills WHERE name=?").get(entry.name);
    if (!existing) {
      const content = readFileSync(skillMd, "utf-8");
      db.prepare("INSERT INTO skills (name, content, source, source_path) VALUES (?, ?, 'filesystem', ?)").run(entry.name, content, skillMd);
      imported++;
    }
  }
  return imported;
}
