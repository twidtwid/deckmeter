import { describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONTEXT_STALE_MS,
  contextAvailabilityFromLines,
} from "../src/lib/context.js";
import { HealthTransitionLogger } from "../src/lib/health.js";

function contextLine(timestamp: string, info: unknown): string {
  return JSON.stringify({
    timestamp,
    payload: { type: "token_count", info },
  });
}

describe("reason-coded health diagnostics", () => {
  it("runs bundled entries with the build identity and the caller's environment", async () => {
    // The doctor goes through this runner; it must embed the same build
    // identity as the plugin bundle and forward its environment.
    const { runBundled } = await import(
      new URL("../scripts/lib/bundle-entry.mjs", import.meta.url).href
    );
    const directory = mkdtempSync(join(tmpdir(), "streamdeck-bundle-entry-"));
    const entry = join(directory, "entry.mjs");
    const report = join(directory, "report.json");
    writeFileSync(
      entry,
      [
        'import { writeFileSync } from "node:fs";',
        "writeFileSync(process.env.FIXTURE_REPORT, JSON.stringify({",
        "  given: process.env.FIXTURE_VALUE,",
        "  build: __STREAMDECK_CODEX_BUILD__,",
        "}));",
      ].join("\n"),
    );
    const status = await runBundled({
      root: process.cwd(),
      entry,
      cacheName: "bundle-entry-test",
      env: {
        FIXTURE_VALUE: "given",
        FIXTURE_REPORT: report,
      },
    });
    expect(status).toBe(0);
    const written = JSON.parse(readFileSync(report, "utf8"));
    expect(written.given).toBe("given");
    expect(written.build).toMatchObject({
      schemaVersion: 1,
      pluginVersion: expect.stringMatching(/^\d+\.\d+\.\d+\.\d+$/),
      commit: expect.stringMatching(/^[0-9a-f]{40}$/),
    });
    expect(["clean", "dirty"]).toContain(written.build.treeState);
    spawnSync("trash", [directory]);
  });

  it("distinguishes missing, malformed, stale, and ready context", () => {
    const now = Date.parse("2026-08-31T20:00:00Z");
    expect(contextAvailabilityFromLines("", "thread", now)).toMatchObject({
      state: "unavailable",
      reason: "not-exposed",
    });
    expect(
      contextAvailabilityFromLines(
        contextLine("2026-08-31T19:59:00Z", { model_context_window: "bad" }),
        "thread",
        now,
      ),
    ).toMatchObject({ state: "unavailable", reason: "unsupported-schema" });
    expect(
      contextAvailabilityFromLines(
        contextLine(new Date(now - CONTEXT_STALE_MS - 1).toISOString(), {
          last_token_usage: { total_tokens: 100 },
          model_context_window: 1_000,
        }),
        "thread",
        now,
      ),
    ).toMatchObject({ state: "unavailable", reason: "stale" });
    expect(
      contextAvailabilityFromLines(
        contextLine("2026-08-31T19:59:00Z", {
          last_token_usage: { total_tokens: 250 },
          model_context_window: 1_000,
        }),
        "thread",
        now,
      ),
    ).toMatchObject({
      state: "ready",
      value: { remainingPercent: 75, threadId: "thread" },
    });
  });

  it("logs only a change in health", () => {
    const logger = new HealthTransitionLogger();
    const log = vi.fn();
    const codex = { name: "CODEX", value: "80% LEFT", healthy: true };
    logger.observe([codex], log);
    logger.observe([{ ...codex, value: "79% LEFT" }], log);
    expect(log).toHaveBeenCalledTimes(1);
    logger.observe([{ ...codex, value: "STALE", healthy: false }], log);
    expect(log).toHaveBeenLastCalledWith("Health: CODEX is STALE");
  });
});
