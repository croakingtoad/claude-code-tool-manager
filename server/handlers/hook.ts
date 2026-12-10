/**
 * Hooks — stored in SQLite; global hooks synced to ~/.claude/settings.json.
 */
import db, { type Row } from "../db.ts";
import { parseJsonArray, now } from "../utils.ts";
import { join } from "node:path";
import { homedir } from "node:os";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { readSettingsFileStrict } from "./claude_settings";

const CLAUDE_DIR = join(homedir(), ".claude");
export const SETTINGS_PATH = join(CLAUDE_DIR, "settings.json");

function rowToHook(row: Record<string, unknown>) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    eventType: row.event_type as string,
    matcher: row.matcher ?? null,
    hookType: row.hook_type,
    command: row.command ?? null,
    prompt: row.prompt ?? null,
    timeout: row.timeout ?? null,
    url: row.url ?? null,
    headers: row.headers ? (() => { try { return JSON.parse(row.headers as string); } catch { return null; } })() : null,
    allowedEnvVars: parseJsonArray(row.allowed_env_vars as string | null),
    ifCondition: row.if_condition ?? null,
    statusMessage: row.status_message ?? null,
    once: Boolean(row.once),
    asyncMode: Boolean(row.async_mode),
    shell: row.shell ?? null,
    tags: parseJsonArray(row.tags as string | null),
    source: row.source ?? "manual",
    isTemplate: Boolean(row.is_template),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Claude Code's hooks format: each event holds matcher groups, each group a
 * `hooks` list of typed handlers. Ported from the Tauri app's hook_writer.rs.
 */
export function toClaudeHooks(hooks: ReturnType<typeof rowToHook>[]) {
  const byEvent: Record<string, unknown[]> = {};
  for (const h of hooks) {
    const handler: Record<string, unknown> = { type: h.hookType };
    if (h.hookType === "command" && h.command) handler.command = h.command;
    if (h.hookType === "prompt" && h.prompt) handler.prompt = h.prompt;
    if (h.hookType === "http") {
      if (h.url) handler.url = h.url;
      if (h.headers) handler.headers = h.headers;
      if (h.allowedEnvVars) handler.allowedEnvVars = h.allowedEnvVars;
    }
    if (h.timeout != null && (h.hookType === "command" || h.hookType === "http")) handler.timeout = h.timeout;
    if (h.ifCondition) handler.if = h.ifCondition;
    if (h.statusMessage) handler.statusMessage = h.statusMessage;
    if (h.once) handler.once = true;
    if (h.asyncMode) handler.async = true;
    if (h.shell && h.shell !== "bash") handler.shell = h.shell;
    const group: Record<string, unknown> = {};
    if (h.matcher) group.matcher = h.matcher;
    group.hooks = [handler];
    (byEvent[h.eventType] ??= []).push(group);
  }
  return byEvent;
}

/**
 * Write the enabled global hooks into ~/.claude/settings.json. Throws, without
 * touching the file, when it holds invalid JSON or a non-object (MAINT-216).
 * Callers run it inside the same db.transaction() as their DB change, so a
 * refusal or write error rolls the DB change back.
 */
function syncGlobalHooks() {
  const hooks = (db.query(`
    SELECT h.* FROM global_hooks gh JOIN hooks h ON gh.hook_id = h.id WHERE gh.is_enabled = 1
  `).all() as Record<string, unknown>[]).map(rowToHook);

  // Read existing settings (missing or empty file means {}), inject hooks block, write back
  const settings = readSettingsFileStrict(SETTINGS_PATH);

  if (hooks.length === 0) delete settings.hooks;
  else settings.hooks = toClaudeHooks(hooks);

  mkdirSync(CLAUDE_DIR, { recursive: true });
  writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2) + "\n", "utf-8");
}

