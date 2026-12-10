/**
 * SQLite database initialisation for the CCTM Bun backend.
 * Mirrors the Rust rusqlite schema from src-tauri/src/db/schema.rs.
 */
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { homedir } from "node:os";
import { mkdirSync } from "node:fs";

const DATA_DIR = join(homedir(), ".claude");
mkdirSync(DATA_DIR, { recursive: true });

export const DB_PATH = process.env.CCTM_DB_PATH ?? join(DATA_DIR, "cctm-app.db");

export const db = new Database(DB_PATH, { create: true });

/** A row as bun:sqlite returns it: every column value is also a valid query binding. */
export type Row = Record<string, string | number | bigint | Uint8Array | null>;

db.exec("PRAGMA foreign_keys = ON;");
db.exec("PRAGMA journal_mode = WAL;");

// ─────────────────────────────────────────────────────────────
// Core schema — matches Rust migrations
// ─────────────────────────────────────────────────────────────

db.exec(`
  -- MCP Library
  CREATE TABLE IF NOT EXISTS mcps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT,
    type TEXT NOT NULL DEFAULT 'stdio',
    command TEXT,
    args TEXT,
    url TEXT,
    headers TEXT,
    env TEXT,
    icon TEXT,
    tags TEXT,
    source TEXT DEFAULT 'manual',
    source_path TEXT,
    is_enabled_global INTEGER DEFAULT 0,
    is_favorite INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Projects
  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    has_mcp_file INTEGER DEFAULT 0,
    has_settings_file INTEGER DEFAULT 0,
    last_scanned_at TEXT,
    editor_type TEXT DEFAULT 'claude_code',
    is_favorite INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Project MCP Assignments
  CREATE TABLE IF NOT EXISTS project_mcps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    mcp_id INTEGER NOT NULL,
    is_enabled INTEGER DEFAULT 1,
    env_overrides TEXT,
    display_order INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (mcp_id) REFERENCES mcps(id) ON DELETE CASCADE,
    UNIQUE (project_id, mcp_id)
  );

  -- MCP names project sync wrote into a project's config file ('claude_json' or 'mcp_json').
  -- Only these names may be removed by a later sync; every other entry belongs to the user.
  CREATE TABLE IF NOT EXISTS project_mcp_written (
    project_id INTEGER NOT NULL,
    file TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (project_id, file, name),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
  );

  -- The user's own entry (JSON text, may hold secrets) that project sync replaced with a
  -- same-name CCTM MCP; put back when CCTM stops writing that name to that file.
  CREATE TABLE IF NOT EXISTS project_mcp_saved (
    project_id INTEGER NOT NULL,
    file TEXT NOT NULL,
    name TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (project_id, file, name),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
  );

  -- Names the user had in projects[<path>].disabledMcpServers of ~/.claude.json when project
  -- sync took the name over with a CCTM MCP; disabled again when CCTM stops writing that name.
  CREATE TABLE IF NOT EXISTS project_mcp_saved_disabled (
    project_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (project_id, name),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
  );

  -- Global MCP Assignments
  CREATE TABLE IF NOT EXISTS global_mcps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mcp_id INTEGER NOT NULL UNIQUE,
    is_enabled INTEGER DEFAULT 1,
    env_overrides TEXT,
    display_order INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (mcp_id) REFERENCES mcps(id) ON DELETE CASCADE
  );

  -- Commands (slash commands)
  CREATE TABLE IF NOT EXISTS commands (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT,
    content TEXT NOT NULL,
    allowed_tools TEXT,
    argument_hint TEXT,
    model TEXT,
    tags TEXT,
    source TEXT DEFAULT 'manual',
    source_path TEXT,
    is_favorite INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Skills
  CREATE TABLE IF NOT EXISTS skills (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT,
    content TEXT NOT NULL,
    allowed_tools TEXT,
    model TEXT,
    disable_model_invocation INTEGER DEFAULT 0,
    tags TEXT,
    source TEXT DEFAULT 'manual',
    source_path TEXT,
    is_favorite INTEGER DEFAULT 0,
    context TEXT,
    agent TEXT,
    hooks TEXT,
    paths TEXT,
    shell TEXT,
    once INTEGER,
    effort TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Subagents
  CREATE TABLE IF NOT EXISTS subagents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL,
    tools TEXT,
    model TEXT,
    permission_mode TEXT,
    skills TEXT,
    tags TEXT,
    source TEXT DEFAULT 'manual',
    source_path TEXT,
    is_favorite INTEGER DEFAULT 0,
    disallowed_tools TEXT,
    max_turns INTEGER,
    memory TEXT,
    background INTEGER,
    effort TEXT,
    isolation TEXT,
    hooks TEXT,
    mcp_servers TEXT,
    initial_prompt TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Project Skills
  CREATE TABLE IF NOT EXISTS project_skills (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    skill_id INTEGER NOT NULL,
    is_enabled INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (skill_id) REFERENCES skills(id) ON DELETE CASCADE,
    UNIQUE (project_id, skill_id)
  );

  -- Project Subagents
  CREATE TABLE IF NOT EXISTS project_subagents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    subagent_id INTEGER NOT NULL,
    is_enabled INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (subagent_id) REFERENCES subagents(id) ON DELETE CASCADE,
    UNIQUE (project_id, subagent_id)
  );

  -- Global Commands
  CREATE TABLE IF NOT EXISTS global_commands (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    command_id INTEGER NOT NULL UNIQUE,
    is_enabled INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (command_id) REFERENCES commands(id) ON DELETE CASCADE
  );

  -- Project Commands
  CREATE TABLE IF NOT EXISTS project_commands (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    command_id INTEGER NOT NULL,
    is_enabled INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (command_id) REFERENCES commands(id) ON DELETE CASCADE,
    UNIQUE (project_id, command_id)
  );

  -- Global Skills
  CREATE TABLE IF NOT EXISTS global_skills (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    skill_id INTEGER NOT NULL UNIQUE,
    is_enabled INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (skill_id) REFERENCES skills(id) ON DELETE CASCADE
  );

  -- Global Subagents
  CREATE TABLE IF NOT EXISTS global_subagents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subagent_id INTEGER NOT NULL UNIQUE,
    is_enabled INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (subagent_id) REFERENCES subagents(id) ON DELETE CASCADE
  );

  -- Hooks
  CREATE TABLE IF NOT EXISTS hooks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT,
    event_type TEXT NOT NULL,
    matcher TEXT,
    hook_type TEXT NOT NULL DEFAULT 'command',
    command TEXT,
    prompt TEXT,
    timeout INTEGER,
    url TEXT,
    headers TEXT,
    allowed_env_vars TEXT,
    if_condition TEXT,
    status_message TEXT,
    once INTEGER DEFAULT 0,
    async_mode INTEGER DEFAULT 0,
    shell TEXT,
    tags TEXT,
    source TEXT DEFAULT 'manual',
    is_template INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Project Hooks
  CREATE TABLE IF NOT EXISTS project_hooks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    hook_id INTEGER NOT NULL,
    is_enabled INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (hook_id) REFERENCES hooks(id) ON DELETE CASCADE,
    UNIQUE (project_id, hook_id)
  );

  -- Global Hooks
  CREATE TABLE IF NOT EXISTS global_hooks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    hook_id INTEGER NOT NULL UNIQUE,
    is_enabled INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (hook_id) REFERENCES hooks(id) ON DELETE CASCADE
  );

  -- Rules
  CREATE TABLE IF NOT EXISTS rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT,
    content TEXT NOT NULL,
    paths TEXT,
    tags TEXT,
    source TEXT DEFAULT 'manual',
    source_path TEXT,
    is_symlink INTEGER DEFAULT 0,
    symlink_target TEXT,
    is_favorite INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Global Rules
  CREATE TABLE IF NOT EXISTS global_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rule_id INTEGER NOT NULL UNIQUE,
    is_enabled INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (rule_id) REFERENCES rules(id) ON DELETE CASCADE
  );

  -- Project Rules
  CREATE TABLE IF NOT EXISTS project_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    rule_id INTEGER NOT NULL,
    is_enabled INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (rule_id) REFERENCES rules(id) ON DELETE CASCADE,
    UNIQUE (project_id, rule_id)
  );

  -- Repos / Marketplace
  CREATE TABLE IF NOT EXISTS repos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    owner TEXT,
    repo TEXT,
    repo_type TEXT NOT NULL DEFAULT 'readme_based',
    content_type TEXT NOT NULL DEFAULT 'mcp',
    github_url TEXT NOT NULL UNIQUE,
    description TEXT,
    is_default INTEGER DEFAULT 0,
    is_enabled INTEGER DEFAULT 1,
    last_fetched_at TEXT,
    etag TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Skill Files
  CREATE TABLE IF NOT EXISTS skill_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    skill_id INTEGER NOT NULL,
    file_type TEXT NOT NULL DEFAULT 'reference',
    name TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (skill_id) REFERENCES skills(id) ON DELETE CASCADE
  );

  -- App Settings
  CREATE TABLE IF NOT EXISTS app_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    github_token TEXT,
    enabled_editors TEXT DEFAULT '["claude_code"]',
    updated_at TEXT DEFAULT (datetime('now'))
  );

  INSERT OR IGNORE INTO app_settings (id) VALUES (1);

  -- Profiles
  CREATE TABLE IF NOT EXISTS profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT,
    icon TEXT,
    is_active INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Profile Items
  CREATE TABLE IF NOT EXISTS profile_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_id INTEGER NOT NULL,
    item_type TEXT NOT NULL,
    item_id INTEGER NOT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE,
    UNIQUE(profile_id, item_type, item_id)
  );

  -- Statuslines
  CREATE TABLE IF NOT EXISTS statuslines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT,
    statusline_type TEXT NOT NULL DEFAULT 'custom',
    package_name TEXT,
    install_command TEXT,
    run_command TEXT,
    raw_command TEXT,
    padding INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 0,
    segments_json TEXT,
    generated_script TEXT,
    icon TEXT,
    author TEXT,
    homepage_url TEXT,
    tags TEXT,
    source TEXT DEFAULT 'manual',
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Spinner Verbs
  CREATE TABLE IF NOT EXISTS spinner_verbs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    verb TEXT NOT NULL UNIQUE,
    is_enabled INTEGER DEFAULT 1,
    display_order INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  -- Spinner Verb Config
  CREATE TABLE IF NOT EXISTS spinner_verb_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    mode TEXT NOT NULL DEFAULT 'append',
    updated_at TEXT DEFAULT (datetime('now'))
  );

  INSERT OR IGNORE INTO spinner_verb_config (id, mode) VALUES (1, 'append');

  -- Sounds (custom)
  CREATE TABLE IF NOT EXISTS sounds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    path TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  );

  -- Keybindings (stored as serialised JSON blob)
  CREATE TABLE IF NOT EXISTS keybindings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    data TEXT NOT NULL DEFAULT '{"bindings":[]}',
    updated_at TEXT DEFAULT (datetime('now'))
  );

  INSERT OR IGNORE INTO keybindings (id, data) VALUES (1, '{"bindings":[]}');

  CREATE TABLE IF NOT EXISTS repo_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo_id INTEGER NOT NULL,
    item_type TEXT NOT NULL DEFAULT 'mcp',
    name TEXT NOT NULL,
    description TEXT,
    source_url TEXT,
    raw_content TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (repo_id) REFERENCES repos(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS gateway_mcps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mcp_id INTEGER NOT NULL UNIQUE,
    is_enabled INTEGER DEFAULT 1,
    auto_restart INTEGER DEFAULT 1,
    display_order INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (mcp_id) REFERENCES mcps(id) ON DELETE CASCADE
  );
`);

// MAINT-202: earlier web builds imported a settings.json statusLine as type
// "command", which activation rejects. Those rows hold a raw_command, so they
// are "raw" statuslines.
db.exec("UPDATE statuslines SET statusline_type = 'raw' WHERE statusline_type = 'command';");

export default db;
