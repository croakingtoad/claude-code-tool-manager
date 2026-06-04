/**
 * Slash Commands — stored in SQLite + synced to ~/.claude/commands/ as .md files.
 */
import db from "../db.ts";
import { parseJsonArray, now } from "../utils.ts";
import { join } from "node:path";
import { homedir } from "node:os";
import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdirSync, readdirSync } from "node:fs";

const COMMANDS_DIR = join(homedir(), ".claude", "commands");

function rowToCommand(row: Record<string, unknown>) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    content: row.content,
    allowedTools: parseJsonArray(row.allowed_tools as string | null),
    argumentHint: row.argument_hint ?? null,
    model: row.model ?? null,
    tags: parseJsonArray(row.tags as string | null),
    source: row.source ?? "manual",
    sourcePath: row.source_path ?? null,
    isFavorite: Boolean(row.is_favorite),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function writeCommandFile(name: string, content: string): string {
  mkdirSync(COMMANDS_DIR, { recursive: true });
  const safeName = name.replace(/[^a-z0-9_-]/gi, "_").toLowerCase();
  const filePath = join(COMMANDS_DIR, `${safeName}.md`);
  writeFileSync(filePath, content, "utf-8");
  return filePath;
}

function seedCommandsFromFilesystem() {
  const commandsDir = join(homedir(), ".claude", "commands");
  if (!existsSync(commandsDir)) return;
  for (const entry of readdirSync(commandsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const name = entry.name.replace(/\.md$/, "");
    const existing = db.query("SELECT id FROM commands WHERE name=?").get(name);
    if (existing) continue;
    const filePath = join(commandsDir, entry.name);
    const content = readFileSync(filePath, "utf8");
    db.prepare(`
      INSERT INTO commands (name, content, source, source_path) VALUES (?, ?, 'filesystem', ?)
    `).run(name, content, filePath);
  }
}

export function getAllCommands() {
  const count = (db.query("SELECT COUNT(*) as c FROM commands").get() as { c: number }).c;
  if (count === 0) seedCommandsFromFilesystem();
  return (db.query("SELECT * FROM commands ORDER BY name ASC").all() as Record<string, unknown>[]).map(rowToCommand);
}

export function createCommand(args: {
  name: string;
  description?: string | null;
  content: string;
  allowedTools?: string[] | null;
  argumentHint?: string | null;
  model?: string | null;
  tags?: string[] | null;
}) {
  const filePath = writeCommandFile(args.name, args.content);
  const result = db.prepare(`
    INSERT INTO commands (name, description, content, allowed_tools, argument_hint, model, tags, source, source_path)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?)
  `).run(
    args.name,
    args.description ?? null,
    args.content,
    args.allowedTools ? JSON.stringify(args.allowedTools) : null,
    args.argumentHint ?? null,
    args.model ?? null,
    args.tags ? JSON.stringify(args.tags) : null,
    filePath,
  );
  return rowToCommand(db.query("SELECT * FROM commands WHERE id=?").get(result.lastInsertRowid as number) as Record<string, unknown>);
}

export function updateCommand(args: {
  id: number;
  name?: string;
  description?: string | null;
  content?: string;
  allowedTools?: string[] | null;
  argumentHint?: string | null;
  model?: string | null;
  tags?: string[] | null;
}) {
  const existing = db.query("SELECT * FROM commands WHERE id=?").get(args.id) as Record<string, unknown>;
  if (!existing) throw new Error(`Command id=${args.id} not found`);

  const newContent = args.content ?? existing.content as string;
  const newName = args.name ?? existing.name as string;
  const filePath = writeCommandFile(newName, newContent);

  db.prepare(`
    UPDATE commands SET name=?, description=?, content=?, allowed_tools=?, argument_hint=?, model=?, tags=?, source_path=?, updated_at=?
    WHERE id=?
  `).run(
    newName,
    "description" in args ? (args.description ?? null) : existing.description,
    newContent,
    "allowedTools" in args ? (args.allowedTools ? JSON.stringify(args.allowedTools) : null) : existing.allowed_tools,
    "argumentHint" in args ? (args.argumentHint ?? null) : existing.argument_hint,
    "model" in args ? (args.model ?? null) : existing.model,
    "tags" in args ? (args.tags ? JSON.stringify(args.tags) : null) : existing.tags,
    filePath,
    now(),
    args.id,
  );
  return rowToCommand(db.query("SELECT * FROM commands WHERE id=?").get(args.id) as Record<string, unknown>);
}

export function deleteCommand(args: { id: number }) {
  const row = db.query("SELECT source_path FROM commands WHERE id=?").get(args.id) as { source_path: string | null } | null;
  if (row?.source_path && existsSync(row.source_path)) {
    try { unlinkSync(row.source_path); } catch { /* ignore */ }
  }
  db.prepare("DELETE FROM commands WHERE id=?").run(args.id);
}

export function toggleCommandFavorite(args: { id: number }) {
  db.prepare("UPDATE commands SET is_favorite=NOT is_favorite, updated_at=? WHERE id=?").run(now(), args.id);
  return rowToCommand(db.query("SELECT * FROM commands WHERE id=?").get(args.id) as Record<string, unknown>);
}

export function getGlobalCommands() {
  const rows = db.query(`
    SELECT gc.id, gc.command_id, gc.is_enabled, c.*
    FROM global_commands gc JOIN commands c ON gc.command_id = c.id
    ORDER BY c.name ASC
  `).all() as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id,
    commandId: r.command_id,
    isEnabled: Boolean(r.is_enabled),
    command: rowToCommand(r),
  }));
}

export function addGlobalCommand(args: { commandId: number }) {
  db.prepare("INSERT OR IGNORE INTO global_commands (command_id) VALUES (?)").run(args.commandId);
}

export function removeGlobalCommand(args: { commandId: number }) {
  db.prepare("DELETE FROM global_commands WHERE command_id=?").run(args.commandId);
}

export function getProjectCommands(args: { projectId: number }) {
  const rows = db.query(`
    SELECT pc.id, pc.command_id, pc.is_enabled, c.*
    FROM project_commands pc JOIN commands c ON pc.command_id = c.id
    WHERE pc.project_id=?
    ORDER BY c.name ASC
  `).all(args.projectId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id,
    commandId: r.command_id,
    isEnabled: Boolean(r.is_enabled),
    command: rowToCommand(r),
  }));
}

export function assignCommandToProject(args: { projectId: number; commandId: number }) {
  db.prepare("INSERT OR IGNORE INTO project_commands (project_id, command_id) VALUES (?, ?)").run(args.projectId, args.commandId);
}

export function removeCommandFromProject(args: { projectId: number; commandId: number }) {
  db.prepare("DELETE FROM project_commands WHERE project_id=? AND command_id=?").run(args.projectId, args.commandId);
}

/** Scan filesystem commands dir and import any .md files not already in DB */
export function scanCommandsFromFilesystem() {
  if (!existsSync(COMMANDS_DIR)) return 0;
  const files = readdirSync(COMMANDS_DIR).filter((f) => f.endsWith(".md"));
  let imported = 0;
  for (const file of files) {
    const filePath = join(COMMANDS_DIR, file);
    const name = file.replace(/\.md$/, "");
    const existing = db.query("SELECT id FROM commands WHERE name=?").get(name);
    if (!existing) {
      const content = readFileSync(filePath, "utf-8");
      db.prepare("INSERT INTO commands (name, content, source, source_path) VALUES (?, ?, 'filesystem', ?)").run(name, content, filePath);
      imported++;
    }
  }
  return imported;
}
