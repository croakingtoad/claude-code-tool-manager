import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// server/db.ts opens ~/.claude/cctm-app.db at import time. Bun's os.homedir()
// ignores a HOME set at runtime, so CCTM_DB_PATH must point at a throwaway DB
// before importing; the real ~/.claude DB is never opened. Under `bun test`,
// server/test-preload.ts sets it to the DB shared by every test file.
const home = mkdtempSync(join(tmpdir(), "cctm-spinner-"));
process.env.HOME = home;
process.env.CCTM_DB_PATH ??= join(home, "cctm-app.db");
const testDbPath = process.env.CCTM_DB_PATH;

let sv: typeof import("./handlers/statusline");
let db: typeof import("./db").default;

const count = () => (db.query("SELECT COUNT(*) AS c FROM spinner_verbs").get() as { c: number }).c;

function expect400(fn: () => unknown) {
  let err: unknown;
  try {
    fn();
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(Error);
  expect((err as Error).message).toBe("Spinner verb must not be empty");
  expect((err as { status?: number }).status).toBe(400);
}

beforeAll(async () => {
  const dbModule = await import("./db");
  if (dbModule.DB_PATH !== testDbPath || !testDbPath.startsWith(tmpdir())) throw new Error(`refusing to test against ${dbModule.DB_PATH}`);
  db = dbModule.default;
  db.prepare("DELETE FROM spinner_verbs").run(); // the DB is shared; earlier test files may leave rows
  sv = await import("./handlers/statusline");
});

// Do not close db: it is the one handle every test file in this run shares.
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe("createSpinnerVerb", () => {
  test.each(["", "   "])("rejects %p with status 400 and inserts nothing", (verb) => {
    const before = count();
    expect400(() => sv.createSpinnerVerb({ verb }));
    expect(count()).toBe(before);
  });

  test("stores the verb trimmed", () => {
    const row = sv.createSpinnerVerb({ verb: " Thinking " }) as { verb: string };
    expect(row.verb).toBe("Thinking");
  });
});

describe("updateSpinnerVerb", () => {
  test("rejects an empty verb with status 400 and leaves the row unchanged", () => {
    const row = sv.createSpinnerVerb({ verb: "Pondering" }) as { id: number };
    const before = db.query("SELECT * FROM spinner_verbs WHERE id=?").get(row.id);
    expect400(() => sv.updateSpinnerVerb({ id: row.id, verb: "" }));
    expect(db.query("SELECT * FROM spinner_verbs WHERE id=?").get(row.id)).toEqual(before);
  });

  test("toggles isEnabled without a verb", () => {
    const row = sv.createSpinnerVerb({ verb: "Musing" }) as { id: number };
    const updated = sv.updateSpinnerVerb({ id: row.id, isEnabled: false }) as { verb: string; is_enabled: number };
    expect(updated.verb).toBe("Musing");
    expect(updated.is_enabled).toBe(0);
  });

  test("treats a null verb as not given (the HTTP route sends null when verb is absent)", () => {
    const row = sv.createSpinnerVerb({ verb: "Ruminating" }) as { id: number };
    const updated = sv.updateSpinnerVerb({ id: row.id, verb: null, isEnabled: false }) as { verb: string; is_enabled: number };
    expect(updated.verb).toBe("Ruminating");
    expect(updated.is_enabled).toBe(0);
  });

  test("keeps the verb enabled when isEnabled is omitted or undefined (MAINT-198)", () => {
    const row = sv.createSpinnerVerb({ verb: "Brooding" }) as { id: number; is_enabled: number };
    expect(row.is_enabled).toBe(1);
    let updated = sv.updateSpinnerVerb({ id: row.id, verb: "Renamed" }) as { verb: string; is_enabled: number };
    expect(updated.verb).toBe("Renamed");
    expect(updated.is_enabled).toBe(1);
    updated = sv.updateSpinnerVerb({ id: row.id, verb: "Renamed2", isEnabled: undefined }) as { verb: string; is_enabled: number };
    expect(updated.verb).toBe("Renamed2");
    expect(updated.is_enabled).toBe(1);
  });

  test("isEnabled false disables and true re-enables (MAINT-198)", () => {
    const row = sv.createSpinnerVerb({ verb: "Daydreaming" }) as { id: number };
    let updated = sv.updateSpinnerVerb({ id: row.id, isEnabled: false }) as { is_enabled: number };
    expect(updated.is_enabled).toBe(0);
    updated = sv.updateSpinnerVerb({ id: row.id, verb: "Still off" }) as { is_enabled: number };
    expect(updated.is_enabled).toBe(0);
    updated = sv.updateSpinnerVerb({ id: row.id, isEnabled: true }) as { is_enabled: number };
    expect(updated.is_enabled).toBe(1);
  });
});

describe("isEnabled validation (MAINT-208)", () => {
  // The HTTP routes pass the body's isEnabled through untyped.
  const bad = ["false", "true", 0, 1, "", {}] as unknown as boolean[];

  function expectBadBool(fn: () => unknown) {
    let err: unknown;
    try {
      fn();
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("isEnabled must be true or false");
    expect((err as { status?: number }).status).toBe(400);
  }

  test.each(bad)("createSpinnerVerb rejects isEnabled %p and inserts nothing", (isEnabled) => {
    const before = count();
    expectBadBool(() => sv.createSpinnerVerb({ verb: "Whatever", isEnabled }));
    expect(count()).toBe(before);
  });

  test.each(bad)("updateSpinnerVerb rejects isEnabled %p and leaves the row unchanged", (isEnabled) => {
    const row = sv.createSpinnerVerb({ verb: `Steady ${JSON.stringify(isEnabled)}`, isEnabled: false }) as { id: number };
    const before = db.query("SELECT * FROM spinner_verbs WHERE id=?").get(row.id);
    expectBadBool(() => sv.updateSpinnerVerb({ id: row.id, isEnabled }));
    expect(db.query("SELECT * FROM spinner_verbs WHERE id=?").get(row.id)).toEqual(before);
  });

  test("createSpinnerVerb accepts true, false, null and undefined", () => {
    expect((sv.createSpinnerVerb({ verb: "A", isEnabled: true }) as { is_enabled: number }).is_enabled).toBe(1);
    expect((sv.createSpinnerVerb({ verb: "B", isEnabled: false }) as { is_enabled: number }).is_enabled).toBe(0);
    expect((sv.createSpinnerVerb({ verb: "C", isEnabled: null }) as { is_enabled: number }).is_enabled).toBe(1);
    expect((sv.createSpinnerVerb({ verb: "D" }) as { is_enabled: number }).is_enabled).toBe(1);
  });
});
