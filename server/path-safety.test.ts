import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, rmSync, existsSync, readdirSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import { join, sep } from "node:path";

// SOUNDS_DIR and SKILLS_DIR come from os.homedir() at import time. server/test-preload.ts mocks
// node:os so homedir() is one temp dir for the whole run (and removes it, and closes nothing).
// The real ~/.claude/sounds and ~/.claude/skills are never written.
const home = os.homedir();

const soundsDir = join(home, ".claude", "sounds");
const skillsDir = join(home, ".claude", "skills");

let sound: typeof import("./handlers/sound");
let skill: typeof import("./handlers/skill");
let db: typeof import("./db").default;

function expect400(fn: () => unknown) {
  let err: unknown;
  try {
    fn();
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(Error);
  expect((err as { status?: number }).status).toBe(400);
}

const listing = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : []);
const skillRows = () => (db.query("SELECT COUNT(*) AS c FROM skills").get() as { c: number }).c;

beforeAll(async () => {
  if (!home.startsWith(os.tmpdir())) throw new Error(`refusing: home ${home} is not a temp dir`);
  const dbModule = await import("./db");
  if (!dbModule.DB_PATH.startsWith(home)) throw new Error(`refusing to test against ${dbModule.DB_PATH}`);
  db = dbModule.default;
  sound = await import("./handlers/sound");
  skill = await import("./handlers/skill");
  if (sound.getSoundsDirectory() !== soundsDir) throw new Error(`refusing: sounds dir is ${sound.getSoundsDirectory()}`);
  // Prove SKILLS_DIR is the temp one with a read-only scan of a probe skill.
  mkdirSync(join(skillsDir, "probe"), { recursive: true });
  writeFileSync(join(skillsDir, "probe", "SKILL.md"), "probe");
  skill.scanSkillsFromFilesystem();
  const paths = (db.query("SELECT source_path FROM skills WHERE name = 'probe'").all() as { source_path: string }[]).map((r) => r.source_path);
  if (paths.length === 0 || !paths.every((p) => p.startsWith(skillsDir + sep))) {
    throw new Error(`refusing: skills dir is not under ${home}: ${paths.join(", ")}`);
  }
});

// The preload owns home and the DB: remove only what this file made.
afterAll(() => {
  for (const d of [soundsDir, skillsDir, join(home, ".claude", "outside"), join(home, "keep.wav")]) rmSync(d, { recursive: true, force: true });
});

describe("uploadCustomSound", () => {
  test.each(["../../x", "a/b", "/tmp/x", ".hidden", "x.sh", "..", "a..b", "", "a\\b", "a\0b"])(
    "rejects %p with status 400 and writes nothing",
    (name) => {
      const sentinel = join(home, "x");
      const tmpX = existsSync("/tmp/x");
      const before = listing(soundsDir);
      expect400(() => sound.uploadCustomSound({ name, data: [1, 2, 3] }));
      expect(listing(soundsDir)).toEqual(before);
      expect(existsSync(sentinel)).toBe(false);
      expect(existsSync(join(home, "x.wav"))).toBe(false);
      expect(existsSync("/tmp/x")).toBe(tmpX);
    },
  );

  test.each([
    ["ding", "ding.wav"],
    ["ding.mp3", "ding.mp3"],
    ["Chime.WAV", "Chime.WAV"],
  ])("writes %p inside the sounds dir as %p", (name, filename) => {
    const res = sound.uploadCustomSound({ name, data: [1, 2, 3] });
    expect(res.path).toBe(join(soundsDir, filename));
    expect(existsSync(join(soundsDir, filename))).toBe(true);
  });
});

describe("deleteCustomSound", () => {
  test("rejects a traversal name and removes nothing", () => {
    const outside = join(home, "keep.wav");
    writeFileSync(outside, "x");
    const before = listing(soundsDir);
    expect400(() => sound.deleteCustomSound({ name: "../keep" }));
    expect(existsSync(outside)).toBe(true);
    expect(listing(soundsDir)).toEqual(before);
  });

  test("deletes a valid name by prefix", () => {
    sound.uploadCustomSound({ name: "bye", data: [1] });
    sound.deleteCustomSound({ name: "bye" });
    expect(existsSync(join(soundsDir, "bye.wav"))).toBe(false);
  });
});

describe("createSkill", () => {
  test.each(["../evil", "a/b", "/tmp/evil", ".hidden", ".."])("rejects %p with 400, no row and no dir", (name) => {
    const rows = skillRows();
    const before = listing(skillsDir);
    expect400(() => skill.createSkill({ name, content: "x" }));
    expect(skillRows()).toBe(rows);
    expect(listing(skillsDir)).toEqual(before);
    expect(existsSync(join(home, ".claude", "evil"))).toBe(false);
  });

  test("creates SKILL.md inside the skills dir for a normal name", () => {
    const s = skill.createSkill({ name: "my-skill", content: "hello" });
    expect(s.sourcePath).toBe(join(skillsDir, "my-skill", "SKILL.md"));
    expect(existsSync(join(skillsDir, "my-skill", "SKILL.md"))).toBe(true);
  });
});

describe("updateSkill", () => {
  test("rejects a traversal rename with 400 and leaves the row unchanged", () => {
    const s = skill.createSkill({ name: "renamable", content: "x" });
    const before = db.query("SELECT * FROM skills WHERE id=?").get(s.id as number);
    expect400(() => skill.updateSkill({ id: s.id as number, name: "../evil" }));
    expect(db.query("SELECT * FROM skills WHERE id=?").get(s.id as number)).toEqual(before);
    expect(existsSync(join(home, ".claude", "evil"))).toBe(false);
  });
});

describe("deleteSkill", () => {
  test("does not remove anything outside the skills dir for an unsafe stored name", () => {
    const sentinel = join(home, ".claude", "outside");
    mkdirSync(sentinel, { recursive: true });
    writeFileSync(join(sentinel, "keep"), "x");
    const s = skill.createSkill({ name: "victim", content: "x" });
    db.prepare("UPDATE skills SET name=? WHERE id=?").run("../outside", s.id as number);
    skill.deleteSkill({ id: s.id as number });
    expect(existsSync(join(sentinel, "keep"))).toBe(true);
    expect(db.query("SELECT id FROM skills WHERE id=?").get(s.id as number)).toBeNull();
  });

  test("removes the skill dir for a normal name", () => {
    const s = skill.createSkill({ name: "goner", content: "x" });
    skill.deleteSkill({ id: s.id as number });
    expect(existsSync(join(skillsDir, "goner"))).toBe(false);
  });
});
