/**
 * Statuslines — stored in SQLite; active statusline synced to settings.
 */
import db from "../db.ts";
import { parseJsonArray, now } from "../utils.ts";
import { join } from "node:path";
import { homedir } from "node:os";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import {
  generateScriptFromSegmentsWithTheme,
  parseSegmentsPayload,
  pythonCommand,
  writeStatuslineScript,
} from "../statusline-script.ts";

// Resolved per call from HOME: Bun's os.homedir() ignores later changes to process.env.HOME.
const claudeDir = () => join(process.env.HOME || homedir(), ".claude");
const settingsPath = () => join(claudeDir(), "settings.json");

function rowToStatusLine(row: Record<string, unknown>) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    statuslineType: row.statusline_type,
    packageName: row.package_name ?? null,
    installCommand: row.install_command ?? null,
    runCommand: row.run_command ?? null,
    rawCommand: row.raw_command ?? null,
    padding: row.padding ?? 0,
    isActive: Boolean(row.is_active),
    segmentsJson: row.segments_json ?? null,
    generatedScript: row.generated_script ?? null,
    icon: row.icon ?? null,
    author: row.author ?? null,
    homepageUrl: row.homepage_url ?? null,
    tags: parseJsonArray(row.tags as string | null),
    source: row.source ?? "manual",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

type StatusLine = ReturnType<typeof rowToStatusLine>;

/**
 * The command Claude Code should run for a statusline (upstream activate_statusline):
 * - custom:  generate the Python script from segments_json, write it to
 *            <claude dir>/statusline.py, store it as generated_script, run it with python;
 * - premade: run_command; raw: raw_command (an error when missing);
 * - any other type is an error.
 * Throws before touching settings or the script when the command cannot be resolved.
 */
function resolveStatuslineCommand(sl: StatusLine): string {
  switch (sl.statuslineType) {
    case "custom": {
      const payload = parseSegmentsPayload(sl.segmentsJson as string | null);
      const script = generateScriptFromSegmentsWithTheme(payload.segments, payload.theme);
      const scriptPath = writeStatuslineScript(claudeDir(), script);
      db.prepare("UPDATE statuslines SET generated_script=? WHERE id=?").run(script, sl.id as number);
      return `${pythonCommand()} ${scriptPath}`;
    }
    case "premade":
      if (sl.runCommand == null) throw new Error("Premade statusline has no run_command");
      return sl.runCommand as string;
    case "raw":
      if (sl.rawCommand == null) throw new Error("Raw statusline has no raw_command");
      return sl.rawCommand as string;
    default:
      throw new Error(`Unknown statusline type: ${sl.statuslineType}`);
  }
}

/**
 * Point settings.json at the active statusline (null removes statusLine), keeping every other setting.
 * settings.json is read strictly first: an unparseable file throws before the script, the DB or the
 * file itself is touched.
 */
function syncActiveStatuslineToSettings(statusline: StatusLine | null) {
  const settings = readSettingsStrict();
  const command = statusline ? resolveStatuslineCommand(statusline) : null;
  const padding = statusline ? Number(statusline.padding) || 0 : 0;

  // Claude Code reads `statusLine` (camelCase). Earlier CCTM builds wrote a
  // lowercase `statusline` key that Claude Code ignores; drop it on every sync.
  delete settings.statusline;

  if (command !== null) {
    // Same shape as upstream statusline_writer.rs: { type, command, padding? }
    const config: Record<string, unknown> = { type: "command", command };
    if (padding > 0) config.padding = padding;
    settings.statusLine = config;
  } else {
    delete settings.statusLine;
  }

  writeSettings(settings);
}

const getRow = (id: number) => db.query("SELECT * FROM statuslines WHERE id=?").get(id) as Record<string, unknown> | null;

