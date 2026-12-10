/**
 * sync_project_config — write a project's assigned MCPs into Claude Code's config.
 *
 * Port of the Tauri command `sync_project_config` (src-tauri/src/commands/projects.rs)
 * and the Claude Code writers it calls (src-tauri/src/services/config_writer.rs):
 *   - ~/.claude.json  → projects[<path>].mcpServers / disabledMcpServers (all MCPs, with disabled state)
 *   - <project>/.mcp.json → mcpServers (enabled MCPs only)
 *
 * Both files are merged, never replaced: other projects and unrelated keys are kept.
 * An unreadable or unparseable config file is an error, never silently overwritten.
 */
import db from "../db.ts";
import { join } from "node:path";
import { homedir } from "node:os";
import {
  chmodSync, closeSync, copyFileSync, existsSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";

type Json = Record<string, unknown>;

export interface ProjectMcpRow {
  name: string;
  type: string;
  command: string | null;
  args: string | null;
  url: string | null;
  headers: string | null;
  env: string | null;
  isEnabled: boolean;
}

function parseObject(s: string | null): Json | null {
  if (!s) return null;
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

function parseStringArray(s: string | null): string[] | null {
  if (!s) return null;
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : null;
  } catch {
    return null;
  }
}

/** Claude Code server entry for one MCP, or null for a type Claude Code does not take. */
export function mcpServerEntry(m: ProjectMcpRow): Json | null {
  if (m.type === "stdio") {
    // stdio servers carry no explicit type field, per the Claude Code spec
    const obj: Json = {};
    if (m.command != null) obj.command = m.command;
    const args = parseStringArray(m.args);
    if (args) obj.args = args;
    const env = parseObject(m.env);
    if (env) obj.env = env;
    return obj;
  }
  if (m.type === "sse" || m.type === "http") {
    const obj: Json = { type: m.type };
    if (m.url != null) obj.url = m.url;
    const headers = parseObject(m.headers);
    if (headers) obj.headers = headers;
    return obj;
  }
  return null;
}

/** Read a JSON object file; a missing file is {}, a broken one throws. */
function readJsonObject(path: string, label: string): Json {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, "utf-8");
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (e) {
    throw new Error(
      `Failed to parse existing ${label} at ${path}: ${(e as Error).message}. Refusing to overwrite to prevent data loss.`,
    );
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    throw new Error(`Existing ${label} at ${path} is not a JSON object. Refusing to overwrite to prevent data loss.`);
  }
  return v as Json;
}

/** Back up an existing file to <name>.bak, then write atomically via a temp file. */
/** Config files can hold secrets: keep the original mode, never wider than owner-only for new files. */
function backupAndWrite(path: string, data: Json): void {
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o600;
  if (existsSync(path)) {
    copyFileSync(path, `${path}.bak`);
    chmodSync(`${path}.bak`, mode);
  }
  const tmp = `${path}.cctm-tmp-${process.pid}`;
  rmSync(tmp, { force: true });
  const fd = openSync(tmp, "wx", mode);
  try {
    writeFileSync(fd, JSON.stringify(data, null, 2) + "\n", "utf-8");
  } finally {
    closeSync(fd);
  }
  chmodSync(tmp, mode); // openSync's mode is masked by umask
  renameSync(tmp, path);
}

/**
 * New mcpServers object: keep the order and every entry CCTM did not write, update
 * the wanted ones in place, drop names CCTM wrote earlier that are no longer wanted,
 * append new ones. Throws when the existing value is not an object.
 * `saved` holds the user's own entries CCTM replaced: a user entry about to be replaced is
 * added to it, and a name CCTM lets go of gets its saved entry back instead of being dropped,
 * also when the user removed that name from the file by hand. A restored name leaves `saved`.
 */
