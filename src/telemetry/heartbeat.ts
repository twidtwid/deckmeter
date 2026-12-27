import { join } from "node:path";
import { isObject, iso, parseTime } from "./contract.js";
import { readJson, writePrivate } from "./files.js";

export const HEARTBEAT_EVERY_MS = 30_000;
const ALIVE_MS = 90_000;
const file = (dir: string) => join(dir, "plugin.json");

/** The plugin writes this, so the command line can tell that it runs. */
export function writeHeartbeat(
  dir: string,
  now: number,
  version: string,
): void {
  writePrivate(
    file(dir),
    JSON.stringify({ v: 1, seen_at: iso(now), version }) + "\n",
  );
}

export function readHeartbeat(
  dir: string,
  now: number,
): { running: boolean; seen_at: string | null } {
  const raw = readJson(file(dir));
  const seen = isObject(raw) ? parseTime(raw["seen_at"]) : undefined;
  if (seen === undefined) return { running: false, seen_at: null };
  return { running: Math.abs(now - seen) <= ALIVE_MS, seen_at: iso(seen) };
}
