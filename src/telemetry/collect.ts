import {
  readCache,
  tryLock,
  writeCache,
  type Cached,
  type ErrorCode,
  type SourceMeta,
  type SourceName,
} from "./cache.js";
import { originFor, type Config } from "./config.js";
import {
  agePool,
  iso,
  missingPool,
  parseTime,
  POOLS,
  type Pool,
  type PoolName,
} from "./contract.js";

export type SourceResult =
  | { pools: Partial<Record<PoolName, Pool>>; basis?: "key_limit" }
  | { error: ErrorCode };

export interface SourceContext {
  now: number;
  config: Config;
  signal: AbortSignal;
}

export type Source = (context: SourceContext) => Promise<SourceResult>;
export type Sources = Record<SourceName, Source>;

export const EVERY_S: Record<SourceName, number> = {
  agy: 60,
  codex: 5,
  claude: 2,
  openrouter: 600,
  remote: 60,
};
const SIGNED_OUT_EVERY_S = 300;

const LOCAL_SOURCE: Record<PoolName, SourceName | undefined> = {
  gemini: "agy",
  "agy-3p": "agy",
  codex: "codex",
  claude: "claude",
  openrouter: "openrouter",
  cursor: undefined,
};

export function sourceFor(
  config: Config,
  pool: PoolName,
): SourceName | undefined {
  return originFor(config, pool) === "remote" ? "remote" : LOCAL_SOURCE[pool];
}

export interface CollectOptions {
  now: number;
  pools: ReadonlySet<PoolName>;
  config: Config;
  dir: string;
  sources: Sources;
  /** Read even if the source was read a moment ago. */
  force?: boolean;
  deadlineMs?: number;
}

function isDue(meta: SourceMeta | undefined, name: SourceName, now: number) {
  if (!meta || meta.attempted_at > now) return true;
  const every =
    meta.error === "signed_out" ? SIGNED_OUT_EVERY_S : EVERY_S[name];
  return now - meta.attempted_at >= every * 1000;
}

/** The cache, without samples from an origin the config no longer uses. */
export function currentCache(dir: string, config: Config, now: number): Cached {
  const cached = readCache(dir, now);
  for (const pool of POOLS) {
    const origin = cached.origins[pool];
    if (origin && origin !== originFor(config, pool)) {
      cached.snapshot.pools[pool] = missingPool();
      delete cached.origins[pool];
    }
  }
  return cached;
}

async function run(
  source: Source,
  context: Omit<SourceContext, "signal">,
  deadlineMs: number,
): Promise<SourceResult> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<SourceResult>((resolve) => {
    timer = setTimeout(() => {
      resolve({ error: "timeout" });
      controller.abort();
    }, deadlineMs);
  });
  try {
    return await Promise.race([
      source({ ...context, signal: controller.signal }).catch(
        (): SourceResult => ({ error: "bad_output" }),
      ),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Read the due sources behind the requested pools, together, and save the
 * result. A failed or empty read keeps the last good sample, which then ages.
 */
export async function collect(options: CollectOptions): Promise<Cached> {
  const {
    now,
    pools,
    config,
    dir,
    sources,
    force,
    deadlineMs = 6_000,
  } = options;
  const wanted = new Set<SourceName>();
  for (const pool of pools) {
    const name = sourceFor(config, pool);
    if (name) wanted.add(name);
  }
  const needsOpenRouterSpend = (cached: Cached, name: SourceName): boolean => {
    if (name !== "openrouter") return false;
    const meta = cached.sources.openrouter;
    if (meta?.error) return false;
    if (meta && now - meta.attempted_at < 60_000) return false;
    const pool = cached.snapshot.pools.openrouter;
    return (
      pool.state !== "missing" &&
      pool.usd_today === undefined &&
      pool.usd_week === undefined &&
      pool.usd_month === undefined
    );
  };
  const due = (cached: Cached) =>
    [...wanted].filter(
      (name) =>
        force ||
        isDue(cached.sources[name], name, now) ||
        needsOpenRouterSpend(cached, name),
    );

  const before = currentCache(dir, config, now);
  if (due(before).length === 0) return before;
  const release = tryLock(dir, now);
  if (!release) return before;
  try {
    // Another process may have finished a read just before this lock.
    const cached = currentCache(dir, config, now);
    const names = due(cached);
    if (names.length === 0) return cached;
    const results = await Promise.all(
      names.map((name) => run(sources[name], { now, config }, deadlineMs)),
    );
    names.forEach((name, index) => {
      const result = results[index]!;
      if ("error" in result) {
        const basis = cached.sources[name]?.basis;
        cached.sources[name] = {
          attempted_at: now,
          error: result.error,
          ...(basis ? { basis } : {}),
        };
        return;
      }
      cached.sources[name] = {
        attempted_at: now,
        error: null,
        ...(result.basis ? { basis: result.basis } : {}),
      };
      for (const pool of POOLS) {
        const read = result.pools[pool];
        if (!read || sourceFor(config, pool) !== name) continue;
        const next = agePool(pool, read, now);
        if (next.state === "missing") continue;
        const have = parseTime(cached.snapshot.pools[pool].sampled_at) ?? 0;
        if ((parseTime(next.sampled_at) ?? 0) < have) continue;
        cached.snapshot.pools[pool] = next;
        cached.origins[pool] = originFor(config, pool);
      }
    });
    cached.snapshot.at = iso(now);
    writeCache(dir, cached);
    return cached;
  } finally {
    release();
  }
}
