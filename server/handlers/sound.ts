/**
 * Sounds — lists system sounds and manages custom sounds in ~/.claude/sounds/.
 */
import { join, extname } from "node:path";
import { homedir } from "node:os";
import { existsSync, readdirSync, writeFileSync, unlinkSync, mkdirSync, statSync } from "node:fs";
import { assertSafeName, containedPath } from "./safe_name.ts";

const SOUNDS_DIR = join(homedir(), ".claude", "sounds");
const AUDIO_EXTENSIONS = [".wav", ".mp3", ".ogg", ".flac", ".aiff", ".m4a"];

const SYSTEM_SOUNDS_BY_OS: Record<string, Array<{ name: string; path: string; description: string }>> = {
  linux: [
    { name: "Bell", path: "/usr/share/sounds/freedesktop/stereo/bell.oga", description: "System bell" },
    { name: "Dialog Error", path: "/usr/share/sounds/freedesktop/stereo/dialog-error.oga", description: "Error dialog" },
    { name: "Dialog Information", path: "/usr/share/sounds/freedesktop/stereo/dialog-information.oga", description: "Info dialog" },
    { name: "Dialog Warning", path: "/usr/share/sounds/freedesktop/stereo/dialog-warning.oga", description: "Warning dialog" },
    { name: "Message New Instant", path: "/usr/share/sounds/freedesktop/stereo/message-new-instant.oga", description: "New message" },
    { name: "Complete", path: "/usr/share/sounds/freedesktop/stereo/complete.oga", description: "Task complete" },
  ],
  darwin: [
    { name: "Basso", path: "/System/Library/Sounds/Basso.aiff", description: "Basso" },
    { name: "Blow", path: "/System/Library/Sounds/Blow.aiff", description: "Blow" },
    { name: "Bottle", path: "/System/Library/Sounds/Bottle.aiff", description: "Bottle" },
    { name: "Frog", path: "/System/Library/Sounds/Frog.aiff", description: "Frog" },
    { name: "Funk", path: "/System/Library/Sounds/Funk.aiff", description: "Funk" },
    { name: "Glass", path: "/System/Library/Sounds/Glass.aiff", description: "Glass" },
    { name: "Hero", path: "/System/Library/Sounds/Hero.aiff", description: "Hero" },
    { name: "Morse", path: "/System/Library/Sounds/Morse.aiff", description: "Morse" },
    { name: "Ping", path: "/System/Library/Sounds/Ping.aiff", description: "Ping" },
    { name: "Pop", path: "/System/Library/Sounds/Pop.aiff", description: "Pop" },
    { name: "Purr", path: "/System/Library/Sounds/Purr.aiff", description: "Purr" },
    { name: "Sosumi", path: "/System/Library/Sounds/Sosumi.aiff", description: "Sosumi" },
    { name: "Submarine", path: "/System/Library/Sounds/Submarine.aiff", description: "Submarine" },
    { name: "Tink", path: "/System/Library/Sounds/Tink.aiff", description: "Tink" },
  ],
  win32: [
    { name: "Windows Ding", path: "C:\\Windows\\Media\\ding.wav", description: "Windows ding" },
    { name: "Windows Notify", path: "C:\\Windows\\Media\\Windows Notify.wav", description: "Notification" },
    { name: "Windows Error", path: "C:\\Windows\\Media\\Windows Error.wav", description: "Error" },
  ],
};

export function getSystemSounds() {
  const platform = process.platform as string;
  const sounds = SYSTEM_SOUNDS_BY_OS[platform] ?? SYSTEM_SOUNDS_BY_OS.linux;
  return sounds.filter((s) => existsSync(s.path));
}

export function getCustomSounds() {
  if (!existsSync(SOUNDS_DIR)) return [];
  return readdirSync(SOUNDS_DIR)
    .filter((f) => AUDIO_EXTENSIONS.some((ext) => f.toLowerCase().endsWith(ext)))
    .map((f) => ({
      name: f.replace(/\.[^.]+$/, ""),
      filename: f,
      path: join(SOUNDS_DIR, f),
      sizeBytes: statSync(join(SOUNDS_DIR, f)).size,
    }));
}

export function ensureSoundsDirectory() {
  mkdirSync(SOUNDS_DIR, { recursive: true });
  return SOUNDS_DIR;
}

export function getSoundsDirectory() {
  return SOUNDS_DIR;
}

