/**
 * Keybindings — reads/writes ~/.claude/keybindings.json.
 */
import { join } from "node:path";
import { homedir } from "node:os";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";

const KEYBINDINGS_PATH = join(homedir(), ".claude", "keybindings.json");

interface KeybindingBlock {
  context: string;
  bindings: Record<string, string | null>;
}

interface KeybindingsFile {
  $schema?: string;
  bindings: KeybindingBlock[];
}

function readKeybindingsFile(): KeybindingsFile {
  if (!existsSync(KEYBINDINGS_PATH)) return { bindings: [] };
  try {
    const raw = JSON.parse(readFileSync(KEYBINDINGS_PATH, "utf-8"));
    return { bindings: [], ...raw };
  } catch {
    return { bindings: [] };
  }
}

export function getKeybindings() {
  return readKeybindingsFile();
}

export function saveKeybindings(args: { keybindings: KeybindingsFile }) {
  const dir = KEYBINDINGS_PATH.replace(/\/[^/]+$/, "");
  mkdirSync(dir, { recursive: true });

  // Filter out empty context blocks
  const filtered: KeybindingsFile = {
    ...args.keybindings,
    bindings: args.keybindings.bindings.filter(
      (b) => b.bindings && Object.keys(b.bindings).length > 0
    ),
  };

  writeFileSync(KEYBINDINGS_PATH, JSON.stringify(filtered, null, 2) + "\n", "utf-8");
  return readKeybindingsFile();
}
