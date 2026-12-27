import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "../../../src/telemetry/contract.js";
import { readCodexRoot } from "../../../src/telemetry/sources/codex.js";

type Slot = {
  used_percent: number;
  window_minutes: number;
  resets_at?: number;
};
const event = (at: string, primary: Slot | null, more: object = {}) =>
  JSON.stringify({
    timestamp: at,
    payload: {
      type: "token_count",
      rate_limits: { limit_id: "codex", primary, secondary: null, ...more },
    },
  }) + "\n";
const week = (used: number): Slot => ({
  used_percent: used,
  window_minutes: 10080,
  resets_at: 1798912800,
});
let root: string;
const write = (name: string, text: string, modified: number) => {
  const path = join(root, "2026/12/26", name);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  utimesSync(path, modified, modified);
  return path;
};
const read = async (): Promise<Pool | undefined> => {
  const result = await readCodexRoot(root);
  return "pools" in result ? result.pools.codex : undefined;
};
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dm-codex-"));
});

describe("codex sessions", () => {
  it("uses the newest sample, not the newest file", async () => {
    write("a.jsonl", event("2026-12-26T20:00:00.123Z", week(40)), 1000);
    write("b.jsonl", event("2026-12-26T19:00:00Z", week(10)), 2000);
    expect(await read()).toEqual({
      state: "fresh",
      sampled_at: "2026-12-26T20:00:00Z",
      limit_reached: false,
      windows: [
        {
          id: "7d",
          remaining: 0.6,
          resets_at: "2027-01-02T18:00:00Z",
          length_s: 604800,
        },
      ],
    });
  });

  it("ignores a half-written last line, then sees it finished", async () => {
    const line = event("2026-12-26T21:00:00Z", week(50));
    const path = write(
      "a.jsonl",
      event("2026-12-26T20:00:00Z", week(40)) + line.slice(0, 80),
      1000,
    );
    expect((await read())!.windows![0]!.remaining).toBe(0.6);
    appendFileSync(path, line.slice(80));
    expect((await read())!.windows![0]!.remaining).toBe(0.5);
  });

  it("goes by window length, whichever slot it is in", async () => {
    const secondary = week(30);
    write(
      "a.jsonl",
      event(
        "2026-12-26T20:00:00Z",
        { used_percent: 5, window_minutes: 300 },
        { secondary },
      ),
      1000,
    );
    expect((await read())!.windows).toMatchObject([
      { id: "5h", length_s: 18000, remaining: 0.95, resets_at: null },
      { id: "7d", length_s: 604800, remaining: 0.7 },
    ]);
  });

  it("reports a limit even with no windows", async () => {
    write(
      "a.jsonl",
      event("2026-12-26T20:00:00Z", null, {
        rate_limit_reached_type: "workspace",
      }),
      1000,
    );
    expect(await read()).toMatchObject({ limit_reached: true, windows: [] });
  });

  it("skips limits for a single model", async () => {
    write(
      "a.jsonl",
      event("2026-12-26T20:00:00Z", week(40)) +
        event("2026-12-26T21:00:00Z", week(99), { limit_id: "codex_other" }),
      1000,
    );
    expect((await read())!.windows![0]!.remaining).toBe(0.6);
  });

  it("finds a sample in the tail of a large file", async () => {
    write(
      "a.jsonl",
      ("x".repeat(1000) + "\n").repeat(200) +
        event("2026-12-26T20:00:00Z", week(40)),
      1000,
    );
    expect((await read())!.windows![0]!.remaining).toBe(0.6);
  });

  it("returns nothing with no sessions", async () => {
    expect(await readCodexRoot(root)).toEqual({ pools: {} });
    expect(await readCodexRoot(join(root, "none"))).toEqual({ pools: {} });
  });

  it("keeps no private text", async () => {
    write(
      "a.jsonl",
      JSON.stringify({ payload: { cwd: "/secret/folder", title: "SECRET" } }) +
        "\n" +
        event("2026-12-26T20:00:00Z", week(40), { plan_type: "SECRET" }),
      1000,
    );
    expect(JSON.stringify(await read())).not.toMatch(/secret/i);
  });
});
