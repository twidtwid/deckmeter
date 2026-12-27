import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { ageContext, parseContextSnapshots } from "../../lib/context.js";
import type { ContextSnapshot } from "../../types.js";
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
  type Pool,
  type QuotaWindow,
} from "../contract.js";
import {
  listSessions,
  mapLimited,
  sessionList,
  type SessionFile,
} from "./codex-sessions.js";

const TAIL_BYTES = 64 * 1024;
/** A usage read may use a list that a context key made in the same moment. */
const SHARED_LIST_MS = 1_000;

function parseWindows(limits: Record<string, unknown>): QuotaWindow[] {
  const windows: QuotaWindow[] = [];
  // The weekly window has been in either slot, so go by its length.
  for (const slot of ["primary", "secondary"]) {
    const raw = limits[slot];
    if (!isObject(raw) || !isNumber(raw["used_percent"])) continue;
    const minutes = raw["window_minutes"];
    const length = isNumber(minutes) ? Math.round(minutes * 60) : 0;
    windows.push({
      id: length === WEEK_S ? "7d" : length === FIVE_HOURS_S ? "5h" : "window",
      remaining: clampFraction(1 - raw["used_percent"] / 100),
      resets_at: isoFromEpoch(raw["resets_at"]) ?? null,
      length_s: length,
    });
  }
  return windows;
}

/** The last account usage in a session file's tail. Nothing else is kept. */
export function parseCodexTail(text: string): Pool | undefined {
  const lines = text.split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!;
    if (!line.includes('"rate_limits"')) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      continue; // cut off by the tail, or still being written
    }
    const payload = isObject(event) ? event["payload"] : undefined;
    if (!isObject(event) || !isObject(payload)) continue;
    const limits = payload["rate_limits"];
    const at = parseTime(event["timestamp"]);
    if (payload["type"] !== "token_count" || !isObject(limits)) continue;
    // Other limit IDs describe a single model, not the account.
    const limitId = limits["limit_id"] ?? "codex";
    if (limitId !== "codex" || at === undefined) continue;
    const windows = parseWindows(limits);
    const reached = limits["rate_limit_reached_type"];
    const limit = reached !== undefined && reached !== null;
    if (!windows.length && !limit) continue;
    return {
      state: "fresh",
      sampled_at: iso(at),
      limit_reached: limit,
      windows,
    };
  }
  return undefined;
}

/** Both kinds of reading from one session file. No other text is kept. */
type Tail = { pool: Pool | undefined; contexts: ContextSnapshot[] };
type Seen = { size: number; mtimeMs: number; tail: Promise<Tail> };
const seen = new Map<string, Seen>();

async function readTail(path: string, size: number): Promise<string> {
  const file = await open(path, "r");
  try {
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await file.read(buffer, 0, length, size - length);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

/** Read each changed file once, for usage and for context. */
function readTails(files: readonly SessionFile[]): Promise<Tail[]> {
  const paths = new Set(files.map(({ path }) => path));
  for (const path of seen.keys()) if (!paths.has(path)) seen.delete(path);
  return mapLimited(files, ({ path, size, mtimeMs }) => {
    const have = seen.get(path);
    if (have?.size === size && have.mtimeMs === mtimeMs) return have.tail;
    const tail = readTail(path, size).then(
      (text) => ({
        pool: parseCodexTail(text),
        // Keep every valid sample so a future-dated tail entry cannot hide an
        // earlier valid sample, and becomes eligible once the clock catches up.
        contexts: parseContextSnapshots(text, basename(path, ".jsonl")),
      }),
      () => {
        // Try a failed read again next time.
        if (seen.get(path)?.tail === tail) seen.delete(path);
        return { pool: undefined, contexts: [] };
      },
    );
    seen.set(path, { size, mtimeMs, tail });
    return tail;
  });
}

/**
 * The newest sample in the most recently changed sessions. The newest file may
 * not hold it, so compare the samples' own times.
 */
export async function readCodexRoot(
  root: string,
  maxListAgeMs = 0,
): Promise<SourceResult> {
  const files = await listSessions(root, Date.now(), maxListAgeMs);
  let best: Pool | undefined;
  for (const { pool } of await readTails(files))
    if (
      pool &&
      (parseTime(pool.sampled_at) ?? 0) > (parseTime(best?.sampled_at) ?? 0)
    )
      best = pool;
  return { pools: best ? { codex: best } : {} };
}

const sessionsRoot = (): string =>
  join(process.env["CODEX_HOME"] || join(homedir(), ".codex"), "sessions");

/** Reads session files only. DeckMeter never starts Codex to ask for usage. */
export const codexSource: Source = () =>
  readCodexRoot(sessionsRoot(), SHARED_LIST_MS);

/**
 * The newest Codex context in the session files, so that the key works without
 * the desktop app. All keys share one file list and one parse per change.
 */
export async function readLatestCodexContext(
  now = Date.now(),
  root = sessionsRoot(),
): Promise<ContextSnapshot | undefined> {
  const tails = await readTails(await sessionList(root, now));
  const maxObservedAt = now + 60_000;
  let best: ContextSnapshot | undefined;
  for (const { contexts } of tails) {
    const newest = contexts.find(
      ({ observedAt }) => observedAt <= maxObservedAt,
    );
    if (newest && (!best || newest.observedAt > best.observedAt)) best = newest;
  }
  return best && ageContext(best, now);
}
