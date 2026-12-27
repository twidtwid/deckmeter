import { statSync } from "node:fs";
import type { Source, SourceResult } from "../collect.js";
import { isNumber, isObject, iso } from "../contract.js";
import { openRouterKeyPath, readSmall } from "../files.js";

const BASE = "https://openrouter.ai/api/v1";
const TIMEOUT_MS = 2_000;
const cents = (value: number) => Math.round(value * 100) / 100;

/** `credits` is undefined when OpenRouter refused to show the balance. */
export function parseOpenRouter(
  credits: unknown,
  key: unknown,
  now: number,
): SourceResult {
  const keyData = isObject(key) ? key["data"] : undefined;
  if (
    !isObject(keyData) ||
    !isNumber(keyData["usage_weekly"]) ||
    keyData["usage_weekly"] < 0
  )
    return { error: "bad_output" };
  let left: number;
  if (credits === undefined) {
    const limit = keyData["limit_remaining"];
    if (!isNumber(limit)) return { error: "refused" };
    left = limit;
  } else {
    const data = isObject(credits) ? credits["data"] : undefined;
    if (
      !isObject(data) ||
      !isNumber(data["total_credits"]) ||
      !isNumber(data["total_usage"])
    )
      return { error: "bad_output" };
    left = data["total_credits"] - data["total_usage"];
  }
  const usdToday =
    isNumber(keyData["usage_daily"]) && keyData["usage_daily"] >= 0
      ? cents(keyData["usage_daily"])
      : undefined;
  const usdWeek = cents(keyData["usage_weekly"]);
  const usdMonth =
    isNumber(keyData["usage_monthly"]) && keyData["usage_monthly"] >= 0
      ? cents(keyData["usage_monthly"])
      : undefined;
  return {
    pools: {
      openrouter: {
        state: "fresh",
        sampled_at: iso(now),
        limit_reached: left <= 0,
        usd_left: cents(left),
        usd_per_day: cents(usdWeek / 7),
        ...(usdToday !== undefined ? { usd_today: usdToday } : {}),
        usd_week: usdWeek,
        ...(usdMonth !== undefined ? { usd_month: usdMonth } : {}),
      },
    },
    ...(credits === undefined ? { basis: "key_limit" as const } : {}),
  };
}

/** The key from the environment, or from a file only its owner can read. */
export function readKey(options: {
  env: NodeJS.ProcessEnv;
  file: string;
}): string | undefined {
  const fromEnv = options.env["OPENROUTER_API_KEY"]?.trim();
  if (fromEnv) return fromEnv;
  try {
    if (
      process.platform !== "win32" &&
      (statSync(options.file).mode & 0o077) !== 0
    )
      return undefined;
  } catch {
    return undefined;
  }
  return readSmall(options.file, 1_024)?.trim() || undefined;
}

export async function fetchOpenRouter(options: {
  key: string;
  now: number;
  signal: AbortSignal;
  fetch?: typeof fetch;
}): Promise<SourceResult> {
  const { key, now, signal, fetch: request = fetch } = options;
  const limit = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
  // Errors from fetch are never passed on: they can describe the request.
  const get = async (path: string) => {
    const response = await request(BASE + path, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      redirect: "error",
      signal: limit,
    });
    const refused = response.status === 401 || response.status === 403;
    if (!response.ok) {
      await response.body?.cancel();
      return { refused, body: undefined, failed: !refused };
    }
    return {
      refused: false,
      failed: false,
      body: (await response.json()) as unknown,
    };
  };
  try {
    const [credits, info] = await Promise.all([get("/credits"), get("/key")]);
    if (info.refused) return { error: "refused" };
    if (credits.failed || info.failed) return { error: "offline" };
    return parseOpenRouter(credits.body, info.body, now);
  } catch (error) {
    if (limit.aborted) return { error: "timeout" };
    return { error: error instanceof SyntaxError ? "bad_output" : "offline" };
  }
}

export const openrouterSource: Source = async ({ now, signal }) => {
  const key = readKey({ env: process.env, file: openRouterKeyPath() });
  if (!key) return { error: "no_key" };
  return fetchOpenRouter({ key, now, signal });
};
