/**
 * Miscellaneous commands — usage stats, sessions, logs, GitHub rate limit, etc.
 */
import { join } from "node:path";
import { homedir } from "node:os";
import { existsSync, readFileSync, writeFileSync, readdirSync, mkdirSync } from "node:fs";
import db from "../db.ts";

const HOME = homedir();
const CLAUDE_DIR = join(HOME, ".claude");
const STATS_PATH = join(CLAUDE_DIR, "stats-cache.json");
const SESSIONS_PATH = join(CLAUDE_DIR, "projects");
const LOG_PATH = join(CLAUDE_DIR, "cctm-web.log");

// ─── Usage Stats ──────────────────────────────────────────────────────────────

export function getUsageStats() {
  const filePath = STATS_PATH;
  const fileExists = existsSync(filePath);
  if (!fileExists) {
    return { filePath, exists: false, stats: null };
  }
  try {
    const stats = JSON.parse(readFileSync(filePath, "utf-8"));
    return { filePath, exists: true, stats };
  } catch {
    return { filePath, exists: true, stats: null };
  }
}

// ─── JSONL helper ─────────────────────────────────────────────────────────────

function readJsonlLines(filePath: string): Record<string, unknown>[] {
  if (!existsSync(filePath)) return [];
  try {
    return readFileSync(filePath, "utf-8")
      .split("\n")
      .filter(Boolean)
      .map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .filter(Boolean) as Record<string, unknown>[];
  } catch {
    return [];
  }
}

// ─── Session Explorer ─────────────────────────────────────────────────────────

export function getSessionProjects() {
  if (!existsSync(SESSIONS_PATH)) {
    return { dirPath: SESSIONS_PATH, exists: false, projects: [] };
  }

  const projects: unknown[] = [];
  const entries = readdirSync(SESSIONS_PATH, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;

    const folderName = entry.name;
    const inferredPath = "/" + folderName.replace(/-/g, "/");
    const sessionDir = join(SESSIONS_PATH, folderName);
    const sessionFiles = readdirSync(sessionDir).filter((f) => f.endsWith(".jsonl"));

    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalCacheReadTokens = 0;
    let totalCacheCreationTokens = 0;
    const modelsUsed = new Set<string>();

    for (const sf of sessionFiles) {
      for (const line of readJsonlLines(join(sessionDir, sf))) {
        const usage = (line as { message?: { usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } } })?.message?.usage;
        if (usage) {
          totalInputTokens += usage.input_tokens ?? 0;
          totalOutputTokens += usage.output_tokens ?? 0;
          totalCacheReadTokens += usage.cache_read_input_tokens ?? 0;
          totalCacheCreationTokens += usage.cache_creation_input_tokens ?? 0;
        }
        const model = (line as { message?: { model?: string } })?.message?.model;
        if (model) modelsUsed.add(model);
      }
    }

    projects.push({
      folderName,
      inferredPath,
      sessionCount: sessionFiles.length,
      totalInputTokens,
      totalOutputTokens,
      totalCacheReadTokens,
      totalCacheCreationTokens,
      modelsUsed: [...modelsUsed],
      toolUsage: {},
      earliestSession: null,
      latestSession: null,
    });
  }

  return { dirPath: SESSIONS_PATH, exists: true, projects };
}

