/**
 * Generates the Python status line script for a "custom" (segment-built) statusline.
 *
 * Port of upstream src-tauri/src/services/statusline_writer.rs
 * (generate_script_from_segments_with_theme and helpers) and the
 * SegmentsPayload / StatusLineSegment model from src-tauri/src/db/models.rs.
 * The emitted Python text stays byte-identical to the Rust version, except
 * that user text (label, separatorChar, customText) is escaped with pyText()
 * before it is placed in a Python string literal; upstream pastes it raw.
 *
 * Templates are String.raw literals copied from the Rust raw strings and
 * expanded by fmt(), which follows Rust format! rules: `{{`/`}}` are literal
 * braces and `{name}` is replaced once (substituted values are not re-scanned).
 * `${"$"}` inside a template stands for a literal `$` (JS would otherwise
 * read `${` as interpolation).
 */
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";

export interface StatusLineSegment {
  id: string;
  type: string;
  enabled: boolean;
  label?: string | null;
  format?: string | null;
  color?: string | null;
  bgColor?: string | null;
  separatorChar?: string | null;
  customText?: string | null;
  position: number;
}

export interface SegmentsPayload {
  theme: string;
  segments: StatusLineSegment[];
}

const OPTIONAL_STRING_FIELDS = ["label", "format", "color", "bgColor", "separatorChar", "customText"] as const;

/** Same acceptance rules as serde's derive for StatusLineSegment: required fields present and typed. */
function isSegment(v: unknown): v is StatusLineSegment {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const s = v as Record<string, unknown>;
  if (typeof s.id !== "string" || typeof s.type !== "string" || typeof s.enabled !== "boolean") return false;
  // serde reads position as i32
  if (typeof s.position !== "number" || !Number.isInteger(s.position) || s.position < -2147483648 || s.position > 2147483647) return false;
  return OPTIONAL_STRING_FIELDS.every((k) => s[k] === undefined || s[k] === null || typeof s[k] === "string");
}

function parseSegmentArray(v: unknown): StatusLineSegment[] | null {
  if (!Array.isArray(v) || !v.every(isSegment)) return null;
  return v;
}

/**
 * Parse segments_json, which is either an object `{ theme?, segments }` or a
 * legacy plain array of segments. Anything else yields the default theme with
 * no segments (upstream SegmentsPayload::parse).
 */
export function parseSegmentsPayload(json: string | null | undefined): SegmentsPayload {
  const fallback: SegmentsPayload = { theme: "default", segments: [] };
  if (json == null) return fallback;
  let parsed: unknown;
  try { parsed = JSON.parse(json); } catch { return fallback; }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>;
    const segments = parseSegmentArray(obj.segments);
    const themeOk = obj.theme === undefined || typeof obj.theme === "string";
    if (segments && themeOk) return { theme: (obj.theme as string | undefined) ?? "default", segments };
    return fallback;
  }
  return { theme: "default", segments: parseSegmentArray(parsed) ?? [] };
}

/** Rust format! with named arguments only. */
function fmt(template: string, args: Record<string, string | number>): string {
  return template.replace(/\{\{|\}\}|\{(\w+)\}/g, (m, name: string | undefined) => {
    if (m === "{{") return "{";
    if (m === "}}") return "}";
    if (!(name! in args)) throw new Error(`fmt: missing argument ${name}`);
    return String(args[name!]);
  });
}

/**
 * User text escaped for the body of a double-quoted Python string literal, so it
 * is shown as typed and never parsed as code. Inside an f-string (`fstring`),
 * braces are doubled so they stay literal instead of becoming expressions.
 * Control characters become \\xNN escapes so the literal stays on one line.
 */
export function pyText(text: string, fstring: boolean): string {
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (fstring && (ch === "{" || ch === "}")) out += ch + ch;
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (cp < 0x20 || cp === 0x7f) out += "\\x" + cp.toString(16).padStart(2, "0");
    else out += ch;
  }
  return out;
}

/** Interpreter used to run the script ("python" on Windows, upstream python_command). */
export function pythonCommand(platform: string = process.platform): string {
  return platform === "win32" ? "python" : "python3";
}

/** Write the generated script to <claudeDir>/statusline.py and return its path. */
export function writeStatuslineScript(claudeDir: string, scriptContent: string): string {
  mkdirSync(claudeDir, { recursive: true });
  const scriptPath = join(claudeDir, "statusline.py");
  writeFileSync(scriptPath, scriptContent);
  return scriptPath;
}

export function generateScriptFromSegments(segments: StatusLineSegment[]): string {
  return generateScriptFromSegmentsWithTheme(segments, "default");
}

const SHORT_MODEL_EXTRACT = String.raw`name = data.get("model", {}).get("display_name", "") or data.get("model", {}).get("name", "")
    # If no display_name, extract short name: claude-opus-4-6 -> opus
    if "-" in name and len(name) > 10:
        parts_list = name.split("-")
        if len(parts_list) >= 2:
            name = parts_list[1]`;
