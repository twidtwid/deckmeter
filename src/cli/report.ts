import { join } from "node:path";
import { collect, currentCache, sourceFor } from "../telemetry/collect.js";
import type { Cached, ErrorCode } from "../telemetry/cache.js";
import { originFor, type Config, type Origin } from "../telemetry/config.js";
import {
  parseTime,
  iso,
  POOLS,
  type Pool,
  type PoolName,
  type PoolState,
} from "../telemetry/contract.js";
import { readHeartbeat } from "../telemetry/heartbeat.js";
import { SOURCES } from "../telemetry/service.js";
import { readClaudeContext } from "../telemetry/sources/claude.js";
import { meterView, viewCount } from "../telemetry/view.js";

export interface QuotaRequest {
  dir: string;
  config: Config;
  now: number;
  pools: readonly PoolName[];
  refresh: boolean;
  source?: Origin;
}

export interface QuotaReply {
  document: { v: 1; at: string; pools: Partial<Record<PoolName, Pool>> };
  table: string;
  /** False when every requested pool is missing. */
  found: boolean;
}

export async function quotaReport(request: QuotaRequest): Promise<QuotaReply> {
  const { now, pools, refresh, source } = request;
  let { dir, config } = request;
  if (source && POOLS.some((pool) => originFor(config, pool) !== source)) {
    config = { ...config, sources: { default: source } };
    // A one-time choice must not replace the samples that the keys show.
    dir = join(dir, `only-${source}`);
  }
  const cached = refresh
    ? await collect({
        now,
        pools: new Set(pools),
        config,
        dir,
        sources: SOURCES,
      })
    : currentCache(dir, config, now);
  const { snapshot } = cached;
  return {
    document: {
      v: 1,
      at: snapshot.at,
      pools: Object.fromEntries(
        pools.map((pool) => [pool, snapshot.pools[pool]]),
      ),
    },
    table: pools
      .filter((pool) => sourceFor(config, pool))
      .map((pool) => rows(pool, cached, config, now))
      .join(""),
    found: pools.some((pool) => snapshot.pools[pool].state !== "missing"),
  };
}

function rows(
  pool: PoolName,
  cached: Cached,
  config: Config,
  now: number,
): string {
  const count = viewCount(pool, cached.snapshot.pools[pool]);
  return Array.from({ length: count }, (_, step) => {
    const { heading, value, footer } = meterView(
      pool,
      step,
      cached,
      config,
      now,
    );
    return `${heading.padEnd(22)}${value.padEnd(14)}${footer}`.trimEnd() + "\n";
  }).join("");
}

export interface StatusDocument {
  v: 1;
  at: string;
  version: string;
  plugin: { running: boolean; seen_at: string | null };
  pools: Partial<
    Record<
      PoolName,
      {
        source: Origin;
        state: PoolState;
        age_s: number | null;
        error: ErrorCode | null;
      }
    >
  >;
  context: {
    claude: {
      remaining: number;
      model: string | null;
      sampled_at: string;
    } | null;
  };
  claude_hook: "installed" | "external" | "absent";
  legacy_agent: "absent" | "installed" | "foreign";
}

/** Everything here is safe to share: no paths, titles or account details. */
export function statusReport(options: {
  dir: string;
  config: Config;
  now: number;
  version: string;
  hook: StatusDocument["claude_hook"];
  legacy: StatusDocument["legacy_agent"];
}): StatusDocument {
  const { dir, config, now, version, hook, legacy } = options;
  const { snapshot, sources } = currentCache(dir, config, now);
  const pools: StatusDocument["pools"] = {};
  for (const pool of POOLS) {
    const source = sourceFor(config, pool);
    if (!source) continue;
    const { state, sampled_at } = snapshot.pools[pool];
    const sampled = parseTime(sampled_at);
    pools[pool] = {
      source: originFor(config, pool),
      state,
      age_s:
        sampled === undefined
          ? null
          : Math.max(0, Math.round((now - sampled) / 1000)),
      error: sources[source]?.error ?? null,
    };
  }
  const context = readClaudeContext(dir, now);
  return {
    v: 1,
    at: iso(now),
    version,
    plugin: readHeartbeat(dir, now),
    pools,
    context: {
      claude: context
        ? {
            remaining: context.remaining,
            model: context.model ?? null,
            sampled_at: context.sampled_at,
          }
        : null,
    },
    claude_hook: hook,
    legacy_agent: legacy,
  };
}

export function statusText(status: StatusDocument): string {
  const lines = [
    ["DeckMeter", status.version],
    ["Plugin", status.plugin.running ? "running" : "not running"],
    ...Object.entries(status.pools).map(([pool, { source, state, error }]) => [
      pool,
      `${state} (${source}${error ? `, ${error}` : ""})`,
    ]),
    ["Claude hook", status.claude_hook],
    ["Old usage job", status.legacy_agent],
  ];
  return lines.map(([name, value]) => `${name!.padEnd(16)}${value}\n`).join("");
}
