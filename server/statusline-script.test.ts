/**
 * Tests for the statusline script generator (port of the upstream Rust tests in
 * src-tauri/src/services/statusline_writer.rs `mod tests`).
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  USAGE_API_CODE,
  ansiBgColorNum,
  ansiColorCode,
  ansiFgColorNum,
  buildColorCode,
  colorNameToRgb,
  generateScriptFromSegments,
  generateScriptFromSegmentsWithTheme,
  parseSegmentsPayload,
  powerlineDefaultBg,
  pyText,
  pythonCommand,
  writeStatuslineScript,
  type StatusLineSegment,
} from "./statusline-script.ts";

const assertEq = (a: unknown, b: unknown) => expect(a).toEqual(b);

function seg(type: string, enabled: boolean): StatusLineSegment {
  return { id: "t", type, enabled, label: null, format: null, color: null, bgColor: null, separatorChar: null, customText: null, position: 0 };
}

function segWith(type: string, format: string | null, label: string | null, color: string | null, bgColor: string | null): StatusLineSegment {
  return { id: "t", type, enabled: true, label, format, color, bgColor, separatorChar: null, customText: null, position: 0 };
}

describe("statusline_writer (ported upstream tests)", () => {
  test("test_generate_script_from_segments", () => {
    const segments = [
        {
            id: "1",
            type: "model",
            enabled: true,
            label: null,
            format: "short",
            color: "cyan",
            bgColor: null,
            separatorChar: null,
            customText: null,
            position: 0,
        },
        {
            id: "2",
            type: "separator",
            enabled: true,
            label: null,
            format: null,
            color: "gray",
            bgColor: null,
            separatorChar: "|",
            customText: null,
            position: 1,
        },
        {
            id: "3",
            type: "cost",
            enabled: true,
            label: "$",
            format: "$0.00",
            color: "green",
            bgColor: null,
            separatorChar: null,
            customText: null,
            position: 2,
        },
    ];

    const script = generateScriptFromSegments(segments);
    expect(script).toContain("#!/usr/bin/env python3");
    expect(script).toContain("json.loads");
    expect(script).toContain("model");
    expect(script).toContain("total_cost_usd");
  });

  test("test_generate_script_disabled_segments", () => {
    const segments = [{
        id: "1",
        type: "model",
        enabled: false,
        label: null,
        format: null,
        color: null,
        bgColor: null,
        separatorChar: null,
        customText: null,
        position: 0,
    }];

    const script = generateScriptFromSegments(segments);
    expect(script).not.toContain("model");
  });

  test("test_get_ansi_color_code", () => {
    assertEq(ansiColorCode("red"), "\\033[38;2;205;49;49m");
    assertEq(ansiColorCode("cyan"), "\\033[38;2;17;168;205m");
    assertEq(ansiColorCode("unknown"), "\\033[38;2;229;229;229m");
  });

  test("test_color_name_to_rgb", () => {
    assertEq(colorNameToRgb("blue"), [36, 114, 200]);
    assertEq(colorNameToRgb("gray"), [128, 128, 128]);
  });

  test("test_generate_script_multiple_segments", () => {
    const segments = [
        {
            id: "1",
            type: "model",
            enabled: true,
            label: "Model",
            format: "short",
            color: "cyan",
            bgColor: null,
            separatorChar: null,
            customText: null,
            position: 0,
        },
        {
            id: "2",
            type: "context",
            enabled: true,
            label: "Ctx",
            format: "percentage",
            color: "yellow",
            bgColor: null,
            separatorChar: null,
            customText: null,
            position: 1,
        },
        {
            id: "3",
            type: "cost",
            enabled: true,
            label: null,
            format: "$0.0000",
            color: "green",
            bgColor: null,
            separatorChar: null,
            customText: null,
            position: 2,
        },
    ];

    const script = generateScriptFromSegments(segments);
    expect(script).toContain("model");
    expect(script).toContain("used_percentage");
    expect(script).toContain("total_cost_usd");
    // Should have 4 decimal places for cost
    expect(script).toContain(":.4f");
  });

  test("test_generate_script_with_powerline_theme", () => {
    const segments = [{
        id: "1",
        type: "model",
        enabled: true,
        label: null,
        format: "short",
        color: "white",
        bgColor: "blue",
        separatorChar: null,
        customText: null,
        position: 0,
    }];

    const script = generateScriptFromSegmentsWithTheme(segments, "powerline");
    expect(script).toContain("Powerline");
    expect(script).toContain("render_powerline");
    expect(script).toContain("ARROW");
  });

  test("test_generate_script_empty_segments_produces_valid_output", () => {
    const segments: StatusLineSegment[] = [];
    const script = generateScriptFromSegments(segments);
    expect(script).toContain("#!/usr/bin/env python3");
    expect(script).toContain("def main():");
  });

  test("test_build_color_code_fg_only", () => {
    const code = buildColorCode("red", null);
    expect(code).toContain("205;49;49");
    expect(code).not.toContain("48;2;");
  });

  test("test_build_color_code_fg_and_bg", () => {
    const code = buildColorCode("red", "blue");
    expect(code).toContain("205;49;49");
    expect(code).toContain("48;2;36;114;200");
  });

  test("test_get_ansi_bg_color_num", () => {
    const bg = ansiBgColorNum("green");
    assertEq(bg, "48;2;13;188;121");
  });

  test("test_get_ansi_fg_color_num", () => {
    const fg = ansiFgColorNum("magenta");
    assertEq(fg, "38;2;188;63;188");
  });

  test("test_segment_context_fraction", () => {
    const segs = [segWith("context", "fraction", null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("fmt_tokens");
    expect(script).toContain("context_window_size");
  });

  test("test_segment_context_bar", () => {
    const segs = [segWith("context", "bar", null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("used_percentage");
    expect(script).toContain("filled_bar");
  });

  test("test_segment_context_percentage_default", () => {
    const segs = [segWith("context", null, null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("used_percentage");
  });

  test("test_segment_cwd_full", () => {
    const segs = [segWith("cwd", "full", null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("current_dir");
    expect(script).not.toContain("os.path.basename");
  });

  test("test_segment_cwd_short", () => {
    const segs = [segWith("cwd", "short", null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("expanduser");
  });

  test("test_segment_cwd_basename_default", () => {
    const segs = [segWith("cwd", null, null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("os.path.basename");
  });

  test("test_segment_tokens_in_full", () => {
    const segs = [segWith("tokens_in", "full", null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("total_input_tokens");
    expect(script).toContain("str(tokens)");
  });

  test("test_segment_tokens_in_compact", () => {
    const segs = [segWith("tokens_in", null, null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("total_input_tokens");
  });

  test("test_segment_tokens_out_full", () => {
    const segs = [segWith("tokens_out", "full", null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("total_output_tokens");
  });

  test("test_segment_tokens_out_compact", () => {
    const segs = [segWith("tokens_out", null, null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("total_output_tokens");
  });

  test("test_segment_vim_mode", () => {
    const segs = [seg("vim_mode", true)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("vim");
    expect(script).toContain("mode");
  });

  test("test_segment_custom_text", () => {
    const s = seg("custom_text", true);
    s.customText = "Hello World";
    const script = generateScriptFromSegments([s]);
    expect(script).toContain("Hello World");
  });

  test("test_segment_context_remaining_percentage", () => {
    const segs = [segWith("context_remaining", null, null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("remaining_percentage");
  });

  test("test_segment_context_remaining_bar", () => {
    const segs = [segWith("context_remaining", "bar", null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("remaining_percentage");
    expect(script).toContain("filled_bar");
  });

  test("test_segment_project_dir_basename", () => {
    const segs = [segWith("project_dir", null, null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("project_dir");
    expect(script).toContain("os.path.basename");
  });

  test("test_segment_project_dir_full", () => {
    const segs = [segWith("project_dir", "full", null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("project_dir");
  });

  test("test_segment_duration_short", () => {
    const segs = [segWith("duration", null, null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("total_duration_ms");
  });

  test("test_segment_duration_hms", () => {
    const segs = [segWith("duration", "hms", null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("divmod(secs, 3600)");
  });

  test("test_segment_api_duration_short", () => {
    const segs = [segWith("api_duration", null, null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("total_api_duration_ms");
  });

  test("test_segment_api_duration_hms", () => {
    const segs = [segWith("api_duration", "hms", null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("total_api_duration_ms");
    expect(script).toContain("divmod(secs, 3600)");
  });

  test("test_segment_lines_changed_both", () => {
    const segs = [segWith("lines_changed", null, null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("total_lines_added");
    expect(script).toContain("total_lines_removed");
  });

  test("test_segment_lines_changed_net", () => {
    const segs = [segWith("lines_changed", "net", null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("net = added - removed");
  });

  test("test_segment_git_branch", () => {
    const segs = [seg("git_branch", true)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("git");
    expect(script).toContain("branch");
  });

  test("test_segment_git_status_compact", () => {
    const segs = [segWith("git_status", null, null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("staged");
    expect(script).toContain("modified");
  });

  test("test_segment_git_status_verbose", () => {
    const segs = [segWith("git_status", "verbose", null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("staged");
    expect(script).toContain("modified");
  });

  test("test_segment_session_id_short", () => {
    const segs = [segWith("session_id", null, null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("session_id");
    expect(script).toContain("[:8]");
  });

  test("test_segment_session_id_full", () => {
    const segs = [segWith("session_id", "full", null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("session_id");
    expect(script).not.toContain("[:8]");
  });

  test("test_segment_version", () => {
    const segs = [seg("version", true)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("version");
  });

  test("test_segment_agent_name", () => {
    const segs = [seg("agent_name", true)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("agent");
  });

  test("test_segment_five_hour_usage_text", () => {
    const segs = [segWith("five_hour_usage", null, null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("_get_usage_data");
    expect(script).toContain("five_hour");
    expect(script).toContain("_get_oauth_token");
  });

  test("test_segment_five_hour_usage_bar", () => {
    const segs = [segWith("five_hour_usage", "bar", null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("filled_bar");
    expect(script).toContain("five_hour");
  });

  test("test_segment_five_hour_usage_percent_only", () => {
    const segs = [segWith(
        "five_hour_usage",
        "percent_only",
        null,
        null,
        null,
    )];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("five_hour");
    expect(script).toContain("utilization");
  });

  test("test_segment_weekly_usage_text", () => {
    const segs = [segWith("weekly_usage", null, null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("seven_day");
  });

  test("test_segment_weekly_usage_bar", () => {
    const segs = [segWith("weekly_usage", "bar", null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("seven_day");
    expect(script).toContain("filled_bar");
  });

  test("test_segment_weekly_usage_percent_only", () => {
    const segs = [segWith(
        "weekly_usage",
        "percent_only",
        null,
        null,
        null,
    )];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("seven_day");
  });

  test("test_segment_model_full_format", () => {
    const segs = [segWith("model", "full", null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("\"id\"");
  });

  test("test_segment_with_label", () => {
    const segs = [segWith("model", null, "Model:", null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("Model:");
  });

  test("test_line_break_segment", () => {
    const segs = [
        seg("model", true),
        seg("line_break", true),
        seg("cost", true),
    ];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("lines.append");
    expect(script).toContain("lines = []");
  });

  test("test_unknown_segment_type_ignored", () => {
    const segs = [seg("nonexistent_type", true)];
    const script = generateScriptFromSegments(segs);
    // Should still produce a valid script
    expect(script).toContain("def main():");
  });

  test("test_powerline_round_theme", () => {
    const segs = [segWith("model", null, null, "white", "blue")];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline_round");
    expect(script).toContain("Powerline");
    expect(script).toContain("\u{E0B4}");
  });

  test("test_powerline_filters_separators", () => {
    const s = seg("separator", true);
    s.separatorChar = "|";
    const segs = [seg("model", true), s];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    // Separators are filtered in powerline mode
    expect(script).toContain("seg_0");
    expect(script).not.toContain("seg_1"); // separator excluded
  });

  test("test_powerline_all_segment_types", () => {
    const types = [
        "model",
        "cost",
        "context",
        "context_remaining",
        "cwd",
        "project_dir",
        "tokens_in",
        "tokens_out",
        "duration",
        "api_duration",
        "lines_changed",
        "git_branch",
        "git_status",
        "session_id",
        "version",
        "agent_name",
        "vim_mode",
        "custom_text",
        "five_hour_usage",
        "weekly_usage",
    ];
    for (const t of types) {
        const s = seg(t, true);
        s.customText = "test";
        const script = generateScriptFromSegmentsWithTheme([s], "powerline");
        expect(script, `Powerline script missing for type: ${t}`).toContain("render_powerline");
    }
  });

  test("test_powerline_context_fraction", () => {
    const segs = [segWith("context", "fraction", null, null, null)];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("fmt_tokens");
  });

  test("test_powerline_context_bar", () => {
    const segs = [segWith("context", "bar", null, null, null)];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("filled_bar");
  });

  test("test_powerline_context_remaining_bar", () => {
    const segs = [segWith("context_remaining", "bar", null, null, null)];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("remaining_percentage");
  });

  test("test_powerline_cwd_short", () => {
    const segs = [segWith("cwd", "short", null, null, null)];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("expanduser");
  });

  test("test_powerline_cwd_full", () => {
    const segs = [segWith("cwd", "full", null, null, null)];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("current_dir");
  });

  test("test_powerline_project_dir_full", () => {
    const segs = [segWith("project_dir", "full", null, null, null)];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("project_dir");
  });

  test("test_powerline_duration_hms", () => {
    const segs = [segWith("duration", "hms", null, null, null)];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("divmod(secs, 3600)");
  });

  test("test_powerline_api_duration_hms", () => {
    const segs = [segWith("api_duration", "hms", null, null, null)];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("divmod(secs, 3600)");
  });

  test("test_powerline_lines_changed_net", () => {
    const segs = [segWith("lines_changed", "net", null, null, null)];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("net = added - removed");
  });

  test("test_powerline_git_status_verbose", () => {
    const segs = [segWith("git_status", "verbose", null, null, null)];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("staged");
  });

  test("test_powerline_session_id_full", () => {
    const segs = [segWith("session_id", "full", null, null, null)];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("session_id");
  });

  test("test_powerline_tokens_full", () => {
    const segs = [segWith("tokens_in", "full", null, null, null)];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("str(tokens)");
  });

  test("test_powerline_five_hour_usage_bar", () => {
    const segs = [segWith("five_hour_usage", "bar", null, null, null)];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("five_hour");
    expect(script).toContain("filled_bar");
  });

  test("test_powerline_five_hour_usage_percent_only", () => {
    const segs = [segWith(
        "five_hour_usage",
        "percent_only",
        null,
        null,
        null,
    )];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("five_hour");
  });

  test("test_powerline_weekly_usage_bar", () => {
    const segs = [segWith("weekly_usage", "bar", null, null, null)];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("seven_day");
  });

  test("test_powerline_weekly_usage_percent_only", () => {
    const segs = [segWith(
        "weekly_usage",
        "percent_only",
        null,
        null,
        null,
    )];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("seven_day");
  });

  test("test_powerline_unknown_segment_type_is_none", () => {
    const segs = [seg("nonexistent_type", true)];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("seg_0 = None");
  });

  test("test_powerline_cost_4_decimals", () => {
    const segs = [segWith("cost", "$0.0000", null, null, null)];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain(":.4f");
  });

  test("test_get_powerline_default_bg_known_types", () => {
    assertEq(powerlineDefaultBg("model"), "blue");
    assertEq(powerlineDefaultBg("cost"), "green");
    assertEq(powerlineDefaultBg("context"), "yellow");
    assertEq(powerlineDefaultBg("cwd"), "blue");
    assertEq(powerlineDefaultBg("tokens_in"), "magenta");
    assertEq(powerlineDefaultBg("duration"), "cyan");
    assertEq(powerlineDefaultBg("session_id"), "gray");
    assertEq(powerlineDefaultBg("unknown"), "gray");
  });

  test("test_color_name_to_rgb_all_colors", () => {
    assertEq(colorNameToRgb("red"), [205, 49, 49]);
    assertEq(colorNameToRgb("green"), [13, 188, 121]);
    assertEq(colorNameToRgb("yellow"), [229, 229, 16]);
    assertEq(colorNameToRgb("magenta"), [188, 63, 188]);
    assertEq(colorNameToRgb("cyan"), [17, 168, 205]);
    assertEq(colorNameToRgb("white"), [229, 229, 229]);
    assertEq(colorNameToRgb("bright_red"), [241, 76, 76]);
    assertEq(colorNameToRgb("bright_green"), [35, 209, 139]);
    assertEq(colorNameToRgb("bright_yellow"), [245, 245, 67]);
    assertEq(colorNameToRgb("bright_blue"), [59, 142, 234]);
    assertEq(colorNameToRgb("bright_magenta"), [214, 112, 214]);
    assertEq(colorNameToRgb("bright_cyan"), [41, 184, 219]);
    assertEq(colorNameToRgb("bright_white"), [255, 255, 255]);
    assertEq(colorNameToRgb("grey"), [128, 128, 128]);
  });

  test("test_get_usage_api_code_contains_expected_code", () => {
    const code = USAGE_API_CODE;
    expect(code).toContain("_get_oauth_token");
    expect(code).toContain("_get_usage_data");
    expect(code).toContain("urllib.request");
    expect(code).toContain("oauth");
  });

  test("test_segment_separator_default_char", () => {
    const segs = [seg("separator", true)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("|"); // default separator char
  });

  test("test_segment_separator_custom_char", () => {
    const s = seg("separator", true);
    s.separatorChar = "·";
    const script = generateScriptFromSegments([s]);
    expect(script).toContain("·");
  });

  test("test_segment_custom_text_empty", () => {
    const s = seg("custom_text", true);
    s.customText = null; // No custom text set
    const script = generateScriptFromSegments([s]);
    // Should still produce valid Python
    expect(script).toContain("def main():");
  });

  test("test_powerline_empty_segments", () => {
    const segments: StatusLineSegment[] = [];
    const script = generateScriptFromSegmentsWithTheme(segments, "powerline");
    expect(script).toContain("#!/usr/bin/env python3");
    expect(script).toContain("render_powerline");
  });

  test("test_powerline_model_with_label", () => {
    const segs = [segWith(
        "model",
        "short",
        "M:",
        "white",
        "blue",
    )];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("M: ");
  });

  test("test_segment_cost_2_decimals_default", () => {
    const segs = [segWith("cost", "$0.00", null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain(":.2f");
  });

  test("test_segment_cost_4_decimals", () => {
    const segs = [segWith("cost", "$0.0000", null, null, null)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain(":.4f");
  });

  test("test_generate_script_includes_usage_api_when_needed", () => {
    const segs = [seg("five_hour_usage", true)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("_get_oauth_token");
    expect(script).toContain("_get_usage_data");
  });

  test("test_generate_script_no_usage_api_when_not_needed", () => {
    const segs = [seg("model", true)];
    const script = generateScriptFromSegments(segs);
    expect(script).not.toContain("_get_oauth_token");
  });

  test("test_weekly_usage_triggers_usage_api", () => {
    const segs = [seg("weekly_usage", true)];
    const script = generateScriptFromSegments(segs);
    expect(script).toContain("_get_usage_data");
  });

  test("test_line_break_produces_multiline_output", () => {
    const segs = [
        seg("model", true),
        seg("line_break", true),
        seg("cost", true),
        seg("line_break", true),
        seg("context", true),
    ];
    const script = generateScriptFromSegments(segs);
    // Should have lines = [] init
    expect(script).toContain("lines = []");
    // Should have multiple lines.append calls
    const append_count = script.split("lines.append").length - 1;
    expect(append_count).toBeGreaterThanOrEqual(2);
  });

  test("test_powerline_multiple_segments_renders_all", () => {
    const segs = [
        segWith("model", "short", null, "white", "blue"),
        segWith("cost", null, null, "white", "green"),
        segWith("context", null, null, "black", "yellow"),
    ];
    const script = generateScriptFromSegmentsWithTheme(segs, "powerline");
    expect(script).toContain("seg_0");
    expect(script).toContain("seg_1");
    expect(script).toContain("seg_2");
  });

  test("test_build_color_code_unknown_color_uses_default", () => {
    const code = buildColorCode("nonexistent", null);
    // Should fall through to white default (229,229,229)
    expect(code).toContain("229;229;229");
  });

  test("test_get_ansi_color_code_hex_like_name", () => {
    // Unknown names should default to white
    const code = ansiColorCode("purple");
    expect(code).toContain("229;229;229"); // defaults to white
  });

  test("test_get_powerline_default_bg_all_types", () => {
    assertEq(powerlineDefaultBg("git_status"), "yellow");
    assertEq(powerlineDefaultBg("vim_mode"), "yellow");
    assertEq(powerlineDefaultBg("context_remaining"), "green");
    assertEq(powerlineDefaultBg("lines_changed"), "green");
    assertEq(powerlineDefaultBg("weekly_usage"), "green");
    assertEq(powerlineDefaultBg("git_branch"), "green");
    assertEq(powerlineDefaultBg("project_dir"), "blue");
    assertEq(powerlineDefaultBg("tokens_out"), "magenta");
    assertEq(powerlineDefaultBg("api_duration"), "cyan");
    assertEq(powerlineDefaultBg("agent_name"), "cyan");
    assertEq(powerlineDefaultBg("five_hour_usage"), "cyan");
    assertEq(powerlineDefaultBg("version"), "gray");
    assertEq(powerlineDefaultBg("custom_text"), "gray");
  });

});

const FORMATS: Record<string, (string | null)[]> = {
  model: ["short", "full"], cost: ["$0.00", "$0.0000"], context: ["percentage", "fraction", "bar"],
  context_remaining: ["percentage", "bar"], cwd: ["basename", "full", "short"], project_dir: ["basename", "full"],
  tokens_in: ["compact", "full"], tokens_out: ["compact", "full"], duration: ["short", "hms"],
  api_duration: ["short", "hms"], lines_changed: ["both", "net"], git_branch: [null],
  git_status: ["compact", "verbose"], session_id: ["short", "full"], version: [null], agent_name: [null],
  five_hour_usage: ["text", "bar", "percent_only"], weekly_usage: ["text", "bar", "percent_only"],
  vim_mode: [null], separator: [null], line_break: [null], custom_text: [null],
};

const allSegments = (): StatusLineSegment[] =>
  Object.entries(FORMATS).flatMap(([type, formats]) =>
    formats.map((format, i) => ({ ...segWith(type, format, i % 2 ? "L:" : null, "bright_cyan", i % 2 ? "red" : null), customText: "hi", separatorChar: "|" })));

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "cctm-statusline-script-"));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

function python(args: string[], stdin?: string) {
  const proc = spawnSync("python3", args, { input: stdin ?? "", encoding: "utf-8" });
  return { code: proc.status, out: proc.stdout, err: proc.stderr };
}

describe("generated Python is valid", () => {
  for (const theme of ["default", "powerline", "powerline_round"]) {
    test(`every segment type and format parses as Python (${theme})`, () => {
      withTempDir((dir) => {
        const path = join(dir, "statusline.py");
        writeFileSync(path, generateScriptFromSegmentsWithTheme(allSegments(), theme));
        const r = python(["-c", "import ast,sys; ast.parse(open(sys.argv[1]).read())", path]);
        expect(r.err).toBe("");
        expect(r.code).toBe(0);
      });
    });
  }

  test("a generated script runs and renders the session JSON", () => {
    const segments = [
      segWith("model", "short", null, "cyan", null),
      { ...seg("separator", true), separatorChar: "|" },
      segWith("cost", "$0.00", null, "green", null),
      segWith("context", "percentage", "ctx", null, null),
      seg("line_break", true),
      segWith("version", null, null, null, null),
    ];
    withTempDir((dir) => {
      const path = writeStatuslineScript(dir, generateScriptFromSegments(segments));
      const input = JSON.stringify({ model: { display_name: "Opus" }, cost: { total_cost_usd: 1.5 }, context_window: { used_percentage: 42 }, version: "2.1.0" });
      const r = python([path], input);
      expect(r.err).toBe("");
      const plain = r.out.replace(/\x1b\[[0-9;]*m/g, "");
      expect(plain).toBe("Opus | $1.50 ctx 42%\nv2.1.0\n");
    });
  });
});

describe("user text is escaped, not pasted into the Python (MAINT-201)", () => {
  // Quotes, braces, backslashes, a newline, a control char, and an f-string payload.
  const hostile = (marker: string) => `a"b {x} {{y}} c\\d\\" e\nf\x07g {__import__('os').system('touch ${marker}')} ü`;

  test("pyText escapes for plain and f-string literals", () => {
    expect(pyText(`a"b\\c`, false)).toBe(`a\\"b\\\\c`);
    expect(pyText("{x}", false)).toBe("{x}");
    expect(pyText("{x}", true)).toBe("{{x}}");
    expect(pyText("1\n2\r3\t4\x00\x7f", false)).toBe("1\\n2\\r3\\t4\\x00\\x7f");
    expect(pyText("·ü", true)).toBe("·ü");
  });

  for (const theme of ["default", "powerline", "powerline_round"]) {
    test(`label, separator and custom text render literally and run no code (${theme})`, () => {
      withTempDir((dir) => {
        const marker = join(dir, "pwned");
        const text = hostile(marker);
        const segments = [
          { ...segWith("version", null, text, null, null), position: 0 },
          { ...seg("separator", true), separatorChar: text, position: 1 },
          { ...seg("custom_text", true), customText: text, position: 2 },
        ];
        const path = writeStatuslineScript(dir, generateScriptFromSegmentsWithTheme(segments, theme));
        const r = python([path], JSON.stringify({ version: "2.1.0" }));
        expect(r.err).toBe("");
        expect(r.code).toBe(0);
        expect(existsSync(marker)).toBe(false);
        const plain = r.out.replace(/\x1b\[[0-9;]*m/g, "");
        expect(plain).toContain(`${text} v2.1.0`);
        // separators are dropped by the powerline themes
        expect(plain.split(text).length - 1).toBe(theme === "default" ? 3 : 2);
      });
    });
  }
});

describe("writeStatuslineScript / parseSegmentsPayload / pythonCommand", () => {
  test("test_write_statusline_script_creates_file (temp dir)", () => {
    withTempDir((dir) => {
      const claudeDir = join(dir, "nested", ".claude");
      const path = writeStatuslineScript(claudeDir, "#!/usr/bin/env python3\nprint('test')");
      expect(path).toBe(join(claudeDir, "statusline.py"));
      expect(readFileSync(path, "utf-8")).toContain("print('test')");
    });
  });

  test("parses the object format with a theme", () => {
    const p = parseSegmentsPayload(JSON.stringify({ theme: "powerline_round", segments: [seg("model", true)] }));
    expect(p.theme).toBe("powerline_round");
    expect(p.segments.map((s) => s.type)).toEqual(["model"]);
  });

  test("parses the legacy array format with the default theme", () => {
    const p = parseSegmentsPayload(JSON.stringify([seg("cost", true)]));
    expect(p).toEqual({ theme: "default", segments: [seg("cost", true)] });
  });

  test("object without theme defaults to 'default'", () => {
    expect(parseSegmentsPayload(JSON.stringify({ segments: [] }))).toEqual({ theme: "default", segments: [] });
  });

  test("null, invalid JSON and malformed segments fall back to no segments", () => {
    const fallback = { theme: "default", segments: [] };
    expect(parseSegmentsPayload(null)).toEqual(fallback);
    expect(parseSegmentsPayload("not json")).toEqual(fallback);
    expect(parseSegmentsPayload(JSON.stringify([{ id: "x", type: "model", enabled: true }]))).toEqual(fallback);
    expect(parseSegmentsPayload(JSON.stringify({ theme: "powerline", segments: [{ id: 1 }] }))).toEqual(fallback);
  });

  test("python command is python on Windows, python3 elsewhere", () => {
    expect(pythonCommand("win32")).toBe("python");
    expect(pythonCommand("linux")).toBe("python3");
    expect(pythonCommand("darwin")).toBe("python3");
  });
});
