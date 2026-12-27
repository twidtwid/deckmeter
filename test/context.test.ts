import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  compactContext,
  contextDisplayFromLines,
  CONTEXT_STALE_MS,
  parseLatestContext,
  pickContext,
  toggleContextView,
} from "../src/lib/context.js";
import { readLatestCodexContext } from "../src/telemetry/sources/codex.js";
import { contextKeySvg } from "../src/lib/visuals.js";

const now = Date.parse("2026-07-25T18:00:00Z");
const threadId = "019f9a12-a287-72a2-bc79-d26a3e2b0cb5";

function tokenEvent(
  timestamp: string,
  usedTokens: number,
  maxTokens: number,
): string {
  return JSON.stringify({
    timestamp,
    payload: {
      type: "token_count",
      info: {
        last_token_usage: { total_tokens: usedTokens },
        model_context_window: maxTokens,
      },
    },
  });
}

describe("focused-chat context", () => {
  it("reads only a verified fresh snapshot for the supplied task", () => {
    expect(
      parseLatestContext(
        tokenEvent("2026-07-25T17:59:00Z", 82_256, 258_400),
        threadId,
        now,
      ),
    ).toEqual({
      threadId,
      usedTokens: 82_256,
      maxTokens: 258_400,
      remainingPercent: 68,
      observedAt: Date.parse("2026-07-25T17:59:00Z"),
    });
  });

  it("rejects missing, malformed, future, and stale values", () => {
    expect(parseLatestContext("", threadId, now)).toBeUndefined();
    expect(
      parseLatestContext(
        '{"payload":{"type":"token_count","info":{}}}',
        threadId,
        now,
      ),
    ).toBeUndefined();
    expect(
      parseLatestContext(
        tokenEvent("2026-07-25T18:02:00Z", 1, 100),
        threadId,
        now,
      ),
    ).toBeUndefined();
    expect(
      parseLatestContext(
        tokenEvent(new Date(now - CONTEXT_STALE_MS - 1).toISOString(), 1, 100),
        threadId,
        now,
      ),
    ).toBeUndefined();
  });

  it("toggles locally between remaining and exact compact views", () => {
    expect(toggleContextView("remaining")).toBe("exact");
    expect(toggleContextView("exact")).toBe("remaining");
    const snapshot = parseLatestContext(
      tokenEvent("2026-07-25T17:59:00Z", 82_256, 258_400),
      threadId,
      now,
    );
    expect(compactContext(snapshot)).toBe("82K/258K");

    const remaining = contextKeySvg(snapshot, "remaining");
    expect(remaining).toContain(">CODEX CONTEXT</text>");
    expect(remaining).toContain(">68%</text>");
    expect(remaining).not.toContain("BAR");

    const exact = contextKeySvg(snapshot, "exact");
    expect(exact).toContain(">82K <tspan");
    expect(exact).toContain(">258K <tspan");
    expect(exact).toContain(">USED</tspan>");
    expect(exact).toContain(">MAX</tspan>");
    expect(exact).not.toContain("BAR");
    expect(exact).not.toContain(">LEFT</text>");
    expect(exact).not.toContain("...");
  });

  it("fills the meter by used percentage in both views", () => {
    const snapshot = parseLatestContext(
      tokenEvent("2026-07-25T17:59:00Z", 82_256, 258_400),
      threadId,
      now,
    );
    for (const view of ["remaining", "exact"] as const) {
      const svg = contextKeySvg(snapshot, view);
      expect(svg).toContain('width="33" height="8"');
    }
    expect(contextKeySvg(snapshot, "remaining")).not.toContain("BAR");
  });

  it("supports concise provider labels on dedicated context keys", () => {
    const snapshot = parseLatestContext(
      tokenEvent("2026-07-25T17:59:00Z", 180_000, 1_000_000),
      threadId,
      now,
    );
    const svg = contextKeySvg(snapshot, "remaining", {
      heading: "CLAUDE CONTEXT",
      accent: "#E7A589",
    });
    expect(svg).toContain("CLAUDE CONTEXT");
    expect(svg).toContain(">82%</text>");
    expect(svg).toContain('<rect width="144" height="6" fill="#E7A589"/>');
  });

  it("renders unknown instead of a sample number", () => {
    for (const mode of ["remaining", "exact"] as const) {
      const svg = contextKeySvg(undefined, mode);
      expect(svg).toContain(">CODEX CONTEXT</text>");
      expect(svg).toContain(">NO DATA</text>");
      expect(svg).not.toContain(">--");
      expect(svg).not.toContain(">USED</tspan>");
      expect(svg).not.toContain(">MAX</tspan>");
      expect(svg).not.toMatch(/>\d+%<\/text>/);
    }
  });
});