const FULL_MODEL_EXTRACT = String.raw`name = data.get("model", {}).get("id", "") or data.get("model", {}).get("name", "")`;

const COMPACT_TOKENS = String.raw`f"{tokens/1000:.0f}k" if tokens >= 1000 else str(tokens)`;

const HMS_DURATION = String.raw`h, rem = divmod(secs, 3600)
    m, s = divmod(rem, 60)
    formatted = f"{h}:{m:02d}:{s:02d}"`;
const SHORT_DURATION = String.raw`m, s = divmod(secs, 60)
    formatted = f"{m}m {s}s"`;

/** Per-segment Python body for the default (non-powerline) theme. */
function defaultSegmentCode(seg: StatusLineSegment, colorStart: string, labelPrefix: string, colorEnd: string): { code: string; usage: boolean } {
  const c = { color_start: colorStart, label_prefix: labelPrefix, color_end: colorEnd };
  switch (seg.type) {
    case "model": {
      const extract = (seg.format ?? "short") === "short" ? SHORT_MODEL_EXTRACT : FULL_MODEL_EXTRACT;
      return { usage: false, code: fmt(String.raw`    {extract}
    if name:
        parts.append(f"{color_start}{label_prefix}{{name}}{color_end}")
`, { ...c, extract }) };
    }
    case "cost": {
      const f = seg.format ?? "$0.00";
      const decimals = f.includes("0000") || f.includes("4") ? 4 : 2;
      return { usage: false, code: fmt(String.raw`    cost = data.get("cost", {{}}).get("total_cost_usd", 0)
    parts.append(f"{color_start}{label_prefix}${"$"}{{cost:.{decimals}f}}{color_end}")
`, { ...c, decimals }) };
    }
    case "context": {
      const f = seg.format ?? "percentage";
      if (f === "fraction") {
        return { usage: false, code: fmt(String.raw`    ctx = data.get("context_window", {{}})
    used = ctx.get("total_input_tokens", 0) + ctx.get("total_output_tokens", 0)
    cap = ctx.get("context_window_size", 200000)
    def fmt_tokens(n):
        if n >= 1000000: return f"{{n/1000000:.1f}}M"
        if n >= 1000: return f"{{n/1000:.0f}}k"
        return str(n)
    parts.append(f"{color_start}{label_prefix}{{fmt_tokens(used)}}/{{fmt_tokens(cap)}}{color_end}")
`, c) };
      }
      if (f === "bar") {
        return { usage: false, code: fmt(String.raw`    ctx = data.get("context_window", {{}})
    pct = ctx.get("used_percentage", 0)
    filled = int(pct / 100 * 6)
    filled_bar = "█" * filled
    unfilled_bar = "░" * (6 - filled)
    parts.append(f"{color_start}{label_prefix}[{{filled_bar}}\033[38;2;128;128;128m{{unfilled_bar}}{color_start}] {{pct:.0f}}%{color_end}")
`, c) };
      }
      return { usage: false, code: fmt(String.raw`    pct = data.get("context_window", {{}}).get("used_percentage", 0)
    parts.append(f"{color_start}{label_prefix}{{pct:.0f}}%{color_end}")
`, c) };
    }
    case "cwd": {
      const f = seg.format ?? "basename";
      const extract = f === "full"
        ? String.raw`cwd = data.get("workspace", {}).get("current_dir", "") or data.get("cwd", "")`
        : f === "short"
          ? String.raw`import os
    cwd = data.get("workspace", {}).get("current_dir", "") or data.get("cwd", "")
    home = os.path.expanduser("~")
    if cwd.startswith(home):
        cwd = "~" + cwd[len(home):]`
          : String.raw`import os
    cwd = os.path.basename(data.get("workspace", {}).get("current_dir", "") or data.get("cwd", ""))`;
      return { usage: false, code: fmt(String.raw`    {extract}
    if cwd:
        parts.append(f"{color_start}{label_prefix}{{cwd}}{color_end}")
`, { ...c, extract }) };
    }
    case "tokens_in":
    case "tokens_out": {
      const format_fn = (seg.format ?? "compact") === "full" ? "str(tokens)" : COMPACT_TOKENS;
      const key = seg.type === "tokens_in" ? "total_input_tokens" : "total_output_tokens";
      return { usage: false, code: fmt(String.raw`    tokens = data.get("context_window", {{}}).get("{key}", 0)
    formatted = {format_fn}
    parts.append(f"{color_start}{label_prefix}{{formatted}}{color_end}")
`, { ...c, key, format_fn }) };
    }
    case "vim_mode":
      return { usage: false, code: fmt(String.raw`    vim = data.get("vim", {{}})
    mode = vim.get("mode", "")
    if mode:
        parts.append(f"{color_start}{label_prefix}{{mode.upper()}}{color_end}")
`, c) };
    case "separator":
      return { usage: false, code: fmt("    parts.append(f\"{color_start}{sep}{color_end}\")\n", { ...c, sep: pyText(seg.separatorChar ?? "|", true) }) };
    case "custom_text":
      return { usage: false, code: fmt("    parts.append(f\"{color_start}{text}{color_end}\")\n", { ...c, text: pyText(seg.customText ?? "", true) }) };
    case "context_remaining": {
      if ((seg.format ?? "percentage") === "bar") {
        return { usage: false, code: fmt(String.raw`    ctx = data.get("context_window", {{}})
    rem = ctx.get("remaining_percentage", 0) or 0
    filled = int(rem / 100 * 6)
    unfilled_bar = "░" * (6 - filled)
    filled_bar = "█" * filled
    parts.append(f"{color_start}{label_prefix}[\033[38;2;128;128;128m{{unfilled_bar}}{color_start}{{filled_bar}}] {{rem:.0f}}%{color_end}")
`, c) };
      }
      return { usage: false, code: fmt(String.raw`    rem = data.get("context_window", {{}}).get("remaining_percentage", 0) or 0
    parts.append(f"{color_start}{label_prefix}{{rem:.0f}}%{color_end}")
`, c) };
    }
    case "project_dir": {
      const extract = (seg.format ?? "basename") === "full"
        ? String.raw`pdir = data.get("workspace", {}).get("project_dir", "")`
        : String.raw`import os
    pdir = os.path.basename(data.get("workspace", {}).get("project_dir", ""))`;
      return { usage: false, code: fmt(String.raw`    {extract}
    if pdir:
        parts.append(f"{color_start}{label_prefix}{{pdir}}{color_end}")
`, { ...c, extract }) };
    }
    case "duration":
    case "api_duration": {
      const format_code = (seg.format ?? "short") === "hms" ? HMS_DURATION : SHORT_DURATION;
      const head = seg.type === "duration"
        ? String.raw`    dur_ms = data.get("cost", {{}}).get("total_duration_ms", 0) or 0
    secs = dur_ms // 1000`
        : String.raw`    api_ms = data.get("cost", {{}}).get("total_api_duration_ms", 0) or 0
    secs = api_ms // 1000`;
      return { usage: false, code: fmt(head + String.raw`
    {format_code}
    parts.append(f"{color_start}{label_prefix}{{formatted}}{color_end}")
`, { ...c, format_code }) };
    }
    case "lines_changed": {
      const format_code = (seg.format ?? "both") === "net"
        ? String.raw`net = added - removed
    sign = "+" if net >= 0 else ""
    formatted = f"{sign}{net}"`
        : String.raw`formatted = f"+{added} -{removed}"`;
      return { usage: false, code: fmt(String.raw`    added = data.get("cost", {{}}).get("total_lines_added", 0) or 0
    removed = data.get("cost", {{}}).get("total_lines_removed", 0) or 0
    {format_code}
    parts.append(f"{color_start}{label_prefix}{{formatted}}{color_end}")
`, { ...c, format_code }) };
    }
    case "git_branch":
      return { usage: false, code: fmt(String.raw`    import subprocess
    try:
        branch = subprocess.check_output(["git", "branch", "--show-current"], text=True, stderr=subprocess.DEVNULL).strip()
        if branch:
            parts.append(f"{color_start}{label_prefix}{{branch}}{color_end}")
    except Exception:
        pass
`, c) };
    case "git_status": {
      const format_code = (seg.format ?? "compact") === "verbose"
        ? String.raw`parts_git = []
        if staged: parts_git.append(f"{staged} staged")
        if modified: parts_git.append(f"{modified} modified")
        formatted = ", ".join(parts_git) if parts_git else "clean"`
        : String.raw`parts_git = []
        if staged: parts_git.append(f"+{staged}")
        if modified: parts_git.append(f"~{modified}")
        formatted = " ".join(parts_git) if parts_git else "clean"`;
      return { usage: false, code: fmt(String.raw`    import subprocess
    try:
        subprocess.check_output(["git", "rev-parse", "--git-dir"], stderr=subprocess.DEVNULL)
        staged_out = subprocess.check_output(["git", "diff", "--cached", "--numstat"], text=True, stderr=subprocess.DEVNULL).strip()
        modified_out = subprocess.check_output(["git", "diff", "--numstat"], text=True, stderr=subprocess.DEVNULL).strip()
        staged = len(staged_out.split("\n")) if staged_out else 0
        modified = len(modified_out.split("\n")) if modified_out else 0
        {format_code}
        parts.append(f"{color_start}{label_prefix}{{formatted}}{color_end}")
    except Exception:
        pass
`, { ...c, format_code }) };
    }
    case "session_id": {
      const extract = (seg.format ?? "short") === "full"
        ? String.raw`sid = data.get("session_id", "")`
        : String.raw`sid = data.get("session_id", "")[:8]`;
      return { usage: false, code: fmt(String.raw`    {extract}
    if sid:
        parts.append(f"{color_start}{label_prefix}{{sid}}{color_end}")
`, { ...c, extract }) };
    }
    case "version":
      return { usage: false, code: fmt(String.raw`    ver = data.get("version", "")
    if ver:
        parts.append(f"{color_start}{label_prefix}v{{ver}}{color_end}")
`, c) };
    case "agent_name":
      return { usage: false, code: fmt(String.raw`    agent = data.get("agent", {{}})
    aname = agent.get("name", "") if agent else ""
    if aname:
        parts.append(f"{color_start}{label_prefix}{{aname}}{color_end}")
`, c) };
    case "five_hour_usage":
    case "weekly_usage": {
      const key = seg.type === "five_hour_usage" ? "five_hour" : "seven_day";
      const f = seg.format ?? "text";
      if (f === "bar") {
        return { usage: true, code: fmt(String.raw`    usage = _get_usage_data()
    if usage and usage.get("{key}"):
        pct = usage["{key}"].get("utilization", 0) or 0
        filled = int(pct / 100 * 6)
        filled_bar = "█" * filled
        unfilled_bar = "░" * (6 - filled)
        parts.append(f"{color_start}{label_prefix}[{{filled_bar}}\033[38;2;128;128;128m{{unfilled_bar}}{color_start}] {{pct:.0f}}%{color_end}")
`, { ...c, key }) };
      }
      if (f === "percent_only") {
        return { usage: true, code: fmt(String.raw`    usage = _get_usage_data()
    if usage and usage.get("{key}"):
        pct = usage["{key}"].get("utilization", 0) or 0
        parts.append(f"{color_start}{label_prefix}{{pct:.0f}}%{color_end}")
`, { ...c, key }) };
      }
      if (seg.type === "five_hour_usage") {
        // text: "12% 3h20m"
        return { usage: true, code: fmt(String.raw`    usage = _get_usage_data()
    if usage and usage.get("five_hour"):
        fh = usage["five_hour"]
        pct = fh.get("utilization", 0) or 0
        reset_str = ""
        resets_at = fh.get("resets_at", "")
        if resets_at:
            try:
                from datetime import datetime, timezone
                reset_dt = datetime.fromisoformat(resets_at.replace("Z", "+00:00"))
                now = datetime.now(timezone.utc)
                remaining = max(0, int((reset_dt - now).total_seconds() / 60))
                h, m = divmod(remaining, 60)
                reset_str = f" {{h}}h{{m:02d}}m" if h else f" {{m}}m"
            except Exception:
                pass
        parts.append(f"{color_start}{label_prefix}{{pct:.0f}}%{{reset_str}}{color_end}")
`, c) };
      }
      // text: "45% wk 85%"
      return { usage: true, code: fmt(String.raw`    usage = _get_usage_data()
    if usage and usage.get("seven_day"):
        sd = usage["seven_day"]
        pct = sd.get("utilization", 0) or 0
        wk_str = ""
        resets_at = sd.get("resets_at", "")
        if resets_at:
            try:
                from datetime import datetime, timezone
                reset_dt = datetime.fromisoformat(resets_at.replace("Z", "+00:00"))
                now = datetime.now(timezone.utc)
                period_start = reset_dt.timestamp() - 7*24*3600
                elapsed = now.timestamp() - period_start
                wk_pct = min(100, max(0, int(elapsed / (7*24*3600) * 100)))
                wk_str = f" wk {{wk_pct}}%"
            except Exception:
                pass
        parts.append(f"{color_start}{label_prefix}{{pct:.0f}}%{{wk_str}}{color_end}")
`, c) };
    }
    default:
      return { usage: false, code: "" };
  }
}

