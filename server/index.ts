/**
 * CCTM Bun HTTP Server
 *
 * Replaces the Rust/Tauri backend. Exposes POST /api/<command_name> endpoints
 * that mirror every Tauri command. The SvelteKit frontend calls these directly.
 *
 * Domains implemented (real filesystem/SQLite):
 *   claude_settings, command, hook, mcp, memory, project, rule, skill,
 *   subagent, profile, statusline, sound, keybinding, misc
 *
 * Domains stubbed (return 501):
 *   container (26 commands), cloud_sync (14 commands)
 */
import { serve } from "bun";
import { jsonResponse, errorResponse, notImplemented, CORS_HEADERS } from "./utils.ts";

// ─── Import handlers ──────────────────────────────────────────────────────────
import * as mcp from "./handlers/mcp.ts";
import * as command from "./handlers/command.ts";
import * as skill from "./handlers/skill.ts";
import * as subagent from "./handlers/subagent.ts";
import * as hook from "./handlers/hook.ts";
import * as project from "./handlers/project.ts";
import * as rule from "./handlers/rule.ts";
import * as profile from "./handlers/profile.ts";
import * as memory from "./handlers/memory.ts";
import * as claudeSettings from "./handlers/claude_settings.ts";
import * as statusline from "./handlers/statusline.ts";
import * as sound from "./handlers/sound.ts";
import * as keybinding from "./handlers/keybinding.ts";
import * as misc from "./handlers/misc.ts";

const PORT = parseInt(process.env.API_PORT ?? "3020", 10);

// ─── Stubbed command prefixes ─────────────────────────────────────────────────
const STUBBED_PREFIXES = [
  "get_all_containers", "get_container", "create_container", "update_container",
  "delete_container", "start_container", "stop_container", "restart_container",
  "get_container_logs", "get_container_stats", "get_container_networks",
  "get_container_volumes", "create_container_network", "remove_container_network",
  "create_container_volume", "remove_container_volume", "pull_container_image",
  "list_container_images", "remove_container_image", "get_container_ports",
  "exec_in_container", "get_container_env", "inspect_container",
  "get_all_docker_hosts", "create_docker_host", "update_docker_host",
  "delete_docker_host", "test_docker_host",
  // cloud_sync
  "get_gh_cli_token", "has_gh_cli", "connect_cloud_sync", "get_sync_auth_status",
  "disconnect_cloud_sync", "push_to_cloud", "pull_from_cloud", "get_sync_status",
  "list_cloud_items", "delete_cloud_item", "get_cloud_diff", "apply_cloud_patch",
  "get_gist_url", "sync_gist",
  // web-only stubs
  "browse_for_project", "preview_sound",
];

// ─── Route map ────────────────────────────────────────────────────────────────
type Handler = (body: Record<string, unknown>) => unknown | Promise<unknown>;