export function getProjectSessions(args: { projectFolder: string }) {
  const projectDir = join(SESSIONS_PATH, args.projectFolder);
  if (!existsSync(projectDir)) {
    return { projectFolder: args.projectFolder, exists: false, sessions: [] };
  }

  const sessionFiles = readdirSync(projectDir).filter((f) => f.endsWith(".jsonl"));
  const sessions: unknown[] = [];

  for (const sf of sessionFiles) {
    const sessionId = sf.replace(".jsonl", "");
    const lines = readJsonlLines(join(projectDir, sf));
    if (lines.length === 0) continue;

    let firstTimestamp: string | null = null;
    let lastTimestamp: string | null = null;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let userMsgCount = 0;
    let assistantMsgCount = 0;
    const modelsUsed = new Set<string>();
    let firstUserMessage: string | null = null;
    let cwd: string | null = null;
    let gitBranch: string | null = null;

    for (const line of lines) {
      const ts = (line as { timestamp?: string }).timestamp;
      if (ts) {
        if (!firstTimestamp) firstTimestamp = ts;
        lastTimestamp = ts;
      }
      const lineCwd = (line as { cwd?: string }).cwd;
      if (lineCwd && !cwd) cwd = lineCwd;
      const lineGitBranch = (line as { git_branch?: string }).git_branch;
      if (lineGitBranch && !gitBranch) gitBranch = lineGitBranch;

      const msg = (line as { message?: { role?: string; content?: unknown; model?: string; usage?: { input_tokens?: number; output_tokens?: number } } }).message;
      const role = msg?.role ?? (line as { role?: string }).role;
      if (role === "user") {
        userMsgCount++;
        if (!firstUserMessage) {
          const content = msg?.content;
          firstUserMessage = typeof content === "string" ? content.slice(0, 200) :
            Array.isArray(content) ? JSON.stringify(content[0]).slice(0, 200) : null;
        }
      }
      if (role === "assistant") assistantMsgCount++;

      const usage = msg?.usage;
      if (usage) {
        totalInputTokens += usage.input_tokens ?? 0;
        totalOutputTokens += usage.output_tokens ?? 0;
      }
      if (msg?.model) modelsUsed.add(msg.model);
    }

    sessions.push({
      sessionId,
      firstTimestamp,
      lastTimestamp,
      durationMs: 0,
      userMessageCount: userMsgCount,
      assistantMessageCount: assistantMsgCount,
      totalInputTokens,
      totalOutputTokens,
      totalCacheReadTokens: 0,
      totalCacheCreationTokens: 0,
      modelsUsed: [...modelsUsed],
      gitBranch,
      cwd,
      toolCounts: {},
      firstUserMessage,
      version: null,
    });
  }

  return { projectFolder: args.projectFolder, exists: true, sessions };
}

export function getSessionDetail(args: { projectFolder: string; sessionId: string }) {
  const filePath = join(SESSIONS_PATH, args.projectFolder, `${args.sessionId}.jsonl`);
  if (!existsSync(filePath)) throw new Error(`Session file not found: ${filePath}`);

  const lines = readJsonlLines(filePath);
  const messages = lines.map((line) => {
    const msg = (line as { message?: { role?: string; content?: unknown; model?: string; usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } } }).message;
    const role = msg?.role ?? (line as { role?: string }).role ?? "unknown";
    const content = msg?.content;
    let contentPreview = "";
    if (typeof content === "string") {
      contentPreview = content.slice(0, 500);
    } else if (Array.isArray(content)) {
      const textBlock = content.find((b: unknown) => (b as { type?: string }).type === "text");
      contentPreview = textBlock ? String((textBlock as { text?: string }).text ?? "").slice(0, 500) : JSON.stringify(content).slice(0, 500);
    }

    const usage = msg?.usage;
    return {
      uuid: (line as { uuid?: string }).uuid ?? null,
      role,
      timestamp: (line as { timestamp?: string }).timestamp ?? null,
      model: msg?.model ?? null,
      contentPreview,
      toolCalls: [],
      usage: usage ? {
        inputTokens: usage.input_tokens ?? 0,
        outputTokens: usage.output_tokens ?? 0,
        cacheReadInputTokens: usage.cache_read_input_tokens ?? 0,
        cacheCreationInputTokens: usage.cache_creation_input_tokens ?? 0,
      } : null,
    };
  });

  return { sessionId: args.sessionId, messages };
}

export function getSessionFacets() {
  // Facets are AI-generated session analysis — return the correct shape with empty facets
  // since we don't run the AI analysis pipeline here
  return {
    dirPath: SESSIONS_PATH,
    exists: existsSync(SESSIONS_PATH),
    facets: [] as unknown[],
  };
}

// ─── Logging ──────────────────────────────────────────────────────────────────

export function writeFrontendLog(args: { level: string; message: string; data?: unknown }) {
  const entry = JSON.stringify({ ts: new Date().toISOString(), source: "frontend", ...args }) + "\n";
  try {
    writeFileSync(LOG_PATH, entry, { flag: "a" });
  } catch { /* ignore */ }
}

export function writeInvokeLog(args: { command: string; args?: unknown; durationMs?: number; error?: string }) {
  const entry = JSON.stringify({ ts: new Date().toISOString(), source: "invoke", ...args }) + "\n";
  try {
    writeFileSync(LOG_PATH, entry, { flag: "a" });
  } catch { /* ignore */ }
}

export function openLogsFolder() {
  return { logPath: LOG_PATH, claudeDir: CLAUDE_DIR };
}

export function getDebugLogPath() {
  return LOG_PATH;
}

// ─── GitHub Rate Limit ────────────────────────────────────────────────────────

export async function getGithubRateLimit(args: { token?: string | null }) {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (args.token) headers.Authorization = `Bearer ${args.token}`;

  const resp = await fetch("https://api.github.com/rate_limit", { headers });
  if (!resp.ok) throw new Error(`GitHub API error: ${resp.status} ${resp.statusText}`);
  return resp.json();
}

