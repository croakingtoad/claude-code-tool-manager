/**
 * generateSoundHookCommand quoting (MAINT-213). The command is saved as a Claude
 * Code hook and run by a shell, so a hostile soundPath must stay one literal
 * argument and never run anything.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { generateSoundHookCommand } from "./sound";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Runs the command with the player swapped for printf, returning what the player would get. */
function argSeenByShell(cmd: string, player: string): string {
  expect(cmd.startsWith(`${player} `)).toBe(true);
  const r = spawnSync("sh", ["-c", `printf '%s' ${cmd.slice(player.length + 1)}`], { encoding: "utf8" });
  expect(r.status).toBe(0);
  return r.stdout;
}

describe("generateSoundHookCommand", () => {
  test("hostile POSIX paths reach the player as one literal argument", () => {
    const dir = mkdtempSync(join(tmpdir(), "cctm-sound-"));
    dirs.push(dir);
    const marker = join(dir, "pwned");
    const hostile = [
      `/tmp/a" ; touch ${marker} ; ".wav`,
      `/tmp/$(touch ${marker}).wav`,
      "/tmp/`touch " + marker + "`.wav",
      `/tmp/it's'; touch ${marker}; '.wav`,
      "/tmp/plain sound.wav",
    ];
    for (const p of hostile) {
      expect(argSeenByShell(generateSoundHookCommand({ soundPath: p, method: "shell" }, "darwin"), "afplay")).toBe(p);
      // Linux chain: check the first player's argument the same way.
      const linux = generateSoundHookCommand({ soundPath: p, method: "shell" }, "linux").split(" 2>/dev/null")[0];
      expect(argSeenByShell(linux, "aplay")).toBe(p);
    }
    expect(existsSync(marker)).toBe(false);
  });

  test("python method quotes both the hook script and the sound path", () => {
    const p = `/tmp/x"; echo hi; ".wav`;
    const cmd = generateSoundHookCommand({ soundPath: p, method: "python" }, "linux");
    const r = spawnSync("sh", ["-c", `printf '%s\\n' ${cmd.slice("python3 ".length)}`], { encoding: "utf8" });
    const [script, sound] = r.stdout.trimEnd().split("\n");
    expect(script.endsWith("notification-hook.py")).toBe(true);
    expect(sound).toBe(p);
  });

  test("windows doubles single quotes and refuses outer-shell metacharacters", () => {
    expect(generateSoundHookCommand({ soundPath: "C:\\Media\\it's.wav", method: "shell" }, "win32")).toBe(
      `powershell -c "(New-Object Media.SoundPlayer 'C:\\Media\\it''s.wav').PlaySync()"`,
    );
    for (const p of ['C:\\a".wav', "C:\\$(x).wav", "C:\\`x`.wav", "C:\\%PATH%.wav", "C:\\a!b!.wav"]) {
      expect(() => generateSoundHookCommand({ soundPath: p, method: "shell" }, "win32")).toThrow();
    }
  });

  test("empty paths and control characters are refused", () => {
    expect(() => generateSoundHookCommand({ soundPath: "", method: "shell" }, "linux")).toThrow();
    expect(() => generateSoundHookCommand({ soundPath: "/tmp/a\ntouch x.wav", method: "shell" }, "linux")).toThrow();
  });
});
