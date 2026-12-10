/**
 * Claude settings — reads/writes ~/.claude/settings.json (and variants),
 * plus ~/.claude.json for global config.
 */
import { join } from "node:path";
import { homedir } from "node:os";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";

const HOME = homedir();
const CLAUDE_DIR = join(HOME, ".claude");
const CLAUDE_JSON_PATH = join(HOME, ".claude.json");
const USER_SETTINGS_PATH = join(CLAUDE_DIR, "settings.json");

// ─── ~/.claude.json helpers ───────────────────────────────────────────────────

export function readClaudeJson(): Record<string, unknown> {
  if (!existsSync(CLAUDE_JSON_PATH)) return {};
  try {
    return JSON.parse(readFileSync(CLAUDE_JSON_PATH, "utf-8"));
  } catch {
    return {};
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** For writers: throws instead of returning {} so a corrupt file is never overwritten. */
function readClaudeJsonStrict(): Record<string, unknown> {
  if (!existsSync(CLAUDE_JSON_PATH)) return {};
  const text = readFileSync(CLAUDE_JSON_PATH, "utf-8");
  if (!text.trim()) return {};
  const refuse = (why: string) =>
    new Error(`${CLAUDE_JSON_PATH} ${why}; refusing to overwrite it. Fix or remove the file and try again.`);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw refuse(`is not valid JSON (${(e as Error).message})`);
  }
  if (!isPlainObject(data)) throw refuse("does not contain a JSON object");
  if (data.mcpServers !== undefined && !isPlainObject(data.mcpServers)) {
    throw refuse('has an "mcpServers" value that is not an object');
  }
  return data;
}

export function writeClaudeJson(data: Record<string, unknown>): void {
  writeFileSync(CLAUDE_JSON_PATH, JSON.stringify(data, null, 2) + "\n", "utf-8");
}

// ─── settings.json helpers ────────────────────────────────────────────────────

function resolveSettingsPath(scope: string, projectPath?: string | null): string {
  if (scope === "user") return USER_SETTINGS_PATH;
  if (!projectPath) throw new Error("project_path required for non-user scope");
  if (scope === "project") return join(projectPath, ".claude", "settings.json");
  if (scope === "local") return join(projectPath, ".claude", "settings.local.json");
  throw new Error(`Invalid scope: ${scope}`);
}

function readSettingsFile(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return {};
  }
}

/** For writers: throws instead of returning {} so an unparseable settings file is never overwritten. */
export function readSettingsFileStrict(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, "utf-8");
  if (!text.trim()) return {};
  const refuse = (why: string) =>
    new Error(`${path} ${why}; refusing to overwrite it. Fix or remove the file and try again.`);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw refuse(`is not valid JSON (${(e as Error).message})`);
  }
  if (!isPlainObject(data)) throw refuse("does not contain a JSON object");
  return data;
}

function writeSettingsFile(path: string, data: Record<string, unknown>): void {
  const dir = path.replace(/\/[^/]+$/, "");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n", "utf-8");
}