// ─── Insights ─────────────────────────────────────────────────────────────────

export function getInsightsReport() {
  // InsightsReportInfo: { filePath, exists, htmlContent }
  // The original Tauri app generated an HTML report from session analysis.
  // We return the correct shape; htmlContent is null since we don't run that pipeline.
  return {
    filePath: join(CLAUDE_DIR, "insights-report.html"),
    exists: existsSync(join(CLAUDE_DIR, "insights-report.html")),
    htmlContent: null as string | null,
  };
}

// ─── Permissions ──────────────────────────────────────────────────────────────

function readScopedPermissions(settingsPath: string, scope: string) {
  const empty = { scope, allow: [] as string[], deny: [] as string[], ask: [] as string[], defaultMode: null, additionalDirectories: [] as string[] };
  if (!existsSync(settingsPath)) return empty;
  try {
    const s = JSON.parse(readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
    const perms = (s.permissions ?? {}) as Record<string, unknown>;
    return {
      scope,
      allow: (perms.allow as string[]) ?? [],
      deny: (perms.deny as string[]) ?? [],
      ask: (perms.ask as string[]) ?? [],
      defaultMode: (s.defaultMode as string) ?? null,
      additionalDirectories: (perms.additionalDirectories as string[]) ?? [],
    };
  } catch {
    return empty;
  }
}

export function getAllPermissions(args: { projectPath?: string | null }) {
  const userPerms = readScopedPermissions(join(CLAUDE_DIR, "settings.json"), "user");

  if (!args.projectPath) {
    return { user: userPerms, project: null, local: null };
  }

  const projectPerms = readScopedPermissions(join(args.projectPath, ".claude", "settings.json"), "project");
  const localPerms = readScopedPermissions(join(args.projectPath, ".claude", "settings.local.json"), "local");
  return { user: userPerms, project: projectPerms, local: localPerms };
}

export function setPermissionRules(args: { projectPath?: string | null; allow: string[]; deny: string[] }) {
  const settingsPath = args.projectPath
    ? join(args.projectPath, ".claude", "settings.json")
    : join(CLAUDE_DIR, "settings.json");

  let settings: Record<string, unknown> = {};
  if (existsSync(settingsPath)) {
    try { settings = JSON.parse(readFileSync(settingsPath, "utf-8")); } catch { /* ignore */ }
  }
  const existing = (settings.permissions ?? {}) as Record<string, unknown>;
  settings.permissions = { ...existing, allow: args.allow, deny: args.deny };
  const dir = settingsPath.replace(/\/[^/]+$/, "");
  mkdirSync(dir, { recursive: true });
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n", "utf-8");
  return getAllPermissions({ projectPath: args.projectPath });
}

// ─── App Settings ─────────────────────────────────────────────────────────────

export function getAppSettings() {
  const row = db.query("SELECT * FROM app_settings WHERE id=1").get() as Record<string, unknown> | null;
  if (!row) return { githubToken: null, enabledEditors: ["claude_code"] };
  return {
    githubToken: (row.github_token as string | null) ?? null,
    enabledEditors: (() => {
      try { return JSON.parse(row.enabled_editors as string); } catch { return ["claude_code"]; }
    })(),
  };
}

export function updateAppSettings(args: { githubToken?: string | null; enabledEditors?: string[] }) {
  const current = getAppSettings();
  db.prepare("UPDATE app_settings SET github_token=?, enabled_editors=?, updated_at=datetime('now') WHERE id=1").run(
    "githubToken" in args ? (args.githubToken ?? null) : current.githubToken,
    JSON.stringify(args.enabledEditors ?? current.enabledEditors),
  );
  return getAppSettings();
}

export function setGithubToken(args: { token: string }) {
  db.prepare("UPDATE app_settings SET github_token=?, updated_at=datetime('now') WHERE id=1").run(args.token);
}

// ─── Scanner ──────────────────────────────────────────────────────────────────

export function scanClaudeDirectory() {
  // Import project handler to use addProject
  const { addProject, getAllProjects } = require("./project.ts");
  const claudeProjectsDir = join(HOME, ".claude", "projects");
  if (!existsSync(claudeProjectsDir)) return 0;

  const existing = new Set((getAllProjects() as { path: string }[]).map((p) => p.path));
  let added = 0;

  const entries = readdirSync(claudeProjectsDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const inferredPath = "/" + entry.name.replace(/-/g, "/");
    if (!existing.has(inferredPath) && existsSync(inferredPath)) {
      const name = inferredPath.split("/").pop() ?? entry.name;
      try { addProject({ name, path: inferredPath }); added++; } catch { /* duplicate */ }
    }
  }
  return added;
}