const ROUTES: Record<string, Handler> = {
  // ── MCP ──────────────────────────────────────────────────────────────────
  get_all_mcps: () => mcp.getAllMcps(),
  get_mcp: (b) => mcp.getMcp({ id: num(b.id) }),
  create_mcp: (b) => mcp.createMcp(b as Parameters<typeof mcp.createMcp>[0]),
  update_mcp: (b) => mcp.updateMcp(b as Parameters<typeof mcp.updateMcp>[0]),
  delete_mcp: (b) => { mcp.deleteMcp({ id: num(b.id) }); return null; },
  toggle_mcp_favorite: (b) => mcp.toggleMcpFavorite({ id: num(b.id) }),
  get_global_mcps: () => mcp.getGlobalMcps(),
  add_global_mcp: (b) => { mcp.addGlobalMcp({ mcpId: num(b.mcpId ?? b.mcp_id) }); return null; },
  remove_global_mcp: (b) => { mcp.removeGlobalMcp({ mcpId: num(b.mcpId ?? b.mcp_id) }); return null; },
  toggle_global_mcp_assignment: (b) => { mcp.toggleGlobalMcpAssignment({ mcpId: num(b.mcpId ?? b.mcp_id) }); return null; },
  assign_mcp_to_project: (b) => { mcp.assignMcpToProject({ projectId: num(b.projectId ?? b.project_id), mcpId: num(b.mcpId ?? b.mcp_id) }); return null; },
  remove_mcp_from_project: (b) => { mcp.removeMcpFromProject({ projectId: num(b.projectId ?? b.project_id), mcpId: num(b.mcpId ?? b.mcp_id) }); return null; },
  toggle_project_mcp_assignment: (b) => { mcp.toggleProjectMcpAssignment({ projectId: num(b.projectId ?? b.project_id), mcpId: num(b.mcpId ?? b.mcp_id) }); return null; },

  // ── Claude Settings ───────────────────────────────────────────────────────
  get_all_claude_settings: (b) => claudeSettings.getAllClaudeSettings({ projectPath: str(b.projectPath ?? b.project_path) }),
  get_claude_settings: (b) => claudeSettings.getClaudeSettings({ scope: str(b.scope) ?? "user", projectPath: str(b.projectPath ?? b.project_path) }),
  save_claude_settings: (b) => claudeSettings.saveClaudeSettings({
    scope: str(b.scope) ?? "user",
    projectPath: str(b.projectPath ?? b.project_path),
    settings: (b.settings ?? {}) as Record<string, unknown>,
  }),
  get_claude_json_mcps: () => claudeSettings.getClaudeJsonMcps(),
  get_claude_json_projects: () => claudeSettings.getClaudeJsonProjects(),
  add_mcp_to_claude_json: (b) => { claudeSettings.addMcpToClaudeJson({ projectPath: str(b.projectPath ?? b.project_path) ?? "", mcpName: str(b.mcpName ?? b.mcp_name) ?? "", mcpConfig: (b.mcpConfig ?? b.mcp_config ?? {}) as Record<string, unknown> }); return null; },
  remove_mcp_from_claude_json: (b) => { claudeSettings.removeMcpFromClaudeJson({ projectPath: str(b.projectPath ?? b.project_path) ?? "", mcpName: str(b.mcpName ?? b.mcp_name) ?? "" }); return null; },
  toggle_mcp_in_claude_json: (b) => { claudeSettings.toggleMcpInClaudeJson({ projectPath: str(b.projectPath ?? b.project_path) ?? "", mcpName: str(b.mcpName ?? b.mcp_name) ?? "", mcpConfig: b.mcpConfig as Record<string, unknown> | undefined }); return null; },

  // ── Commands ──────────────────────────────────────────────────────────────
  get_all_commands: () => command.getAllCommands(),
  create_command: (b) => command.createCommand(b as Parameters<typeof command.createCommand>[0]),
  update_command: (b) => command.updateCommand(b as Parameters<typeof command.updateCommand>[0]),
  delete_command: (b) => { command.deleteCommand({ id: num(b.id) }); return null; },
  toggle_command_favorite: (b) => command.toggleCommandFavorite({ id: num(b.id) }),
  get_global_commands: () => command.getGlobalCommands(),
  add_global_command: (b) => { command.addGlobalCommand({ commandId: num(b.commandId ?? b.command_id) }); return null; },
  remove_global_command: (b) => { command.removeGlobalCommand({ commandId: num(b.commandId ?? b.command_id) }); return null; },
  get_project_commands: (b) => command.getProjectCommands({ projectId: num(b.projectId ?? b.project_id) }),
  assign_command_to_project: (b) => { command.assignCommandToProject({ projectId: num(b.projectId ?? b.project_id), commandId: num(b.commandId ?? b.command_id) }); return null; },
  remove_command_from_project: (b) => { command.removeCommandFromProject({ projectId: num(b.projectId ?? b.project_id), commandId: num(b.commandId ?? b.command_id) }); return null; },
  scan_commands_from_filesystem: () => command.scanCommandsFromFilesystem(),

  // ── Skills ────────────────────────────────────────────────────────────────
  get_all_skills: () => skill.getAllSkills(),
  create_skill: (b) => skill.createSkill(b as Parameters<typeof skill.createSkill>[0]),
  update_skill: (b) => skill.updateSkill(b as Parameters<typeof skill.updateSkill>[0]),
  delete_skill: (b) => { skill.deleteSkill({ id: num(b.id) }); return null; },
  toggle_skill_favorite: (b) => skill.toggleSkillFavorite({ id: num(b.id) }),
  get_global_skills: () => skill.getGlobalSkills(),
  add_global_skill: (b) => { skill.addGlobalSkill({ skillId: num(b.skillId ?? b.skill_id) }); return null; },
  remove_global_skill: (b) => { skill.removeGlobalSkill({ skillId: num(b.skillId ?? b.skill_id) }); return null; },
  get_project_skills: (b) => skill.getProjectSkills({ projectId: num(b.projectId ?? b.project_id) }),
  assign_skill_to_project: (b) => { skill.assignSkillToProject({ projectId: num(b.projectId ?? b.project_id), skillId: num(b.skillId ?? b.skill_id) }); return null; },
  remove_skill_from_project: (b) => { skill.removeSkillFromProject({ projectId: num(b.projectId ?? b.project_id), skillId: num(b.skillId ?? b.skill_id) }); return null; },
  get_skill_files: (b) => skill.getSkillFiles({ skillId: num(b.skillId ?? b.skill_id) }),
  create_skill_file: (b) => skill.createSkillFile(b as Parameters<typeof skill.createSkillFile>[0]),
  delete_skill_file: (b) => { skill.deleteSkillFile({ id: num(b.id) }); return null; },
  scan_skills_from_filesystem: () => skill.scanSkillsFromFilesystem(),

  // ── Subagents ─────────────────────────────────────────────────────────────
  get_all_subagents: () => subagent.getAllSubagents(),
  create_subagent: (b) => subagent.createSubagent(b as Parameters<typeof subagent.createSubagent>[0]),
  update_subagent: (b) => subagent.updateSubagent(b as Parameters<typeof subagent.updateSubagent>[0]),
  delete_subagent: (b) => { subagent.deleteSubagent({ id: num(b.id) }); return null; },
  toggle_subagent_favorite: (b) => subagent.toggleSubagentFavorite({ id: num(b.id) }),
  get_global_subagents: () => subagent.getGlobalSubagents(),
  add_global_subagent: (b) => { subagent.addGlobalSubagent({ subagentId: num(b.subagentId ?? b.subagent_id) }); return null; },
  remove_global_subagent: (b) => { subagent.removeGlobalSubagent({ subagentId: num(b.subagentId ?? b.subagent_id) }); return null; },
  get_project_subagents: (b) => subagent.getProjectSubagents({ projectId: num(b.projectId ?? b.project_id) }),
  assign_subagent_to_project: (b) => { subagent.assignSubagentToProject({ projectId: num(b.projectId ?? b.project_id), subagentId: num(b.subagentId ?? b.subagent_id) }); return null; },
  remove_subagent_from_project: (b) => { subagent.removeSubagentFromProject({ projectId: num(b.projectId ?? b.project_id), subagentId: num(b.subagentId ?? b.subagent_id) }); return null; },
  scan_subagents_from_filesystem: () => subagent.scanSubagentsFromFilesystem(),

  // ── Hooks ─────────────────────────────────────────────────────────────────
  get_all_hooks: () => hook.getAllHooks(),
  get_hook_templates: () => hook.getHookTemplates(),
  create_hook: (b) => hook.createHook(b as Parameters<typeof hook.createHook>[0]),
  create_hook_from_template: (b) => hook.createHookFromTemplate({ templateId: num(b.templateId ?? b.template_id), name: str(b.name) }),
  update_hook: (b) => hook.updateHook(b as Parameters<typeof hook.updateHook>[0]),
  delete_hook: (b) => { hook.deleteHook({ id: num(b.id) }); return null; },
  get_global_hooks: () => hook.getGlobalHooks(),
  add_global_hook: (b) => { hook.addGlobalHook({ hookId: num(b.hookId ?? b.hook_id) }); return null; },
  remove_global_hook: (b) => { hook.removeGlobalHook({ hookId: num(b.hookId ?? b.hook_id) }); return null; },
  toggle_global_hook_assignment: (b) => { hook.toggleGlobalHookAssignment({ hookId: num(b.hookId ?? b.hook_id) }); return null; },
  get_project_hooks: (b) => hook.getProjectHooks({ projectId: num(b.projectId ?? b.project_id) }),
  assign_hook_to_project: (b) => { hook.assignHookToProject({ projectId: num(b.projectId ?? b.project_id), hookId: num(b.hookId ?? b.hook_id) }); return null; },
  remove_hook_from_project: (b) => { hook.removeHookFromProject({ projectId: num(b.projectId ?? b.project_id), hookId: num(b.hookId ?? b.hook_id) }); return null; },

  // ── Projects ──────────────────────────────────────────────────────────────
  get_all_projects: () => project.getAllProjects(),
  get_project: (b) => project.getProject({ id: num(b.id) }),
  add_project: (b) => project.addProject({ name: str(b.name) ?? "", path: str(b.path) ?? "", editorType: str(b.editorType ?? b.editor_type) }),
  remove_project: (b) => { project.removeProject({ id: num(b.id) }); return null; },
  update_project: (b) => project.updateProject(b as Parameters<typeof project.updateProject>[0]),
  toggle_project_favorite: (b) => project.toggleProjectFavorite({ id: num(b.id) }),
  scan_projects: () => project.scanProjects(),
  get_project_mcps: (b) => project.getProjectMcps({ projectId: num(b.projectId ?? b.project_id) }),

  // ── Rules ─────────────────────────────────────────────────────────────────
  get_all_rules: () => rule.getAllRules(),
  create_rule: (b) => rule.createRule(b as Parameters<typeof rule.createRule>[0]),
  update_rule: (b) => rule.updateRule(b as Parameters<typeof rule.updateRule>[0]),
  delete_rule: (b) => { rule.deleteRule({ id: num(b.id) }); return null; },
  toggle_rule_favorite: (b) => rule.toggleRuleFavorite({ id: num(b.id) }),
  get_global_rules: () => rule.getGlobalRules(),
  add_global_rule: (b) => { rule.addGlobalRule({ ruleId: num(b.ruleId ?? b.rule_id) }); return null; },
  remove_global_rule: (b) => { rule.removeGlobalRule({ ruleId: num(b.ruleId ?? b.rule_id) }); return null; },
  get_project_rules: (b) => rule.getProjectRules({ projectId: num(b.projectId ?? b.project_id) }),
  assign_rule_to_project: (b) => { rule.assignRuleToProject({ projectId: num(b.projectId ?? b.project_id), ruleId: num(b.ruleId ?? b.rule_id) }); return null; },
  remove_rule_from_project: (b) => { rule.removeRuleFromProject({ projectId: num(b.projectId ?? b.project_id), ruleId: num(b.ruleId ?? b.rule_id) }); return null; },

  // ── Profiles ──────────────────────────────────────────────────────────────
  get_all_profiles: () => profile.getAllProfiles(),
  get_profile: (b) => profile.getProfile({ id: num(b.id) }),
  create_profile: (b) => profile.createProfile(b as Parameters<typeof profile.createProfile>[0]),
  update_profile: (b) => profile.updateProfile(b as Parameters<typeof profile.updateProfile>[0]),
  delete_profile: (b) => { profile.deleteProfile({ id: num(b.id) }); return null; },
  add_profile_item: (b) => profile.addProfileItem({ profileId: num(b.profileId ?? b.profile_id), itemType: str(b.itemType ?? b.item_type) ?? "", itemId: num(b.itemId ?? b.item_id) }),
  remove_profile_item: (b) => { profile.removeProfileItem({ profileId: num(b.profileId ?? b.profile_id), itemType: str(b.itemType ?? b.item_type) ?? "", itemId: num(b.itemId ?? b.item_id) }); return null; },
  capture_profile_from_current: (b) => profile.captureProfileFromCurrent({ profileId: num(b.profileId ?? b.profile_id) }),
  activate_profile: (b) => { profile.activateProfile({ id: num(b.id) }); return null; },

  // ── Memory ────────────────────────────────────────────────────────────────
  get_all_memory_files: (b) => memory.getAllMemoryFiles({ projectPath: str(b.projectPath ?? b.project_path) }),
  get_memory_file: (b) => memory.getMemoryFile({ scope: str(b.scope) ?? "user", projectPath: str(b.projectPath ?? b.project_path) }),
  save_memory_file: (b) => memory.saveMemoryFile({ scope: str(b.scope) ?? "user", projectPath: str(b.projectPath ?? b.project_path), content: str(b.content) ?? "" }),
  create_memory_file: (b) => memory.createMemoryFile({ scope: str(b.scope) ?? "user", projectPath: str(b.projectPath ?? b.project_path), content: str(b.content) }),
  delete_memory_file: (b) => { memory.deleteMemoryFile({ scope: str(b.scope) ?? "user", projectPath: str(b.projectPath ?? b.project_path) }); return null; },
  detect_project_memory_location: (b) => memory.detectProjectMemoryLocation({ projectPath: str(b.projectPath ?? b.project_path) ?? "" }),
  render_markdown: (b) => memory.renderMarkdown({ content: str(b.content) ?? "" }),

  // ── Statuslines ───────────────────────────────────────────────────────────
  get_all_statuslines: () => statusline.getAllStatuslines(),
  get_statusline: (b) => statusline.getStatusline({ id: num(b.id) }),
  create_statusline: (b) => statusline.createStatusline(b as Parameters<typeof statusline.createStatusline>[0]),
  update_statusline: (b) => statusline.updateStatusline(b as Parameters<typeof statusline.updateStatusline>[0]),
  delete_statusline: (b) => { statusline.deleteStatusline({ id: num(b.id) }); return null; },
  activate_statusline: (b) => statusline.activateStatusline({ id: num(b.id) }),
  deactivate_statusline: () => { statusline.deactivateStatusline(); return null; },
  get_statusline_gallery: () => statusline.getStatuslineGallery(),

  // ── Spinner Verbs ─────────────────────────────────────────────────────────
  get_all_spinner_verbs: () => statusline.getAllSpinnerVerbs(),
  create_spinner_verb: (b) => statusline.createSpinnerVerb({ verb: str(b.verb) ?? "", isEnabled: b.isEnabled as boolean }),
  update_spinner_verb: (b) => statusline.updateSpinnerVerb({ id: num(b.id), verb: str(b.verb), isEnabled: b.isEnabled as boolean }),
  delete_spinner_verb: (b) => { statusline.deleteSpinnerVerb({ id: num(b.id) }); return null; },
  reorder_spinner_verbs: (b) => { statusline.reorderSpinnerVerbs({ ids: b.ids as number[] }); return null; },
  set_spinner_verb_mode: (b) => { statusline.setSpinnerVerbMode({ mode: str(b.mode) ?? "append" }); return null; },

  // ── Sounds ────────────────────────────────────────────────────────────────
  get_system_sounds: () => sound.getSystemSounds(),
  get_custom_sounds: () => sound.getCustomSounds(),
  ensure_sounds_directory: () => sound.ensureSoundsDirectory(),
  get_sounds_directory: () => sound.getSoundsDirectory(),
  upload_custom_sound: (b) => sound.uploadCustomSound({ name: str(b.name) ?? "", data: b.data as number[] }),
  delete_custom_sound: (b) => { sound.deleteCustomSound({ name: str(b.name) ?? "" }); return null; },
  validate_sound_file: (b) => { sound.validateSoundFile({ path: str(b.path) ?? "" }); return null; },
  generate_sound_hook_command: (b) => sound.generateSoundHookCommand({ soundPath: str(b.soundPath ?? b.sound_path) ?? "", method: str(b.method) ?? "shell" }),
  deploy_notification_script: () => sound.deployNotificationScript(),

  // ── Keybindings ───────────────────────────────────────────────────────────
  get_keybindings: () => keybinding.getKeybindings(),
  save_keybindings: (b) => keybinding.saveKeybindings({ keybindings: b.keybindings as Parameters<typeof keybinding.saveKeybindings>[0]["keybindings"] }),

  // ── Misc ──────────────────────────────────────────────────────────────────
  get_usage_stats: () => misc.getUsageStats(),
  get_session_projects: () => misc.getSessionProjects(),
  get_project_sessions: (b) => misc.getProjectSessions({ projectFolder: str(b.projectFolder ?? b.project_folder) ?? "" }),
  get_session_detail: (b) => misc.getSessionDetail({ projectFolder: str(b.projectFolder ?? b.project_folder) ?? "", sessionId: str(b.sessionId ?? b.session_id) ?? "" }),
  get_session_facets: () => misc.getSessionFacets(),
  get_insights_report: () => misc.getInsightsReport(),
  write_frontend_log: (b) => { misc.writeFrontendLog({ level: str(b.level) ?? "info", message: str(b.message) ?? "", data: b.data }); return null; },
  write_invoke_log: (b) => { misc.writeInvokeLog({ command: str(b.command) ?? "", args: b.args, durationMs: b.durationMs as number, error: str(b.error) }); return null; },
  open_logs_folder: () => misc.openLogsFolder(),
  get_debug_log_path: () => misc.getDebugLogPath(),
  get_github_rate_limit: async (b) => misc.getGithubRateLimit({ token: str(b.token) }),
  get_all_permissions: (b) => misc.getAllPermissions({ projectPath: str(b.projectPath ?? b.project_path) }),
  set_permission_rules: (b) => misc.setPermissionRules({ projectPath: str(b.projectPath ?? b.project_path), allow: (b.allow ?? []) as string[], deny: (b.deny ?? []) as string[] }),
  get_app_settings: () => misc.getAppSettings(),
  update_app_settings: (b) => misc.updateAppSettings(b as Parameters<typeof misc.updateAppSettings>[0]),
  set_github_token: (b) => { misc.setGithubToken({ token: str(b.token) ?? "" }); return null; },
  scan_claude_directory: () => misc.scanClaudeDirectory(),
  get_managed_settings: () => ({ managedBy: null, settings: null }), // stub — no managed settings in web mode
};

