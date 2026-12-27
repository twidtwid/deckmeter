import type { LegacyState } from "../cli/cleanup-legacy.js";
import type { Cached, ErrorCode } from "../telemetry/cache.js";
import { sourceFor } from "../telemetry/collect.js";
import type { Config } from "../telemetry/config.js";
import type { PoolName } from "../telemetry/contract.js";
import { meterView, PROBLEM, type MeterView } from "../telemetry/view.js";

export interface HealthItem {
  name: string;
  value: string;
  healthy: boolean;
}

export const HEALTH_POOLS = [
  "claude",
  "codex",
  "gemini",
  "openrouter",
] as const satisfies readonly PoolName[];

const NAME: Record<(typeof HEALTH_POOLS)[number], string> = {
  claude: "CLAUDE",
  codex: "CODEX",
  gemini: "ANTIGRAVITY",
  openrouter: "OPENROUTER",
};

const ERROR: Record<ErrorCode, string> = {
  signed_out: "SIGN IN",
  cli_not_found: "NO CLI",
  no_key: "NO KEY",
  offline: "OFFLINE",
  timeout: "TIMEOUT",
  bad_output: "BAD OUTPUT",
  refused: "REFUSED",
  ...PROBLEM,
};

/** What the Health key and the doctor show, from what was last read. */
export function collectHealth(options: {
  cached: Cached;
  config: Config;
  now: number;
  hook: "installed" | "external" | "absent";
  legacy: LegacyState;
}): HealthItem[] {
  const { cached, config, now, hook, legacy } = options;
  const items = HEALTH_POOLS.map((pool): HealthItem => {
    const { state } = cached.snapshot.pools[pool];
    const source = sourceFor(config, pool);
    const error = source ? cached.sources[source]?.error : undefined;
    const { value } = meterView(pool, 0, cached, config, now);
    return {
      name: NAME[pool],
      value: error
        ? ERROR[error]
        : state === "stale"
          ? "STALE"
          : /^[$\d]/.test(value)
            ? `${value} LEFT`
            : value,
      healthy: !error && (state === "fresh" || state === "estimated"),
    };
  });
  items.push({
    name: "CLAUDE HOOK",
    value: hook === "absent" ? "NOT INSTALLED" : hook.toUpperCase(),
    healthy: hook !== "absent",
  });
  // First, so that nobody has to look for it.
  if (legacy === "installed")
    items.unshift({ name: "OLD HELPER", value: "REMOVE", healthy: false });
  return items;
}

/** Summary card for the Health key (step 0): uniform DeckMeter meter grammar. */
export function healthSummaryView(items: readonly HealthItem[]): MeterView {
  const total = items.length;
  const ok = items.filter((item) => item.healthy).length;
  const issues = total - ok;
  if (issues === 0) {
    return {
      heading: "HEALTH",
      value: "ALL OK",
      footer: `${ok}/${total} READY`,
      bar: 1,
      tone: "ok",
    };
  }
  return {
    heading: "HEALTH",
    value: issues === 1 ? "1 ISSUE" : `${issues} ISSUES`,
    footer: `${ok}/${total} READY`,
    bar: total > 0 ? ok / total : 0,
    tone: "low",
  };
}

/** Detail card for an individual health check when cycling with key presses. */
export function healthItemView(item: HealthItem): MeterView {
  return {
    heading: item.name,
    value: item.healthy ? "OK" : item.value,
    footer: item.healthy ? item.value : "CHECK",
    bar: item.healthy ? 1 : 0,
    tone: item.healthy ? "ok" : "low",
  };
}

export class HealthTransitionLogger {
  readonly #previous = new Map<string, string>();

  observe(items: readonly HealthItem[], log: (message: string) => void): void {
    for (const { name, value, healthy } of items) {
      const state = healthy ? "OK" : value;
      if (this.#previous.get(name) === state) continue;
      this.#previous.set(name, state);
      log(`Health: ${name} is ${state}`);
    }
  }
}