function buildSettingsObject(raw: Record<string, unknown>, scope: string) {
  const attribution = (raw.attribution ?? {}) as Record<string, unknown>;
  const sandbox = raw.sandbox ?? null;
  const fileSuggestion = (raw.fileSuggestion ?? {}) as Record<string, unknown>;
  return {
    scope,
    model: raw.model ?? null,
    availableModels: (raw.availableModels as string[]) ?? [],
    outputStyle: raw.outputStyle ?? null,
    language: raw.language ?? null,
    alwaysThinkingEnabled: raw.alwaysThinkingEnabled ?? null,
    attributionCommit: attribution.commit ?? null,
    attributionPr: attribution.pr ?? null,
    sandbox: sandbox,
    enabledPlugins: raw.enabledPlugins ?? null,
    extraKnownMarketplaces: raw.extraKnownMarketplaces ?? null,
    env: raw.env ?? null,
    showTurnDuration: raw.showTurnDuration ?? null,
    spinnerTipsEnabled: raw.spinnerTipsEnabled ?? null,
    terminalProgressBarEnabled: raw.terminalProgressBarEnabled ?? null,
    prefersReducedMotion: raw.prefersReducedMotion ?? null,
    respectGitignore: raw.respectGitignore ?? null,
    fileSuggestionType: fileSuggestion.type ?? null,
    fileSuggestionCommand: fileSuggestion.command ?? null,
    cleanupPeriodDays: raw.cleanupPeriodDays ?? null,
    autoUpdatesChannel: raw.autoUpdatesChannel ?? null,
    teammateMode: raw.teammateMode ?? null,
    plansDirectory: raw.plansDirectory ?? null,
    agentTeam: raw.agentTeam ?? null,
    apiKeyHelper: raw.apiKeyHelper ?? null,
    otelHeadersHelper: raw.otelHeadersHelper ?? null,
    awsAuthRefresh: raw.awsAuthRefresh ?? null,
    awsCredentialExport: raw.awsCredentialExport ?? null,
    enableAllProjectMcpServers: raw.enableAllProjectMcpServers ?? null,
    enabledMcpjsonServers: raw.enabledMcpjsonServers ?? null,
    disabledMcpjsonServers: raw.disabledMcpjsonServers ?? null,
    allowManagedHooksOnly: raw.allowManagedHooksOnly ?? null,
    allowManagedPermissionRulesOnly: raw.allowManagedPermissionRulesOnly ?? null,
    disableBypassPermissionsMode: raw.disableBypassPermissionsMode ?? null,
    allowedMcpServers: raw.allowedMcpServers ?? null,
    deniedMcpServers: raw.deniedMcpServers ?? null,
    strictKnownMarketplaces: raw.strictKnownMarketplaces ?? null,
    companyAnnouncements: raw.companyAnnouncements ?? null,
    forceLoginMethod: raw.forceLoginMethod ?? null,
    forceLoginOrgUUID: raw.forceLoginOrgUUID ?? raw.forceLoginOrgUuid ?? null,
    // Auto-mode
    disableAutoMode: raw.disableAutoMode ?? null,
    autoModeAllow: raw.autoModeAllow ?? null,
    autoModeSoftDeny: raw.autoModeSoftDeny ?? null,
    autoModeEnvironment: raw.autoModeEnvironment ?? null,
    // Model overrides
    modelOverrides: raw.modelOverrides ?? null,
    // AWS/OTEL
    awsAuthRefresh: raw.awsAuthRefresh ?? null,
    awsCredentialExport: raw.awsCredentialExport ?? null,
    otelHeadersHelper: raw.otelHeadersHelper ?? null,
  };
}

