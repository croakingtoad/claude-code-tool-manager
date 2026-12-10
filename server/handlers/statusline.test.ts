/**
 * Handler tests for statusline activation (MAINT-194).
 *
 * db.ts opens its database and creates ~/.claude on import, and Bun resolves
 * os.homedir() once per process, so each scenario runs in a child `bun`
 * process whose HOME and CCTM_DB_PATH point at a fresh temp dir. The real
 * ~/.claude is never touched.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HANDLER = fileURLToPath(new URL("./statusline.ts", import.meta.url));
const homes: string[] = [];

afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), "cctm-statusline-"));
  homes.push(home);
  return home;
}

/**
 * Run `body` (an async function body with `sl` = the handler module) in a child
 * bun process with HOME=home. Returns what the body returns, or { error } if it throws.
 */
function run(home: string, body: string): any {
  const script = `
    const sl = await import(${JSON.stringify(HANDLER)});
    let out;
    try { out = await (async () => { ${body} })(); } catch (e) { out = { error: e instanceof Error ? e.message : String(e) }; }
    console.log("__RESULT__" + JSON.stringify(out ?? null));
  `;
  const proc = spawnSync(process.execPath, ["-e", script], {
    env: { ...process.env, HOME: home, USERPROFILE: home, CCTM_DB_PATH: join(home, "test.db") },
    encoding: "utf-8",
  });
  const line = proc.stdout.split("\n").find((l) => l.startsWith("__RESULT__"));
  if (!line) throw new Error(`child failed (exit ${proc.status}): ${proc.stderr}\n${proc.stdout}`);
  return JSON.parse(line.slice("__RESULT__".length));
}

const settingsOf = (home: string) => JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf-8"));

function writeSettings(home: string, settings: unknown) {
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify(settings, null, 2));
}

const SEGMENTS = JSON.stringify({
  theme: "powerline",
  segments: [
    { id: "a", type: "model", enabled: true, position: 0, color: "white", bgColor: "blue" },
    { id: "b", type: "cost", enabled: true, position: 1, format: "$0.00" },
  ],
});

const create = (fields: Record<string, unknown>) => `return sl.createStatusline(${JSON.stringify(fields)});`;

