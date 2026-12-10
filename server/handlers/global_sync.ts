/**
 * Global MCP sync: writes CCTM's global MCP list to every enabled editor's
 * user-level config. Port of upstream `sync_global_config_from_db`
 * (src-tauri/src/commands/config.rs) and its per-editor writers.
 *
 * One deliberate difference from upstream: upstream replaces each editor's
 * whole MCP block with CCTM's list. Here only the MCPs on CCTM's global list
 * ("managed" names) are added, updated or removed; MCPs the user configured
 * outside CCTM are left alone, as is every other key in the file.
 *
 * Any unreadable or unparseable config file is an error: nothing is written
 * over it, and the error reaches the caller.
 */
import db from "../db.ts";
import { parseJsonArray, parseJsonMap } from "../utils.ts";
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

export interface GlobalMcpRow {
  name: string;
  type: string;
  command: string | null;
  args: string[] | null;
  url: string | null;
  headers: Record<string, string> | null;
  env: Record<string, string> | null;
}

type Entry = Record<string, unknown>;

function home(): string {
  return process.env.HOME || homedir();
}

// ─── DB reads ─────────────────────────────────────────────────────────────────

/** Enabled global MCPs, in display order. */
export function getEnabledGlobalMcps(): GlobalMcpRow[] {
  const rows = db.query(`
    SELECT m.name, m.type, m.command, m.args, m.url, m.headers, m.env
    FROM global_mcps gm
    JOIN mcps m ON gm.mcp_id = m.id
    WHERE gm.is_enabled = 1
    ORDER BY gm.display_order, gm.id
  `).all() as Record<string, unknown>[];
  return rows.map((r) => ({
    name: r.name as string,
    type: (r.type as string) ?? "stdio",
    command: (r.command as string | null) ?? null,
    args: parseJsonArray(r.args as string | null),
    url: (r.url as string | null) ?? null,
    headers: parseJsonMap(r.headers as string | null),
    env: parseJsonMap(r.env as string | null),
  }));
}

/** Names of every MCP on the global list, enabled or not. */
function getManagedNames(): Set<string> {
  const rows = db.query(`
    SELECT m.name FROM global_mcps gm JOIN mcps m ON gm.mcp_id = m.id
  `).all() as { name: string }[];
  return new Set(rows.map((r) => r.name));
}

export function getEnabledEditors(): string[] {
  const row = db.query("SELECT enabled_editors FROM app_settings WHERE id=1").get() as
    | { enabled_editors: string | null }
    | null;
  if (!row?.enabled_editors) return ["claude_code"];
  try {
    const v = JSON.parse(row.enabled_editors);
    return Array.isArray(v) ? v.map(String) : ["claude_code"];
  } catch {
    return ["claude_code"];
  }
}

// ─── Per-editor entry shapes (mirror upstream writers) ────────────────────────

function stdioEntry(m: GlobalMcpRow): Entry {
  const e: Entry = {};
  if (m.command) e.command = m.command;
  if (m.args) e.args = m.args;
  if (m.env) e.env = m.env;
  return e;
}

function remoteEntry(m: GlobalMcpRow, type?: string): Entry {
  const e: Entry = type ? { type } : {};
  if (m.url) e.url = m.url;
  if (m.headers) e.headers = m.headers;
  return e;
}

export const entryFor: Record<string, (m: GlobalMcpRow) => Entry | null> = {
  claude_code: (m) => {
    if (m.type === "stdio") return stdioEntry(m);
    if (m.type === "sse" || m.type === "http" || m.type === "ws") return remoteEntry(m, m.type);
    return null;
  },
  cursor: (m) => {
    if (m.type === "stdio") return stdioEntry(m);
    if (m.type === "http" || m.type === "sse") return remoteEntry(m);
    return null;
  },
  copilot: (m) => {
    if (m.type === "stdio") return stdioEntry(m);
    if (m.type === "http" || m.type === "sse") {
      const e: Entry = {};
      if (m.url) e.url = m.url;
      if (m.headers) e.requestInit = { headers: m.headers };
      return e;
    }
    return null;
  },
  gemini: (m) => {
    if (m.type === "stdio") return stdioEntry(m);
    if (m.type === "http") {
      const e: Entry = {};
      if (m.url) e.httpUrl = m.url;
      if (m.headers) e.headers = m.headers;
      return e;
    }
    if (m.type === "sse") return remoteEntry(m);
    return null;
  },
  opencode: (m) => {
    if (m.type === "stdio") {
      const e: Entry = { type: "local", command: [...(m.command ? [m.command] : []), ...(m.args ?? [])] };
      if (m.env) e.environment = m.env;
      e.enabled = true;
      return e;
    }
    if (m.type === "http" || m.type === "sse") {
      const e: Entry = { type: "remote" };
      if (m.url) e.url = m.url;
      if (m.headers) e.headers = m.headers;
      e.enabled = true;
      return e;
    }
    return null;
  },
};