function settingsToRaw(settings: Record<string, unknown>): Record<string, unknown> {
  const raw: Record<string, unknown> = {};
  if (settings.model != null) raw.model = settings.model;
  if (settings.availableModels) raw.availableModels = settings.availableModels;
  if (settings.outputStyle != null) raw.outputStyle = settings.outputStyle;
  if (settings.language != null) raw.language = settings.language;
  if (settings.alwaysThinkingEnabled != null) raw.alwaysThinkingEnabled = settings.alwaysThinkingEnabled;

  if (settings.attributionCommit != null || settings.attributionPr != null) {
    raw.attribution = {
      ...(settings.attributionCommit != null ? { commit: settings.attributionCommit } : {}),
      ...(settings.attributionPr != null ? { pr: settings.attributionPr } : {}),
    };
  }
  if (settings.sandbox != null) raw.sandbox = settings.sandbox;
  if (settings.enabledPlugins != null) raw.enabledPlugins = settings.enabledPlugins;
  if (settings.extraKnownMarketplaces != null) raw.extraKnownMarketplaces = settings.extraKnownMarketplaces;
  if (settings.env != null) raw.env = settings.env;
  if (settings.showTurnDuration != null) raw.showTurnDuration = settings.showTurnDuration;
  if (settings.spinnerTipsEnabled != null) raw.spinnerTipsEnabled = settings.spinnerTipsEnabled;
  if (settings.terminalProgressBarEnabled != null) raw.terminalProgressBarEnabled = settings.terminalProgressBarEnabled;
  if (settings.prefersReducedMotion != null) raw.prefersReducedMotion = settings.prefersReducedMotion;
  if (settings.respectGitignore != null) raw.respectGitignore = settings.respectGitignore;

  if (settings.fileSuggestionType != null || settings.fileSuggestionCommand != null) {
    raw.fileSuggestion = {
      ...(settings.fileSuggestionType != null ? { type: settings.fileSuggestionType } : {}),
      ...(settings.fileSuggestionCommand != null ? { command: settings.fileSuggestionCommand } : {}),
    };
  }

  if (settings.cleanupPeriodDays != null) raw.cleanupPeriodDays = settings.cleanupPeriodDays;
  if (settings.autoUpdatesChannel != null) raw.autoUpdatesChannel = settings.autoUpdatesChannel;
  if (settings.teammateMode != null) raw.teammateMode = settings.teammateMode;
  if (settings.plansDirectory != null) raw.plansDirectory = settings.plansDirectory;
  if (settings.agentTeam != null) raw.agentTeam = settings.agentTeam;
  if (settings.apiKeyHelper != null) raw.apiKeyHelper = settings.apiKeyHelper;
  if (settings.enableAllProjectMcpServers != null) raw.enableAllProjectMcpServers = settings.enableAllProjectMcpServers;
  if (settings.enabledMcpjsonServers != null) raw.enabledMcpjsonServers = settings.enabledMcpjsonServers;
  if (settings.disabledMcpjsonServers != null) raw.disabledMcpjsonServers = settings.disabledMcpjsonServers;

  // Auto-mode settings
  if (settings.disableAutoMode != null) raw.disableAutoMode = settings.disableAutoMode;
  if (settings.autoModeAllow != null) raw.autoModeAllow = settings.autoModeAllow;
  if (settings.autoModeSoftDeny != null) raw.autoModeSoftDeny = settings.autoModeSoftDeny;
  if (settings.autoModeEnvironment != null) raw.autoModeEnvironment = settings.autoModeEnvironment;

  // Model overrides (Bedrock/Vertex/Foundry)
  if (settings.modelOverrides != null) raw.modelOverrides = settings.modelOverrides;

  // Security/managed settings
  if (settings.allowManagedHooksOnly != null) raw.allowManagedHooksOnly = settings.allowManagedHooksOnly;
  if (settings.allowManagedPermissionRulesOnly != null) raw.allowManagedPermissionRulesOnly = settings.allowManagedPermissionRulesOnly;
  if (settings.disableBypassPermissionsMode != null) raw.disableBypassPermissionsMode = settings.disableBypassPermissionsMode;
  if (settings.allowedMcpServers != null) raw.allowedMcpServers = settings.allowedMcpServers;
  if (settings.deniedMcpServers != null) raw.deniedMcpServers = settings.deniedMcpServers;
  if (settings.strictKnownMarketplaces != null) raw.strictKnownMarketplaces = settings.strictKnownMarketplaces;

  // AWS / OTEL helpers
  if (settings.awsAuthRefresh != null) raw.awsAuthRefresh = settings.awsAuthRefresh;
  if (settings.awsCredentialExport != null) raw.awsCredentialExport = settings.awsCredentialExport;
  if (settings.otelHeadersHelper != null) raw.otelHeadersHelper = settings.otelHeadersHelper;

  // Login control
  if (settings.forceLoginMethod != null) raw.forceLoginMethod = settings.forceLoginMethod;
  if (settings.forceLoginOrgUUID != null) raw.forceLoginOrgUUID = settings.forceLoginOrgUUID;

  return raw;
}

// ─── Exported handlers ────────────────────────────────────────────────────────

export function getAllClaudeSettings(args: { projectPath?: string | null }) {
  const userRaw = readSettingsFile(USER_SETTINGS_PATH);
  const user = buildSettingsObject(userRaw, "user");

  if (!args.projectPath) {
    return { user, project: null, local: null };
  }

  const projectPath = resolveSettingsPath("project", args.projectPath);
  const localPath = resolveSettingsPath("local", args.projectPath);
  const project = buildSettingsObject(readSettingsFile(projectPath), "project");
  const local = buildSettingsObject(readSettingsFile(localPath), "local");
  return { user, project, local };
}

export function getClaudeSettings(args: { scope: string; projectPath?: string | null }) {
  const path = resolveSettingsPath(args.scope, args.projectPath);
  return buildSettingsObject(readSettingsFile(path), args.scope);
}

// Fields the UI can explicitly clear (set to null/undefined to remove from file)
const NULLABLE_SETTINGS_KEYS = [
  "alwaysThinkingEnabled", "model", "outputStyle", "language", "defaultMode",
  "autoModeAllow", "autoModeSoftDeny", "autoModeEnvironment", "disableAutoMode",
  "modelOverrides", "sandbox", "cleanupPeriodDays", "autoUpdatesChannel",
  "teammateMode", "plansDirectory", "agentTeam", "apiKeyHelper",
  "showTurnDuration", "spinnerTipsEnabled", "terminalProgressBarEnabled",
  "prefersReducedMotion", "respectGitignore",
];

