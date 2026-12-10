import { beforeAll, describe, expect, mock, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import { join } from "node:path";

// USER_SETTINGS_PATH is computed from homedir() at import time, and misc.ts opens the DB on import.
// Mock node:os and point CCTM_DB_PATH at a temp dir so the real ~/.claude is never touched.
const home = mkdtempSync(join(os.tmpdir(), "cctm-settings-json-"));
process.env.HOME = home;
process.env.CCTM_DB_PATH = join(home, "cctm-app.db");
mock.module("node:os", () => ({ ...os, homedir: () => home }));
const project = join(home, "proj");
const userPath = join(home, ".claude", "settings.json");
const projectPath = join(project, ".claude", "settings.json");
mkdirSync(join(home, ".claude"), { recursive: true });
mkdirSync(join(project, ".claude"), { recursive: true });

let cs: typeof import("./handlers/claude_settings");
let misc: typeof import("./handlers/misc");
beforeAll(async () => {
  expect((await import("node:os")).homedir()).toBe(home);
  cs = await import("./handlers/claude_settings");
  misc = await import("./handlers/misc");
});

// Each writer, for the user file (no project) and for the project file.
const writers = (pp?: string) => ({
  saveClaudeSettings: () =>
    cs.saveClaudeSettings({ scope: pp ? "project" : "user", projectPath: pp, settings: { model: "opus" } }),
  setAdditionalDirectories: () => cs.setAdditionalDirectories({ projectPath: pp, directories: ["/x"] }),
  setDefaultMode: () => cs.setDefaultMode({ projectPath: pp, mode: "plan" }),
  addPermissionRule: () => cs.addPermissionRule({ projectPath: pp, category: "allow", rule: "Bash(ls)" }),
  setPermissionRules: () => misc.setPermissionRules({ projectPath: pp, allow: ["Read"], deny: [] }),
});

const scopes = { user: [userPath, undefined], project: [projectPath, project] } as const;

describe("refuses to overwrite an unparseable settings file", () => {
  const bad = { truncated: '{"model": "x", "env": {', array: "[1]" };
  for (const [scope, [path, pp]] of Object.entries(scopes)) {
    for (const [kind, content] of Object.entries(bad)) {
      for (const [name, write] of Object.entries(writers(pp))) {
        test(`${name} (${scope}) with ${kind}`, () => {
          writeFileSync(path, content);
          expect(write).toThrow(/refusing to overwrite/);
          expect(readFileSync(path, "utf-8")).toBe(content);
        });
      }
    }
  }
});

describe("valid settings file keeps other keys", () => {
  const seed = { env: { A: "1" }, hooks: { Stop: [] }, permissions: { allow: ["Read"], ask: ["Edit"] } };
  const expected: Record<string, (s: Record<string, unknown>) => void> = {
    saveClaudeSettings: (s) => expect(s.model).toBe("opus"),
    setAdditionalDirectories: (s) =>
      expect(s.permissions).toEqual({ allow: ["Read"], ask: ["Edit"], additionalDirectories: ["/x"] }),
    setDefaultMode: (s) => expect(s.defaultMode).toBe("plan"),
    addPermissionRule: (s) => expect(s.permissions).toEqual({ allow: ["Read", "Bash(ls)"], ask: ["Edit"] }),
    setPermissionRules: (s) => expect(s.permissions).toEqual({ allow: ["Read"], deny: [], ask: ["Edit"] }),
  };
  for (const [scope, [path, pp]] of Object.entries(scopes)) {
    for (const [name, write] of Object.entries(writers(pp))) {
      test(`${name} (${scope})`, () => {
        writeFileSync(path, JSON.stringify(seed));
        write();
        const s = JSON.parse(readFileSync(path, "utf-8"));
        expect(s.env).toEqual(seed.env);
        expect(s.hooks).toEqual(seed.hooks);
        expected[name](s);
      });
    }
  }

  test("an empty file is treated as no settings", () => {
    writeFileSync(projectPath, "");
    cs.setDefaultMode({ projectPath: project, mode: "plan" });
    expect(JSON.parse(readFileSync(projectPath, "utf-8"))).toEqual({ defaultMode: "plan" });
  });
});