function seedStatuslineFromSettings() {
  if (!existsSync(settingsPath())) return;
  try {
    const settings = JSON.parse(readFileSync(settingsPath(), "utf8"));
    const sl = settings.statusLine ?? settings.statusline;
    if (!sl) return;
    // statusLine is either a command string or { type, command } object
    const rawCommand = typeof sl === "string" ? sl : (sl.command ?? JSON.stringify(sl));
    const existing = db.query("SELECT id FROM statuslines WHERE raw_command=?").get(rawCommand);
    if (existing) return;
    db.prepare(`
      INSERT INTO statuslines (name, statusline_type, raw_command, is_active, source)
      VALUES (?, 'raw', ?, 1, 'settings_json')
    `).run("Active Statusline", rawCommand);
  } catch { /* malformed settings.json */ }
}

export function getAllStatuslines() {
  const count = (db.query("SELECT COUNT(*) as c FROM statuslines").get() as { c: number }).c;
  if (count === 0) seedStatuslineFromSettings();
  return (db.query("SELECT * FROM statuslines ORDER BY name ASC").all() as Record<string, unknown>[]).map(rowToStatusLine);
}

export function getStatusline(args: { id: number }) {
  const row = db.query("SELECT * FROM statuslines WHERE id=?").get(args.id) as Record<string, unknown> | null;
  return row ? rowToStatusLine(row) : null;
}

