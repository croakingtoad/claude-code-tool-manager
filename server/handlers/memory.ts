/**
 * Memory (CLAUDE.md files) — reads/writes real markdown files.
 * Scopes: user (~/.claude/CLAUDE.md), project (project/CLAUDE.md), local (project/CLAUDE.local.md)
 */
import { join } from "node:path";
import { homedir } from "node:os";
import { existsSync, readFileSync, writeFileSync, unlinkSync, statSync, mkdirSync } from "node:fs";

const HOME = homedir();
const CLAUDE_DIR = join(HOME, ".claude");

function resolveMemoryPath(scope: string, projectPath?: string | null): string {
  if (scope === "user") return join(CLAUDE_DIR, "CLAUDE.md");
  if (!projectPath) throw new Error("projectPath required for non-user scope");
  if (scope === "project") {
    // Prefer .claude/CLAUDE.md, fall back to CLAUDE.md at root
    const dotClaudePath = join(projectPath, ".claude", "CLAUDE.md");
    const rootPath = join(projectPath, "CLAUDE.md");
    if (existsSync(dotClaudePath)) return dotClaudePath;
    return rootPath;
  }
  if (scope === "local") return join(projectPath, "CLAUDE.local.md");
  throw new Error(`Invalid scope: ${scope}`);
}

function readMemoryFile(scope: string, projectPath?: string | null) {
  const filePath = resolveMemoryPath(scope, projectPath);
  const fileExists = existsSync(filePath);

  if (!fileExists) {
    return {
      scope,
      exists: false,
      filePath,
      content: "",
      lastModified: null,
      sizeBytes: null,
    };
  }

  const content = readFileSync(filePath, "utf-8").replace(/\r\n/g, "\n");
  const meta = statSync(filePath);
  return {
    scope,
    exists: true,
    filePath,
    content,
    lastModified: meta.mtime.toISOString(),
    sizeBytes: meta.size,
  };
}

export function getAllMemoryFiles(args: { projectPath?: string | null }) {
  const user = readMemoryFile("user");
  if (!args.projectPath) {
    return { user, project: null, local: null };
  }
  return {
    user,
    project: readMemoryFile("project", args.projectPath),
    local: readMemoryFile("local", args.projectPath),
  };
}

export function getMemoryFile(args: { scope: string; projectPath?: string | null }) {
  return readMemoryFile(args.scope, args.projectPath);
}

export function saveMemoryFile(args: { scope: string; projectPath?: string | null; content: string }) {
  const filePath = resolveMemoryPath(args.scope, args.projectPath);
  const dir = filePath.replace(/\/[^/]+$/, "");
  mkdirSync(dir, { recursive: true });
  writeFileSync(filePath, args.content, "utf-8");
  return readMemoryFile(args.scope, args.projectPath);
}

export function createMemoryFile(args: { scope: string; projectPath?: string | null; content?: string | null }) {
  return saveMemoryFile({ scope: args.scope, projectPath: args.projectPath, content: args.content ?? "" });
}

export function deleteMemoryFile(args: { scope: string; projectPath?: string | null }) {
  const filePath = resolveMemoryPath(args.scope, args.projectPath);
  if (existsSync(filePath)) {
    unlinkSync(filePath);
  }
}

export function detectProjectMemoryLocation(args: { projectPath: string }) {
  const dotClaudePath = join(args.projectPath, ".claude", "CLAUDE.md");
  const rootPath = join(args.projectPath, "CLAUDE.md");
  if (existsSync(dotClaudePath)) return [dotClaudePath, ".claude"];
  if (existsSync(rootPath)) return [rootPath, "root"];
  return [rootPath, "root"];
}

export function renderMarkdown(args: { content: string }): string {
  // Basic markdown-to-HTML: headings, bold, code blocks, paragraphs
  let html = args.content
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  // Code blocks
  html = html.replace(/```[\s\S]*?```/g, (match) => {
    const inner = match.slice(3, -3).replace(/^[^\n]*\n/, "");
    return `<pre><code>${inner}</code></pre>`;
  });
  // Inline code
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
  // Headings
  html = html.replace(/^### (.+)$/gm, "<h3>$1</h3>");
  html = html.replace(/^## (.+)$/gm, "<h2>$1</h2>");
  html = html.replace(/^# (.+)$/gm, "<h1>$1</h1>");
  // Bold
  html = html.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  // Italic
  html = html.replace(/\*(.+?)\*/g, "<em>$1</em>");
  // Lines → paragraphs (simple)
  html = html.replace(/\n\n+/g, "</p><p>").replace(/^/, "<p>").replace(/$/, "</p>");

  return html;
}
