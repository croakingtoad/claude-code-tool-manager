/**
 * Tests for the project MCP sync (sync_project_config). Run with: bun test server
 * Uses a temp HOME, a temp project dir and a temp SQLite DB, so no real config is touched.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const tmp = mkdtempSync(join(tmpdir(), "cctm-project-sync-"));
const HOME = join(tmp, "home");
const PROJ = join(tmp, "proj");
mkdirSync(HOME, { recursive: true });
process.env.HOME = HOME;
delete process.env.XDG_CONFIG_HOME;
process.env.CCTM_DB_PATH = join(tmp, "test.db");

const { default: db } = await import("../db.ts");
const mcp = await import("../handlers/mcp.ts");
const project = await import("../handlers/project.ts");
const { syncProjectConfig } = await import("../handlers/project_sync.ts");

const claudeJson = join(HOME, ".claude.json");
const mcpJson = join(PROJ, ".mcp.json");
const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const projectEntry = () => readJson(claudeJson).projects[PROJ];

let projectId = 0;
const sync = () => syncProjectConfig({ projectId });

function addMcp(name: string): number {
  const created = mcp.createMcp({ name, type: "stdio", command: "npx", args: ["-y", name] } as never);
  return created.id as number;
}

beforeEach(() => {
  db.prepare("DELETE FROM projects").run();
  db.prepare("DELETE FROM mcps").run();
  for (const d of [HOME, PROJ]) {
    rmSync(d, { recursive: true, force: true });
    mkdirSync(d, { recursive: true });
  }
  writeFileSync(claudeJson, JSON.stringify({
    numStartups: 7,
    projects: {
      [PROJ]: {
        allowedTools: ["Bash"],
        mcpServers: { external: { command: "ext" } },
        disabledMcpServers: ["user-off"],
      },
      "/other": { mcpServers: { o: { command: "o" } } },
    },
  }, null, 2));
  writeFileSync(mcpJson, JSON.stringify({
    mcpServers: { "external-mcpjson": { command: "extj" } },
    extraKey: true,
  }, null, 2));
  projectId = (project.addProject({ name: "proj", path: PROJ }) as { id: number }).id;
});

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("sync_project_config", () => {
  test("keeps MCPs configured outside CCTM in both files and other keys", () => {
    const a = addMcp("alpha");
    const b = addMcp("beta");
    project.assignMcpToProject({ projectId, mcpId: a });
    project.assignMcpToProject({ projectId, mcpId: b, isEnabled: false });
    sync();

    const p = projectEntry();
    expect(Object.keys(p.mcpServers)).toEqual(["external", "alpha", "beta"]);
    expect(p.mcpServers.external).toEqual({ command: "ext" });
    expect(p.disabledMcpServers).toEqual(["user-off", "beta"]);
    expect(p.allowedTools).toEqual(["Bash"]);
    const all = readJson(claudeJson);
    expect(all.numStartups).toBe(7);
    expect(all.projects["/other"]).toEqual({ mcpServers: { o: { command: "o" } } });

    const m = readJson(mcpJson);
    expect(Object.keys(m.mcpServers)).toEqual(["external-mcpjson", "alpha"]);
    expect(m.extraKey).toBe(true);
  });

  test("unassigning removes only CCTM's MCP, including the last one", () => {
    const a = addMcp("alpha");
    const b = addMcp("beta");
    project.assignMcpToProject({ projectId, mcpId: a });
    project.assignMcpToProject({ projectId, mcpId: b });
    sync();

    project.removeMcpFromProject({ projectId, mcpId: b });
    sync();
    expect(Object.keys(projectEntry().mcpServers)).toEqual(["external", "alpha"]);
    expect(Object.keys(readJson(mcpJson).mcpServers)).toEqual(["external-mcpjson", "alpha"]);

    project.removeMcpFromProject({ projectId, mcpId: a });
    sync();
    expect(projectEntry().mcpServers).toEqual({ external: { command: "ext" } });
    expect(projectEntry().disabledMcpServers).toEqual(["user-off"]);
    expect(readJson(mcpJson).mcpServers).toEqual({ "external-mcpjson": { command: "extj" } });
  });

  test("never removes a name CCTM did not write for this project", () => {
    // "external" is in CCTM's library but was never assigned to (so never written for) this project.
    addMcp("external");
    addMcp("external-mcpjson");
    sync();
    expect(projectEntry().mcpServers).toEqual({ external: { command: "ext" } });
    expect(readJson(mcpJson).mcpServers).toEqual({ "external-mcpjson": { command: "extj" } });
  });

  test("disabling removes from .mcp.json and lists it disabled; re-enabling restores it", () => {
    const a = addMcp("alpha");
    project.assignMcpToProject({ projectId, mcpId: a });
    sync();

    project.toggleProjectMcpEnabled({ projectId, mcpId: a });
    sync();
    expect(Object.keys(projectEntry().mcpServers)).toEqual(["external", "alpha"]);
    expect(projectEntry().disabledMcpServers).toEqual(["user-off", "alpha"]);
    expect(Object.keys(readJson(mcpJson).mcpServers)).toEqual(["external-mcpjson"]);

    project.toggleProjectMcpEnabled({ projectId, mcpId: a });
    sync();
    expect(projectEntry().disabledMcpServers).toEqual(["user-off"]);
    expect(Object.keys(readJson(mcpJson).mcpServers)).toEqual(["external-mcpjson", "alpha"]);
  });

  test("a sync with nothing to change rewrites neither file", () => {
    const a = addMcp("alpha");
    project.assignMcpToProject({ projectId, mcpId: a });
    sync();
    rmSync(`${claudeJson}.bak`);
    rmSync(`${mcpJson}.bak`);
    const before = [statSync(claudeJson).mtimeMs, statSync(mcpJson).mtimeMs];
    const text = [readFileSync(claudeJson, "utf8"), readFileSync(mcpJson, "utf8")];

    sync();
    expect(existsSync(`${claudeJson}.bak`)).toBe(false);
    expect(existsSync(`${mcpJson}.bak`)).toBe(false);
    expect([statSync(claudeJson).mtimeMs, statSync(mcpJson).mtimeMs]).toEqual(before);
    expect([readFileSync(claudeJson, "utf8"), readFileSync(mcpJson, "utf8")]).toEqual(text);
  });

  test("with nothing assigned and no .mcp.json, no file is created or rewritten", () => {
    rmSync(mcpJson);
    sync();
    expect(existsSync(mcpJson)).toBe(false);
    expect(existsSync(`${claudeJson}.bak`)).toBe(false);
  });

  test("a corrupt .mcp.json fails the whole sync without touching ~/.claude.json", () => {
    project.assignMcpToProject({ projectId, mcpId: addMcp("alpha") });
    writeFileSync(mcpJson, "{ not json");
    const before = readFileSync(claudeJson, "utf8");
    expect(() => sync()).toThrow(/Refusing to overwrite/);
    expect(readFileSync(claudeJson, "utf8")).toBe(before);
    expect(readFileSync(mcpJson, "utf8")).toBe("{ not json");
  });
});

describe("removing a synced project (MAINT-217)", () => {
  const userGh = { command: "USER-OWN", env: { T: "secret" } };
  const count = (table: string) =>
    (db.query(`SELECT COUNT(*) AS n FROM ${table} WHERE ${table === "projects" ? "id" : "project_id"}=?`)
      .get(projectId) as { n: number }).n;

  beforeEach(() => {
    const c = readJson(claudeJson);
    c.projects[PROJ].mcpServers = { external: { command: "ext" }, gh: userGh };
    writeFileSync(claudeJson, JSON.stringify(c, null, 2));
    const m = readJson(mcpJson);
    m.mcpServers = { "external-mcpjson": { command: "extj" }, gh: userGh };
    writeFileSync(mcpJson, JSON.stringify(m, null, 2));
  });

  function assignAndSync() {
    project.assignMcpToProject({ projectId, mcpId: addMcp("gh") });
    project.assignMcpToProject({ projectId, mcpId: addMcp("alpha") });
    sync();
    expect(count("project_mcp_saved")).toBe(2);
  }

  test("puts the user's own entries back in both files and drops CCTM's, then removes the rows", () => {
    assignAndSync();
    project.removeProject({ id: projectId });
    expect(projectEntry().mcpServers).toEqual({ external: { command: "ext" }, gh: userGh });
    expect(readJson(mcpJson).mcpServers).toEqual({ "external-mcpjson": { command: "extj" }, gh: userGh });
    expect(readJson(claudeJson).projects["/other"]).toEqual({ mcpServers: { o: { command: "o" } } });
    for (const t of ["projects", "project_mcps", "project_mcp_written", "project_mcp_saved"]) expect(count(t)).toBe(0);
  });

  test("an unparseable .mcp.json refuses removal and changes nothing", () => {
    assignAndSync();
    writeFileSync(mcpJson, "{ not json");
    const claudeText = readFileSync(claudeJson, "utf8");
    expect(() => project.removeProject({ id: projectId })).toThrow(/Failed to parse existing \.mcp\.json/);
    expect(readFileSync(claudeJson, "utf8")).toBe(claudeText);
    expect(readFileSync(mcpJson, "utf8")).toBe("{ not json");
    expect(count("projects")).toBe(1);
    expect(count("project_mcp_saved")).toBe(2);
    expect(count("project_mcp_written")).toBe(4);
  });

  test("a deleted project directory still restores ~/.claude.json, then removes the project", () => {
    assignAndSync();
    rmSync(PROJ, { recursive: true, force: true });
    project.removeProject({ id: projectId });
    expect(projectEntry().mcpServers).toEqual({ external: { command: "ext" }, gh: userGh });
    expect(existsSync(PROJ)).toBe(false);
    expect(count("projects")).toBe(0);
  });

  test("a project CCTM never synced is removed without touching any file", () => {
    project.assignMcpToProject({ projectId, mcpId: addMcp("gh") });
    writeFileSync(mcpJson, "{ not json"); // would fail any read: proves no file is opened
    const claudeText = readFileSync(claudeJson, "utf8");
    project.removeProject({ id: projectId });
    expect(readFileSync(claudeJson, "utf8")).toBe(claudeText);
    expect(readFileSync(mcpJson, "utf8")).toBe("{ not json");
    expect(existsSync(`${claudeJson}.bak`)).toBe(false);
    expect(count("projects")).toBe(0);
  });
});

describe("sync_project_config with a user entry of the same name (MAINT-212)", () => {
  const userGh = { command: "USER-OWN", env: { T: "secret" } };
  const cctmGh = { command: "npx", args: ["-y", "gh"] };
  let claudeBefore: Record<string, unknown>;
  let mcpBefore: Record<string, unknown>;
  const savedRows = () =>
    (db.query("SELECT COUNT(*) AS n FROM project_mcp_saved WHERE project_id=?").get(projectId) as { n: number }).n;

  beforeEach(() => {
    const c = readJson(claudeJson);
    c.projects[PROJ].mcpServers = { external: { command: "ext" }, gh: userGh, z: { command: "z" } };
    writeFileSync(claudeJson, JSON.stringify(c, null, 2));
    const m = readJson(mcpJson);
    m.mcpServers = { "external-mcpjson": { command: "extj" }, gh: userGh, z: { command: "z" } };
    writeFileSync(mcpJson, JSON.stringify(m, null, 2));
    claudeBefore = readJson(claudeJson);
    mcpBefore = readJson(mcpJson);
  });

  test("unassigning puts the user's own entry back in both files", () => {
    const gh = addMcp("gh");
    project.assignMcpToProject({ projectId, mcpId: gh });
    project.assignMcpToProject({ projectId, mcpId: addMcp("alpha") });
    sync();
    expect(projectEntry().mcpServers.gh).toEqual(cctmGh);
    expect(readJson(mcpJson).mcpServers.gh).toEqual(cctmGh);

    project.removeMcpFromProject({ projectId, mcpId: gh });
    sync();
    const p = projectEntry();
    expect(Object.keys(p.mcpServers)).toEqual(["external", "gh", "z", "alpha"]);
    expect(p.mcpServers.gh).toEqual(userGh);
    const m = readJson(mcpJson);
    expect(Object.keys(m.mcpServers)).toEqual(["external-mcpjson", "gh", "z", "alpha"]);
    expect(m.mcpServers.gh).toEqual(userGh);
    expect(m.extraKey).toBe(true);
    expect(savedRows()).toBe(0);
  });

  test("unassigning the last MCP leaves both files exactly as the user had them", () => {
    const gh = addMcp("gh");
    project.assignMcpToProject({ projectId, mcpId: gh });
    sync();
    sync(); // a second sync must not overwrite the saved entry with CCTM's
    project.removeMcpFromProject({ projectId, mcpId: gh });
    sync();
    expect(readJson(claudeJson)).toEqual(claudeBefore);
    expect(readJson(mcpJson)).toEqual(mcpBefore);
    expect(savedRows()).toBe(0);
  });

  test("disable, re-enable, then unassign keeps and finally restores the user's entry", () => {
    const gh = addMcp("gh");
    project.assignMcpToProject({ projectId, mcpId: gh });
    sync();

    project.toggleProjectMcpEnabled({ projectId, mcpId: gh });
    sync();
    expect(projectEntry().mcpServers.gh).toEqual(cctmGh);
    expect(projectEntry().disabledMcpServers).toEqual(["user-off", "gh"]);
    expect(readJson(mcpJson)).toEqual(mcpBefore);

    project.toggleProjectMcpEnabled({ projectId, mcpId: gh });
    sync();
    expect(projectEntry().mcpServers.gh).toEqual(cctmGh);
    expect(projectEntry().disabledMcpServers).toEqual(["user-off"]);
    expect(readJson(mcpJson).mcpServers.gh).toEqual(cctmGh);

    project.removeMcpFromProject({ projectId, mcpId: gh });
    sync();
    expect(readJson(claudeJson)).toEqual(claudeBefore);
    expect(readJson(mcpJson)).toEqual(mcpBefore);
    expect(savedRows()).toBe(0);
  });

  test("a saved entry whose name the user deleted by hand is put back on unassign (MAINT-218)", () => {
    expect(claudeJson.startsWith(tmp) && mcpJson.startsWith(tmp)).toBe(true);
    const gh = addMcp("gh");
    project.assignMcpToProject({ projectId, mcpId: gh });
    sync();
    const c = readJson(claudeJson);
    delete c.projects[PROJ].mcpServers.gh;
    writeFileSync(claudeJson, JSON.stringify(c, null, 2));
    const m = readJson(mcpJson);
    delete m.mcpServers.gh;
    writeFileSync(mcpJson, JSON.stringify(m, null, 2));

    project.removeMcpFromProject({ projectId, mcpId: gh });
    sync();
    expect(projectEntry().mcpServers).toEqual({ external: { command: "ext" }, z: { command: "z" }, gh: userGh });
    expect(readJson(mcpJson).mcpServers).toEqual({ "external-mcpjson": { command: "extj" }, z: { command: "z" }, gh: userGh });
    expect(savedRows()).toBe(0);
  });

  test("a saved entry is kept, and no file is recreated, while there is no file to restore it to (MAINT-218)", () => {
    expect(claudeJson.startsWith(tmp) && mcpJson.startsWith(tmp)).toBe(true);
    const gh = addMcp("gh");
    project.assignMcpToProject({ projectId, mcpId: gh });
    sync();
    rmSync(mcpJson);
    const c = readJson(claudeJson);
    delete c.projects[PROJ];
    writeFileSync(claudeJson, JSON.stringify(c, null, 2));

    project.removeMcpFromProject({ projectId, mcpId: gh });
    sync();
    expect(existsSync(mcpJson)).toBe(false);
    expect(PROJ in readJson(claudeJson).projects).toBe(false);
    expect(savedRows()).toBe(2);

    writeFileSync(mcpJson, "{}");
    sync();
    expect(readJson(mcpJson).mcpServers).toEqual({ gh: userGh });
    expect(savedRows()).toBe(1);
  });
});

describe("sync_project_config with a name the user disabled (MAINT-215)", () => {
  const savedDisabledRows = () =>
    (db.query("SELECT COUNT(*) AS n FROM project_mcp_saved_disabled WHERE project_id=?").get(projectId) as { n: number }).n;
  let claudeBefore: Record<string, unknown>;

  function userState(servers: Record<string, unknown>, disabled: string[]) {
    const c = readJson(claudeJson);
    c.projects[PROJ].mcpServers = servers;
    c.projects[PROJ].disabledMcpServers = disabled;
    writeFileSync(claudeJson, JSON.stringify(c, null, 2));
    claudeBefore = readJson(claudeJson);
  }

  test("the user's disabled same-name entry comes back disabled after unassign", () => {
    userState({ external: { command: "ext" }, gh: { command: "USER-OWN" } }, ["user-off", "gh"]);
    const gh = addMcp("gh");
    project.assignMcpToProject({ projectId, mcpId: gh });
    sync();
    expect(projectEntry().disabledMcpServers).toEqual(["user-off"]); // CCTM's gh is enabled
    sync(); // a second sync must keep the remembered state
    expect(savedDisabledRows()).toBe(1);

    project.removeMcpFromProject({ projectId, mcpId: gh });
    sync();
    expect(readJson(claudeJson)).toEqual(claudeBefore);
    expect(savedDisabledRows()).toBe(0);
  });

  test("a disabled name with no project entry (another scope's server) is disabled again after unassign", () => {
    userState({ external: { command: "ext" } }, ["gh", "user-off"]);
    const gh = addMcp("gh");
    project.assignMcpToProject({ projectId, mcpId: gh });
    sync();
    expect(projectEntry().disabledMcpServers).toEqual(["user-off"]);

    project.removeMcpFromProject({ projectId, mcpId: gh });
    sync();
    expect(projectEntry().mcpServers).toEqual({ external: { command: "ext" } });
    expect(projectEntry().disabledMcpServers).toEqual(["user-off", "gh"]);
    expect(savedDisabledRows()).toBe(0);
  });

  test("a name CCTM disabled itself is not kept disabled after unassign", () => {
    const gh = addMcp("gh");
    project.assignMcpToProject({ projectId, mcpId: gh, isEnabled: false });
    sync();
    expect(projectEntry().disabledMcpServers).toEqual(["user-off", "gh"]);
    expect(savedDisabledRows()).toBe(0);

    project.removeMcpFromProject({ projectId, mcpId: gh });
    sync();
    expect(projectEntry().disabledMcpServers).toEqual(["user-off"]);
  });
});