/** Generate the Python 3 status line script for the given segments and theme. */
export function generateScriptFromSegmentsWithTheme(segments: StatusLineSegment[], theme: string): string {
  if (theme === "powerline" || theme === "powerline_round") {
    return generatePowerlineScript(segments, theme);
  }

  const enabled = segments.filter((s) => s.enabled);
  let partsCode = "";
  let needsUsageApi = false;
  const hasLineBreaks = enabled.some((s) => s.type === "line_break");

  for (const seg of enabled) {
    if (seg.type === "line_break") {
      partsCode += "    lines.append(\" \".join(parts))\n    parts = []\n";
      continue;
    }
    const colorStart = buildColorCode(seg.color ?? "white", seg.bgColor ?? null);
    const colorEnd = "\\033[0m";
    const label = seg.label ?? "";
    const labelPrefix = label === "" ? "" : `${pyText(label, true)} `;
    const { code, usage } = defaultSegmentCode(seg, colorStart, labelPrefix, colorEnd);
    partsCode += code;
    if (usage) needsUsageApi = true;
  }

  const [linesInit, printCode] = hasLineBreaks
    ? ["    lines = []", String.raw`    lines.append(" ".join(parts))
    print("\n".join(lines))`]
    : ["", String.raw`    print(" ".join(parts))`];

  return fmt(String.raw`#!/usr/bin/env python3
"""Auto-generated status line script by Claude Code Tool Manager."""
import sys
import json

# Ensure UTF-8 output on Windows (default cp1252 can't encode Unicode glyphs)
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
{usage_api_code}
def main():
    try:
        data = json.loads(sys.stdin.read())
    except (json.JSONDecodeError, EOFError):
        data = {{}}

    parts = []
{lines_init}
{parts_code}
{print_code}

if __name__ == "__main__":
    main()
`, {
    usage_api_code: needsUsageApi ? USAGE_API_CODE : "",
    lines_init: linesInit,
    parts_code: partsCode,
    print_code: printCode,
  });
}

