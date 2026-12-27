import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FakeStreamDeckAction } from "./helpers/fake-streamdeck-action.js";

vi.mock("@elgato/streamdeck", () => ({
  SingletonAction: class {
    actions: unknown[] = [];
  },
}));

import { HealthAction } from "../src/actions/health.js";
import { collectHealth, healthSummaryView } from "../src/lib/health.js";
import type { Cached } from "../src/telemetry/cache.js";
import { emptySnapshot, iso } from "../src/telemetry/contract.js";
import { QuotaService } from "../src/telemetry/service.js";

const NOW = Date.now();
const cached = (): Cached => {
  const snapshot = emptySnapshot(NOW);
  const pool = (age: number) => ({
    state: "fresh" as const,
    sampled_at: iso(NOW - age),
    limit_reached: false,
    windows: [{ id: "7d", remaining: 0.7, resets_at: null, length_s: 604_800 }],
  });
  snapshot.pools.claude = pool(0);
  snapshot.pools.codex = { ...pool(9 * 3_600_000), state: "stale" };
  return {
    snapshot,
    sources: { agy: { attempted_at: NOW, error: "signed_out" } },
    origins: {},
  };
};
const items = (over = {}) =>
  collectHealth({
    cached: cached(),
    config: { sources: { default: "local" } },
    now: NOW,
    hook: "installed",
    legacy: "absent",
    ...over,
  });

describe("Health", () => {
  it("names the problem with each source", () => {
    expect(items()).toEqual([
      { name: "CLAUDE", value: "70% LEFT", healthy: true },
      { name: "CODEX", value: "STALE", healthy: false },
      { name: "ANTIGRAVITY", value: "SIGN IN", healthy: false },
      { name: "OPENROUTER", value: "NO DATA", healthy: false },
      { name: "CLAUDE HOOK", value: "INSTALLED", healthy: true },
    ]);
    expect(items({ hook: "absent" }).at(-1)).toEqual({
      name: "CLAUDE HOOK",
      value: "NOT INSTALLED",
      healthy: false,
    });
  });

  it("summarizes overall health uniformly as ALL OK or N ISSUES", () => {
    const allOk = [
      { name: "CLAUDE", value: "82% LEFT", healthy: true },
      { name: "CODEX", value: "99% LEFT", healthy: true },
      { name: "ANTIGRAVITY", value: "64% LEFT", healthy: true },
      { name: "OPENROUTER", value: "$18.40 LEFT", healthy: true },
      { name: "CLAUDE HOOK", value: "INSTALLED", healthy: true },
    ];
    expect(healthSummaryView(allOk)).toEqual({
      heading: "HEALTH",
      value: "ALL OK",
      footer: "5/5 READY",
      bar: 1,
      tone: "ok",
    });
    expect(healthSummaryView(items())).toEqual({
      heading: "HEALTH",
      value: "3 ISSUES",
      footer: "2/5 READY",
      bar: 0.4,
      tone: "low",
    });
  });

  it("puts the old background job first", () => {
    expect(items({ legacy: "installed" })[0]).toEqual({
      name: "OLD HELPER",
      value: "REMOVE",
      healthy: false,
    });
    expect(items({ legacy: "foreign" })).toHaveLength(5);
  });

  it("shows summary first, then each item on press", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dm-health-"));
    const none = async () => ({ pools: {} });
    const service = new QuotaService({
      dir,
      configPath: join(dir, "config.json"),
      sources: {
        agy: none,
        claude: none,
        codex: none,
        openrouter: none,
        remote: none,
      },
    });
    const action = new HealthAction(service, () => items());
    const deck = new FakeStreamDeckAction({});
    const event = { action: deck } as never;
    const seen: string[] = [];
    const look = () => {
      const { value } = deck.calls
        .filter(({ method }) => method === "setImage")
        .at(-1)!;
      const svg = Buffer.from(
        String(value).split(",")[1]!,
        "base64",
      ).toString();
      seen.push([...svg.matchAll(/>([^<>\s][^<>]*)<\/text>/g)][0]![1]!);
    };
    await action.onWillAppear(event);
    look();
    for (let press = 0; press < 6; press += 1) {
      await action.onKeyDown(event);
      look();
    }
    expect(seen).toEqual([
      "HEALTH",
      "CLAUDE",
      "CODEX",
      "ANTIGRAVITY",
      "OPENROUTER",
      "CLAUDE HOOK",
      "HEALTH",
    ]);
  });
});