function mergeServers(
  current: unknown, where: string, managed: Set<string>, wanted: Map<string, Json>, saved: Map<string, unknown>,
): Json {
  if (current !== undefined && (!current || typeof current !== "object" || Array.isArray(current))) {
    throw new Error(`mcpServers in ${where} is not an object. Refusing to overwrite it.`);
  }
  const after: Json = {};
  for (const [name, value] of Object.entries((current ?? {}) as Json)) {
    if (wanted.has(name)) {
      if (!managed.has(name)) saved.set(name, value);
      after[name] = wanted.get(name);
    } else if (!managed.has(name)) after[name] = value;
    else if (saved.has(name)) {
      after[name] = saved.get(name);
      saved.delete(name);
    }
  }
  for (const [name, value] of saved) {
    if (wanted.has(name) || name in after) continue;
    after[name] = value;
    saved.delete(name);
  }
  for (const [name, entry] of wanted) if (!(name in after)) after[name] = entry;
  return after;
}

/**
 * Merge a project's MCPs into ~/.claude.json under projects[<path>]. `managed` holds the
 * names an earlier sync wrote there: only those may be removed. Returns the names now written.
 * `saved`: see mergeServers. `savedDisabled` holds the names the user had disabled when CCTM
 * took them over: a newly taken-over disabled name is added to it, and a name CCTM lets go of
 * is put back in disabledMcpServers when it is in it.
 */
export function writeProjectToClaudeJson(
  claudeJsonPath: string,
  projectPath: string,
  mcps: ProjectMcpRow[],
  managed: Set<string> = new Set(),
  saved: Map<string, unknown> = new Map(),
  savedDisabled: Set<string> = new Set(),
): string[] {
  const wanted = new Map<string, Json>();
  const disabled = new Set<string>();
  for (const m of mcps) {
    const entry = mcpServerEntry(m);
    if (!entry) continue;
    wanted.set(m.name, entry);
    if (!m.isEnabled) disabled.add(m.name);
  }

  const claudeJson = readJsonObject(claudeJsonPath, "Claude config");
  const projects =
    claudeJson.projects && typeof claudeJson.projects === "object" && !Array.isArray(claudeJson.projects)
      ? (claudeJson.projects as Json)
      : {};
  const normalized = projectPath.replace(/\\/g, "/");
  let key: string;
  if (projectPath in projects) key = projectPath;
  else if (normalized in projects) key = normalized;
  else {
    if (wanted.size === 0) return []; // nothing to add, and nothing of ours can be there
    key = normalized;
    projects[key] = {
      allowedTools: [],
      mcpContextUris: [],
      mcpServers: {},
      enabledMcpjsonServers: [],
      disabledMcpjsonServers: [],
      disabledMcpServers: [],
      hasTrustDialogAccepted: false,
      projectOnboardingSeenCount: 0,
      hasClaudeMdExternalIncludesApproved: false,
      hasClaudeMdExternalIncludesWarningShown: false,
      exampleFiles: [],
    };
  }
  claudeJson.projects = projects;
  const project = projects[key] as Json;
  const before = JSON.stringify(project);

  const servers = mergeServers(project.mcpServers, `${claudeJsonPath} (project ${key})`, managed, wanted, saved);
  if (project.mcpServers !== undefined || Object.keys(servers).length > 0) project.mcpServers = servers;

  // Names disabled outside CCTM stay; CCTM's own names follow their current state.
  // A name the user disabled is remembered when CCTM takes it over and disabled again when CCTM lets go of it.
  const prior = Array.isArray(project.disabledMcpServers) ? (project.disabledMcpServers as unknown[]) : [];
  for (const n of wanted.keys()) if (!managed.has(n) && prior.includes(n)) savedDisabled.add(n);
  const ours = (n: unknown) => typeof n === "string" && (managed.has(n) || wanted.has(n));
  const nextDisabled = prior.filter((n) => !ours(n) || disabled.has(n as string));
  for (const n of disabled) if (!nextDisabled.includes(n)) nextDisabled.push(n);
  for (const n of managed) {
    if (!wanted.has(n) && savedDisabled.has(n) && !nextDisabled.includes(n)) nextDisabled.push(n);
  }
  if (project.disabledMcpServers !== undefined || nextDisabled.length > 0) project.disabledMcpServers = nextDisabled;

  if (JSON.stringify(project) !== before) backupAndWrite(claudeJsonPath, claudeJson);
  return [...wanted.keys()];
}