function seedHooksFromSettings() {
  const settingsPath = join(homedir(), ".claude", "settings.json");
  if (!existsSync(settingsPath)) return;
  try {
    const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
    const hooks = settings.hooks ?? {};
    let seq = 0;
    for (const [eventName, entries] of Object.entries(hooks as Record<string, unknown[]>)) {
      if (!Array.isArray(entries)) continue;
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i] as { matcher?: string; hooks?: Array<{ type?: string; command?: string; prompt?: string; url?: string; timeout?: number }> };
        const hookList = entry.hooks ?? [];
        for (const h of hookList) {
          seq++;
          const name = `${eventName} #${seq}`;
          db.prepare(`
            INSERT OR IGNORE INTO hooks (name, event_type, hook_type, command, prompt, url, matcher, timeout, source)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'settings_json')
          `).run(name, eventName, h.type ?? "command", h.command ?? null, h.prompt ?? null, h.url ?? null,
                 entry.matcher ?? null, h.timeout ?? null);
        }
      }
    }
  } catch (e) { console.error("seedHooksFromSettings error:", e); }
}

export function getAllHooks() {
  const count = (db.query("SELECT COUNT(*) as c FROM hooks WHERE is_template=0").get() as { c: number }).c;
  if (count === 0) seedHooksFromSettings();
  return (db.query("SELECT * FROM hooks WHERE is_template=0 ORDER BY name ASC").all() as Record<string, unknown>[]).map(rowToHook);
}

export function getHookTemplates() {
  return (db.query("SELECT * FROM hooks WHERE is_template=1 ORDER BY name ASC").all() as Record<string, unknown>[]).map(rowToHook);
}

