import { mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  readCache,
  SOURCE_NAMES,
  tryLock,
  type SourceName,
} from "../../src/telemetry/cache.js";
import {
  collect,
  type CollectOptions,
  type Source,
  type SourceResult,
  type Sources,
} from "../../src/telemetry/collect.js";
import { iso, POOLS, type Pool } from "../../src/telemetry/contract.js";

const T0 = Date.parse("2026-12-26T22:00:00Z");
const s = (seconds: number) => T0 + seconds * 1000;
const local = { sources: { default: "local" as const } };
const remote = {
  remote: { url: "https://host.example.ts.net/q", label: "HOST" },
  sources: { default: "remote" as const },
};
const pool = (remaining: number, at = T0): Pool => ({
  state: "fresh",
  sampled_at: iso(at),
  limit_reached: false,
  windows: [{ id: "7d", remaining, resets_at: null, length_s: 604800 }],
});
let dir: string;
let sources: { [K in SourceName]: ReturnType<typeof vi.fn<Source>> };
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dm-cache-"));
  sources = Object.fromEntries(
    SOURCE_NAMES.map((name) => [
      name,
      vi.fn<Source>(async () => ({ pools: {} })),
    ]),
  ) as typeof sources;
  sources.claude.mockImplementation(async ({ now }) => ({
    pools: { claude: pool(0.8, now) },
  }));
  sources.agy.mockImplementation(async ({ now }) => ({
    pools: { gemini: pool(0.7, now), "agy-3p": pool(1, now) },
  }));
});
const go = (over: Partial<CollectOptions> = {}) =>
  collect({
    now: T0,
    pools: new Set(["claude", "gemini"]),
    config: local,
    dir,
    sources: sources as Sources,
    ...over,
  });

describe("collector", () => {
  it("reads only the requested pools", async () => {
    await go({ pools: new Set(["claude"]) });
    for (const name of SOURCE_NAMES)
      expect(sources[name]).toHaveBeenCalledTimes(name === "claude" ? 1 : 0);
  });

  it("never contacts a remote by default", async () => {
    sources.remote.mockRejectedValue(new Error("called"));
    await go({ pools: new Set(POOLS) });
    expect(sources.remote).not.toHaveBeenCalled();
  });

  it("waits for each interval, and longer when signed out", async () => {
    const gemini = { pools: new Set(["gemini"] as const) };
    await go(gemini);
    await go({ ...gemini, now: s(59) });
    expect(sources.agy).toHaveBeenCalledTimes(1);
    sources.agy.mockResolvedValue({ error: "signed_out" });
    await go({ ...gemini, now: s(60) });
    await go({ ...gemini, now: s(359) });
    expect(sources.agy).toHaveBeenCalledTimes(2);
    await go({ ...gemini, now: s(360) });
    expect(sources.agy).toHaveBeenCalledTimes(3);
  });

  it("force ignores the interval", async () => {
    await go();
    await go({ now: s(1), force: true });
    expect(sources.agy).toHaveBeenCalledTimes(2);
  });

  it.each<[string, () => Promise<SourceResult>, string | null]>([
    ["an error", async () => ({ error: "timeout" }), "timeout"],
    ["a throw", async () => Promise.reject(new Error("x")), "bad_output"],
    ["an empty read", async () => ({ pools: {} }), null],
  ])("keeps the last good sample after %s", async (_name, read, error) => {
    await go();
    sources.agy.mockImplementation(read);
    for (const at of [60, 120]) await go({ now: s(at) });
    const cached = readCache(dir, s(120));
    expect(cached.snapshot.pools.gemini).toMatchObject({
      sampled_at: iso(T0),
      windows: [{ remaining: 0.7 }],
    });
    expect(cached.sources.agy?.error).toBe(error);
  });

  it("keeps a newer sample over an older one", async () => {
    await go();
    sources.claude.mockResolvedValue({ pools: { claude: pool(0.9, s(-50)) } });
    const { snapshot } = await go({ now: s(10) });
    expect(snapshot.pools.claude.windows![0]!.remaining).toBe(0.8);
  });

  it("drops a sample from the origin no longer used", async () => {
    sources.remote.mockImplementation(async ({ now }) => ({
      pools: { claude: pool(0.1, now), gemini: pool(0.2, now) },
    }));
    const first = await go({ config: remote });
    expect(first.snapshot.pools.claude.windows![0]!.remaining).toBe(0.1);
    expect(sources.claude).not.toHaveBeenCalled();
    sources.claude.mockResolvedValue({ error: "bad_output" });
    const { snapshot } = await go({ now: s(5) });
    expect(snapshot.pools.claude.state).toBe("missing");
  });

  it("does not let one slow source hold back the rest", async () => {
    sources.agy.mockReturnValue(new Promise(() => undefined));
    const cached = await go({ deadlineMs: 30 });
    expect(cached.snapshot.pools.claude.state).toBe("fresh");
    expect(cached.sources.agy?.error).toBe("timeout");
  });

  it("starts a slow source once for two callers", async () => {
    sources.agy.mockImplementation(async ({ now }) => {
      await new Promise((done) => setTimeout(done, 20));
      return { pools: { gemini: pool(0.7, now) } };
    });
    await Promise.all([go(), go()]);
    await go();
    expect(sources.agy).toHaveBeenCalledTimes(1);
  });
});

describe("cache", () => {
  it("is private and leaves no temp or lock file", async () => {
    await go();
    if (process.platform !== "win32")
      expect(statSync(join(dir, "quota.json")).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["quota.json"]);
  });

  it.each(["", "{", "[]", '{"v":1}', '{"v":2,"at":"x","pools":{}}'])(
    "reads %j as missing",
    (text) => {
      writeFileSync(join(dir, "quota.json"), text);
      const { snapshot } = readCache(dir, T0);
      for (const name of POOLS)
        expect(snapshot.pools[name].state).toBe("missing");
    },
  );

  it("breaks an abandoned lock, but not a live one", () => {
    const first = tryLock(dir, T0);
    expect(first).toBeTypeOf("function");
    expect(tryLock(dir, s(29))).toBeUndefined();
    const second = tryLock(dir, s(31));
    expect(second).toBeTypeOf("function");
    first!(); // the old owner must not release the new lock
    expect(tryLock(dir, s(32))).toBeUndefined();
    second!();
    expect(tryLock(dir, s(33))).toBeTypeOf("function");
  });
});