/**
 * Merge a project's enabled MCPs into <project>/.mcp.json. `managed` holds the names an
 * earlier sync wrote there: only those may be removed. Returns the names now written.
 * `saved`: see mergeServers.
 */
export function writeProjectMcpJson(
  projectPath: string, mcps: ProjectMcpRow[], managed: Set<string> = new Set(), saved: Map<string, unknown> = new Map(),
): string[] {
  const path = join(projectPath, ".mcp.json");
  const wanted = new Map<string, Json>();
  for (const m of mcps) {
    if (!m.isEnabled) continue;
    const entry = mcpServerEntry(m);
    if (entry) wanted.set(m.name, entry);
  }
  const exists = existsSync(path);
  if (!exists && wanted.size === 0) return []; // leave the file's absence alone

  const config = readJsonObject(path, ".mcp.json");
  const servers = mergeServers(config.mcpServers, path, managed, wanted, saved);
  const changed = JSON.stringify(config.mcpServers ?? {}) !== JSON.stringify(servers);
  if (exists && !changed) return [...wanted.keys()];
  if (config.mcpServers !== undefined || Object.keys(servers).length > 0) config.mcpServers = servers;
  backupAndWrite(path, config);
  return [...wanted.keys()];
}

type SyncedFile = "claude_json" | "mcp_json";

function writtenNames(projectId: number, file: SyncedFile): Set<string> {
  const rows = db.query("SELECT name FROM project_mcp_written WHERE project_id=? AND file=?").all(projectId, file) as {
    name: string;
  }[];
  return new Set(rows.map((r) => r.name));
}

/** The user's own entries CCTM replaced in this file, by name. Values may hold secrets: never log them. */
function savedEntries(projectId: number, file: SyncedFile): Map<string, unknown> {
  const rows = db.query("SELECT name, value FROM project_mcp_saved WHERE project_id=? AND file=?").all(projectId, file) as {
    name: string;
    value: string;
  }[];
  return new Map(rows.map((r) => [r.name, JSON.parse(r.value)]));
}

/**
 * Record the names now written. `saved` is what the write left in it: entries CCTM still replaces
 * and entries it could not restore (no file to write). A saved entry is dropped only once restored.
 */
const recordWritten = db.transaction((projectId: number, file: SyncedFile, names: string[], saved: Map<string, unknown>) => {
  db.prepare("DELETE FROM project_mcp_written WHERE project_id=? AND file=?").run(projectId, file);
  const ins = db.prepare("INSERT OR IGNORE INTO project_mcp_written (project_id, file, name) VALUES (?, ?, ?)");
  for (const n of names) ins.run(projectId, file, n);
  db.prepare("DELETE FROM project_mcp_saved WHERE project_id=? AND file=?").run(projectId, file);
  const keep = db.prepare("INSERT OR REPLACE INTO project_mcp_saved (project_id, file, name, value) VALUES (?, ?, ?, ?)");
  for (const [n, value] of saved) keep.run(projectId, file, n, JSON.stringify(value));
});

function syncFile(projectId: number, file: SyncedFile, write: (managed: Set<string>, saved: Map<string, unknown>) => string[]) {
  const saved = savedEntries(projectId, file);
  recordWritten(projectId, file, write(writtenNames(projectId, file), saved), saved);
}

/** Names the user had disabled in ~/.claude.json when CCTM took them over. */
function savedDisabledNames(projectId: number): Set<string> {
  const rows = db.query("SELECT name FROM project_mcp_saved_disabled WHERE project_id=?").all(projectId) as {
    name: string;
  }[];
  return new Set(rows.map((r) => r.name));
}

/** Keep a saved disabled name only while CCTM still writes that name to ~/.claude.json. */
const recordSavedDisabled = db.transaction((projectId: number, names: string[], savedDisabled: Set<string>) => {
  db.prepare("DELETE FROM project_mcp_saved_disabled WHERE project_id=?").run(projectId);
  const keep = db.prepare("INSERT OR IGNORE INTO project_mcp_saved_disabled (project_id, name) VALUES (?, ?)");
  for (const n of names) if (savedDisabled.has(n)) keep.run(projectId, n);
});

