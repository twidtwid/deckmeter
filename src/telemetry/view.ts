import type { Cached, ErrorCode } from "./cache.js";
import { sourceFor } from "./collect.js";
import { originFor, type Config } from "./config.js";
import {
  agePool,
  FIVE_HOURS_S,
  parseTime,
  WEEK_S,
  type Pool,
  type PoolName,
  type QuotaWindow,
} from "./contract.js";

export interface MeterView {
  heading: string;
  value: string;
  footer: string;
  /** Fraction of the bar to fill; null draws no bar. */
  bar: number | null;
  tone: "ok" | "warn" | "low" | "dim";
}

const NAME: Record<PoolName, string> = {
  claude: "CLAUDE",
  codex: "CODEX",
  gemini: "GEMINI",
  "agy-3p": "AGY CLAUDE",
  openrouter: "OPENROUTER",
  cursor: "CURSOR",
};

/** Problems that a person can fix. */
export const PROBLEM: Partial<Record<ErrorCode, string>> = {
  signed_out: "SIGN IN",
  cli_not_found: "NO CLI",
  no_key: "NO KEY",
  offline: "OFFLINE",
};

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"] as const;

export function formatLocalReset(ms: number): string {
  const date = new Date(ms);
  const day = DAYS[date.getDay()]!;
  const hour24 = date.getHours();
  const hour12 = hour24 % 12 || 12;
  const minutes = date.getMinutes();
  const suffix = hour24 < 12 ? "AM" : "PM";
  return minutes === 0
    ? `${day} ${hour12} ${suffix}`
    : `${day} ${hour12}:${String(minutes).padStart(2, "0")} ${suffix}`;
}

function until(ms: number): string {
  return ms >= DAY_MS
    ? `${Math.ceil(ms / DAY_MS)}D`
    : `${Math.max(1, Math.ceil(ms / HOUR_MS))}H`;
}

function age(ms: number): string {
  if (ms >= DAY_MS) return `${Math.floor(ms / DAY_MS)}D`;
  if (ms >= HOUR_MS) return `${Math.floor(ms / HOUR_MS)}H`;
  return `${Math.max(1, Math.floor(ms / 60_000))}M`;
}

function windowHeading(
  name: PoolName,
  window: QuotaWindow | undefined,
  remoteLabel?: string,
): string {
  if (remoteLabel) {
    const tag =
      window?.length_s === WEEK_S
        ? " 7D"
        : window?.length_s === FIVE_HOURS_S
          ? " 5H"
          : "";
    return `${remoteLabel} ${NAME[name]}${tag}`;
  }
  if (name === "openrouter" || !window) return NAME[name];
  if (window.length_s === WEEK_S)
    return name === "agy-3p" ? "AGY CLAUDE WK" : `${NAME[name]} WEEKLY`;
  if (window.length_s === FIVE_HOURS_S)
    return name === "agy-3p" ? "AGY CLAUDE 5H" : `${NAME[name]} 5-HR`;
  return NAME[name];
}

/** The longest window first, so a key opens on the weekly limit. */
export function orderedWindows(pool: Pool): QuotaWindow[] {
  return [...(pool.windows ?? [])].sort(
    (left, right) => right.length_s - left.length_s,
  );
}

function formatUsd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

function openRouterViews(
  pool: Pool,
  keyLimit: boolean,
): Pick<MeterView, "value" | "footer" | "bar" | "tone">[] {
  const left = pool.usd_left ?? 0;
  const views: Pick<MeterView, "value" | "footer" | "bar" | "tone">[] = [
    {
      value: formatUsd(left),
      footer: keyLimit ? "KEY LIMIT" : "BALANCE",
      bar: Math.max(0, Math.min(1, left / 25)),
      tone: left < 5 ? "low" : left < 15 ? "warn" : "ok",
    },
  ];
  if (pool.usd_today !== undefined)
    views.push({
      value: formatUsd(pool.usd_today),
      footer: "SPENT TODAY",
      bar: null,
      tone: "ok",
    });
  if (pool.usd_week !== undefined)
    views.push({
      value: formatUsd(pool.usd_week),
      footer: "THIS WEEK",
      bar: null,
      tone: "ok",
    });
  if (pool.usd_month !== undefined)
    views.push({
      value: formatUsd(pool.usd_month),
      footer: "THIS MONTH",
      bar: null,
      tone: "ok",
    });
  return views;
}