// ─── Type coercion helpers ────────────────────────────────────────────────────
function num(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "string") return parseInt(v, 10);
  throw new Error(`Expected number, got ${typeof v}: ${v}`);
}

function str(v: unknown): string | null {
  if (v == null) return null;
  return String(v);
}

// ─── HTTP Server ──────────────────────────────────────────────────────────────
const server = serve({
  port: PORT,
  hostname: "0.0.0.0",

  async fetch(req: Request) {
    const url = new URL(req.url);
    const { pathname } = url;

    // Handle preflight CORS
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // Health check
    if (pathname === "/health" || pathname === "/api/health") {
      return jsonResponse({ status: "ok", version: "1.0.0" });
    }

    // All API calls are POST /api/<command>
    if (!pathname.startsWith("/api/")) {
      return errorResponse("Not found", 404);
    }

    if (req.method !== "POST") {
      return errorResponse("Method not allowed — use POST", 405);
    }

    const commandName = pathname.slice("/api/".length);

    // Check stubbed commands first
    if (STUBBED_PREFIXES.includes(commandName)) {
      return notImplemented();
    }

    // Look up handler
    const handler = ROUTES[commandName];
    if (!handler) {
      return errorResponse(`Unknown command: ${commandName}`, 404);
    }

    // Parse body
    let body: Record<string, unknown> = {};
    try {
      const text = await req.text();
      if (text) body = JSON.parse(text);
    } catch {
      return errorResponse("Invalid JSON body", 400);
    }

    // Execute
    try {
      const result = await Promise.resolve(handler(body));
      return jsonResponse(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Check if handler threw a 501 stub
      if ((err as { status?: number }).status === 501) {
        return notImplemented();
      }
      console.error(`[CCTM] Error in ${commandName}:`, err);
      return errorResponse(msg, 500);
    }
  },
});

console.log(`[CCTM] Backend server running at http://0.0.0.0:${PORT}`);
console.log(`[CCTM] Health check: http://0.0.0.0:${PORT}/health`);

export default server;