// ─── File helpers ─────────────────────────────────────────────────────────────

function backup(path: string): void {
  if (!existsSync(path)) return;
  try {
    copyFileSync(path, `${path}.bak`);
    // The backup holds the same secrets (MCP env, headers): give it the original's mode.
    chmodSync(`${path}.bak`, statSync(path).mode & 0o777);
  } catch (e) {
    throw new Error(`Failed to back up ${path} before writing: ${(e as Error).message}`);
  }
}

/**
 * Write atomically, keeping an existing file's permissions. A new file is
 * owner-only: editor configs can hold MCP env secrets.
 */
function writeFile(path: string, content: string): void {
  backup(path);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o600;
  const tmp = `${path}.cctm-tmp-${process.pid}`;
  rmSync(tmp, { force: true });
  const fd = openSync(tmp, "wx", mode);
  try {
    writeFileSync(fd, content, "utf-8");
  } finally {
    closeSync(fd);
  }
  chmodSync(tmp, mode); // openSync's mode is masked by umask
  renameSync(tmp, path);
}

/**
 * Update one JSON config file: in `obj[key]`, remove every managed name, then
 * add the enabled MCPs. Writes only when something changed.
 */
export function syncJsonConfig(
  path: string,
  key: string,
  label: string,
  managed: Set<string>,
  entries: [string, Entry][],
): boolean {
  const exists = existsSync(path);
  let config: Record<string, unknown> = {};
  if (exists) {
    const text = readFileSync(path, "utf-8");
    try {
      config = text.trim() ? JSON.parse(text) : {};
    } catch (e) {
      throw new Error(`Failed to parse ${label} config at ${path}: ${(e as Error).message}. Refusing to overwrite it.`);
    }
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      throw new Error(`${label} config at ${path} is not a JSON object. Refusing to overwrite it.`);
    }
  }
  const current = config[key];
  if (current !== undefined && (typeof current !== "object" || current === null || Array.isArray(current))) {
    throw new Error(`"${key}" in ${label} config at ${path} is not an object. Refusing to overwrite it.`);
  }
  const before = (current ?? {}) as Record<string, unknown>;
  // Keep existing order: update managed entries in place, drop disabled ones,
  // append newly enabled ones.
  const wanted = new Map(entries);
  const after: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(before)) {
    if (!managed.has(name) && !wanted.has(name)) after[name] = value;
    else if (wanted.has(name)) after[name] = wanted.get(name);
  }
  for (const [name, entry] of entries) if (!(name in after)) after[name] = entry;

  if (JSON.stringify(before) === JSON.stringify(after)) return false;
  if (current === undefined && Object.keys(after).length === 0) return false;
  config[key] = after;
  writeFile(path, JSON.stringify(config, null, 2) + "\n");
  return true;
}

// ─── Codex (TOML) ─────────────────────────────────────────────────────────────

function tomlKey(k: string): string {
  return /^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k);
}

function tomlString(s: string): string {
  return JSON.stringify(s);
}

function tomlInline(map: Record<string, string>): string {
  const parts = Object.entries(map).map(([k, v]) => `${tomlKey(k)} = ${tomlString(String(v))}`);
  return `{ ${parts.join(", ")} }`;
}

export function codexSection(m: GlobalMcpRow): string | null {
  const lines = [`[mcp_servers.${tomlKey(m.name)}]`, "enabled = true"];
  if (m.type === "stdio") {
    if (m.command) lines.push(`command = ${tomlString(m.command)}`);
    if (m.args) lines.push(`args = [${m.args.map((a) => tomlString(String(a))).join(", ")}]`);
    if (m.env) lines.push(`env = ${tomlInline(m.env)}`);
  } else if (m.type === "http" || m.type === "sse") {
    if (m.url) lines.push(`url = ${tomlString(m.url)}`);
    if (m.headers) {
      const rest: Record<string, string> = {};
      for (const [k, v] of Object.entries(m.headers)) {
        if (k === "Authorization" && String(v).startsWith("$")) {
          lines.push(`bearer_token_env_var = ${tomlString(String(v).replace(/^\$+/, ""))}`);
        } else {
          rest[k] = String(v);
        }
      }
      if (Object.keys(rest).length) lines.push(`http_headers = ${tomlInline(rest)}`);
    }
  } else {
    return null;
  }
  return lines.join("\n");
}

