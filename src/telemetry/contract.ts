/** quota-snapshot.v1: the usage document DeckMeter shares with other readers. */
export const POOLS = [
  "gemini",
  "agy-3p",
  "codex",
  "claude",
  "openrouter",
  "cursor",
] as const;
export type PoolName = (typeof POOLS)[number];
export type PoolState = "fresh" | "stale" | "estimated" | "missing";

export interface QuotaWindow {
  id: string;
  /** Fraction left, 0 to 1. */
  remaining: number;
  resets_at: string | null;
  length_s: number;
  /** The reset time passed, so `remaining` is 1 without a new reading. */
  assumed_reset?: true;
}

export interface Pool {
  state: PoolState;
  sampled_at: string | null;
  limit_reached: boolean;
  /** Every pool except openrouter. Never assume two. */
  windows?: QuotaWindow[];
  usd_left?: number;
  usd_per_day?: number;
  usd_today?: number;
  usd_week?: number;
  usd_month?: number;
}

export interface QuotaSnapshot {
  v: 1;
  at: string;
  pools: Record<PoolName, Pool>;
}

export const WEEK_S = 604_800;
export const FIVE_HOURS_S = 18_000;

/** Display limits. They are longer than a poll, so a key doesn't flicker. */
export const DIM_AFTER_S: Record<PoolName, number> = {
  gemini: 300,
  "agy-3p": 300,
  codex: 21_600,
  claude: 1_800,
  openrouter: 1_800,
  cursor: 0,
};

const FUTURE_TOLERANCE_MS = 60_000;

type JsonObject = Record<string, unknown>;

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** UTC time without milliseconds, as the contract writes it. */
export function iso(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Milliseconds for an ISO time that names its zone; otherwise undefined. */
export function parseTime(value: unknown): number | undefined {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(value)
  )
    return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/** ISO time for epoch seconds; undefined when out of range. */
export function isoFromEpoch(seconds: unknown): string | undefined {
  if (!isNumber(seconds) || seconds <= 0 || seconds > 32_503_680_000)
    return undefined;
  return iso(seconds * 1000);
}

export function clampFraction(value: number): number {
  return Math.round(Math.max(0, Math.min(1, value)) * 10_000) / 10_000;
}

export function missingPool(): Pool {
  return {
    state: "missing",
    sampled_at: null,
    limit_reached: false,
    windows: [],
  };
}

export function emptySnapshot(now: number): QuotaSnapshot {
  return {
    v: 1,
    at: iso(now),
    pools: Object.fromEntries(
      POOLS.map((name) => [name, missingPool()]),
    ) as Record<PoolName, Pool>,
  };
}

function parseWindow(raw: unknown): QuotaWindow | undefined {
  if (!isObject(raw)) return undefined;
  const { id, remaining, resets_at: resetsAt, length_s: length } = raw;
  if (typeof id !== "string" || !id) return undefined;
  if (!isNumber(remaining) || remaining < 0 || remaining > 1) return undefined;
  if (length !== undefined && (!isNumber(length) || length < 0))
    return undefined;
  const reset = parseTime(resetsAt);
  if (resetsAt !== null && resetsAt !== undefined && reset === undefined)
    return undefined;
  return {
    id,
    remaining,
    resets_at: reset === undefined ? null : iso(reset),
    length_s: Math.round((length as number | undefined) ?? 0),
    ...(raw["assumed_reset"] === true ? { assumed_reset: true as const } : {}),
  };
}

function parsePool(name: PoolName, raw: unknown): Pool {
  if (!isObject(raw)) return missingPool();
  const state = raw["state"];
  if (state !== "fresh" && state !== "stale" && state !== "estimated")
    return missingPool();
  const sampledAt = parseTime(raw["sampled_at"]);
  const limit = raw["limit_reached"] ?? false;
  if (sampledAt === undefined || typeof limit !== "boolean")
    return missingPool();
  const base: Pool = {
    state,
    sampled_at: iso(sampledAt),
    limit_reached: limit,
  };
  if (name === "openrouter") {
    const {
      usd_left: left,
      usd_per_day: perDay,
      usd_today: today,
      usd_week: week,
      usd_month: month,
    } = raw;
    if (!isNumber(left) || !isNumber(perDay) || perDay < 0)
      return missingPool();
    const validSpend = (value: unknown): number | undefined =>
      isNumber(value) && value >= 0 ? value : undefined;
    const usdToday = validSpend(today);
    const usdWeek = validSpend(week);
    const usdMonth = validSpend(month);
    return {
      ...base,
      usd_left: left,
      usd_per_day: perDay,
      ...(usdToday !== undefined ? { usd_today: usdToday } : {}),
      ...(usdWeek !== undefined ? { usd_week: usdWeek } : {}),
      ...(usdMonth !== undefined ? { usd_month: usdMonth } : {}),
    };
  }
  if (!Array.isArray(raw["windows"])) return missingPool();
  const windows: QuotaWindow[] = [];
  for (const item of raw["windows"]) {
    const window = parseWindow(item);
    if (!window) return missingPool();
    windows.push(window);
  }
  if (!windows.length && !limit) return missingPool();
  return { ...base, windows };
}

/**
 * Work out staleness from the sample's own time, and fill any window whose
 * reset time has passed. `missing` and `estimated` are never upgraded.
 */
export function agePool(name: PoolName, pool: Pool, now: number): Pool {
  const sampledAt = parseTime(pool.sampled_at);
  if (pool.state === "missing" || sampledAt === undefined) return missingPool();
  if (sampledAt - now > FUTURE_TOLERANCE_MS) return missingPool();
  const old = now - sampledAt > DIM_AFTER_S[name] * 1000;
  const state =
    pool.state === "estimated" ? "estimated" : old ? "stale" : "fresh";
  if (!pool.windows) return { ...pool, state };
  let limitEnded = false;
  const windows = pool.windows.map((window) => {
    const reset = parseTime(window.resets_at);
    if (reset === undefined || now <= reset) return window;
    if (window.remaining === 0) limitEnded = true;
    return { ...window, remaining: 1, assumed_reset: true as const };
  });
  return {
    ...pool,
    state,
    windows,
    // Another used-up window can still hold the limit.
    limit_reached:
      pool.limit_reached &&
      (!limitEnded || windows.some(({ remaining }) => remaining === 0)),
  };
}

/**
 * Validate a document. An invalid pool becomes `missing` and leaves the others
 * alone. Unknown fields and pools are ignored. A wrong version is refused.
 */
export function parseSnapshot(
  raw: unknown,
  now: number,
): QuotaSnapshot | undefined {
  if (!isObject(raw) || raw["v"] !== 1 || !isObject(raw["pools"]))
    return undefined;
  const at = parseTime(raw["at"]);
  if (at === undefined) return undefined;
  const pools = raw["pools"];
  return {
    v: 1,
    at: iso(at),
    pools: Object.fromEntries(
      POOLS.map((name) => [
        name,
        agePool(name, parsePool(name, pools[name]), now),
      ]),
    ) as Record<PoolName, Pool>,
  };
}
