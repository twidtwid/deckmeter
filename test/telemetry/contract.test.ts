import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  agePool,
  parseSnapshot,
  POOLS,
  type Pool,
} from "../../src/telemetry/contract.js";

const root = resolve(import.meta.dirname, "../fixtures/quota-snapshot-v1");
const fixture = (name: string) =>
  JSON.parse(readFileSync(resolve(root, `${name}.json`), "utf8"));
const NOW = Date.parse("2026-12-26T22:00:00Z");
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();
const claude = (over: Partial<Pool> = {}): Pool => ({
  state: "fresh",
  sampled_at: ago(60),
  limit_reached: false,
  windows: [
    { id: "7d", remaining: 0.4, resets_at: ago(-86400), length_s: 604800 },
    { id: "5h", remaining: 0.2, resets_at: ago(-3600), length_s: 18000 },
  ],
  ...over,
});

describe("quota-snapshot.v1", () => {
  it.each(readdirSync(root))("matches fixture %s", (file) => {
    const { now, input, expect: wanted } = fixture(file.replace(".json", ""));
    const result = parseSnapshot(input, Date.parse(now));
    if (wanted === null) return expect(result).toBeUndefined();
    for (const name of POOLS) {
      const pool = result!.pools[name];
      expect(
        {
          missing: pool.state === "missing",
          windows: (pool.windows ?? []).map((window) => ({
            remaining: window.remaining,
            assumed_reset: window.assumed_reset ?? false,
          })),
        },
        name,
      ).toEqual(wanted.pools[name]);
    }
  });

  it("refuses NaN and Infinity in numbers", () => {
    const { now, input } = fixture("all_pools");
    input.pools.claude.windows[0].remaining = Number.NaN;
    input.pools.openrouter.usd_left = Number.POSITIVE_INFINITY;
    const { pools } = parseSnapshot(input, Date.parse(now))!;
    expect(pools.claude.state).toBe("missing");
    expect(pools.openrouter.state).toBe("missing");
    expect(pools.codex.state).toBe("fresh");
  });

  it("accepts optional OpenRouter spend fields and rejects invalid ones", () => {
    const { now, input } = fixture("all_pools");
    input.pools.openrouter.usd_today = 0.62;
    input.pools.openrouter.usd_week = 3.15;
    input.pools.openrouter.usd_month = 11.8;
    const parsed = parseSnapshot(input, Date.parse(now))!.pools.openrouter;
    expect(parsed).toMatchObject({
      usd_left: 18.4,
      usd_today: 0.62,
      usd_week: 3.15,
      usd_month: 11.8,
    });
    input.pools.openrouter.usd_today = null;
    input.pools.openrouter.usd_week = -1;
    input.pools.openrouter.usd_month = Number.NaN;
    const partial = parseSnapshot(input, Date.parse(now))!.pools.openrouter;
    expect(partial.state).toBe("fresh");
    expect(partial.usd_left).toBe(18.4);
    expect(partial.usd_today).toBeUndefined();
    expect(partial.usd_week).toBeUndefined();
    expect(partial.usd_month).toBeUndefined();
  });

  it("drops dollar fields from a missing pool", () => {
    const { now, input } = fixture("missing_pools");
    const { openrouter } = parseSnapshot(input, Date.parse(now))!.pools;
    expect(openrouter.usd_left).toBeUndefined();
  });

  it("works out staleness from the sample, not from the label", () => {
    expect(
      agePool("claude", claude({ sampled_at: ago(1801) }), NOW).state,
    ).toBe("stale");
    expect(
      agePool("claude", claude({ sampled_at: ago(1799), state: "stale" }), NOW)
        .state,
    ).toBe("fresh");
  });

  it("never upgrades estimated or missing", () => {
    expect(agePool("claude", claude({ state: "estimated" }), NOW).state).toBe(
      "estimated",
    );
    expect(agePool("claude", claude({ state: "missing" }), NOW).state).toBe(
      "missing",
    );
  });

  it("resets only the window whose time has passed", () => {
    const pool = claude();
    pool.windows![1]!.resets_at = ago(1);
    expect(agePool("claude", pool, NOW).windows).toMatchObject([
      { id: "7d", remaining: 0.4 },
      { id: "5h", remaining: 1, assumed_reset: true },
    ]);
    expect(
      agePool("claude", pool, NOW).windows![0]!.assumed_reset,
    ).toBeUndefined();
  });

  it("ends a limit when its used-up window resets", () => {
    const pool = claude({ limit_reached: true });
    expect(agePool("claude", pool, NOW).limit_reached).toBe(true);
    pool.windows![1] = {
      ...pool.windows![1]!,
      remaining: 0,
      resets_at: ago(1),
    };
    expect(agePool("claude", pool, NOW).limit_reached).toBe(false);
  });

  it("keeps a limit while another used-up window has not reset", () => {
    const [week, short] = claude().windows!;
    const pool = claude({
      limit_reached: true,
      windows: [
        { ...week!, remaining: 0 },
        { ...short!, remaining: 0, resets_at: ago(1) },
      ],
    });
    const aged = agePool("claude", pool, NOW);
    expect(aged.limit_reached).toBe(true);
    expect(aged.windows!.map(({ remaining }) => remaining)).toEqual([0, 1]);
    pool.windows![0]!.resets_at = ago(1);
    expect(agePool("claude", pool, NOW).limit_reached).toBe(false);
  });

  it("ignores a sample from the future", () => {
    expect(agePool("claude", claude({ sampled_at: ago(-61) }), NOW).state).toBe(
      "missing",
    );
  });
});