/** Default background colour of a segment type in powerline mode. */
export function powerlineDefaultBg(segmentType: string): string {
  switch (segmentType) {
    case "model": return "blue";
    case "cost": return "green";
    case "context": case "git_status": case "vim_mode": return "yellow";
    case "context_remaining": case "lines_changed": case "weekly_usage": case "git_branch": return "green";
    case "cwd": case "project_dir": return "blue";
    case "tokens_in": case "tokens_out": return "magenta";
    case "duration": case "api_duration": case "agent_name": case "five_hour_usage": return "cyan";
    default: return "gray";
  }
}

/** Per-segment Python body for the powerline themes: sets `{var_name}` to (fg, bg, text) or None. */
function powerlineSegmentCode(seg: StatusLineSegment, v: Record<string, string>): { code: string; usage: boolean } {
  switch (seg.type) {
    case "model": {
      const extract = (seg.format ?? "short") === "short"
        ? String.raw`name = data.get("model", {}).get("display_name", "") or data.get("model", {}).get("name", "")
    if "-" in name and len(name) > 10:
        parts_list = name.split("-")
        if len(parts_list) >= 2:
            name = parts_list[1]`
        : FULL_MODEL_EXTRACT;
      return { usage: false, code: fmt(String.raw`    {extract}
    {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}{{name}}") if name else None
`, { ...v, extract }) };
    }
    case "cost": {
      const f = seg.format ?? "$0.00";
      const decimals = f.includes("0000") || f.includes("4") ? 4 : 2;
      return { usage: false, code: fmt(String.raw`    cost = data.get("cost", {{}}).get("total_cost_usd", 0)
    {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}${"$"}{{cost:.{decimals}f}}")
`, { ...v, decimals }) };
    }
    case "context": {
      const f = seg.format ?? "percentage";
      if (f === "fraction") {
        return { usage: false, code: fmt(String.raw`    ctx = data.get("context_window", {{}})
    used = ctx.get("total_input_tokens", 0) + ctx.get("total_output_tokens", 0)
    cap = ctx.get("context_window_size", 200000)
    def fmt_tokens(n):
        if n >= 1000000: return f"{{n/1000000:.1f}}M"
        if n >= 1000: return f"{{n/1000:.0f}}k"
        return str(n)
    {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}{{fmt_tokens(used)}}/{{fmt_tokens(cap)}}")
`, v) };
      }
      if (f === "bar") {
        return { usage: false, code: fmt(String.raw`    ctx = data.get("context_window", {{}})
    pct = ctx.get("used_percentage", 0)
    filled = int(pct / 100 * 6)
    filled_bar = "█" * filled
    unfilled_bar = "░" * (6 - filled)
    {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}[{{filled_bar}}\033[38;2;128;128;128;{bg_num}m{{unfilled_bar}}\033[{fg_num};{bg_num}m] {{pct:.0f}}%")
`, v) };
      }
      return { usage: false, code: fmt(String.raw`    pct = data.get("context_window", {{}}).get("used_percentage", 0)
    {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}{{pct:.0f}}%")
`, v) };
    }
    case "context_remaining": {
      if ((seg.format ?? "percentage") === "bar") {
        return { usage: false, code: fmt(String.raw`    ctx = data.get("context_window", {{}})
    rem = ctx.get("remaining_percentage", 0) or 0
    filled = int(rem / 100 * 6)
    unfilled_bar = "░" * (6 - filled)
    filled_bar = "█" * filled
    {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}[\033[38;2;128;128;128;{bg_num}m{{unfilled_bar}}\033[{fg_num};{bg_num}m{{filled_bar}}] {{rem:.0f}}%")
`, v) };
      }
      return { usage: false, code: fmt(String.raw`    rem = data.get("context_window", {{}}).get("remaining_percentage", 0) or 0
    {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}{{rem:.0f}}%")
`, v) };
    }
    case "cwd": {
      const f = seg.format ?? "basename";
      const [importLine, extract] = f === "full"
        ? ["", String.raw`cwd = data.get("workspace", {}).get("current_dir", "") or data.get("cwd", "")`]
        : f === "short"
          ? ["import os", String.raw`cwd = data.get("workspace", {}).get("current_dir", "") or data.get("cwd", "")
    home = os.path.expanduser("~")
    if cwd.startswith(home):
        cwd = "~" + cwd[len(home):]`]
          : ["import os", String.raw`cwd = os.path.basename(data.get("workspace", {}).get("current_dir", "") or data.get("cwd", ""))`];
      const pre = importLine ? `    ${importLine}\n` : "";
      return { usage: false, code: pre + fmt(String.raw`    {extract}
    {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}{{cwd}}") if cwd else None
`, { ...v, extract }) };
    }
    case "project_dir": {
      const [importLine, extract] = (seg.format ?? "basename") === "full"
        ? ["", String.raw`pdir = data.get("workspace", {}).get("project_dir", "")`]
        : ["import os", String.raw`pdir = os.path.basename(data.get("workspace", {}).get("project_dir", ""))`];
      const pre = importLine ? `    ${importLine}\n` : "";
      return { usage: false, code: pre + fmt(String.raw`    {extract}
    {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}{{pdir}}") if pdir else None
`, { ...v, extract }) };
    }
    case "tokens_in":
    case "tokens_out": {
      const format_fn = (seg.format ?? "compact") === "full" ? "str(tokens)" : COMPACT_TOKENS;
      const key = seg.type === "tokens_in" ? "total_input_tokens" : "total_output_tokens";
      return { usage: false, code: fmt(String.raw`    tokens = data.get("context_window", {{}}).get("{key}", 0)
    formatted = {format_fn}
    {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}{{formatted}}")
`, { ...v, key, format_fn }) };
    }
    case "duration":
    case "api_duration": {
      const format_code = (seg.format ?? "short") === "hms" ? HMS_DURATION : SHORT_DURATION;
      const head = seg.type === "duration"
        ? String.raw`    dur_ms = data.get("cost", {{}}).get("total_duration_ms", 0) or 0
    secs = dur_ms // 1000`
        : String.raw`    api_ms = data.get("cost", {{}}).get("total_api_duration_ms", 0) or 0
    secs = api_ms // 1000`;
      return { usage: false, code: fmt(head + String.raw`
    {format_code}
    {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}{{formatted}}")
`, { ...v, format_code }) };
    }
    case "lines_changed": {
      const format_code = (seg.format ?? "both") === "net"
        ? String.raw`net = added - removed
    sign = "+" if net >= 0 else ""
    formatted = f"{sign}{net}"`
        : String.raw`formatted = f"+{added} -{removed}"`;
      return { usage: false, code: fmt(String.raw`    added = data.get("cost", {{}}).get("total_lines_added", 0) or 0
    removed = data.get("cost", {{}}).get("total_lines_removed", 0) or 0
    {format_code}
    {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}{{formatted}}")
`, { ...v, format_code }) };
    }
    case "git_branch":
      return { usage: false, code: fmt(String.raw`    import subprocess
    {var_name} = None
    try:
        branch = subprocess.check_output(["git", "branch", "--show-current"], text=True, stderr=subprocess.DEVNULL).strip()
        if branch:
            {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}{{branch}}")
    except Exception:
        pass
`, v) };
    case "git_status": {
      const format_code = (seg.format ?? "compact") === "verbose"
        ? String.raw`parts_git = []
        if staged: parts_git.append(f"{staged} staged")
        if modified: parts_git.append(f"{modified} modified")
        formatted = ", ".join(parts_git) if parts_git else "clean"`
        : String.raw`parts_git = []
        if staged: parts_git.append(f"+{staged}")
        if modified: parts_git.append(f"~{modified}")
        formatted = " ".join(parts_git) if parts_git else "clean"`;
      return { usage: false, code: fmt(String.raw`    import subprocess
    {var_name} = None
    try:
        subprocess.check_output(["git", "rev-parse", "--git-dir"], stderr=subprocess.DEVNULL)
        staged_out = subprocess.check_output(["git", "diff", "--cached", "--numstat"], text=True, stderr=subprocess.DEVNULL).strip()
        modified_out = subprocess.check_output(["git", "diff", "--numstat"], text=True, stderr=subprocess.DEVNULL).strip()
        staged = len(staged_out.split("\n")) if staged_out else 0
        modified = len(modified_out.split("\n")) if modified_out else 0
        {format_code}
        {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}{{formatted}}")
    except Exception:
        pass
`, { ...v, format_code }) };
    }
    case "session_id": {
      const extract = (seg.format ?? "short") === "full"
        ? String.raw`sid = data.get("session_id", "")`
        : String.raw`sid = data.get("session_id", "")[:8]`;
      return { usage: false, code: fmt(String.raw`    {extract}
    {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}{{sid}}") if sid else None
`, { ...v, extract }) };
    }
    case "version":
      return { usage: false, code: fmt(String.raw`    ver = data.get("version", "")
    {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}v{{ver}}") if ver else None
`, v) };
    case "agent_name":
      return { usage: false, code: fmt(String.raw`    agent = data.get("agent", {{}})
    aname = agent.get("name", "") if agent else ""
    {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}{{aname}}") if aname else None
`, v) };
    case "vim_mode":
      return { usage: false, code: fmt(String.raw`    vim = data.get("vim", {{}})
    mode = vim.get("mode", "")
    {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}{{mode.upper()}}") if mode else None
`, v) };
    case "custom_text":
      return { usage: false, code: fmt("    {var_name} = (\"{fg_num}\", \"{bg_num}\", \"{text}\")\n", { ...v, text: pyText(seg.customText ?? "", false) }) };
    case "five_hour_usage":
    case "weekly_usage": {
      const key = seg.type === "five_hour_usage" ? "five_hour" : "seven_day";
      const f = seg.format ?? "text";
      if (f === "bar") {
        return { usage: true, code: fmt(String.raw`    usage = _get_usage_data()
    {var_name} = None
    if usage and usage.get("{key}"):
        pct = usage["{key}"].get("utilization", 0) or 0
        filled = int(pct / 100 * 6)
        filled_bar = "█" * filled
        unfilled_bar = "░" * (6 - filled)
        {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}[{{filled_bar}}\033[38;2;128;128;128;{bg_num}m{{unfilled_bar}}\033[{fg_num};{bg_num}m] {{pct:.0f}}%")
`, { ...v, key }) };
      }
      if (f === "percent_only") {
        return { usage: true, code: fmt(String.raw`    usage = _get_usage_data()
    {var_name} = None
    if usage and usage.get("{key}"):
        pct = usage["{key}"].get("utilization", 0) or 0
        {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}{{pct:.0f}}%")
`, { ...v, key }) };
      }
      if (seg.type === "five_hour_usage") {
        return { usage: true, code: fmt(String.raw`    usage = _get_usage_data()
    {var_name} = None
    if usage and usage.get("five_hour"):
        fh = usage["five_hour"]
        pct = fh.get("utilization", 0) or 0
        reset_str = ""
        resets_at = fh.get("resets_at", "")
        if resets_at:
            try:
                from datetime import datetime, timezone
                reset_dt = datetime.fromisoformat(resets_at.replace("Z", "+00:00"))
                now = datetime.now(timezone.utc)
                remaining = max(0, int((reset_dt - now).total_seconds() / 60))
                h, m = divmod(remaining, 60)
                reset_str = f" {{h}}h{{m:02d}}m" if h else f" {{m}}m"
            except Exception:
                pass
        {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}{{pct:.0f}}%{{reset_str}}")
`, v) };
      }
      return { usage: true, code: fmt(String.raw`    usage = _get_usage_data()
    {var_name} = None
    if usage and usage.get("seven_day"):
        sd = usage["seven_day"]
        pct = sd.get("utilization", 0) or 0
        wk_str = ""
        resets_at = sd.get("resets_at", "")
        if resets_at:
            try:
                from datetime import datetime, timezone
                reset_dt = datetime.fromisoformat(resets_at.replace("Z", "+00:00"))
                now = datetime.now(timezone.utc)
                period_start = reset_dt.timestamp() - 7*24*3600
                elapsed = now.timestamp() - period_start
                wk_pct = min(100, max(0, int(elapsed / (7*24*3600) * 100)))
                wk_str = f" wk {{wk_pct}}%"
            except Exception:
                pass
        {var_name} = ("{fg_num}", "{bg_num}", f"{label_prefix}{{pct:.0f}}%{{wk_str}}")
`, v) };
    }
    default:
      return { usage: false, code: fmt("    {var_name} = None\n", v) };
  }
}

