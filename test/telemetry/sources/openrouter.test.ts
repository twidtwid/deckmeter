import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  fetchOpenRouter,
  parseOpenRouter,
  readKey,
} from "../../../src/telemetry/sources/openrouter.js";

const NOW = Date.parse("2026-12-26T22:00:00Z");
const KEY = "test-key-do-not-print";
const credits = { data: { total_credits: 100, total_usage: 81.6 } };
const key = (over: object = {}) => ({
  data: { usage_weekly: 3.15, limit_remaining: null, label: KEY, ...over },
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const get = (reply: (url: string) => Response | Promise<Response>) => {
  const request = vi.fn(async (url: unknown) => reply(String(url)));
  return fetchOpenRouter({
    key: KEY,
    now: NOW,
    signal: new AbortController().signal,
    fetch: request as unknown as typeof fetch,
  });
};

describe("openrouter", () => {
  it("works out the balance and daily, weekly, and monthly spend", () => {
    expect(
      parseOpenRouter(
        credits,
        key({ usage_daily: 0.62, usage_weekly: 3.15, usage_monthly: 11.8 }),
        NOW,
      ),
    ).toEqual({
      pools: {
        openrouter: {
          state: "fresh",
          sampled_at: "2026-12-26T22:00:00Z",
          limit_reached: false,
          usd_left: 18.4,
          usd_per_day: 0.45,
          usd_today: 0.62,
          usd_week: 3.15,
          usd_month: 11.8,
        },
      },
    });
    expect(parseOpenRouter(credits, key(), NOW)).toEqual({
      pools: {
        openrouter: {
          state: "fresh",
          sampled_at: "2026-12-26T22:00:00Z",
          limit_reached: false,
          usd_left: 18.4,
          usd_per_day: 0.45,
          usd_week: 3.15,
        },
      },
    });
  });

  it("omits negative or non-finite optional spend and rejects negative weekly spend", () => {
    expect(
      parseOpenRouter(
        credits,
        key({
          usage_daily: -0.5,
          usage_weekly: 3.15,
          usage_monthly: Number.NaN,
        }),
        NOW,
      ),
    ).toEqual({
      pools: {
        openrouter: {
          state: "fresh",
          sampled_at: "2026-12-26T22:00:00Z",
          limit_reached: false,
          usd_left: 18.4,
          usd_per_day: 0.45,
          usd_week: 3.15,
        },
      },
    });
    expect(parseOpenRouter(credits, key({ usage_weekly: -1 }), NOW)).toEqual({
      error: "bad_output",
    });
  });

  it("reports an empty balance as a limit", () => {
    const empty = { data: { total_credits: 5, total_usage: 5 } };
    expect(parseOpenRouter(empty, key({ usage_weekly: 0 }), NOW)).toMatchObject(
      { pools: { openrouter: { limit_reached: true, usd_per_day: 0 } } },
    );
  });

  it("falls back to the key's own limit when the balance is refused", async () => {
    expect(
      await get((url) =>
        url.endsWith("/credits")
          ? json({}, 403)
          : json(key({ limit_remaining: 74.5 })),
      ),
    ).toMatchObject({
      basis: "key_limit",
      pools: { openrouter: { usd_left: 74.5 } },
    });
    expect(
      await get((url) =>
        url.endsWith("/credits") ? json({}, 403) : json(key()),
      ),
    ).toEqual({ error: "refused" });
  });

  it.each<[string, () => Response | Promise<Response>]>([
    ["refused", () => json({}, 401)],
    ["offline", () => json({}, 502)],
    ["offline", () => Promise.reject(new TypeError(`fetch failed ${KEY}`))],
    ["bad_output", () => new Response("<html>")],
  ])("reports %s without the key", async (error, reply) => {
    const result = await get(reply);
    expect(result).toEqual({ error });
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it("does not return the key's label", async () => {
    const result = await get((url) =>
      json(url.endsWith("/credits") ? credits : key()),
    );
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it("reads a key from the environment or a private file", () => {
    const file = join(mkdtempSync(join(tmpdir(), "dm-key-")), "k");
    expect(readKey({ env: {}, file })).toBeUndefined();
    writeFileSync(file, `${KEY}\n`, { mode: 0o600 });
    expect(readKey({ env: {}, file })).toBe(KEY);
    expect(readKey({ env: { OPENROUTER_API_KEY: "e" }, file })).toBe("e");
  });

  it.skipIf(process.platform === "win32")(
    "refuses a key file that others can read",
    () => {
      const file = join(mkdtempSync(join(tmpdir(), "dm-key-")), "k");
      writeFileSync(file, KEY, { mode: 0o644 });
      expect(readKey({ env: {}, file })).toBeUndefined();
    },
  );
});
