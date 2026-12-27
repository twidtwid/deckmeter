import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { Source, SourceResult } from "../collect.js";
import type { Config } from "../config.js";
import {
  clampFraction,
  FIVE_HOURS_S,
  isNumber,
  isObject,
  iso,
  parseTime,
  WEEK_S,
  type PoolName,
  type QuotaWindow,
} from "../contract.js";
import { expandHome } from "../files.js";

const TIMEOUT_MS = 5_000;
const MAX_BYTES = 256 * 1024;

/** Turn `agy usage --json` into its two quota pools. */
export function parseAgy(raw: unknown, now: number): SourceResult {
  const command = isObject(raw) ? raw["command"] : undefined;
  const data = isObject(command) ? command["data"] : undefined;
  const groups = isObject(data) ? data["groups"] : undefined;
  if (!Array.isArray(groups)) return { error: "bad_output" };
  const found: Partial<Record<PoolName, QuotaWindow[]>> = {};
  for (const group of groups) {
    const buckets = isObject(group) ? group["buckets"] : undefined;
    if (!Array.isArray(buckets)) continue;
    for (const bucket of buckets) {
      if (!isObject(bucket)) continue;
      const { id, window, remaining_fraction: left, reset_time } = bucket;
      if (typeof id !== "string" || !isNumber(left)) continue;
      const pool = id.startsWith("gemini")
        ? "gemini"
        : id.startsWith("3p")
          ? "agy-3p"
          : undefined;
      if (!pool) continue;
      const reset = parseTime(reset_time);
      (found[pool] ??= []).push({
        id,
        remaining: clampFraction(left),
        resets_at: reset === undefined ? null : iso(reset),
        length_s:
          window === "weekly" ? WEEK_S : window === "5h" ? FIVE_HOURS_S : 0,
      });
    }
  }
  const entries = Object.entries(found);
  if (entries.length === 0) return { error: "bad_output" };
  return {
    pools: Object.fromEntries(
      entries.map(([pool, windows]) => [
        pool,
        {
          state: "fresh",
          sampled_at: iso(now),
          limit_reached: false,
          windows,
        },
      ]),
    ),
  };
}

function knownFolders(home: string): string[] {
  return [join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
}

/**
 * Apps started from the Dock get a short PATH without ~/.local/bin, so look in
 * the usual install folders first. A configured path is the only candidate.
 */
export function findAgy(options: {
  config: Config;
  home: string;
  path: string;
  exists(path: string): boolean;
}): string | undefined {
  const { config, home, path, exists } = options;
  if (config.agy_path) {
    const chosen = expandHome(config.agy_path, home);
    return exists(chosen) ? chosen : undefined;
  }
  const names = process.platform === "win32" ? ["agy.exe"] : ["agy"];
  return [...knownFolders(home), ...path.split(delimiter).filter(Boolean)]
    .flatMap((folder) => names.map((name) => join(folder, name)))
    .find(exists);
}

export function runAgy(
  executable: string,
  now: number,
  signal: AbortSignal,
  timeoutMs = TIMEOUT_MS,
): Promise<SourceResult> {
  return new Promise((resolve) => {
    execFile(
      executable,
      ["usage", "--json"],
      {
        cwd: tmpdir(),
        encoding: "utf8",
        killSignal: "SIGKILL",
        maxBuffer: MAX_BYTES,
        signal,
        timeout: timeoutMs,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          const { code, killed, name } = error;
          if (code === ("ENOENT" as unknown))
            return resolve({ error: "cli_not_found" });
          if (code === ("ERR_CHILD_PROCESS_STDIO_MAXBUFFER" as unknown))
            return resolve({ error: "bad_output" });
          if (killed || name === "AbortError")
            return resolve({ error: "timeout" });
          return resolve({
            error: /sign(?:ed)?[ -]?(?:in|out)|log ?in/i.test(stdout + stderr)
              ? "signed_out"
              : "bad_output",
          });
        }
        try {
          resolve(parseAgy(JSON.parse(stdout) as unknown, now));
        } catch {
          resolve({ error: "bad_output" });
        }
      },
    ).stdin?.end();
  });
}

export const agySource: Source = async ({ now, config, signal }) => {
  const executable = findAgy({
    config,
    home: homedir(),
    path: process.env["PATH"] ?? "",
    exists: existsSync,
  });
  if (!executable) return { error: "cli_not_found" };
  return runAgy(executable, now, signal);
};
