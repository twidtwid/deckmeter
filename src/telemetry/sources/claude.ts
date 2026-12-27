import { join } from "node:path";
import type { Source, SourceResult } from "../collect.js";
import {
  clampFraction,
  FIVE_HOURS_S,
  isNumber,
  isObject,
  iso,
  isoFromEpoch,
  parseTime,
  WEEK_S,
  type QuotaWindow,
} from "../contract.js";
import { cacheDir, expandHome, readJson } from "../files.js";

const WINDOWS = [
  { key: "seven_day", id: "7d", length_s: WEEK_S },
  { key: "five_hour", id: "5h", length_s: FIVE_HOURS_S },
] as const;

/** Read the file the status line hook writes. One window is normal. */
export function parseClaude(raw: unknown, now: number): SourceResult {
  const rawWindows = isObject(raw) ? raw["windows"] : undefined;
  if (!isObject(rawWindows)) return { pools: {} };
  const found: { window: QuotaWindow; at: number; used: number }[] = [];
  for (const { key, id, length_s } of WINDOWS) {
    const window = rawWindows[key];
    if (!isObject(window) || !isNumber(window["used_percentage"])) continue;
    const at = parseTime(window["at"]);
    if (at === undefined) continue;
    const used = window["used_percentage"];
    found.push({
      at,
      used,
      window: {
        id,
        remaining: clampFraction(1 - used / 100),
        resets_at: isoFromEpoch(window["resets_at"]) ?? null,
        length_s,
      },
    });
  }
  const newest = Math.max(...found.map(({ at }) => at));
  // Claude stopped reporting a window that ended before the newest sample, so
  // don't invent a full one for it.
  const live = found.filter(
    ({ window, at }) =>
      at === newest || (parseTime(window.resets_at) ?? Infinity) > now,
  );
  if (live.length === 0) return { pools: {} };
  return {
    pools: {
      claude: {
        state: "fresh",
        sampled_at: iso(newest),
        limit_reached: live.some(({ used }) => used >= 100),
        windows: live.map(({ window }) => window),
      },
    },
  };
}

export const claudeSource: Source = async ({ now, config }) =>
  parseClaude(
    readJson(
      config.claude_quota_file
        ? expandHome(config.claude_quota_file)
        : join(cacheDir(), "claude-quota.json"),
    ),
    now,
  );

export interface ClaudeContext {
  /** Fraction left, 0 to 1. */
  remaining: number;
  maxTokens?: number;
  model?: string;
  sampled_at: string;
}

/** Context for the terminal session that answered last. */
export function readClaudeContext(
  dir: string,
  now: number,
): ClaudeContext | undefined {
  const raw = readJson(join(dir, "claude-context.json"));
  if (!isObject(raw) || raw["v"] !== 1) return undefined;
  const { used_percentage: used, context_window_size: size, model } = raw;
  const at = parseTime(raw["at"]);
  if (!isNumber(used) || at === undefined || at > now + 60_000)
    return undefined;
  return {
    remaining: clampFraction(1 - used / 100),
    ...(isNumber(size) && size > 0 ? { maxTokens: size } : {}),
    ...(typeof model === "string" && model ? { model } : {}),
    sampled_at: iso(at),
  };
}
