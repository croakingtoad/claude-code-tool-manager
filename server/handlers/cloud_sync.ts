/**
 * Cloud Sync — GitHub Gist-based sync via the gh CLI.
 * Syncs ~/.claude config files (CLAUDE.md, skills, MCPs) to a private Gist.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, readdirSync, mkdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const CLAUDE_DIR = join(homedir(), ".claude");
const SYNC_CONFIG_PATH = join(CLAUDE_DIR, "cctm-sync-config.json");
const SYNC_STATE_PATH = join(CLAUDE_DIR, "cctm-sync-state.json");

interface SyncConfig {
  syncGlobalClaudeMd: boolean;
  syncSkills: boolean;
  syncMcps: boolean;
  syncProjectClaudeMds: string[];
  autoSyncOnLaunch: boolean;
}

interface SyncState {
  gistId: string | null;
  gistUrl: string | null;
  lastPushedAt: string | null;
  lastPulledAt: string | null;
  projectMappings?: unknown[];
}

const DEFAULT_CONFIG: SyncConfig = {
  syncGlobalClaudeMd: true,
  syncSkills: false,
  syncMcps: true,
  syncProjectClaudeMds: [],
  autoSyncOnLaunch: false,
};

function readConfig(): SyncConfig {
  if (!existsSync(SYNC_CONFIG_PATH)) return { ...DEFAULT_CONFIG };
  try { return { ...DEFAULT_CONFIG, ...JSON.parse(readFileSync(SYNC_CONFIG_PATH, "utf8")) }; }
  catch { return { ...DEFAULT_CONFIG }; }
}

function readState(): SyncState {
  if (!existsSync(SYNC_STATE_PATH)) return { gistId: null, gistUrl: null, lastPushedAt: null, lastPulledAt: null };
  try { return JSON.parse(readFileSync(SYNC_STATE_PATH, "utf8")); }
  catch { return { gistId: null, gistUrl: null, lastPushedAt: null, lastPulledAt: null }; }
}

function writeState(state: SyncState) {
  if (!existsSync(CLAUDE_DIR)) mkdirSync(CLAUDE_DIR, { recursive: true });
  writeFileSync(SYNC_STATE_PATH, JSON.stringify(state, null, 2));
}

function gh(args: string[]): { stdout: string; stderr: string; ok: boolean } {
  const r = spawnSync("gh", args, { encoding: "utf8", env: { ...process.env } });
  return { stdout: r.stdout?.trim() ?? "", stderr: r.stderr?.trim() ?? "", ok: r.status === 0 };
}

export function getSyncAuthStatus() {
  const plain = gh(["auth", "status"]);
  const combined = plain.stdout + plain.stderr;
  const isAuthenticated = combined.includes("Logged in") || combined.includes("✓");
  const m = combined.match(/account (\S+)/);
  const username = m?.[1] ?? null;
  const state = readState();
  return { isAuthenticated, username, hasGhCli: true, gistId: state.gistId, gistUrl: state.gistUrl };
}

export function connectCloudSync() {
  return getSyncAuthStatus();
}

export function disconnectCloudSync() {
  const state = readState();
  writeState({ ...state, gistId: null, gistUrl: null });
}

export function getSyncConfig() {
  return readConfig();
}

export function saveSyncConfig(args: { config: SyncConfig }) {
  if (!existsSync(CLAUDE_DIR)) mkdirSync(CLAUDE_DIR, { recursive: true });
  writeFileSync(SYNC_CONFIG_PATH, JSON.stringify(args.config, null, 2));
  return args.config;
}

export function getSyncStatus() {
  const state = readState();
  const config = readConfig();
  const skillsDir = join(CLAUDE_DIR, "skills");
  const skillCount = existsSync(skillsDir)
    ? readdirSync(skillsDir, { withFileTypes: true }).filter(e => e.isDirectory()).length : 0;
  return {
    lastPushedAt: state.lastPushedAt,
    lastPulledAt: state.lastPulledAt,
    gistId: state.gistId,
    gistUrl: state.gistUrl,
    itemCounts: {
      mcps: 0,
      skills: skillCount,
      projects: config.syncProjectClaudeMds.length,
      hasGlobalClaudeMd: existsSync(join(CLAUDE_DIR, "CLAUDE.md")),
    },
  };
}

export function getProjectMappings() {
  return (readState() as Record<string, unknown>).projectMappings ?? [];
}

export function saveProjectMappings(args: { mappings: unknown[] }) {
  const state = readState() as Record<string, unknown>;
  state.projectMappings = args.mappings;
  writeFileSync(SYNC_STATE_PATH, JSON.stringify(state, null, 2));
}

function collectFiles(config: SyncConfig): Record<string, string> {
  const files: Record<string, string> = {};
  if (config.syncGlobalClaudeMd) {
    const p = join(CLAUDE_DIR, "CLAUDE.md");
    if (existsSync(p)) files["CLAUDE.md"] = readFileSync(p, "utf8");
  }
  if (config.syncSkills) {
    const skillsDir = join(CLAUDE_DIR, "skills");
    if (existsSync(skillsDir)) {
      for (const e of readdirSync(skillsDir, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const sf = join(skillsDir, e.name, "SKILL.md");
        if (existsSync(sf)) files[`skills__${e.name}__SKILL.md`] = readFileSync(sf, "utf8");
      }
    }
  }
  if (config.syncMcps) {
    const claudeJson = join(homedir(), ".claude.json");
    if (existsSync(claudeJson)) {
      try {
        const data = JSON.parse(readFileSync(claudeJson, "utf8"));
        files["mcpServers.json"] = JSON.stringify({ mcpServers: data.mcpServers ?? {} }, null, 2);
      } catch { /* skip */ }
    }
  }
  for (const pp of config.syncProjectClaudeMds) {
    const p = join(pp, "CLAUDE.md");
    if (existsSync(p)) {
      files[pp.replace(/\//g, "__").replace(/^__/, "") + "__CLAUDE.md"] = readFileSync(p, "utf8");
    }
  }
  return files;
}

export async function pushSync() {
  const config = readConfig();
  const state = readState();
  const files = collectFiles(config);
  if (Object.keys(files).length === 0) {
    return { pushed: [], pulled: [], conflicts: [], syncedAt: new Date().toISOString(), gistUrl: state.gistUrl ?? "" };
  }

  const tmpDir = join(CLAUDE_DIR, ".cctm-sync-tmp");
  mkdirSync(tmpDir, { recursive: true });
  const tmpPaths: string[] = [];
  for (const [name, content] of Object.entries(files)) {
    const p = join(tmpDir, name);
    writeFileSync(p, content);
    tmpPaths.push(p);
  }

  let { gistId, gistUrl } = state;
  if (gistId) {
    const r = gh(["gist", "edit", gistId, ...tmpPaths]);
    if (!r.ok) throw new Error(`Gist update failed: ${r.stderr}`);
  } else {
    const r = gh(["gist", "create", "--desc", "CCTM Claude Config Sync", ...tmpPaths]);
    if (!r.ok) throw new Error(`Gist create failed: ${r.stderr}`);
    gistUrl = r.stdout.trim();
    gistId = gistUrl.split("/").pop() ?? null;
  }

  for (const p of tmpPaths) { try { unlinkSync(p); } catch { /* ignore */ } }

  const now = new Date().toISOString();
  writeState({ ...state, gistId, gistUrl, lastPushedAt: now });
  return { pushed: Object.keys(files), pulled: [], conflicts: [], syncedAt: now, gistUrl: gistUrl ?? "" };
}

export async function pullSync() {
  const state = readState();
  if (!state.gistId) throw new Error("No gist configured — push first to create one");

  const r = gh(["gist", "view", state.gistId, "--files"]);
  if (!r.ok) throw new Error(`Gist fetch failed: ${r.stderr}`);

  const pulled: string[] = [];
  for (const fileName of r.stdout.split("\n").map(l => l.trim()).filter(Boolean)) {
    const cr = gh(["gist", "view", state.gistId, "--filename", fileName, "--raw"]);
    if (!cr.ok) continue;
    if (fileName === "CLAUDE.md") {
      writeFileSync(join(CLAUDE_DIR, "CLAUDE.md"), cr.stdout);
      pulled.push(fileName);
    } else if (fileName.startsWith("skills__") && fileName.endsWith("__SKILL.md")) {
      const skillName = fileName.replace(/^skills__/, "").replace(/__SKILL\.md$/, "");
      const skillDir = join(CLAUDE_DIR, "skills", skillName);
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, "SKILL.md"), cr.stdout);
      pulled.push(fileName);
    } else if (fileName === "mcpServers.json") {
      try {
        const incoming = JSON.parse(cr.stdout);
        const cjPath = join(homedir(), ".claude.json");
        const existing = existsSync(cjPath) ? JSON.parse(readFileSync(cjPath, "utf8")) : {};
        existing.mcpServers = { ...(existing.mcpServers ?? {}), ...(incoming.mcpServers ?? {}) };
        writeFileSync(cjPath, JSON.stringify(existing, null, 2));
        pulled.push(fileName);
      } catch { /* skip */ }
    }
  }

  const now = new Date().toISOString();
  writeState({ ...state, lastPulledAt: now });
  return { pushed: [], pulled, conflicts: [], syncedAt: now, gistUrl: state.gistUrl ?? "" };
}
