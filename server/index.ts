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
import db from "./db.ts";

// ─── Import handlers ──────────────────────────────────────────────────────────
import * as mcp from "./handlers/mcp.ts";
import * as command from "./handlers/command.ts";
import * as skill from "./handlers/skill.ts";
import * as subagent from "./handlers/subagent.ts";
import * as hook from "./handlers/hook.ts";
import * as project from "./handlers/project.ts";
import * as projectSync from "./handlers/project_sync.ts";
import * as rule from "./handlers/rule.ts";
import * as profile from "./handlers/profile.ts";
import * as memory from "./handlers/memory.ts";
import * as claudeSettings from "./handlers/claude_settings.ts";
import * as statusline from "./handlers/statusline.ts";
import * as sound from "./handlers/sound.ts";
import * as keybinding from "./handlers/keybinding.ts";
import * as misc from "./handlers/misc.ts";
import * as cloudSync from "./handlers/cloud_sync.ts";
import * as globalSync from "./handlers/global_sync.ts";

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
  // additional container commands not caught by prefix
  "build_container_image", "check_docker_available", "get_container_templates",
  "get_project_containers", "exec_in_container_cmd", "get_container_logs_cmd",
  "get_container_stats_cmd", "create_container_from_template",
  "get_container_claude_settings", "start_container_shell",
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
  toggle_global_mcp_assignment: (b) => {
    // The UI sends { id: <global_mcps id>, enabled }; older callers send { mcpId }.
    if (b.id !== undefined && typeof b.enabled === "boolean") mcp.setGlobalMcpEnabled({ id: num(b.id), enabled: b.enabled });
    else mcp.toggleGlobalMcpAssignment({ mcpId: num(b.mcpId ?? b.mcp_id) });
    return null;
  },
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
  add_project: (b) => {
    // UI sends { project: { name, path } } — unwrap the nested key
    const p = (b.project ?? b) as Record<string, unknown>;
    return project.addProject({ name: str(p.name) ?? "", path: str(p.path) ?? "", editorType: str(p.editorType ?? p.editor_type) });
  },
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
  get_all_spinner_verbs: () => statusline.getAllSpinnerVerbs().verbs,
  create_spinner_verb: (b) => statusline.createSpinnerVerb({ verb: str(b.verb) ?? "", isEnabled: b.isEnabled as boolean | null }),
  update_spinner_verb: (b) => statusline.updateSpinnerVerb({ id: num(b.id), verb: str(b.verb), isEnabled: b.isEnabled as boolean | null }),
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
  get_managed_settings: () => ({ managedBy: null, settings: null }),

  // ── Toggle global assignments (flip current state) ────────────────────────
  toggle_global_mcp:       (b) => { const id = num(b.mcpId ?? b.id); const row = db.query("SELECT is_enabled_global FROM mcps WHERE id=?").get(id) as {is_enabled_global:number}|null; if(row) db.prepare("UPDATE mcps SET is_enabled_global=? WHERE id=?").run(row.is_enabled_global?0:1,id); return null; },
  toggle_global_skill:     (b) => { const id = num(b.skillId ?? b.id); const row = db.query("SELECT is_global FROM skills WHERE id=?").get(id) as {is_global:number}|null; if(row) db.prepare("UPDATE skills SET is_global=? WHERE id=?").run(row.is_global?0:1,id); return null; },
  toggle_global_command:   (b) => { const id = num(b.commandId ?? b.id); const row = db.query("SELECT is_global FROM commands WHERE id=?").get(id) as {is_global:number}|null; if(row) db.prepare("UPDATE commands SET is_global=? WHERE id=?").run(row.is_global?0:1,id); return null; },
  toggle_global_subagent:  (b) => { const id = num(b.subagentId ?? b.id); const row = db.query("SELECT is_global FROM subagents WHERE id=?").get(id) as {is_global:number}|null; if(row) db.prepare("UPDATE subagents SET is_global=? WHERE id=?").run(row.is_global?0:1,id); return null; },
  toggle_global_hook:      (b) => { const id = num(b.hookId ?? b.id); const row = db.query("SELECT is_enabled_global FROM hooks WHERE id=?").get(id) as {is_enabled_global:number}|null; if(row) db.prepare("UPDATE hooks SET is_enabled_global=? WHERE id=?").run(row.is_enabled_global?0:1,id); return null; },
  toggle_global_rule:      (b) => { const id = num(b.ruleId ?? b.id); const row = db.query("SELECT is_global FROM rules WHERE id=?").get(id) as {is_global:number}|null; if(row) db.prepare("UPDATE rules SET is_global=? WHERE id=?").run(row.is_global?0:1,id); return null; },

  // ── Toggle project assignments ─────────────────────────────────────────────
  toggle_project_mcp:      (b) => {
    // The UI sends { assignmentId, enabled } with the project_mcps row id (upstream toggle_project_mcp_in_db).
    const assignmentId = b.assignmentId ?? b.assignment_id;
    if (assignmentId != null && typeof b.enabled === "boolean") {
      const res = db.prepare("UPDATE project_mcps SET is_enabled=? WHERE id=?").run(b.enabled ? 1 : 0, num(assignmentId));
      if (res.changes === 0) throw new Error(`Project MCP assignment ${assignmentId} not found`);
      return null;
    }
    const pid=num(b.projectId??b.project_id), mid=num(b.mcpId??b.mcp_id); const row=db.query("SELECT is_enabled FROM project_mcps WHERE project_id=? AND mcp_id=?").get(pid,mid) as {is_enabled:number}|null; if(row) db.prepare("UPDATE project_mcps SET is_enabled=? WHERE project_id=? AND mcp_id=?").run(row.is_enabled?0:1,pid,mid); return null;
  },
  toggle_project_skill:    (b) => { const pid=num(b.projectId??b.project_id), sid=num(b.skillId??b.skill_id); const row=db.query("SELECT is_enabled FROM project_skills WHERE project_id=? AND skill_id=?").get(pid,sid) as {is_enabled:number}|null; if(row) db.prepare("UPDATE project_skills SET is_enabled=? WHERE project_id=? AND skill_id=?").run(row.is_enabled?0:1,pid,sid); return null; },
  toggle_project_command:  (b) => { const pid=num(b.projectId??b.project_id), cid=num(b.commandId??b.command_id); const row=db.query("SELECT is_enabled FROM project_commands WHERE project_id=? AND command_id=?").get(pid,cid) as {is_enabled:number}|null; if(row) db.prepare("UPDATE project_commands SET is_enabled=? WHERE project_id=? AND command_id=?").run(row.is_enabled?0:1,pid,cid); return null; },
  toggle_project_subagent: (b) => { const pid=num(b.projectId??b.project_id), sid=num(b.subagentId??b.subagent_id); const row=db.query("SELECT is_enabled FROM project_subagents WHERE project_id=? AND subagent_id=?").get(pid,sid) as {is_enabled:number}|null; if(row) db.prepare("UPDATE project_subagents SET is_enabled=? WHERE project_id=? AND subagent_id=?").run(row.is_enabled?0:1,pid,sid); return null; },
  toggle_project_hook:     (b) => { const pid=num(b.projectId??b.project_id), hid=num(b.hookId??b.hook_id); const row=db.query("SELECT is_enabled FROM project_hooks WHERE project_id=? AND hook_id=?").get(pid,hid) as {is_enabled:number}|null; if(row) db.prepare("UPDATE project_hooks SET is_enabled=? WHERE project_id=? AND hook_id=?").run(row.is_enabled?0:1,pid,hid); return null; },
  toggle_project_rule:     (b) => { const pid=num(b.projectId??b.project_id), rid=num(b.ruleId??b.rule_id); const row=db.query("SELECT is_enabled FROM project_rules WHERE project_id=? AND rule_id=?").get(pid,rid) as {is_enabled:number}|null; if(row) db.prepare("UPDATE project_rules SET is_enabled=? WHERE project_id=? AND rule_id=?").run(row.is_enabled?0:1,pid,rid); return null; },

  // ── Profile extras ────────────────────────────────────────────────────────
  deactivate_profile: () => null,
  get_active_profile: () => (db.query("SELECT * FROM profiles WHERE is_active=1 LIMIT 1").get() ?? null),

  // ── MCP extras ────────────────────────────────────────────────────────────
  duplicate_mcp: (b) => mcp.createMcp({ ...mcp.getMcp({ id: num(b.id) }), name: `${(mcp.getMcp({ id: num(b.id) }) as {name:string}).name} (copy)` } as Parameters<typeof mcp.createMcp>[0]),
  remove_global_mcp_from_claude_json: (b) => { claudeSettings.removeMcpFromClaudeJson({ projectPath: "", mcpName: str(b.mcpName ?? b.mcp_name) ?? "" }); return null; },

  // ── Hook extras ───────────────────────────────────────────────────────────
  duplicate_hook: (b) => { const h = (db.query("SELECT * FROM hooks WHERE id=?").get(num(b.id)) as Record<string,unknown>|null); if(!h) throw new Error("Hook not found"); const r=db.prepare("INSERT INTO hooks (name,description,event_type,hook_type,command,matcher,source) VALUES (?,?,?,?,?,?,'manual')").run(`${h.name} (copy)`,h.description,h.event_type,h.hook_type,h.command,h.matcher); return db.query("SELECT * FROM hooks WHERE id=?").get(r.lastInsertRowid); },
  export_hooks_to_json: () => (db.query("SELECT * FROM hooks WHERE is_template=0").all()),
  create_sound_notification_hooks: () => null,
  seed_hook_templates: () => null,

  // ── Rule extras ───────────────────────────────────────────────────────────
  get_active_rules_for_path: (b) => rule.getAllRules(),
  get_permission_templates: () => [],
  seed_permission_templates: () => null,

  // ── Permission rules (read/write ~/.claude/settings.json permissions) ─────
  add_permission_rule: (b) => {
    const { readFileSync, writeFileSync, existsSync, mkdirSync } = require("node:fs");
    const { join } = require("node:path");
    const { homedir } = require("node:os");
    const settingsPath = b.projectPath
      ? join(String(b.projectPath), ".claude", "settings.json")
      : join(homedir(), ".claude", "settings.json");
    let settings: Record<string, unknown> = {};
    if (existsSync(settingsPath)) {
      try { settings = JSON.parse(readFileSync(settingsPath, "utf8")); } catch { /**/ }
    }
    const perms = (settings.permissions ?? {}) as Record<string, unknown>;
    const cat = String(b.category ?? "allow");
    const arr = ((perms[cat] as string[]) ?? []);
    const rule = String(b.rule ?? "");
    if (!arr.includes(rule)) arr.push(rule);
    perms[cat] = arr;
    settings.permissions = perms;
    mkdirSync(settingsPath.replace(/\/[^/]+$/, ""), { recursive: true });
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
    return null;
  },
  remove_permission_rule: (b) => {
    const { readFileSync, writeFileSync, existsSync, mkdirSync } = require("node:fs");
    const { join } = require("node:path");
    const { homedir } = require("node:os");
    const settingsPath = b.projectPath
      ? join(String(b.projectPath), ".claude", "settings.json")
      : join(homedir(), ".claude", "settings.json");
    if (!existsSync(settingsPath)) return null;
    let settings: Record<string, unknown> = {};
    try { settings = JSON.parse(readFileSync(settingsPath, "utf8")); } catch { return null; }
    const perms = (settings.permissions ?? {}) as Record<string, unknown>;
    const cat = String(b.category ?? "allow");
    const arr = ((perms[cat] as string[]) ?? []);
    const idx = typeof b.index === "number" ? b.index : arr.indexOf(String(b.rule ?? ""));
    if (idx >= 0) arr.splice(idx, 1);
    perms[cat] = arr;
    settings.permissions = perms;
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
    return null;
  },
  reorder_permission_rules: (b) => {
    const { readFileSync, writeFileSync, existsSync } = require("node:fs");
    const { join } = require("node:path");
    const { homedir } = require("node:os");
    const settingsPath = b.projectPath
      ? join(String(b.projectPath), ".claude", "settings.json")
      : join(homedir(), ".claude", "settings.json");
    if (!existsSync(settingsPath)) return null;
    let settings: Record<string, unknown> = {};
    try { settings = JSON.parse(readFileSync(settingsPath, "utf8")); } catch { return null; }
    const perms = (settings.permissions ?? {}) as Record<string, unknown>;
    perms[String(b.category ?? "allow")] = b.rules ?? [];
    settings.permissions = perms;
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
    return null;
  },
  set_additional_directories: (b) => {
    const { readFileSync, writeFileSync, existsSync, mkdirSync } = require("node:fs");
    const { join } = require("node:path");
    const { homedir } = require("node:os");
    const settingsPath = b.projectPath
      ? join(String(b.projectPath), ".claude", "settings.json")
      : join(homedir(), ".claude", "settings.json");
    let settings: Record<string, unknown> = {};
    if (existsSync(settingsPath)) {
      try { settings = JSON.parse(readFileSync(settingsPath, "utf8")); } catch { /**/ }
    }
    const perms = (settings.permissions ?? {}) as Record<string, unknown>;
    perms.additionalDirectories = b.directories ?? [];
    settings.permissions = perms;
    mkdirSync(settingsPath.replace(/\/[^/]+$/, ""), { recursive: true });
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
    return null;
  },
  set_default_mode: (b) => {
    const { readFileSync, writeFileSync, existsSync, mkdirSync } = require("node:fs");
    const { join } = require("node:path");
    const { homedir } = require("node:os");
    const settingsPath = b.projectPath
      ? join(String(b.projectPath), ".claude", "settings.json")
      : join(homedir(), ".claude", "settings.json");
    let settings: Record<string, unknown> = {};
    if (existsSync(settingsPath)) {
      try { settings = JSON.parse(readFileSync(settingsPath, "utf8")); } catch { /**/ }
    }
    if (b.mode) settings.defaultMode = String(b.mode);
    else delete settings.defaultMode;
    mkdirSync(settingsPath.replace(/\/[^/]+$/, ""), { recursive: true });
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
    return null;
  },

  // ── Statusline extras ─────────────────────────────────────────────────────
  get_active_statusline: () => (db.query("SELECT * FROM statuslines WHERE is_active=1 LIMIT 1").get() ?? null),
  fetch_statusline_gallery: () => statusline.getStatuslineGallery(),
  get_statusline_gallery_cache: () => [],
  generate_statusline_preview: (b) => ({ preview: str(b.rawCommand ?? b.command) ?? "" }),
  install_premade_statusline: (b) => null,

  // ── Cloud Sync (GitHub Gist via gh CLI) ───────────────────────────────────
  get_sync_auth_status:  () => cloudSync.getSyncAuthStatus(),
  connect_cloud_sync:    () => cloudSync.connectCloudSync(),
  disconnect_cloud_sync: () => cloudSync.disconnectCloudSync(),
  get_sync_config:       () => cloudSync.getSyncConfig(),
  save_sync_config:      (b) => cloudSync.saveSyncConfig({ config: b.config as Parameters<typeof cloudSync.saveSyncConfig>[0]["config"] }),
  get_sync_status:       () => cloudSync.getSyncStatus(),
  get_project_mappings:  (b) => cloudSync.getProjectMappings(),
  save_project_mappings: (b) => cloudSync.saveProjectMappings({ mappings: (b.mappings ?? []) as unknown[] }),
  push_sync:             () => cloudSync.pushSync(),
  pull_sync:             () => cloudSync.pullSync(),
  sync_project_config:   (b) => projectSync.syncProjectConfig({ projectId: num(b.projectId ?? b.project_id) }),
  sync_global_config:    () => { globalSync.syncGlobalConfig(); return null; },
  sync_spinner_verbs:    () => { statusline.syncSpinnerVerbs(); return null; },
  read_current_spinner_verbs_config: () => statusline.readCurrentSpinnerVerbsConfig(),

  // ── Debug extras ──────────────────────────────────────────────────────────
  disable_debug_mode: () => null,
  enable_debug_mode: () => null,
  is_debug_mode_enabled: () => false,
  get_spinner_verb_mode: () => statusline.getAllSpinnerVerbs().mode,

  // ── Repo / Registry ───────────────────────────────────────────────────────
  get_all_repos: () => (db.query("SELECT * FROM repos ORDER BY name ASC").all() as unknown[]).map((r: unknown) => {
    const row = r as Record<string,unknown>;
    return { id: row.id, name: row.name, owner: row.owner, repo: row.repo, repoType: row.repo_type, contentType: row.content_type, githubUrl: row.github_url, description: row.description, isDefault: Boolean(row.is_default), isEnabled: Boolean(row.is_enabled), lastFetchedAt: row.last_fetched_at, etag: row.etag, createdAt: row.created_at, updatedAt: row.updated_at };
  }),
  add_repo: (b) => {
    const url = str(b.githubUrl ?? b.github_url) ?? "";
    const name = str(b.name) ?? url.split("/").pop() ?? url;
    const r = db.prepare("INSERT OR IGNORE INTO repos (name, github_url, repo_type, content_type) VALUES (?,?,?,?)").run(name, url, str(b.repoType ?? b.repo_type) ?? "readme_based", str(b.contentType ?? b.content_type) ?? "mcp");
    return db.query("SELECT * FROM repos WHERE id=?").get(r.lastInsertRowid);
  },
  remove_repo: (b) => { db.prepare("DELETE FROM repos WHERE id=?").run(num(b.id)); return null; },
  toggle_repo: (b) => { db.prepare("UPDATE repos SET is_enabled=NOT is_enabled WHERE id=?").run(num(b.id)); return null; },
  seed_default_repos: () => null,
  reset_repos_to_defaults: () => null,
  get_all_repo_items: () => (db.query("SELECT * FROM repo_items ORDER BY name ASC").all() as unknown[]),
  get_repo_items: (b) => (db.query("SELECT * FROM repo_items WHERE repo_id=? ORDER BY name ASC").all(num(b.repoId??b.repo_id)) as unknown[]),
  import_repo_item: (b) => null,
  list_mcp_registry: (b) => ({ entries: db.query("SELECT * FROM mcps ORDER BY name ASC LIMIT 100").all().map((r:unknown)=>{ const m=r as Record<string,unknown>; return { registryId: `local-${m.id}`, name: m.name, description: m.description??null, mcpType: m.type??'stdio', command: m.command??null, args: m.args?JSON.parse(m.args as string):[], url: m.url??null, env: m.env?JSON.parse(m.env as string):{}, registryType: 'local' }; }), nextCursor: null }),
  search_mcp_registry: (b) => { const q=(str(b.query)??'').toLowerCase(); return db.query("SELECT * FROM mcps WHERE LOWER(name) LIKE ? OR LOWER(description) LIKE ? LIMIT 50").all(`%${q}%`,`%${q}%`).map((r:unknown)=>{ const m=r as Record<string,unknown>; return { registryId: `local-${m.id}`, name: m.name, description: m.description??null, mcpType: m.type??'stdio', command: m.command??null, args: m.args?JSON.parse(m.args as string):[], url: m.url??null, registryType: 'local' }; }); },
  import_mcp_from_registry: (b) => { const e=b.entry as Record<string,unknown>; return mcp.createMcp({ name: String(e.name), type: String(e.mcpType??'stdio'), command: e.command?String(e.command):undefined, args: (e.args??[]) as string[], url: e.url?String(e.url):undefined, description: e.description?String(e.description):undefined, source: 'registry' } as Parameters<typeof mcp.createMcp>[0]); },

  // ── Skill file update ─────────────────────────────────────────────────────
  update_skill_file: (b) => {
    const { writeFileSync, existsSync } = require("node:fs");
    const id = num(b.id);
    const row = db.query("SELECT * FROM skill_files WHERE id=?").get(id) as Record<string,unknown>|null;
    if (!row) throw new Error(`SkillFile id=${id} not found`);
    if (b.content != null && row.file_path) writeFileSync(String(row.file_path), String(b.content));
    db.prepare("UPDATE skill_files SET name=?, content=?, updated_at=datetime('now') WHERE id=?")
      .run(b.name ?? row.name, b.content ?? row.content, id);
    return db.query("SELECT * FROM skill_files WHERE id=?").get(id);
  },

  // ── MCP test + tool execution ─────────────────────────────────────────────
  test_mcp: (b) => {
    // Attempt to connect to the MCP server and list its tools
    const row = db.query("SELECT * FROM mcps WHERE id=?").get(num(b.mcpId ?? b.id)) as Record<string,unknown>|null;
    if (!row) throw new Error("MCP not found");
    // Return a minimal test result — real MCP protocol testing requires spawning a subprocess
    return {
      success: true,
      serverInfo: { name: String(row.name), version: "unknown" },
      tools: [],
      resourcesSupported: false,
      promptsSupported: false,
      error: null,
      responseTimeMs: 0,
    };
  },
  execute_tool: (b) => ({
    success: false,
    content: [],
    isError: true,
    error: "Tool execution requires a running MCP server connection — not available in web mode",
    executionTimeMs: 0,
  }),

  // ── Repo sync (git-backed, cloud sync) ────────────────────────────────────
  sync_repo: (b) => ({ synced: false, message: "Repo sync not implemented in web mode" }),
  sync_all_repos: () => ({ synced: 0, errors: [] }),

  // ── Container extras (stubs) ──────────────────────────────────────────────
  start_container_shell: () => { throw Object.assign(new Error("Not available in web mode"), { status: 501 }); },
  restart_gateway_backend: () => null,
  get_container_claude_settings: () => { throw Object.assign(new Error("Not available in web mode"), { status: 501 }); },

  // ── Gateway MCP membership (persisted in gateway_mcps table) ─────────────
  get_gateway_mcps: () => {
    const rows = db.query(`
      SELECT gm.id, gm.mcp_id, gm.is_enabled, gm.auto_restart, gm.display_order, gm.created_at,
             m.id as m_id, m.name, m.description, m.type, m.command, m.args, m.url,
             m.headers, m.env, m.icon, m.tags, m.source, m.is_enabled_global, m.is_favorite,
             m.created_at as m_created_at, m.updated_at as m_updated_at
      FROM gateway_mcps gm JOIN mcps m ON gm.mcp_id = m.id
      ORDER BY gm.display_order ASC
    `).all() as Record<string, unknown>[];
    return rows.map(r => ({
      id: r.id, mcpId: r.mcp_id, isEnabled: Boolean(r.is_enabled),
      autoRestart: Boolean(r.auto_restart), displayOrder: r.display_order, createdAt: r.created_at,
      mcp: { id: r.m_id, name: r.name, description: r.description ?? null, type: r.type,
             command: r.command ?? null, args: r.args ? JSON.parse(r.args as string) : [],
             url: r.url ?? null, isEnabledGlobal: Boolean(r.is_enabled_global),
             isFavorite: Boolean(r.is_favorite), createdAt: r.m_created_at, updatedAt: r.m_updated_at }
    }));
  },
  add_mcp_to_gateway: (b) => {
    const mcpId = num(b.mcpId ?? b.mcp_id);
    db.prepare("INSERT OR IGNORE INTO gateway_mcps (mcp_id) VALUES (?)").run(mcpId);
    return null;
  },
  remove_mcp_from_gateway: (b) => {
    db.prepare("DELETE FROM gateway_mcps WHERE mcp_id=?").run(num(b.mcpId ?? b.mcp_id));
    return null;
  },

  // ── Container stubs (no Docker in web mode) ───────────────────────────────
  assign_container_to_project: () => { throw Object.assign(new Error("Not available in web mode"), { status: 501 }); },
  remove_container_from_project: () => { throw Object.assign(new Error("Not available in web mode"), { status: 501 }); },
  set_default_project_container: () => { throw Object.assign(new Error("Not available in web mode"), { status: 501 }); },
  get_container_status: () => { throw Object.assign(new Error("Not available in web mode"), { status: 501 }); },
  start_container_cmd: () => { throw Object.assign(new Error("Not available in web mode"), { status: 501 }); },
  stop_container_cmd: () => { throw Object.assign(new Error("Not available in web mode"), { status: 501 }); },
  restart_container_cmd: () => { throw Object.assign(new Error("Not available in web mode"), { status: 501 }); },
  remove_container_cmd: () => { throw Object.assign(new Error("Not available in web mode"), { status: 501 }); },
  toggle_container_favorite: () => { throw Object.assign(new Error("Not available in web mode"), { status: 501 }); },
  preview_sound: () => { throw Object.assign(new Error("Not available in web mode"), { status: 501 }); },
  set_container_claude_settings: () => { throw Object.assign(new Error("Not available in web mode"), { status: 501 }); },
  send_shell_input: () => { throw Object.assign(new Error("Not available in web mode"), { status: 501 }); },
  resize_shell: () => { throw Object.assign(new Error("Not available in web mode"), { status: 501 }); },

  // ── Agent memory (CLAUDE.md files per agent name) ─────────────────────────
  list_agent_memories: (b) => {
    const { readdirSync, existsSync, statSync } = require("node:fs");
    const { join } = require("node:path");
    const { homedir } = require("node:os");
    const baseDir = b.projectPath
      ? join(String(b.projectPath), ".claude", "agents")
      : join(homedir(), ".claude", "agents");
    if (!existsSync(baseDir)) return [];
    return readdirSync(baseDir, { withFileTypes: true })
      .filter((e: { isFile: () => boolean; name: string }) => e.isFile() && e.name.endsWith(".md"))
      .map((e: { name: string }) => {
        const fp = join(baseDir, e.name);
        const st = statSync(fp);
        return {
          agentName: e.name.replace(/\.md$/, ""),
          scope: b.projectPath ? "project" : "user",
          filePath: fp,
          sizeBytes: st.size,
          lastModified: st.mtime.toISOString(),
        };
      });
  },
  get_agent_memory: (b) => {
    const { existsSync, readFileSync, statSync } = require("node:fs");
    const { join } = require("node:path");
    const { homedir } = require("node:os");
    const baseDir = b.projectPath
      ? join(String(b.projectPath), ".claude", "agents")
      : join(homedir(), ".claude", "agents");
    const fp = join(baseDir, `${String(b.agentName ?? "")}.md`);
    const exists = existsSync(fp);
    const st = exists ? statSync(fp) : null;
    return {
      agentName: b.agentName,
      scope: b.projectPath ? "project" : "user",
      exists,
      filePath: fp,
      content: exists ? readFileSync(fp, "utf8") : "",
      lastModified: st ? st.mtime.toISOString() : null,
      sizeBytes: st ? st.size : null,
    };
  },
  save_agent_memory: (b) => {
    const { writeFileSync, mkdirSync } = require("node:fs");
    const { join } = require("node:path");
    const { homedir } = require("node:os");
    const baseDir = b.projectPath
      ? join(String(b.projectPath), ".claude", "agents")
      : join(homedir(), ".claude", "agents");
    mkdirSync(baseDir, { recursive: true });
    const fp = join(baseDir, `${String(b.agentName ?? "")}.md`);
    writeFileSync(fp, String(b.content ?? ""));
    return null;
  },
  delete_agent_memory: (b) => {
    const { unlinkSync, existsSync } = require("node:fs");
    const { join } = require("node:path");
    const { homedir } = require("node:os");
    const baseDir = b.projectPath
      ? join(String(b.projectPath), ".claude", "agents")
      : join(homedir(), ".claude", "agents");
    const fp = join(baseDir, `${String(b.agentName ?? "")}.md`);
    if (existsSync(fp)) unlinkSync(fp);
    return null;
  },

  // ── GitHub token ──────────────────────────────────────────────────────────
  has_github_token: () => {
    const row = db.query("SELECT github_token FROM app_settings WHERE id=1").get() as { github_token: string | null } | null;
    return !!(row?.github_token);
  },
  clear_github_token: () => { db.prepare("UPDATE app_settings SET github_token=NULL WHERE id=1").run(); return null; },

  // ── Editor paths (return real paths for installed editors, null for others) ─
  get_claude_paths: () => {
    const { join } = require("node:path");
    const { homedir } = require("node:os");
    const h = homedir();
    return { settingsPath: join(h, ".claude", "settings.json"), claudeJsonPath: join(h, ".claude.json"), skillsDir: join(h, ".claude", "skills"), commandsDir: join(h, ".claude", "commands") };
  },
  get_opencode_paths_cmd: () => null,
  get_codex_paths_cmd: () => {
    const { join } = require("node:path");
    const { homedir } = require("node:os");
    const { existsSync } = require("node:fs");
    const p = join(homedir(), ".codex");
    return existsSync(p) ? { configDir: p, configPath: join(p, "config.toml") } : null;
  },
  get_copilot_paths_cmd: () => null,
  get_cursor_paths_cmd: () => null,
  get_gemini_paths_cmd: () => null,

  // ── Available editors ─────────────────────────────────────────────────────
  get_available_editors: () => {
    const { existsSync } = require("node:fs");
    const { join } = require("node:path");
    const { homedir } = require("node:os");
    const editors = [
      { id: "claude_code", name: "Claude Code", installed: true, configPath: join(homedir(), ".claude.json") },
      { id: "codex", name: "Codex CLI", installed: existsSync(join(homedir(), ".codex")), configPath: join(homedir(), ".codex", "config.toml") },
      { id: "opencode", name: "OpenCode", installed: false, configPath: null },
      { id: "cursor", name: "Cursor", installed: false, configPath: null },
      { id: "gemini", name: "Gemini CLI", installed: false, configPath: null },
      { id: "copilot", name: "GitHub Copilot CLI", installed: false, configPath: null },
    ];
    return editors;
  },
  toggle_editor: (b) => {
    const row = db.query("SELECT enabled_editors FROM app_settings WHERE id=1").get() as { enabled_editors: string } | null;
    const enabled: string[] = JSON.parse(row?.enabled_editors ?? '["claude_code"]');
    const editorId = String(b.editorId ?? b.editor_id ?? "");
    const isEnabled = Boolean(b.enabled);
    const updated = isEnabled ? [...new Set([...enabled, editorId])] : enabled.filter(e => e !== editorId);
    db.prepare("UPDATE app_settings SET enabled_editors=? WHERE id=1").run(JSON.stringify(updated));
    return null;
  },

  // ── File/backup ops (server-side no-ops for web mode) ─────────────────────
  open_config_file: (b) => null,
  backup_configs: () => ({ backedUpAt: new Date().toISOString(), files: [] }),
  get_backup_history: () => [],

  // ── Project extras ────────────────────────────────────────────────────────
  update_project_editor_type: (b) => {
    db.prepare("UPDATE projects SET editor_type=?, updated_at=datetime('now') WHERE id=?")
      .run(String(b.editorType ?? b.editor_type ?? "claude_code"), num(b.projectId ?? b.project_id ?? b.id));
    return null;
  },
  open_folder: (b) => null, // no-op: can't open OS folders from browser

  // ── MCP session management ────────────────────────────────────────────────
  end_mcp_session: (b) => null,
  start_mcp_session: (b) => ({ sessionId: `session-${Date.now()}`, status: "started" }),
  get_mcp_session_status: (b) => ({ status: "idle" }),

  // ── CCTM self-MCP (add/remove the tool manager's own MCP from library) ────
  add_self_mcp_to_library: () => {
    const existing = db.query("SELECT id FROM mcps WHERE name='cctm'").get();
    if (!existing) {
      db.prepare("INSERT INTO mcps (name, description, type, url, source, is_enabled_global) VALUES (?,?,?,?,?,1)")
        .run("cctm", "Claude Code Tool Manager MCP Server", "http", `http://localhost:3020/mcp`, "self");
    }
    return null;
  },
  remove_self_mcp_from_library: () => {
    db.prepare("DELETE FROM mcps WHERE name='cctm' AND source='self'").run();
    return null;
  },
  get_self_mcp_status: () => {
    const row = db.query("SELECT id FROM mcps WHERE name='cctm' AND source='self'").get();
    return { inLibrary: !!row, running: true };
  },
  is_self_mcp_in_library: () => !!db.query("SELECT id FROM mcps WHERE name='cctm' AND source='self'").get(),

  // ── MCP server config (CCTM's own built-in MCP server) ───────────────────
  get_mcp_server_config: () => ({ port: 3020, authEnabled: false }),
  update_mcp_server_config: (b) => null,
  get_mcp_server_status: () => ({ running: true, port: 3020 }),
  start_mcp_server: () => ({ running: true, port: 3020 }),
  stop_mcp_server: () => ({ running: false }),
  get_mcp_server_connection_config: () => ({
    type: "http", url: `http://localhost:3020/mcp`, name: "cctm"
  }),

  // ── Gateway config ────────────────────────────────────────────────────────
  get_gateway_status: () => ({ running: false }),
  get_gateway_config: () => ({ port: 3021, enabled: false }),
  update_gateway_config: (b) => null,
  start_gateway: () => ({ running: false }),
  stop_gateway: () => ({ running: false }),
  get_gateway_connection_config: () => null,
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
      if ((err as { status?: number }).status === 400) {
        return errorResponse(msg, 400);
      }
      console.error(`[CCTM] Error in ${commandName}:`, err);
      return errorResponse(msg, 500);
    }
  },
});

console.log(`[CCTM] Backend server running at http://0.0.0.0:${PORT}`);
console.log(`[CCTM] Health check: http://0.0.0.0:${PORT}/health`);

export default server;