describe("activateStatusline", () => {
  test("custom: writes statusline.py, generated_script and statusLine = python3 <path>", () => {
    const home = tempHome();
    writeSettings(home, { theme: "dark", statusline: { legacy: true } });
    const r = run(home, `
      const c = sl.createStatusline({ name: "Mine", statuslineType: "custom", segmentsJson: ${JSON.stringify(SEGMENTS)}, padding: 2 });
      const a = sl.activateStatusline({ id: c.id });
      return { activated: a, stored: sl.getStatusline({ id: c.id }) };
    `);
    expect(r.error).toBeUndefined();

    const scriptPath = join(home, ".claude", "statusline.py");
    expect(existsSync(scriptPath)).toBe(true);
    const script = readFileSync(scriptPath, "utf-8");
    expect(script).toContain("render_powerline");
    expect(script).toContain("total_cost_usd");

    const settings = settingsOf(home);
    expect(settings.statusLine).toEqual({ type: "command", command: `python3 ${scriptPath}`, padding: 2 });
    expect(settings.statusline).toBeUndefined();
    expect(settings.theme).toBe("dark");

    expect(r.activated.isActive).toBe(true);
    expect(r.activated.generatedScript).toBe(script);
    expect(r.stored.generatedScript).toBe(script);
  });

  test("custom with no segments_json uses the default theme and an empty script body", () => {
    const home = tempHome();
    const r = run(home, `const c = sl.createStatusline({ name: "Empty", statuslineType: "custom" }); return sl.activateStatusline({ id: c.id });`);
    expect(r.error).toBeUndefined();
    const script = readFileSync(join(home, ".claude", "statusline.py"), "utf-8");
    expect(script).toContain('print(" ".join(parts))');
    expect(script).not.toContain("render_powerline");
    expect(settingsOf(home).statusLine.command).toBe(`python3 ${join(home, ".claude", "statusline.py")}`);
  });

  test("premade: statusLine command is run_command", () => {
    const home = tempHome();
    const r = run(home, `const c = sl.createStatusline({ name: "Star", statuslineType: "premade", runCommand: "starship prompt", rawCommand: "ignored" }); return sl.activateStatusline({ id: c.id });`);
    expect(r.error).toBeUndefined();
    expect(settingsOf(home).statusLine).toEqual({ type: "command", command: "starship prompt" });
    expect(existsSync(join(home, ".claude", "statusline.py"))).toBe(false);
  });

  test("raw: statusLine command is raw_command", () => {
    const home = tempHome();
    const r = run(home, `const c = sl.createStatusline({ name: "Raw", statuslineType: "raw", rawCommand: "echo hi", runCommand: "ignored" }); return sl.activateStatusline({ id: c.id });`);
    expect(r.error).toBeUndefined();
    expect(settingsOf(home).statusLine).toEqual({ type: "command", command: "echo hi" });
  });

  test("legacy type 'command' rows (earlier web builds) become 'raw' on startup and activate (MAINT-202)", () => {
    const home = tempHome();
    const DB = JSON.stringify(fileURLToPath(new URL("../db.ts", import.meta.url)));
    // First process: the row is written after db.ts's startup migration, as an old build left it.
    const seeded = run(home, `
      const { db } = await import(${DB});
      return db.query("INSERT INTO statuslines (name, statusline_type, raw_command, source) VALUES ('Imported', 'command', 'echo legacy', 'settings_json') RETURNING id").get();
    `);
    // Next start: migration rewrites the type, so activation follows the raw path.
    const r = run(home, `
      const a = sl.activateStatusline({ id: ${seeded.id} });
      return { a, row: sl.getStatusline({ id: ${seeded.id} }) };
    `);
    expect(r.error).toBeUndefined();
    expect(r.row.statuslineType).toBe("raw");
    expect(settingsOf(home).statusLine).toEqual({ type: "command", command: "echo legacy" });
  });

  const untouched = { statusLine: { type: "command", command: "previous" }, other: 1 };

  test("raw with no raw_command errors and leaves settings and the active statusline alone", () => {
    const home = tempHome();
    writeSettings(home, untouched);
    const r = run(home, `
      const prev = sl.createStatusline({ name: "Prev", statuslineType: "raw", rawCommand: "previous" });
      sl.activateStatusline({ id: prev.id });
      const bad = sl.createStatusline({ name: "Bad", statuslineType: "raw" });
      let error = null;
      try { sl.activateStatusline({ id: bad.id }); } catch (e) { error = e.message; }
      return { error2: error, prev: sl.getStatusline({ id: prev.id }), bad: sl.getStatusline({ id: bad.id }) };
    `);
    expect(r.error2).toBe("Raw statusline has no raw_command");
    expect(settingsOf(home)).toEqual(untouched);
    expect(r.prev.isActive).toBe(true);
    expect(r.bad.isActive).toBe(false);
  });

  test("premade with no run_command errors and does not touch settings", () => {
    const home = tempHome();
    writeSettings(home, untouched);
    const before = readFileSync(join(home, ".claude", "settings.json"), "utf-8");
    const r = run(home, `const c = sl.createStatusline({ name: "P", statuslineType: "premade", rawCommand: "not used" }); return sl.activateStatusline({ id: c.id });`);
    expect(r.error).toBe("Premade statusline has no run_command");
    expect(readFileSync(join(home, ".claude", "settings.json"), "utf-8")).toBe(before);
  });

  test("unknown type errors and does not touch settings", () => {
    const home = tempHome();
    writeSettings(home, untouched);
    const r = run(home, `const c = sl.createStatusline({ name: "X", statuslineType: "mystery", rawCommand: "x" }); return sl.activateStatusline({ id: c.id });`);
    expect(r.error).toBe("Unknown statusline type: mystery");
    expect(settingsOf(home)).toEqual(untouched);
  });

  test("missing id errors", () => {
    const home = tempHome();
    expect(run(home, `return sl.activateStatusline({ id: 999 });`).error).toBe("StatusLine not found");
  });

  const CORRUPT = "not json {{{";
  const corruptHome = () => {
    const home = tempHome();
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude", "settings.json"), CORRUPT);
    return home;
  };
  const rawSettings = (home: string) => readFileSync(join(home, ".claude", "settings.json"), "utf-8");

  for (const [label, fields] of [
    ["custom", { name: "Custom", statuslineType: "custom", segmentsJson: SEGMENTS }],
    ["premade", { name: "Star", statuslineType: "premade", runCommand: "starship prompt" }],
    ["raw", { name: "Raw", statuslineType: "raw", rawCommand: "echo hi" }],
  ] as const) {
    test(`${label}: unparseable settings.json errors and is left untouched`, () => {
      const home = corruptHome();
      const r = run(home, `
        const c = sl.createStatusline(${JSON.stringify(fields)});
        let error = null;
        try { sl.activateStatusline({ id: c.id }); } catch (e) { error = e.message; }
        return { error2: error, after: sl.getStatusline({ id: c.id }) };
      `);
      expect(r.error2).toContain("Refusing to overwrite it");
      expect(rawSettings(home)).toBe(CORRUPT);
      expect(r.after.isActive).toBe(false);
      expect(r.after.generatedScript).toBeNull();
      expect(existsSync(join(home, ".claude", "statusline.py"))).toBe(false);
    });
  }

  test("deactivate with an unparseable settings.json errors and leaves it and the active statusline alone", () => {
    const home = tempHome();
    const r = run(home, `
      const c = sl.createStatusline({ name: "Raw", statuslineType: "raw", rawCommand: "echo hi" });
      sl.activateStatusline({ id: c.id });
      require("node:fs").writeFileSync(${JSON.stringify(join(home, ".claude", "settings.json"))}, ${JSON.stringify(CORRUPT)});
      let error = null;
      try { sl.deactivateStatusline(); } catch (e) { error = e.message; }
      return { error2: error, after: sl.getStatusline({ id: c.id }) };
    `);
    expect(r.error2).toContain("Refusing to overwrite it");
    expect(rawSettings(home)).toBe(CORRUPT);
    expect(r.after.isActive).toBe(true);
  });
});