export function createStatusline(args: {
  name: string;
  description?: string | null;
  statuslineType?: string;
  packageName?: string | null;
  installCommand?: string | null;
  runCommand?: string | null;
  rawCommand?: string | null;
  padding?: number;
  segmentsJson?: string | null;
  generatedScript?: string | null;
  icon?: string | null;
  author?: string | null;
  homepageUrl?: string | null;
  tags?: string[] | null;
}) {
  const result = db.prepare(`
    INSERT INTO statuslines (name, description, statusline_type, package_name, install_command,
                             run_command, raw_command, padding, segments_json, generated_script,
                             icon, author, homepage_url, tags)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    args.name,
    args.description ?? null,
    args.statuslineType ?? "custom",
    args.packageName ?? null,
    args.installCommand ?? null,
    args.runCommand ?? null,
    args.rawCommand ?? null,
    args.padding ?? 0,
    args.segmentsJson ?? null,
    args.generatedScript ?? null,
    args.icon ?? null,
    args.author ?? null,
    args.homepageUrl ?? null,
    args.tags ? JSON.stringify(args.tags) : null,
  );
  return rowToStatusLine(db.query("SELECT * FROM statuslines WHERE id=?").get(result.lastInsertRowid as number) as Record<string, unknown>);
}

export function updateStatusline(args: { id: number } & Partial<Parameters<typeof createStatusline>[0]>) {
  const existing = getRow(args.id);
  if (!existing) throw new Error(`Statusline id=${args.id} not found`);

  // One transaction: if the edited active statusline cannot be resolved, the edit is rolled back
  // and settings.json is left alone.
  return db.transaction(() => {
    db.prepare(`
      UPDATE statuslines SET name=?, description=?, statusline_type=?, package_name=?, install_command=?,
                             run_command=?, raw_command=?, padding=?, segments_json=?, generated_script=?,
                             icon=?, author=?, homepage_url=?, tags=?, updated_at=?
      WHERE id=?
    `).run(
      args.name ?? existing.name,
      "description" in args ? (args.description ?? null) : existing.description,
      args.statuslineType ?? existing.statusline_type,
      "packageName" in args ? (args.packageName ?? null) : existing.package_name,
      "installCommand" in args ? (args.installCommand ?? null) : existing.install_command,
      "runCommand" in args ? (args.runCommand ?? null) : existing.run_command,
      "rawCommand" in args ? (args.rawCommand ?? null) : existing.raw_command,
      args.padding ?? existing.padding,
      "segmentsJson" in args ? (args.segmentsJson ?? null) : existing.segments_json,
      "generatedScript" in args ? (args.generatedScript ?? null) : existing.generated_script,
      "icon" in args ? (args.icon ?? null) : existing.icon,
      "author" in args ? (args.author ?? null) : existing.author,
      "homepageUrl" in args ? (args.homepageUrl ?? null) : existing.homepage_url,
      "tags" in args ? (args.tags ? JSON.stringify(args.tags) : null) : existing.tags,
      now(),
      args.id,
    );

    const updated = rowToStatusLine(getRow(args.id)!);
    if (!updated.isActive) return updated;
    syncActiveStatuslineToSettings(updated);
    return rowToStatusLine(getRow(args.id)!);
  })();
}

export function deleteStatusline(args: { id: number }) {
  const row = db.query("SELECT is_active FROM statuslines WHERE id=?").get(args.id) as { is_active: number } | null;
  if (row?.is_active) syncActiveStatuslineToSettings(null);
  db.prepare("DELETE FROM statuslines WHERE id=?").run(args.id);
}

export function activateStatusline(args: { id: number }) {
  const row = getRow(args.id);
  if (!row) throw new Error("StatusLine not found");
  return db.transaction(() => {
    // Resolve and write settings first: an error leaves the previous active statusline in place.
    syncActiveStatuslineToSettings(rowToStatusLine(row));
    db.prepare("UPDATE statuslines SET is_active=0, updated_at=? WHERE is_active=1").run(now());
    db.prepare("UPDATE statuslines SET is_active=1, updated_at=? WHERE id=?").run(now(), args.id);
    return rowToStatusLine(getRow(args.id)!);
  })();
}

export function deactivateStatusline() {
  syncActiveStatuslineToSettings(null);
  db.prepare("UPDATE statuslines SET is_active=0, updated_at=?").run(now());
}

export function getStatuslineGallery() {
  // Return built-in gallery entries (premade statuslines)
  return [
    {
      id: "starship",
      name: "Starship",
      description: "Cross-shell prompt built in Rust",
      icon: "🚀",
      author: "starship.rs",
      homepageUrl: "https://starship.rs",
      installCommand: "curl -sS https://starship.rs/install.sh | sh",
      runCommand: "starship prompt",
      tags: ["popular", "cross-shell"],
    },
    {
      id: "oh-my-posh",
      name: "Oh My Posh",
      description: "A prompt theme engine for any shell",
      icon: "🦄",
      author: "jan-de-vos.be",
      homepageUrl: "https://ohmyposh.dev",
      installCommand: "winget install JanDeDobbeleer.OhMyPosh",
      runCommand: "oh-my-posh init",
      tags: ["popular", "cross-shell"],
    },
  ];
}

// ─── Spinner Verbs ────────────────────────────────────────────────────────────

export function getAllSpinnerVerbs() {
  const verbs = db.query("SELECT * FROM spinner_verbs ORDER BY display_order ASC, verb ASC").all() as Record<string, unknown>[];
  const cfg = db.query("SELECT mode FROM spinner_verb_config WHERE id=1").get() as { mode: string } | null;
  return {
    mode: cfg?.mode ?? "append",
    verbs: verbs.map((v) => ({
      id: v.id,
      verb: v.verb,
      isEnabled: Boolean(v.is_enabled),
      displayOrder: v.display_order,
      createdAt: v.created_at,
      updatedAt: v.updated_at,
    })),
  };
}

function requireVerb(verb: string | undefined): string {
  const trimmed = (verb ?? "").trim();
  if (!trimmed) throw Object.assign(new Error("Spinner verb must not be empty"), { status: 400 });
  return trimmed;
}

// HTTP bodies are untyped, so a string "false" or a number could arrive here;
// accept only a real boolean (or null/undefined for "not given").
function optionalBool(value: unknown): boolean | undefined {
  if (value == null) return undefined;
  if (typeof value === "boolean") return value;
  throw Object.assign(new Error("isEnabled must be true or false"), { status: 400 });
}

export function createSpinnerVerb(args: { verb: string; isEnabled?: boolean | null }) {
  const verb = requireVerb(args.verb);
  const isEnabled = optionalBool(args.isEnabled);
  const count = (db.query("SELECT COUNT(*) as c FROM spinner_verbs").get() as { c: number }).c;
  const result = db.prepare("INSERT INTO spinner_verbs (verb, is_enabled, display_order) VALUES (?, ?, ?)").run(
    verb, isEnabled === false ? 0 : 1, count
  );
  return db.query("SELECT * FROM spinner_verbs WHERE id=?").get(result.lastInsertRowid as number);
}

export function updateSpinnerVerb(args: { id: number; verb?: string | null; isEnabled?: boolean | null }) {
  const verb = args.verb == null ? undefined : requireVerb(args.verb);
  const isEnabled = optionalBool(args.isEnabled);
  const existing = db.query("SELECT * FROM spinner_verbs WHERE id=?").get(args.id) as Record<string, unknown>;
  if (!existing) throw new Error(`SpinnerVerb id=${args.id} not found`);
  db.prepare("UPDATE spinner_verbs SET verb=?, is_enabled=?, updated_at=? WHERE id=?").run(
    verb ?? existing.verb,
    isEnabled === undefined ? existing.is_enabled : (isEnabled ? 1 : 0),
    now(),
    args.id,
  );
  return db.query("SELECT * FROM spinner_verbs WHERE id=?").get(args.id);
}

export function deleteSpinnerVerb(args: { id: number }) {
  db.prepare("DELETE FROM spinner_verbs WHERE id=?").run(args.id);
}

export function reorderSpinnerVerbs(args: { ids: number[] }) {
  const stmt = db.prepare("UPDATE spinner_verbs SET display_order=?, updated_at=? WHERE id=?");
  for (let i = 0; i < args.ids.length; i++) {
    stmt.run(i, now(), args.ids[i]);
  }
}

export function setSpinnerVerbMode(args: { mode: string }) {
  db.prepare("UPDATE spinner_verb_config SET mode=?, updated_at=? WHERE id=1").run(args.mode, now());
}

/** Read ~/.claude/settings.json. Missing file → {}. Unparseable file → throw, so a sync never overwrites it. */
function readSettingsStrict(): Record<string, unknown> {
  const SETTINGS_PATH = settingsPath();
  if (!existsSync(SETTINGS_PATH)) return {};
  const text = readFileSync(SETTINGS_PATH, "utf-8");
  if (!text.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`Failed to parse ${SETTINGS_PATH}: ${err instanceof Error ? err.message : String(err)}. Refusing to overwrite it.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${SETTINGS_PATH} is not a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

/**
 * Port of upstream sync_spinner_verbs_from_db: write the enabled verbs (display order)
 * and the mode to settings.spinnerVerbs, or remove the key when none are enabled.
 * Every other key in settings.json is kept. Errors propagate so the endpoint fails.
 */
export function syncSpinnerVerbs() {
  const { mode, verbs } = getAllSpinnerVerbs();
  const enabled = verbs
    .filter((v) => v.isEnabled && typeof v.verb === "string" && v.verb.trim() !== "")
    .map((v) => v.verb as string);

  const settings = readSettingsStrict();
  if (enabled.length > 0) {
    settings.spinnerVerbs = { mode, verbs: enabled };
  } else {
    delete settings.spinnerVerbs;
  }

  writeSettings(settings);
}

/** Port of upstream read_current_spinner_verbs_config: settings.spinnerVerbs or null. */
export function readCurrentSpinnerVerbsConfig() {
  return readSettingsStrict().spinnerVerbs ?? null;
}

/** Write ~/.claude/settings.json, keeping the file's existing permissions. */
function writeSettings(settings: Record<string, unknown>) {
  const path = settingsPath();
  mkdirSync(claudeDir(), { recursive: true });
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o600;
  writeFileSync(path, JSON.stringify(settings, null, 2) + "\n", { encoding: "utf-8", mode });
  chmodSync(path, mode);
}
