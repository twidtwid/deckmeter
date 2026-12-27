import { describe, expect, it } from "vitest";
import type { Cached, ErrorCode } from "../../src/telemetry/cache.js";
import type { Config } from "../../src/telemetry/config.js";
import {
  emptySnapshot,
  iso,
  type Pool,
  type PoolName,
  type QuotaWindow,
} from "../../src/telemetry/contract.js";
import {
  formatLocalReset,
  meterView,
  viewCount,
} from "../../src/telemetry/view.js";
import { meterKeySvg } from "../../src/lib/visuals.js";

const NOW = Date.parse("2026-12-26T22:00:00Z");
const HOUR = 3600;
const at = (seconds: number) => iso(NOW + seconds * 1000);
const local: Config = { sources: { default: "local" } };
const remote: Config = {
  remote: { url: "https://host.example.ts.net/q", label: "STUDIO" },
  sources: { default: "remote" },
};
const week = (remaining: number, over: Partial<QuotaWindow> = {}) => ({
  id: "7d",
  remaining,
  resets_at: at(47 * HOUR),
  length_s: 604800,
  ...over,
});
const five = (remaining: number, over: Partial<QuotaWindow> = {}) => ({
  id: "5h",
  remaining,
  resets_at: at(3 * HOUR),
  length_s: 18000,
  ...over,
});
const pool = (windows: QuotaWindow[], over: Partial<Pool> = {}): Pool => ({
  state: "fresh",
  sampled_at: at(-60),
  limit_reached: false,
  windows,
  ...over,
});
const view = (
  name: PoolName,
  value: Pool | undefined,
  over: {
    step?: number;
    config?: Config;
    error?: ErrorCode;
    basis?: "key_limit";
  } = {},
) => {
  const { config = local, error = null, basis } = over;
  const meta = { attempted_at: NOW, error, ...(basis ? { basis } : {}) };
  const cached: Cached = {
    snapshot: emptySnapshot(NOW),
    sources: { claude: meta, agy: meta, openrouter: meta, remote: meta },
    origins: {},
  };
  if (value) cached.snapshot.pools[name] = value;
  return meterView(name, over.step ?? 0, cached, config, NOW);
};

