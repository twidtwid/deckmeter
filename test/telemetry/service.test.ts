import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SOURCE_NAMES, type SourceName } from "../../src/telemetry/cache.js";
import type { Source, Sources } from "../../src/telemetry/collect.js";
import { iso } from "../../src/telemetry/contract.js";
import { QuotaService } from "../../src/telemetry/service.js";

let now = 0;
let dir: string;
let sources: { [K in SourceName]: ReturnType<typeof vi.fn<Source>> };
const warn = vi.fn();
const create = () =>
  new QuotaService({
    dir,
    configPath: join(dir, "config.json"),
    sources: sources as Sources,
    now: () => now,
    warn,
  });
beforeEach(() => {
  now = Date.parse("2026-12-26T22:00:00Z");
  dir = mkdtempSync(join(tmpdir(), "dm-service-"));
  warn.mockClear();
  sources = Object.fromEntries(
    SOURCE_NAMES.map((name) => [
      name,
      vi.fn<Source>(async () => ({ pools: {} })),
    ]),
  ) as typeof sources;
  sources.claude.mockImplementation(async (context) => ({
    pools: {
      claude: {
        state: "fresh",
        sampled_at: iso(context.now),
        limit_reached: false,
        windows: [{ id: "7d", remaining: 0.8, resets_at: null, length_s: 1 }],
      },
    },
  }));
});

describe("quota service", () => {
  it("reads nothing until a key is visible", async () => {
    const service = create();
    service.tick();
    await service.retry("cursor");
    for (const name of SOURCE_NAMES)
      expect(sources[name]).not.toHaveBeenCalled();
    service.watch("a", ["claude"]);
    service.tick();
    await vi.waitFor(() =>
      expect(service.current().snapshot.pools.claude.state).toBe("fresh"),
    );
    expect(sources.agy).not.toHaveBeenCalled();
  });

  it("keeps a pool that another key still shows", async () => {
    const service = create();
    service.watch("a", ["claude"]);
    service.watch("b", ["claude"]);
    service.unwatch("a");
    service.tick();
    await vi.waitFor(() => expect(sources.claude).toHaveBeenCalledTimes(1));
    service.unwatch("b");
    await service.retry("cursor");
    now += 60_000;
    service.tick();
    await service.retry("cursor");
    expect(sources.claude).toHaveBeenCalledTimes(1);
  });

  it("does not overlap reads", async () => {
    sources.agy.mockReturnValue(new Promise(() => undefined));
    const service = create();
    service.watch("a", ["gemini"]);
    service.tick();
    service.tick();
    await new Promise((done) => setTimeout(done, 10));
    expect(sources.agy).toHaveBeenCalledTimes(1);
  });

  it("starts from the saved cache", async () => {
    await create().retry("claude");
    expect(create().current().snapshot.pools.claude.state).toBe("fresh");
  });

  it("reads nothing while the config is broken, and warns once", async () => {
    writeFileSync(join(dir, "config.json"), "{");
    const service = create();
    await service.retry("claude");
    await service.retry("claude");
    expect(sources.claude).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    writeFileSync(join(dir, "config.json"), "{}");
    await service.retry("claude");
    expect(sources.claude).toHaveBeenCalledTimes(1);
  });

  it("shares one read between presses for the same source", async () => {
    let finish!: () => void;
    sources.claude.mockReturnValueOnce(
      new Promise((resolve) => (finish = () => resolve({ pools: {} }))),
    );
    const service = create();
    service.watch("a", ["claude"]);
    service.tick();
    await vi.waitFor(() => expect(sources.claude).toHaveBeenCalledTimes(1));
    const presses = [
      service.retry("gemini"),
      service.retry("agy-3p"),
      service.retry("gemini"),
      service.retry("codex"),
    ];
    finish();
    await Promise.all(presses);
    expect(sources.agy).toHaveBeenCalledTimes(1);
    expect(sources.codex).toHaveBeenCalledTimes(1);
    await service.retry("gemini");
    expect(sources.agy).toHaveBeenCalledTimes(2);
  });

  describe("OpenRouter spend", () => {
    const balance = (more: object = {}) => ({
      pools: {
        openrouter: {
          state: "fresh" as const,
          sampled_at: iso(now),
          limit_reached: false,
          usd_left: 5,
          ...more,
        },
      },
    });
    /** A service with a balance but no spend, and one slow read in progress. */
    const waiting = async (next: Awaited<ReturnType<Source>>) => {
      sources.openrouter.mockResolvedValueOnce(balance());
      const service = create();
      await service.retry("openrouter");
      let finish!: () => void;
      sources.openrouter.mockReturnValueOnce(
        new Promise((resolve) => (finish = () => resolve(next))),
      );
      now += 600_000;
      service.watch("a", ["openrouter"]);
      service.tick();
      await vi.waitFor(() =>
        expect(sources.openrouter).toHaveBeenCalledTimes(2),
      );
      const presses = [
        service.retryOpenRouterSpend(),
        service.retryOpenRouterSpend(),
      ];
      finish();
      await Promise.all(presses);
      return service;
    };

    it("does not read again when the read in progress brought it", async () => {
      const service = await waiting(balance({ usd_today: 1 }));
      expect(sources.openrouter).toHaveBeenCalledTimes(2);
      expect(service.current().snapshot.pools.openrouter.usd_today).toBe(1);
    });

    it("does not read again when the read in progress failed", async () => {
      await waiting({ error: "offline" });
      expect(sources.openrouter).toHaveBeenCalledTimes(2);
    });

    it("reads once for two presses when it is still absent", async () => {
      sources.openrouter.mockResolvedValue(balance({ usd_today: 2 }));
      const service = await waiting(balance());
      expect(sources.openrouter).toHaveBeenCalledTimes(3);
      expect(service.current().snapshot.pools.openrouter.usd_today).toBe(2);
    });
  });
});
