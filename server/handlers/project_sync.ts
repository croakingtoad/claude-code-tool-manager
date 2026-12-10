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

/** Merge a project's MCPs into ~/.claude.json under projects[<path>]. */
export function writeProjectToClaudeJson(claudeJsonPath: string, projectPath: string, mcps: ProjectMcpRow[]): void {
  const claudeJson = readJsonObject(claudeJsonPath, "Claude config");

  const projects =
    claudeJson.projects && typeof claudeJson.projects === "object" && !Array.isArray(claudeJson.projects)
      ? (claudeJson.projects as Json)
      : {};
  claudeJson.projects = projects;

  const normalized = projectPath.replace(/\\/g, "/");
  let key: string;
  if (projectPath in projects) key = projectPath;
  else if (normalized in projects) key = normalized;
  else {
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
  const project = projects[key] as Json;

  const servers: Json = {};
  const disabled: string[] = [];
  for (const m of mcps) {
    const entry = mcpServerEntry(m);
    if (!entry) continue;
    servers[m.name] = entry;
    if (!m.isEnabled) disabled.push(m.name);
  }

  // Only replace mcpServers when the DB has servers: preserves externally managed configs.
  if (Object.keys(servers).length > 0) {
    project.mcpServers = servers;
    // Keep names disabled outside this app, drop managed names that are now enabled.
    const prior = Array.isArray(project.disabledMcpServers) ? (project.disabledMcpServers as unknown[]) : [];
    const external = prior.filter((n): n is string => typeof n === "string" && !(n in servers));
    project.disabledMcpServers = [...external, ...disabled];
  }

  backupAndWrite(claudeJsonPath, claudeJson);
}

/** Merge a project's enabled MCPs into <project>/.mcp.json. */
export function writeProjectMcpJson(projectPath: string, mcps: ProjectMcpRow[]): void {
  const path = join(projectPath, ".mcp.json");
  const servers: Json = {};
  for (const m of mcps) {
    if (!m.isEnabled) continue;
    const entry = mcpServerEntry(m);
    if (entry) servers[m.name] = entry;
  }
  // Nothing managed to write: leave the file (or its absence) alone.
  if (Object.keys(servers).length === 0) return;

  const existing = readJsonObject(path, ".mcp.json");
  existing.mcpServers = servers;
  backupAndWrite(path, existing);
}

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
  writeProjectToClaudeJson(join(process.env.HOME || homedir(), ".claude.json"), projectPath, mcps);
  writeProjectMcpJson(projectPath, mcps);
  return null;
}