/** Number of distinct views a key or dial cycles through for this pool. */
export function viewCount(name: PoolName, pool: Pool): number {
  if (pool.state === "missing" || pool.limit_reached) return 1;
  if (name === "openrouter") return openRouterViews(pool, false).length;
  const count = orderedWindows(pool).length;
  return count === 1 ? 2 : Math.max(1, count);
}

/** What one key shows. Missing data never looks like 0%, 100% or $0. */
export function meterView(
  name: PoolName,
  step: number,
  cached: Cached,
  config: Config,
  now: number,
): MeterView {
  const pool = agePool(name, cached.snapshot.pools[name], now);
  const source = sourceFor(config, name);
  const meta = source ? cached.sources[source] : undefined;
  const remote = originFor(config, name) === "remote";
  const label = remote ? config.remote?.label : undefined;

  if (pool.state === "missing")
    return {
      heading: windowHeading(name, undefined, label),
      value: (meta?.error && PROBLEM[meta.error]) || "NO DATA",
      footer: "",
      bar: null,
      tone: "dim",
    };

  const windows = orderedWindows(pool);
  const exhausted = pool.limit_reached
    ? windows.filter((item) => item.remaining <= 0)
    : [];
  const activeWindows = exhausted.length ? exhausted : windows;
  const window = activeWindows[step % (activeWindows.length || 1)];
  const heading = windowHeading(name, window, label);
  const reset = parseTime(window?.resets_at);
  const countdown =
    reset !== undefined && reset > now ? `RESETS IN ${until(reset - now)}` : "";

  let view: MeterView;
  if (name === "openrouter" && !pool.limit_reached) {
    const orViews = openRouterViews(pool, meta?.basis === "key_limit");
    view = {
      heading,
      ...orViews[step % orViews.length]!,
    };
  } else if (pool.limit_reached || !window)
    view = {
      heading,
      value: "LIMIT",
      footer: countdown,
      bar: 0,
      tone: "low",
    };
  else if (windows.length === 1 && step % 2 === 1) {
    const percent = Math.round(window.remaining * 100);
    const periodLabel =
      window.length_s === WEEK_S
        ? "WEEKLY"
        : window.length_s === FIVE_HOURS_S
          ? "5-HR"
          : "LIMIT";
    const resetHeading = label
      ? `${label} ${NAME[name]} RESET`
      : `${NAME[name]} RESET`;
    const resetValue = window.assumed_reset
      ? "PASSED"
      : reset !== undefined && reset > now
        ? formatLocalReset(reset)
        : "NO RESET";
    view = {
      heading: resetHeading,
      value: resetValue,
      footer: `${periodLabel} · ${percent}%`,
      bar: window.remaining,
      tone:
        window.assumed_reset || pool.state === "estimated"
          ? "dim"
          : percent <= 10
            ? "low"
            : percent <= 30
              ? "warn"
              : "ok",
    };
  } else {
    const percent = Math.round(window.remaining * 100);
    view = {
      heading,
      value: `${percent}%`,
      footer: countdown || (percent >= 100 ? "FULL" : "READY"),
      bar: window.remaining,
      tone: percent <= 10 ? "low" : percent <= 30 ? "warn" : "ok",
    };
    if (window.assumed_reset)
      view = { ...view, footer: "RESET PASSED", tone: "dim" };
    else if (pool.state === "estimated")
      view = { ...view, footer: "ESTIMATED", tone: "dim" };
  }
  if (pool.state === "stale") {
    const old = age(now - (parseTime(pool.sampled_at) ?? now));
    const staleTag =
      remote && (meta?.error === "offline" || meta?.error === "timeout")
        ? "OFFLINE"
        : `${old} OLD`;
    view = {
      ...view,
      footer:
        name === "openrouter" && !pool.limit_reached && view.footer
          ? `${view.footer} · ${staleTag}`
          : window?.assumed_reset
            ? view.footer
            : staleTag,
      tone: "dim",
    };
  }
  return view;
}