describe("idle context display", () => {
  it("retains an old reading for its exact chat, labelled cached in both views", () => {
    const value = contextDisplayFromLines(
      tokenEvent("2026-07-24T17:59:00Z", 25, 100),
      threadId,
      now,
    );
    expect(value).toMatchObject({
      threadId,
      remainingPercent: 75,
      cached: true,
    });
    for (const view of ["remaining", "exact"] as const)
      expect(contextKeySvg(value, view)).toContain(">CACHED</text>");
    expect(contextDisplayFromLines("", "another-chat", now)).toBeUndefined();
    expect(
      contextDisplayFromLines(
        tokenEvent("2026-07-26T00:00:00Z", 25, 100),
        threadId,
        now,
      ),
    ).toBeUndefined();
  });

  it("reads Codex CLI session JSONL token_count directly without desktop focus", async () => {
    const root = mkdtempSync(join(tmpdir(), "dm-codex-ctx-"));
    const dayDir = join(root, "2026", "12", "26");
    mkdirSync(dayDir, { recursive: true });
    const now = Date.parse("2026-12-27T01:45:00.000Z");
    writeFileSync(
      join(dayDir, "rollout-2026-12-26T17-00-00-cli.jsonl"),
      JSON.stringify({
        timestamp: "2026-12-27T01:44:00.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: { total_tokens: 23690 },
            model_context_window: 258400,
          },
        },
      }) + "\n",
    );
    const snap = await readLatestCodexContext(now, root);
    expect(snap).toMatchObject({
      usedTokens: 23690,
      maxTokens: 258400,
      remainingPercent: 91,
    });
  });

  it("ages an unchanged session file as the clock moves", async () => {
    const root = mkdtempSync(join(tmpdir(), "dm-codex-age-"));
    writeFileSync(
      join(root, "a.jsonl"),
      tokenEvent("2026-07-25T18:00:00Z", 25, 100),
    );
    const read = (ms: number) => readLatestCodexContext(now + ms, root);
    expect(await read(0)).not.toHaveProperty("cached");
    expect(await read(CONTEXT_STALE_MS)).not.toHaveProperty("cached");
    expect(await read(CONTEXT_STALE_MS + 1)).toMatchObject({ cached: true });
    expect(await read(1_000)).not.toHaveProperty("cached");
  });

  it("prefers the open chat until it is old and the CLI is newer", () => {
    const reading = (id: string, minutesAgo: number) => ({
      threadId: id,
      remainingPercent: 50,
      observedAt: now - minutesAgo * 60_000,
    });
    const pick = (desktop?: number, cli?: number) =>
      pickContext(
        desktop === undefined ? undefined : reading("desktop", desktop),
        cli === undefined ? undefined : reading("cli", cli),
        now,
      );
    expect(pick(5, 1)).toMatchObject({ threadId: "desktop" });
    expect(pick(45, 1)).toEqual(reading("cli", 1));
    expect(pick(45, 40)).toMatchObject({ threadId: "cli", cached: true });
    expect(pick(45, 90)).toMatchObject({ threadId: "desktop", cached: true });
    expect(pick(undefined, 1)).toMatchObject({ threadId: "cli" });
    expect(pick(45)).toMatchObject({ threadId: "desktop" });
    expect(pick()).toBeUndefined();
  });

  it("preserves an earlier valid sample when a later event is future-dated, then adopts it once the clock catches up", async () => {
    const root = mkdtempSync(join(tmpdir(), "dm-codex-future-"));
    const t0 = "2026-07-25T18:00:00.000Z";
    const tPlus5m = "2026-07-25T18:05:00.000Z";
    writeFileSync(
      join(root, "session.jsonl"),
      `${tokenEvent(t0, 20, 100)}\n${tokenEvent(tPlus5m, 65, 100)}\n`,
    );
    const t0Ms = Date.parse(t0);
    const tPlus5mMs = Date.parse(tPlus5m);

    // At t=0, the +5m event is beyond the 60s skew window, so the t=0 sample is returned.
    const atT0 = await readLatestCodexContext(t0Ms, root);
    expect(atT0).toMatchObject({
      usedTokens: 20,
      maxTokens: 100,
      remainingPercent: 80,
      observedAt: t0Ms,
    });

    // Once the clock advances past t=+5m, the cached +5m sample becomes eligible without re-reading.
    const atT5 = await readLatestCodexContext(tPlus5mMs + 1_000, root);
    expect(atT5).toMatchObject({
      usedTokens: 65,
      maxTokens: 100,
      remainingPercent: 35,
      observedAt: tPlus5mMs,
    });
  });
});
