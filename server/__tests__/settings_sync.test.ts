/**
 * Tests for the statusline and spinner-verb writers in ~/.claude/settings.json
 * (MAINT-190, MAINT-191). Run with: bun test server
 * Uses a temp HOME and a temp SQLite DB, so no real config is touched.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const tmp = mkdtempSync(join(tmpdir(), "cctm-settings-sync-"));
const HOME = join(tmp, "home");
mkdirSync(join(HOME, ".claude"), { recursive: true });
process.env.HOME = HOME;
process.env.CCTM_DB_PATH ??= join(tmp, "test.db"); // set by server/test-preload.ts under bun test

const { default: db } = await import("../db.ts");
const statusline = await import("../handlers/statusline.ts");

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const SETTINGS = join(HOME, ".claude", "settings.json");
const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));

function createStatusline(raw: string | null, padding = 0): number {
  const sl = statusline.createStatusline({ name: `sl-${Math.random()}`, statuslineType: "raw", rawCommand: raw, padding });
  return sl.id as number;
}

beforeEach(() => {
  for (const t of ["statuslines", "spinner_verbs"]) db.prepare(`DELETE FROM ${t}`).run();
  db.prepare("UPDATE spinner_verb_config SET mode='append' WHERE id=1").run();
  writeFileSync(SETTINGS, JSON.stringify({ model: "opus", hooks: { Stop: [] }, statusline: "stray" }, null, 2));
  chmodSync(SETTINGS, 0o600);
});

describe("statusline → settings.json", () => {
  test("activate writes statusLine in upstream shape, drops the lowercase key, keeps other keys", () => {
    statusline.activateStatusline({ id: createStatusline("echo hi", 2) });
    const s = readJson(SETTINGS);
    expect(s.statusLine).toEqual({ type: "command", command: "echo hi", padding: 2 });
    expect("statusline" in s).toBe(false);
    expect(s.model).toBe("opus");
    expect(s.hooks).toEqual({ Stop: [] });
    expect(statSync(SETTINGS).mode & 0o777).toBe(0o600);
  });

  test("deactivate removes statusLine", () => {
    statusline.activateStatusline({ id: createStatusline("echo hi") });
    statusline.deactivateStatusline();
    const s = readJson(SETTINGS);
    expect("statusLine" in s).toBe(false);
    expect("statusline" in s).toBe(false);
    expect(s.model).toBe("opus");
  });

  test("an unparseable settings.json is an error, is left untouched, and the statusline stays inactive", () => {
    const id = createStatusline("echo hi");
    writeFileSync(SETTINGS, "{broken");
    expect(() => statusline.activateStatusline({ id })).toThrow(/Refusing to overwrite/);
    expect(readFileSync(SETTINGS, "utf8")).toBe("{broken");
    expect(statusline.getStatusline({ id })?.isActive).toBe(false);
  });
});

describe("spinner verbs → settings.json", () => {
  test("sync writes enabled verbs with the mode; none enabled removes the key", () => {
    statusline.createSpinnerVerb({ verb: "Brewing" });
    statusline.createSpinnerVerb({ verb: "Pondering" });
    statusline.setSpinnerVerbMode({ mode: "replace" });
    statusline.syncSpinnerVerbs();
    expect(readJson(SETTINGS).spinnerVerbs).toEqual({ mode: "replace", verbs: ["Brewing", "Pondering"] });
    expect(statusline.readCurrentSpinnerVerbsConfig()).toEqual({ mode: "replace", verbs: ["Brewing", "Pondering"] });

    db.prepare("UPDATE spinner_verbs SET is_enabled=0").run();
    statusline.syncSpinnerVerbs();
    expect("spinnerVerbs" in readJson(SETTINGS)).toBe(false);
    expect(readJson(SETTINGS).model).toBe("opus");
  });
});