/** Generate a Powerline-themed Python 3 script ("powerline" or "powerline_round"). */
function generatePowerlineScript(segments: StatusLineSegment[], theme: string): string {
  const enabled = segments.filter((s) => s.enabled && s.type !== "separator" && s.type !== "line_break");
  const arrow = theme === "powerline_round" ? "\u{E0B4}" : "\u{E0B0}";

  let needsUsageApi = false;
  let extractCode = "";
  enabled.forEach((seg, i) => {
    const fg = seg.color ?? "white";
    const bg = seg.bgColor ?? powerlineDefaultBg(seg.type);
    const label = seg.label ?? "";
    const { code, usage } = powerlineSegmentCode(seg, {
      var_name: `seg_${i}`,
      fg_num: ansiFgColorNum(fg),
      bg_num: ansiBgColorNum(bg),
      label_prefix: label === "" ? "" : `${pyText(label, true)} `,
    });
    extractCode += code;
    if (usage) needsUsageApi = true;
  });

  const segList = enabled.map((_, i) => `seg_${i}`).join(", ");

  return fmt(String.raw`#!/usr/bin/env python3
"""Auto-generated Powerline status line script by Claude Code Tool Manager."""
import sys
import json

# Ensure UTF-8 output on Windows (default cp1252 can't encode Unicode glyphs)
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
{usage_api_code}
ARROW = "{arrow}"

def render_powerline(segments):
    """Render segments as a Powerline-style status bar.
    Each segment is (fg_code, bg_code, text). None segments are skipped.
    fg_code is like '38;2;R;G;B', bg_code is like '48;2;R;G;B'."""
    active = [s for s in segments if s is not None]
    if not active:
        return ""
    output = ""
    for i, (fg, bg, text) in enumerate(active):
        output += f"\033[{{fg}};{{bg}}m {{text}} "
        if i < len(active) - 1:
            next_bg = active[i + 1][1]
            # Arrow: fg = current bg color as foreground, bg = next bg
            arrow_fg = bg.replace("48;2;", "38;2;")
            output += f"\033[{{arrow_fg}};{{next_bg}}m{{ARROW}}"
        else:
            # Last segment: arrow with current bg as fg, reset bg
            arrow_fg = bg.replace("48;2;", "38;2;")
            output += f"\033[0m\033[{{arrow_fg}}m{{ARROW}}\033[0m"
    return output

def main():
    try:
        data = json.loads(sys.stdin.read())
    except (json.JSONDecodeError, EOFError):
        data = {{}}

{extract_code}
    segments = [{seg_list}]
    print(render_powerline(segments))

if __name__ == "__main__":
    main()
`, {
    usage_api_code: needsUsageApi ? USAGE_API_CODE : "",
    arrow,
    extract_code: extractCode,
    seg_list: segList,
  });
}