export function syncProjectConfig(args: { projectId: number }): null {
  const { projectId } = args;
  if (!Number.isInteger(projectId) || projectId <= 0) throw new Error("projectId is required");

  const row = db.query("SELECT path FROM projects WHERE id=?").get(projectId) as { path: string } | null;
  if (!row) throw new Error(`Project ${projectId} not found`);
  const projectPath = row.path;
  if (!existsSync(projectPath) || !statSync(projectPath).isDirectory()) {
    throw new Error(`Project directory does not exist: ${projectPath}`);
  }

  const rows = db.query(`
    SELECT m.name, m.type, m.command, m.args, m.url, m.headers, m.env, pm.is_enabled
    FROM project_mcps pm JOIN mcps m ON pm.mcp_id = m.id
    WHERE pm.project_id=?
    ORDER BY pm.display_order
  `).all(projectId) as Record<string, unknown>[];

  const mcps: ProjectMcpRow[] = rows.map((r) => ({
    name: String(r.name),
    type: String(r.type),
    command: (r.command as string | null) ?? null,
    args: (r.args as string | null) ?? null,
    url: (r.url as string | null) ?? null,
    headers: (r.headers as string | null) ?? null,
    env: (r.env as string | null) ?? null,
    isEnabled: Boolean(r.is_enabled),
  }));

  // Check .mcp.json parses before touching ~/.claude.json, so a bad file fails the sync whole.
  readJsonObject(join(projectPath, ".mcp.json"), ".mcp.json");
  // HOME per call: Bun's os.homedir() ignores later changes to process.env.HOME.
  const claudeJsonPath = join(process.env.HOME || homedir(), ".claude.json");
  const savedDisabled = savedDisabledNames(projectId);
  syncFile(projectId, "claude_json", (managed, saved) => {
    const names = writeProjectToClaudeJson(claudeJsonPath, projectPath, mcps, managed, saved, savedDisabled);
    recordSavedDisabled(projectId, names, savedDisabled);
    return names;
  });
  syncFile(projectId, "mcp_json", (managed, saved) => writeProjectMcpJson(projectPath, mcps, managed, saved));
  return null;
}

/**
 * Hand a project's config files back to the user before the project is removed: exactly a
 * sync with no MCPs assigned, so every saved user entry is put back and every name CCTM wrote
 * is dropped, in ~/.claude.json and <path>/.mcp.json. Throws, leaving the project in place,
 * when a file cannot be read or written. A missing project directory releases ~/.claude.json
 * only; a project CCTM never wrote to touches no file.
 */
export function releaseProjectConfig(projectId: number): void {
  const row = db.query("SELECT path FROM projects WHERE id=?").get(projectId) as { path: string } | null;
  if (!row) return;
  const ours = db.query(`
    SELECT 1 FROM project_mcp_written WHERE project_id=?1 UNION ALL SELECT 1 FROM project_mcp_saved WHERE project_id=?1 LIMIT 1
  `).get(projectId);
  if (!ours) return;

  const projectPath = row.path;
  const hasDir = existsSync(projectPath) && statSync(projectPath).isDirectory();
  if (hasDir) {
    // Check .mcp.json before touching ~/.claude.json, so a bad file refuses the removal whole.
    const mcpJsonPath = join(projectPath, ".mcp.json");
    const servers = readJsonObject(mcpJsonPath, ".mcp.json").mcpServers;
    if (servers !== undefined && (!servers || typeof servers !== "object" || Array.isArray(servers))) {
      throw new Error(`mcpServers in ${mcpJsonPath} is not an object. Refusing to overwrite it.`);
    }
  }
  const claudeJsonPath = join(process.env.HOME || homedir(), ".claude.json");
  syncFile(projectId, "claude_json", (managed, saved) =>
    writeProjectToClaudeJson(claudeJsonPath, projectPath, [], managed, saved));
  if (hasDir) syncFile(projectId, "mcp_json", (managed, saved) => writeProjectMcpJson(projectPath, [], managed, saved));
}