export function createHook(args: {
  name: string;
  description?: string | null;
  eventType: string;
  matcher?: string | null;
  hookType: string;
  command?: string | null;
  prompt?: string | null;
  timeout?: number | null;
  url?: string | null;
  headers?: Record<string, unknown> | null;
  allowedEnvVars?: string[] | null;
  ifCondition?: string | null;
  statusMessage?: string | null;
  once?: boolean;
  asyncMode?: boolean;
  shell?: string | null;
  tags?: string[] | null;
}) {
  const result = db.prepare(`
    INSERT INTO hooks (name, description, event_type, matcher, hook_type, command, prompt, timeout,
                       url, headers, allowed_env_vars, if_condition, status_message, once, async_mode,
                       shell, tags)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    args.name,
    args.description ?? null,
    args.eventType,
    args.matcher ?? null,
    args.hookType,
    args.command ?? null,
    args.prompt ?? null,
    args.timeout ?? null,
    args.url ?? null,
    args.headers ? JSON.stringify(args.headers) : null,
    args.allowedEnvVars ? JSON.stringify(args.allowedEnvVars) : null,
    args.ifCondition ?? null,
    args.statusMessage ?? null,
    args.once ? 1 : 0,
    args.asyncMode ? 1 : 0,
    args.shell ?? null,
    args.tags ? JSON.stringify(args.tags) : null,
  );
  return rowToHook(db.query("SELECT * FROM hooks WHERE id=?").get(result.lastInsertRowid as number) as Record<string, unknown>);
}

export function createHookFromTemplate(args: { templateId: number; name?: string }) {
  const template = db.query("SELECT * FROM hooks WHERE id=?").get(args.templateId) as Record<string, unknown> | null;
  if (!template) throw new Error(`Hook template id=${args.templateId} not found`);
  const newArgs = {
    ...rowToHook(template),
    name: args.name ?? `${template.name} (copy)`,
  } as Parameters<typeof createHook>[0];
  return createHook(newArgs);
}

export function updateHook(args: { id: number } & Partial<Parameters<typeof createHook>[0]>) {
  return db.transaction(() => updateHookTx(args))();
}

function updateHookTx(args: { id: number } & Partial<Parameters<typeof createHook>[0]>) {
  const existing = db.query("SELECT * FROM hooks WHERE id=?").get(args.id) as Row;
  if (!existing) throw new Error(`Hook id=${args.id} not found`);

  db.prepare(`
    UPDATE hooks SET name=?, description=?, event_type=?, matcher=?, hook_type=?, command=?, prompt=?,
                     timeout=?, url=?, headers=?, allowed_env_vars=?, if_condition=?, status_message=?,
                     once=?, async_mode=?, shell=?, tags=?, updated_at=?
    WHERE id=?
  `).run(
    args.name ?? existing.name,
    "description" in args ? (args.description ?? null) : existing.description,
    args.eventType ?? existing.event_type,
    "matcher" in args ? (args.matcher ?? null) : existing.matcher,
    args.hookType ?? existing.hook_type,
    "command" in args ? (args.command ?? null) : existing.command,
    "prompt" in args ? (args.prompt ?? null) : existing.prompt,
    "timeout" in args ? (args.timeout ?? null) : existing.timeout,
    "url" in args ? (args.url ?? null) : existing.url,
    "headers" in args ? (args.headers ? JSON.stringify(args.headers) : null) : existing.headers,
    "allowedEnvVars" in args ? (args.allowedEnvVars ? JSON.stringify(args.allowedEnvVars) : null) : existing.allowed_env_vars,
    "ifCondition" in args ? (args.ifCondition ?? null) : existing.if_condition,
    "statusMessage" in args ? (args.statusMessage ?? null) : existing.status_message,
    "once" in args ? (args.once ? 1 : 0) : existing.once,
    "asyncMode" in args ? (args.asyncMode ? 1 : 0) : existing.async_mode,
    "shell" in args ? (args.shell ?? null) : existing.shell,
    "tags" in args ? (args.tags ? JSON.stringify(args.tags) : null) : existing.tags,
    now(),
    args.id,
  );

  const updated = rowToHook(db.query("SELECT * FROM hooks WHERE id=?").get(args.id) as Record<string, unknown>);

  // Re-sync if this hook is in global_hooks
  const inGlobal = db.query("SELECT id FROM global_hooks WHERE hook_id=?").get(args.id);
  if (inGlobal) syncGlobalHooks();

  return updated;
}

export function deleteHook(args: { id: number }) {
  db.transaction(() => {
    db.prepare("DELETE FROM hooks WHERE id=?").run(args.id);
    syncGlobalHooks();
  })();
}

export function toggleHookFavorite(args: { id: number }) {
  // hooks table has no is_favorite; this is a no-op to satisfy API parity
  return rowToHook(db.query("SELECT * FROM hooks WHERE id=?").get(args.id) as Record<string, unknown>);
}

export function addGlobalHook(args: { hookId: number }) {
  db.transaction(() => {
    db.prepare("INSERT OR IGNORE INTO global_hooks (hook_id) VALUES (?)").run(args.hookId);
    syncGlobalHooks();
  })();
}

export function removeGlobalHook(args: { hookId: number }) {
  db.transaction(() => {
    db.prepare("DELETE FROM global_hooks WHERE hook_id=?").run(args.hookId);
    syncGlobalHooks();
  })();
}

export function toggleGlobalHookAssignment(args: { hookId: number }) {
  // The existence check and the add/remove share one transaction; the nested
  // transaction() calls in add/remove become savepoints.
  db.transaction(() => {
    const row = db.query("SELECT id FROM global_hooks WHERE hook_id=?").get(args.hookId);
    if (row) {
      removeGlobalHook(args);
    } else {
      addGlobalHook(args);
    }
  })();
}

export function getGlobalHooks() {
  const rows = db.query(`
    SELECT gh.id, gh.hook_id, gh.is_enabled, h.*
    FROM global_hooks gh JOIN hooks h ON gh.hook_id = h.id
    ORDER BY h.name ASC
  `).all() as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id,
    hookId: r.hook_id,
    isEnabled: Boolean(r.is_enabled),
    hook: rowToHook(r),
  }));
}

export function getProjectHooks(args: { projectId: number }) {
  const rows = db.query(`
    SELECT ph.id, ph.hook_id, ph.is_enabled, h.*
    FROM project_hooks ph JOIN hooks h ON ph.hook_id = h.id
    WHERE ph.project_id=?
    ORDER BY h.name ASC
  `).all(args.projectId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id,
    hookId: r.hook_id,
    isEnabled: Boolean(r.is_enabled),
    hook: rowToHook(r),
  }));
}

export function assignHookToProject(args: { projectId: number; hookId: number }) {
  db.prepare("INSERT OR IGNORE INTO project_hooks (project_id, hook_id) VALUES (?, ?)").run(args.projectId, args.hookId);
}

export function removeHookFromProject(args: { projectId: number; hookId: number }) {
  db.prepare("DELETE FROM project_hooks WHERE project_id=? AND hook_id=?").run(args.projectId, args.hookId);
}