export function saveClaudeSettings(args: {
  scope: string;
  projectPath?: string | null;
  settings: Record<string, unknown>;
}) {
  const path = resolveSettingsPath(args.scope, args.projectPath);
  const existing = readSettingsFileStrict(path);
  const raw = settingsToRaw(args.settings);

  // Start with existing, apply new values on top
  const merged = { ...existing, ...raw };

  // Explicitly delete keys that the UI is clearing (sent as null, absent from raw)
  for (const key of NULLABLE_SETTINGS_KEYS) {
    if (key in args.settings && (args.settings[key] === null || args.settings[key] === undefined)) {
      delete merged[key];
    }
  }

  writeSettingsFile(path, merged);
  return buildSettingsObject(readSettingsFile(path), args.scope);
}

// ─── Permissions in settings.json (user, or a project's .claude/settings.json) ─

const permissionsSettingsPath = (projectPath?: unknown) =>
  projectPath ? join(String(projectPath), ".claude", "settings.json") : USER_SETTINGS_PATH;

function updatePermissionsSettings(projectPath: unknown, change: (settings: Record<string, unknown>) => void): void {
  const path = permissionsSettingsPath(projectPath);
  const settings = readSettingsFileStrict(path);
  change(settings);
  writeSettingsFile(path, settings);
}

const permissionsOf = (settings: Record<string, unknown>) =>
  (settings.permissions ??= {}) as Record<string, unknown>;

export function addPermissionRule(args: { projectPath?: unknown; category?: unknown; rule?: unknown }): void {
  updatePermissionsSettings(args.projectPath, (settings) => {
    const perms = permissionsOf(settings);
    const cat = String(args.category ?? "allow");
    const arr = Array.isArray(perms[cat]) ? (perms[cat] as string[]) : [];
    const rule = String(args.rule ?? "");
    if (!arr.includes(rule)) arr.push(rule);
    perms[cat] = arr;
  });
}

export function setAdditionalDirectories(args: { projectPath?: unknown; directories?: unknown }): void {
  updatePermissionsSettings(args.projectPath, (settings) => {
    permissionsOf(settings).additionalDirectories = args.directories ?? [];
  });
}

export function setDefaultMode(args: { projectPath?: unknown; mode?: unknown }): void {
  updatePermissionsSettings(args.projectPath, (settings) => {
    if (args.mode) settings.defaultMode = String(args.mode);
    else delete settings.defaultMode;
  });
}

// ─── MCP management via ~/.claude.json ────────────────────────────────────────

export function getClaudeJsonMcps() {
  const cj = readClaudeJson();
  const servers = (cj.mcpServers ?? {}) as Record<string, unknown>;
  return Object.entries(servers).map(([name, cfg]) => ({
    name,
    ...(cfg as Record<string, unknown>),
  }));
}

export function getClaudeJsonProjects() {
  const cj = readClaudeJson();
  return (cj.projects ?? []) as unknown[];
}

export function addMcpToClaudeJson(args: {
  projectPath: string;
  mcpName: string;
  mcpConfig: Record<string, unknown>;
}) {
  const cj = readClaudeJsonStrict();
  if (!cj.mcpServers) cj.mcpServers = {};
  (cj.mcpServers as Record<string, unknown>)[args.mcpName] = args.mcpConfig;
  writeClaudeJson(cj);
}

export function removeMcpFromClaudeJson(args: { projectPath: string; mcpName: string }) {
  const cj = readClaudeJsonStrict();
  if (cj.mcpServers) {
    delete (cj.mcpServers as Record<string, unknown>)[args.mcpName];
  }
  writeClaudeJson(cj);
}

export function toggleMcpInClaudeJson(args: { projectPath: string; mcpName: string; mcpConfig?: Record<string, unknown> }) {
  const cj = readClaudeJsonStrict();
  if (!cj.mcpServers) cj.mcpServers = {};
  const servers = cj.mcpServers as Record<string, unknown>;
  if (servers[args.mcpName]) {
    delete servers[args.mcpName];
  } else if (args.mcpConfig) {
    servers[args.mcpName] = args.mcpConfig;
  }
  writeClaudeJson(cj);
}
