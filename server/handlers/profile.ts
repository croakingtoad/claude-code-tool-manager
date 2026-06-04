/**
 * Profiles — stored in SQLite. Profile items reference MCPs, skills, commands, subagents, hooks.
 */
import db from "../db.ts";
import { now } from "../utils.ts";

function rowToProfile(row: Record<string, unknown>) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    icon: row.icon ?? null,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getProfileItems(profileId: number) {
  return (db.query("SELECT * FROM profile_items WHERE profile_id=? ORDER BY item_type, item_id ASC").all(profileId) as Record<string, unknown>[]).map((r) => ({
    id: r.id,
    profileId: r.profile_id,
    itemType: r.item_type,
    itemId: r.item_id,
    createdAt: r.created_at,
  }));
}

export function getAllProfiles() {
  return (db.query("SELECT * FROM profiles ORDER BY name ASC").all() as Record<string, unknown>[]).map(rowToProfile);
}

export function getProfile(args: { id: number }) {
  const row = db.query("SELECT * FROM profiles WHERE id=?").get(args.id) as Record<string, unknown> | null;
  if (!row) throw new Error(`Profile id=${args.id} not found`);
  return { ...rowToProfile(row), items: getProfileItems(args.id) };
}

export function createProfile(args: { name: string; description?: string | null; icon?: string | null }) {
  const result = db.prepare("INSERT INTO profiles (name, description, icon) VALUES (?, ?, ?)").run(
    args.name, args.description ?? null, args.icon ?? null
  );
  return rowToProfile(db.query("SELECT * FROM profiles WHERE id=?").get(result.lastInsertRowid as number) as Record<string, unknown>);
}

export function updateProfile(args: { id: number; name?: string; description?: string | null; icon?: string | null }) {
  const existing = db.query("SELECT * FROM profiles WHERE id=?").get(args.id) as Record<string, unknown>;
  if (!existing) throw new Error(`Profile id=${args.id} not found`);

  db.prepare("UPDATE profiles SET name=?, description=?, icon=?, updated_at=? WHERE id=?").run(
    args.name ?? existing.name,
    "description" in args ? (args.description ?? null) : existing.description,
    "icon" in args ? (args.icon ?? null) : existing.icon,
    now(),
    args.id,
  );
  return rowToProfile(db.query("SELECT * FROM profiles WHERE id=?").get(args.id) as Record<string, unknown>);
}

export function deleteProfile(args: { id: number }) {
  db.prepare("DELETE FROM profiles WHERE id=?").run(args.id);
}

export function addProfileItem(args: { profileId: number; itemType: string; itemId: number }) {
  db.prepare("INSERT OR IGNORE INTO profile_items (profile_id, item_type, item_id) VALUES (?, ?, ?)").run(
    args.profileId, args.itemType, args.itemId
  );
  return getProfile({ id: args.profileId });
}

export function removeProfileItem(args: { profileId: number; itemType: string; itemId: number }) {
  db.prepare("DELETE FROM profile_items WHERE profile_id=? AND item_type=? AND item_id=?").run(
    args.profileId, args.itemType, args.itemId
  );
}

export function captureProfileFromCurrent(args: { profileId: number }) {
  // Snapshot current global MCPs, skills, commands, subagents, hooks into the profile
  const globalMcps = db.query("SELECT mcp_id FROM global_mcps WHERE is_enabled=1").all() as { mcp_id: number }[];
  const globalSkills = db.query("SELECT skill_id FROM global_skills WHERE is_enabled=1").all() as { skill_id: number }[];
  const globalCommands = db.query("SELECT command_id FROM global_commands WHERE is_enabled=1").all() as { command_id: number }[];
  const globalSubagents = db.query("SELECT subagent_id FROM global_subagents WHERE is_enabled=1").all() as { subagent_id: number }[];
  const globalHooks = db.query("SELECT hook_id FROM global_hooks WHERE is_enabled=1").all() as { hook_id: number }[];

  // Clear existing items for this profile
  db.prepare("DELETE FROM profile_items WHERE profile_id=?").run(args.profileId);

  for (const r of globalMcps) {
    db.prepare("INSERT OR IGNORE INTO profile_items (profile_id, item_type, item_id) VALUES (?, 'mcp', ?)").run(args.profileId, r.mcp_id);
  }
  for (const r of globalSkills) {
    db.prepare("INSERT OR IGNORE INTO profile_items (profile_id, item_type, item_id) VALUES (?, 'skill', ?)").run(args.profileId, r.skill_id);
  }
  for (const r of globalCommands) {
    db.prepare("INSERT OR IGNORE INTO profile_items (profile_id, item_type, item_id) VALUES (?, 'command', ?)").run(args.profileId, r.command_id);
  }
  for (const r of globalSubagents) {
    db.prepare("INSERT OR IGNORE INTO profile_items (profile_id, item_type, item_id) VALUES (?, 'subagent', ?)").run(args.profileId, r.subagent_id);
  }
  for (const r of globalHooks) {
    db.prepare("INSERT OR IGNORE INTO profile_items (profile_id, item_type, item_id) VALUES (?, 'hook', ?)").run(args.profileId, r.hook_id);
  }

  return getProfile({ id: args.profileId });
}

export function activateProfile(args: { id: number }) {
  // Deactivate all profiles, activate target
  db.prepare("UPDATE profiles SET is_active=0, updated_at=?").run(now());
  db.prepare("UPDATE profiles SET is_active=1, updated_at=? WHERE id=?").run(now(), args.id);

  // Replace global assignments with profile items
  const items = getProfileItems(args.id);

  db.prepare("DELETE FROM global_mcps").run();
  db.prepare("DELETE FROM global_skills").run();
  db.prepare("DELETE FROM global_commands").run();
  db.prepare("DELETE FROM global_subagents").run();
  db.prepare("DELETE FROM global_hooks").run();

  for (const item of items) {
    if (item.itemType === "mcp") db.prepare("INSERT OR IGNORE INTO global_mcps (mcp_id) VALUES (?)").run(item.itemId);
    if (item.itemType === "skill") db.prepare("INSERT OR IGNORE INTO global_skills (skill_id) VALUES (?)").run(item.itemId);
    if (item.itemType === "command") db.prepare("INSERT OR IGNORE INTO global_commands (command_id) VALUES (?)").run(item.itemId);
    if (item.itemType === "subagent") db.prepare("INSERT OR IGNORE INTO global_subagents (subagent_id) VALUES (?)").run(item.itemId);
    if (item.itemType === "hook") db.prepare("INSERT OR IGNORE INTO global_hooks (hook_id) VALUES (?)").run(item.itemId);
  }
}