/** Name of the MCP a `[mcp_servers.<name>...]` header belongs to, else null. */
function codexHeaderName(line: string): string | null {
  const m = line.match(/^\s*\[\s*mcp_servers\s*\.\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*[.\]]/);
  if (!m) return null;
  if (m[1] !== undefined) return JSON.parse(`"${m[1]}"`);
  return m[2] ?? m[3] ?? null;
}

function parseToml(text: string, path: string): Record<string, unknown> {
  try {
    return Bun.TOML.parse(text) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`Failed to parse Codex config at ${path}: ${(e as Error).message}. Refusing to overwrite it.`);
  }
}

export function syncCodexConfig(path: string, managed: Set<string>, mcps: GlobalMcpRow[]): boolean {
  const content = existsSync(path) ? readFileSync(path, "utf-8") : "";
  parseToml(content, path);

  // Drop the sections of managed MCPs, keep everything else verbatim.
  const kept: string[] = [];
  let skipping = false;
  for (const line of content.split("\n")) {
    if (/^\s*\[/.test(line)) {
      const name = codexHeaderName(line);
      skipping = name !== null && managed.has(name);
    }
    if (!skipping) kept.push(line);
  }
  while (kept.length && kept[kept.length - 1].trim() === "") kept.pop();

  const sections = mcps.map(codexSection).filter((s): s is string => s !== null);
  const body = kept.join("\n");
  const next = [body, ...sections].filter((s) => s.length).join("\n\n") + "\n";

  // The result must parse and hold exactly the expected managed servers; a
  // managed MCP defined some other way (inline table, dotted keys) would be
  // left behind or duplicated, so refuse rather than claim success.
  const cannotUpdate = (detail: string) =>
    new Error(`Codex config at ${path} defines MCP servers in a form CCTM cannot update (${detail}). Edit it by hand.`);
  let parsed: Record<string, unknown>;
  try {
    parsed = Bun.TOML.parse(next) as Record<string, unknown>;
  } catch (e) {
    throw cannotUpdate((e as Error).message);
  }
  const servers = (parsed.mcp_servers ?? {}) as Record<string, unknown>;
  const wanted = new Set(mcps.filter((m) => codexSection(m) !== null).map((m) => m.name));
  for (const name of managed) {
    if (wanted.has(name) !== Object.hasOwn(servers, name)) throw cannotUpdate(`"${name}"`);
  }

  if (next === content || (content === "" && sections.length === 0)) return false;
  writeFile(path, next);
  return true;
}

// ─── Editor paths ─────────────────────────────────────────────────────────────

export function editorConfigPaths() {
  const h = home();
  const xdg = process.env.XDG_CONFIG_HOME;
  return {
    claude_code: join(h, ".claude.json"),
    opencode: join(h, ".config", "opencode", "opencode.json"),
    codex: join(h, ".codex", "config.toml"),
    copilot: join(xdg ? join(xdg, "copilot") : join(h, ".copilot"), "mcp-config.json"),
    cursor: join(h, ".cursor", "mcp.json"),
    gemini: join(h, ".gemini", "settings.json"),
  };
}

const JSON_EDITORS: Record<string, { key: string; label: string }> = {
  claude_code: { key: "mcpServers", label: "Claude Code" },
  opencode: { key: "mcp", label: "OpenCode" },
  copilot: { key: "servers", label: "Copilot" },
  cursor: { key: "mcpServers", label: "Cursor" },
  gemini: { key: "mcpServers", label: "Gemini" },
};

// ─── Entry point ──────────────────────────────────────────────────────────────

/**
 * Write the global MCP list to every enabled editor.
 * `removed` names MCPs just taken off the global list, so they are removed
 * from editor configs too. Returns the editors whose config changed.
 */
export function syncGlobalConfig(opts: { removed?: string[] } = {}): string[] {
  const mcps = getEnabledGlobalMcps();
  const managed = getManagedNames();
  for (const n of opts.removed ?? []) managed.add(n);

  const paths = editorConfigPaths();
  const changed: string[] = [];
  for (const editor of getEnabledEditors()) {
    if (editor === "codex") {
      if (syncCodexConfig(paths.codex, managed, mcps)) changed.push(editor);
      continue;
    }
    const spec = JSON_EDITORS[editor];
    if (!spec) {
      console.warn(`[sync_global_config] Unknown editor '${editor}', skipping`);
      continue;
    }
    const make = entryFor[editor];
    const entries = mcps
      .map((m) => [m.name, make(m)] as [string, Entry | null])
      .filter((e): e is [string, Entry] => e[1] !== null);
    const path = paths[editor as keyof typeof paths];
    if (syncJsonConfig(path, spec.key, spec.label, managed, entries)) changed.push(editor);
  }
  return changed;
}
