import {
  closeSync,
  mkdirSync,
  openSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import type { Origin } from "./config.js";
import {
  emptySnapshot,
  isNumber,
  isObject,
  parseSnapshot,
  POOLS,
  type PoolName,
  type QuotaSnapshot,
} from "./contract.js";
import { readJson, readSmall, writePrivate } from "./files.js";

export const ERROR_CODES = [
  "signed_out",
  "cli_not_found",
  "timeout",
  "bad_output",
  "offline",
  "no_key",
  "refused",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const SOURCE_NAMES = [
  "agy",
  "codex",
  "claude",
  "openrouter",
  "remote",
] as const;
export type SourceName = (typeof SOURCE_NAMES)[number];

export interface SourceMeta {
  attempted_at: number;
  error: ErrorCode | null;
  /** OpenRouter refused the balance, so the figure is the key's own limit. */
  basis?: "key_limit";
}

export interface Cached {
  snapshot: QuotaSnapshot;
  sources: Partial<Record<SourceName, SourceMeta>>;
  origins: Partial<Record<PoolName, Origin>>;
}

const LOCK_LIFE_MS = 30_000;
const cacheFile = (dir: string) => join(dir, "quota.json");

/** A missing or damaged cache reads as every pool `missing`. */
export function readCache(dir: string, now: number): Cached {
  const raw = readJson(cacheFile(dir));
  const snapshot = parseSnapshot(raw, now);
  if (!snapshot || !isObject(raw))
    return { snapshot: emptySnapshot(now), sources: {}, origins: {} };
  const sources: Cached["sources"] = {};
  const rawSources = isObject(raw["sources"]) ? raw["sources"] : {};
  for (const name of SOURCE_NAMES) {
    const meta = rawSources[name];
    if (!isObject(meta) || !isNumber(meta["attempted_at"])) continue;
    const error = ERROR_CODES.find((code) => code === meta["error"]) ?? null;
    sources[name] = {
      attempted_at: meta["attempted_at"],
      error,
      ...(meta["basis"] === "key_limit" ? { basis: "key_limit" } : {}),
    };
  }
  const origins: Cached["origins"] = {};
  const rawOrigins = isObject(raw["origins"]) ? raw["origins"] : {};
  for (const name of POOLS) {
    const origin = rawOrigins[name];
    if (origin === "local" || origin === "remote") origins[name] = origin;
  }
  return { snapshot, sources, origins };
}

export function writeCache(dir: string, value: Cached): void {
  const { snapshot, sources, origins } = value;
  writePrivate(
    cacheFile(dir),
    JSON.stringify({ ...snapshot, sources, origins }) + "\n",
  );
}

/**
 * Take the refresh lock shared by the plugin and the command line. Returns a
 * release function, or undefined when another process is already reading. A
 * lock left by a crash expires; the worst case is then one extra read.
 */
export function tryLock(dir: string, now: number): (() => void) | undefined {
  const path = join(dir, "refresh.lock");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const file = openSync(path, "wx", 0o600);
      const token = `${now} ${process.pid} ${Math.random()}`;
      writeSync(file, token);
      closeSync(file);
      return () => {
        // Never remove a lock that someone else has since taken over.
        if (readSmall(path) === token) rmSync(path, { force: true });
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let takenAt = Number.parseInt(readSmall(path) ?? "", 10);
      if (!Number.isFinite(takenAt)) {
        try {
          takenAt = statSync(path).mtimeMs;
        } catch {
          continue;
        }
      }
      if (Math.abs(now - takenAt) <= LOCK_LIFE_MS) return undefined;
      rmSync(path, { force: true });
    }
  }
  return undefined;
}