describe("update / deactivate / delete", () => {
  test("editing the active custom statusline regenerates statusline.py and generated_script", () => {
    const home = tempHome();
    const r = run(home, `
      const c = sl.createStatusline({ name: "Mine", statuslineType: "custom", segmentsJson: ${JSON.stringify(SEGMENTS)} });
      sl.activateStatusline({ id: c.id });
      const segs = JSON.stringify([{ id: "v", type: "version", enabled: true, position: 0 }]);
      return sl.updateStatusline({ id: c.id, segmentsJson: segs });
    `);
    expect(r.error).toBeUndefined();
    const script = readFileSync(join(home, ".claude", "statusline.py"), "utf-8");
    expect(script).toContain('ver = data.get("version", "")');
    expect(script).not.toContain("render_powerline");
    expect(r.generatedScript).toBe(script);
    expect(settingsOf(home).statusLine.command).toBe(`python3 ${join(home, ".claude", "statusline.py")}`);
  });

  test("an edit that leaves the active raw statusline without a command is rejected and rolled back", () => {
    const home = tempHome();
    const r = run(home, `
      const c = sl.createStatusline({ name: "Raw", statuslineType: "raw", rawCommand: "echo hi" });
      sl.activateStatusline({ id: c.id });
      let error = null;
      try { sl.updateStatusline({ id: c.id, rawCommand: null, name: "Renamed" }); } catch (e) { error = e.message; }
      return { error2: error, row: sl.getStatusline({ id: c.id }) };
    `);
    expect(r.error2).toBe("Raw statusline has no raw_command");
    expect(r.row.rawCommand).toBe("echo hi");
    expect(r.row.name).toBe("Raw");
    expect(settingsOf(home).statusLine.command).toBe("echo hi");
  });

  test("editing an inactive statusline does not write settings", () => {
    const home = tempHome();
    run(home, `const c = sl.createStatusline({ name: "Raw", statuslineType: "raw" }); return sl.updateStatusline({ id: c.id, name: "R2" });`);
    expect(existsSync(join(home, ".claude", "settings.json"))).toBe(false);
  });

  test("deactivate and delete of the active statusline remove statusLine and keep other settings", () => {
    for (const op of ["sl.deactivateStatusline()", "sl.deleteStatusline({ id: c.id })"]) {
      const home = tempHome();
      writeSettings(home, { theme: "dark" });
      const r = run(home, `const c = sl.createStatusline({ name: "Raw", statuslineType: "raw", rawCommand: "echo hi" }); sl.activateStatusline({ id: c.id }); ${op}; return null;`);
      expect(r).toBeNull();
      expect(settingsOf(home)).toEqual({ theme: "dark" });
    }
  });

  test("a statusline seeded from settings.json is a raw one and can be re-activated", () => {
    const home = tempHome();
    writeSettings(home, { statusLine: { type: "command", command: "my-cmd" } });
    const r = run(home, `const [s] = sl.getAllStatuslines(); return sl.activateStatusline({ id: s.id });`);
    expect(r.statuslineType).toBe("raw");
    expect(settingsOf(home).statusLine).toEqual({ type: "command", command: "my-cmd" });
  });
});