/** Python helper that reads the Claude OAuth token and fetches /api/oauth/usage with a 15-minute file cache. */
export const USAGE_API_CODE = String.raw`
import os
import time
import urllib.request

_USAGE_CACHE_PATH = os.path.join(os.environ.get("TMPDIR", os.environ.get("TEMP", "/tmp")), "cctm-usage-cache.json")
_USAGE_CACHE_MAX_AGE = 900  # 15 minutes

def _get_oauth_token():
    """Read OAuth token from Claude Code credentials."""
    creds_path = os.path.join(os.path.expanduser("~"), ".claude", ".credentials.json")
    try:
        with open(creds_path) as f:
            creds = json.load(f)
        oauth = creds.get("claudeAiOauth", {})
        token = oauth.get("accessToken", "") if isinstance(oauth, dict) else ""
        if token and token.startswith("sk-ant-oat"):
            return token
    except Exception:
        pass
    return None

def _get_usage_data():
    """Fetch usage data from Anthropic OAuth API with file-based caching."""
    # Check cache
    try:
        if os.path.exists(_USAGE_CACHE_PATH):
            age = time.time() - os.path.getmtime(_USAGE_CACHE_PATH)
            if age < _USAGE_CACHE_MAX_AGE:
                with open(_USAGE_CACHE_PATH) as f:
                    return json.load(f)
    except Exception:
        pass

    # Fetch fresh
    token = _get_oauth_token()
    if not token:
        return None
    try:
        req = urllib.request.Request(
            "https://api.anthropic.com/api/oauth/usage",
            headers={
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/json",
                "anthropic-beta": "oauth-2025-04-20",
            },
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read())
        # Cache it
        with open(_USAGE_CACHE_PATH, "w") as f:
            json.dump(data, f)
        return data
    except Exception:
        # Return stale cache if available
        try:
            if os.path.exists(_USAGE_CACHE_PATH):
                with open(_USAGE_CACHE_PATH) as f:
                    return json.load(f)
        except Exception:
            pass
        return None

`;