describe("what a key shows", () => {
  it("shows the window in the heading and only the reset countdown in the footer", () => {
    expect(view("claude", pool([week(0.83)]))).toEqual({
      heading: "CLAUDE WEEKLY",
      value: "83%",
      footer: "RESETS IN 2D",
      bar: 0.83,
      tone: "ok",
    });
  });

  it.each([
    [0.31, "ok"],
    [0.3, "warn"],
    [0.1, "low"],
  ])("colors %s left as %s", (left, tone) => {
    expect(view("claude", pool([week(left)])).tone).toBe(tone);
  });

  it("cycles a 1-window provider between remaining % and local reset time", () => {
    const only = pool([week(0.83)]);
    expect(viewCount("claude", only)).toBe(2);
    expect(view("claude", only, { step: 0 })).toMatchObject({
      heading: "CLAUDE WEEKLY",
      value: "83%",
      footer: "RESETS IN 2D",
    });
    expect(view("claude", only, { step: 1 })).toEqual({
      heading: "CLAUDE RESET",
      value: formatLocalReset(NOW + 47 * HOUR * 1000),
      footer: "WEEKLY · 83%",
      bar: 0.83,
      tone: "ok",
    });
    expect(view("claude", only, { step: 2 })).toEqual(
      view("claude", only, { step: 0 }),
    );
    expect(
      view("codex", pool([week(0.8, { resets_at: null })]), { step: 1 }),
    ).toMatchObject({
      heading: "CODEX RESET",
      value: "NO RESET",
      footer: "WEEKLY · 80%",
    });
  });

  it("starts with the longest window and switches header cleanly on 5-hour", () => {
    const both = pool([five(0.9), week(0.7)]);
    expect(view("gemini", both)).toMatchObject({
      heading: "GEMINI WEEKLY",
      value: "70%",
      footer: "RESETS IN 2D",
    });
    expect(view("gemini", both, { step: 1 })).toMatchObject({
      heading: "GEMINI 5-HR",
      value: "90%",
      footer: "RESETS IN 3H",
    });
    expect(view("agy-3p", both)).toMatchObject({
      heading: "AGY CLAUDE WK",
      value: "70%",
      footer: "RESETS IN 2D",
    });
    expect(view("agy-3p", both, { step: 1 })).toMatchObject({
      heading: "AGY CLAUDE 5H",
      value: "90%",
      footer: "RESETS IN 3H",
    });
  });

  it("shows FULL or READY when a window has no reset time", () => {
    expect(view("agy-3p", pool([week(1, { resets_at: null })]))).toMatchObject({
      heading: "AGY CLAUDE WK",
      value: "100%",
      footer: "FULL",
    });
    expect(view("codex", pool([week(0.8, { resets_at: null })]))).toMatchObject(
      {
        heading: "CODEX WEEKLY",
        value: "80%",
        footer: "READY",
      },
    );
  });

  it("dims an old sample and gives its age without repeating the window", () => {
    const old = pool([week(0.83)], { sampled_at: at(-3 * HOUR) });
    expect(view("claude", old)).toMatchObject({
      heading: "CLAUDE WEEKLY",
      value: "83%",
      footer: "3H OLD",
      tone: "dim",
    });
  });

  it("does not present a passed reset as a fresh 100%", () => {
    const slept = pool([week(0.1, { resets_at: at(-60) })], {
      sampled_at: at(-9 * HOUR),
    });
    expect(view("claude", slept)).toMatchObject({
      heading: "CLAUDE WEEKLY",
      value: "100%",
      footer: "RESET PASSED",
      tone: "dim",
    });
  });

  it("says LIMIT for a hard limit with no windows", () => {
    expect(view("codex", pool([], { limit_reached: true }))).toMatchObject({
      heading: "CODEX",
      value: "LIMIT",
      footer: "",
      tone: "low",
    });
  });

  it("labels a remote with its window and says when it is offline", () => {
    const both = pool([five(0.9), week(0.83)]);
    expect(view("claude", both, { config: remote }).heading).toBe(
      "STUDIO CLAUDE 7D",
    );
    expect(view("claude", both, { config: remote, step: 1 }).heading).toBe(
      "STUDIO CLAUDE 5H",
    );
    const old = pool([week(0.83)], { sampled_at: at(-HOUR) });
    expect(
      view("claude", old, { config: remote, error: "offline" }),
    ).toMatchObject({
      heading: "STUDIO CLAUDE 7D",
      value: "83%",
      footer: "OFFLINE",
      tone: "dim",
    });
  });

  it("shows the exhausted blocking window when limit_reached with another healthy window", () => {
    const blocked = pool([week(0.72), five(0)], { limit_reached: true });
    expect(view("claude", blocked)).toEqual({
      heading: "CLAUDE 5-HR",
      value: "LIMIT",
      footer: "RESETS IN 3H",
      bar: 0,
      tone: "low",
    });
  });

  it("shows OpenRouter balance and cycles through daily, weekly, and monthly spend", () => {
    const money = (usd_left: number, over: Partial<Pool> = {}): Pool => ({
      state: "fresh",
      sampled_at: at(-60),
      limit_reached: usd_left <= 0,
      usd_left,
      usd_per_day: 0.45,
      ...over,
    });
    const full = money(18.4, {
      usd_today: 0.62,
      usd_week: 3.15,
      usd_month: 11.8,
    });
    expect(viewCount("openrouter", full)).toBe(4);
    expect(view("openrouter", full, { step: 0 })).toEqual({
      heading: "OPENROUTER",
      value: "$18.40",
      footer: "BALANCE",
      bar: 18.4 / 25,
      tone: "ok",
    });
    expect(view("openrouter", full, { step: 1 })).toEqual({
      heading: "OPENROUTER",
      value: "$0.62",
      footer: "SPENT TODAY",
      bar: null,
      tone: "ok",
    });
    expect(view("openrouter", full, { step: 2 })).toEqual({
      heading: "OPENROUTER",
      value: "$3.15",
      footer: "THIS WEEK",
      bar: null,
      tone: "ok",
    });
    expect(view("openrouter", full, { step: 3 })).toEqual({
      heading: "OPENROUTER",
      value: "$11.80",
      footer: "THIS MONTH",
      bar: null,
      tone: "ok",
    });
    expect(view("openrouter", full, { step: 4 })).toEqual(
      view("openrouter", full, { step: 0 }),
    );

    const legacy = money(18.4);
    expect(viewCount("openrouter", legacy)).toBe(1);
    expect(view("openrouter", legacy).footer).toBe("BALANCE");
    expect(view("openrouter", money(4.2)).tone).toBe("low");
    expect(view("openrouter", money(12)).tone).toBe("warn");
    expect(view("openrouter", money(74.5), { basis: "key_limit" }).footer).toBe(
      "KEY LIMIT",
    );
    expect(view("openrouter", money(0)).value).toBe("LIMIT");

    const staleOr = money(18.4, {
      sampled_at: at(-3 * HOUR),
      usd_today: 0.62,
      usd_week: 3.15,
      usd_month: 11.8,
    });
    expect(view("openrouter", staleOr, { step: 0 })).toMatchObject({
      value: "$18.40",
      footer: "BALANCE · 3H OLD",
      tone: "dim",
    });
    expect(view("openrouter", staleOr, { step: 1 })).toMatchObject({
      value: "$0.62",
      footer: "SPENT TODAY · 3H OLD",
      tone: "dim",
    });
    expect(
      view("openrouter", staleOr, {
        step: 2,
        config: remote,
        error: "offline",
      }),
    ).toMatchObject({
      value: "$3.15",
      footer: "THIS WEEK · OFFLINE",
      tone: "dim",
    });
  });

  it.each<[ErrorCode | undefined, string]>([
    ["signed_out", "SIGN IN"],
    ["cli_not_found", "NO CLI"],
    ["no_key", "NO KEY"],
    ["offline", "OFFLINE"],
    ["bad_output", "NO DATA"],
    [undefined, "NO DATA"],
  ])("says why data is missing: %s", (error, value) => {
    for (const name of ["gemini", "openrouter"] as const) {
      const shown = view(name, undefined, error ? { error } : {});
      expect(shown).toMatchObject({ value, bar: null, tone: "dim" });
      expect(meterKeySvg(shown, "#FFFFFF")).not.toMatch(/\$|\d%/);
    }
  });
});