export function uploadCustomSound(args: { name: string; data: number[] }) {
  const ext = extname(assertSafeName(args.name)).toLowerCase();
  if (ext && !AUDIO_EXTENSIONS.includes(ext)) {
    throw Object.assign(new Error(`Unsupported audio format: ${args.name}`), { status: 400 });
  }
  const filename = ext ? args.name : args.name + ".wav";
  const filePath = containedPath(SOUNDS_DIR, filename);
  mkdirSync(SOUNDS_DIR, { recursive: true });
  writeFileSync(filePath, Buffer.from(args.data));
  return {
    name: args.name,
    filename,
    path: filePath,
    sizeBytes: args.data.length,
  };
}

export function deleteCustomSound(args: { name: string }) {
  assertSafeName(args.name);
  if (!existsSync(SOUNDS_DIR)) return;
  const files = readdirSync(SOUNDS_DIR).filter((f) => f.startsWith(args.name));
  for (const f of files) {
    try { unlinkSync(join(SOUNDS_DIR, f)); } catch { /* ignore */ }
  }
}

export function validateSoundFile(args: { path: string }) {
  if (!existsSync(args.path)) throw new Error(`Sound file not found: ${args.path}`);
  const hasValidExt = AUDIO_EXTENSIONS.some((ext) => args.path.toLowerCase().endsWith(ext));
  if (!hasValidExt) throw new Error(`Unsupported audio format: ${args.path}`);
}

/** POSIX shell single-quoting: nothing inside '...' is expanded; a ' becomes '\''. */
function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * The returned string is saved as a Claude Code hook command and run by a shell
 * every time the hook fires, so soundPath must never break out of its quotes.
 */
export function generateSoundHookCommand(
  args: { soundPath: string; method: string },
  platform: string = process.platform,
): string {
  const p = args.soundPath;
  if (!p) throw new Error("Sound path is required");
  // Control characters (newlines included) have no place in a file path.
  if (/[\x00-\x1f\x7f]/.test(p)) throw new Error("Sound path contains control characters");

  if (args.method === "python") {
    const hookScript = join(homedir(), ".claude", "hooks", "notification-hook.py");
    return `python3 ${shQuote(hookScript)} ${shQuote(p)}`;
  }
  // Shell / OS-native
  if (platform === "darwin") return `afplay ${shQuote(p)}`;
  if (platform === "win32") {
    // The path sits in a PowerShell '...' literal inside a "..." argument. Doubling
    // ' keeps it in the literal; characters the outer shell would act on inside
    // double quotes are refused (none of them is needed in a Windows sound path).
    if (/["$`%!]/.test(p)) throw new Error("Sound path contains characters that cannot be used in a hook command");
    return `powershell -c "(New-Object Media.SoundPlayer '${p.replace(/'/g, "''")}').PlaySync()"`;
  }
  // Linux: try aplay, paplay, mpg123
  const q = shQuote(p);
  return `aplay ${q} 2>/dev/null || paplay ${q} 2>/dev/null || mpg123 ${q} 2>/dev/null`;
}

export function deployNotificationScript(): string {
  const hooksDir = join(homedir(), ".claude", "hooks");
  mkdirSync(hooksDir, { recursive: true });
  const scriptPath = join(hooksDir, "notification-hook.py");

  const script = `#!/usr/bin/env python3
"""
Claude Code notification sound hook.
Usage: python3 notification-hook.py /path/to/sound.wav
"""
import sys
import subprocess
import platform

def play_sound(path):
    os_name = platform.system()
    if os_name == "Darwin":
        subprocess.run(["afplay", path], check=False)
    elif os_name == "Linux":
        for cmd in [["aplay", path], ["paplay", path], ["mpg123", path]]:
            if subprocess.run(cmd, capture_output=True).returncode == 0:
                break
    elif os_name == "Windows":
        quoted = path.replace("'", "''")
        subprocess.run(["powershell", "-c", f"(New-Object Media.SoundPlayer '{quoted}').PlaySync()"], check=False)

if __name__ == "__main__":
    if len(sys.argv) > 1:
        play_sound(sys.argv[1])
`;

  writeFileSync(scriptPath, script, { mode: 0o755 });
  return scriptPath;
}

// preview_sound: stub — can't play audio from server side
export function previewSound(_args: { path: string }) {
  // No-op in web server mode; client-side can use the Audio API
}