/** RGB for a colour name (matches SEGMENT_COLORS hex in the UI); unknown names are white. */
export function colorNameToRgb(color: string): [number, number, number] {
  switch (color) {
    case "red": return [205, 49, 49];
    case "green": return [13, 188, 121];
    case "yellow": return [229, 229, 16];
    case "blue": return [36, 114, 200];
    case "magenta": return [188, 63, 188];
    case "cyan": return [17, 168, 205];
    case "white": return [229, 229, 229];
    case "bright_red": return [241, 76, 76];
    case "bright_green": return [35, 209, 139];
    case "bright_yellow": return [245, 245, 67];
    case "bright_blue": return [59, 142, 234];
    case "bright_magenta": return [214, 112, 214];
    case "bright_cyan": return [41, 184, 219];
    case "bright_white": return [255, 255, 255];
    case "gray": case "grey": return [128, 128, 128];
    default: return [229, 229, 229];
  }
}

/** ANSI 24-bit foreground escape, as Python source text (e.g. `\033[38;2;R;G;Bm`). */
export function ansiColorCode(color: string): string {
  const [r, g, b] = colorNameToRgb(color);
  return `\\033[38;2;${r};${g};${b}m`;
}

/** Background code parameter, e.g. "48;2;R;G;B". */
export function ansiBgColorNum(color: string): string {
  const [r, g, b] = colorNameToRgb(color);
  return `48;2;${r};${g};${b}`;
}

/** Foreground code parameter, e.g. "38;2;R;G;B". */
export function ansiFgColorNum(color: string): string {
  const [r, g, b] = colorNameToRgb(color);
  return `38;2;${r};${g};${b}`;
}

/** Combined fg(+bg) escape, as Python source text. */
export function buildColorCode(fg: string, bg: string | null): string {
  const [fr, fgG, fb] = colorNameToRgb(fg);
  if (bg !== null) {
    const [br, bgG, bb] = colorNameToRgb(bg);
    return `\\033[38;2;${fr};${fgG};${fb};48;2;${br};${bgG};${bb}m`;
  }
  return `\\033[38;2;${fr};${fgG};${fb}m`;
}
