import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { collect, type Sources } from "../../../src/telemetry/collect.js";
import type { PoolName } from "../../../src/telemetry/contract.js";
import {
  fetchRemote,
  type RemoteMemory,
} from "../../../src/telemetry/sources/remote.js";

const URL = "https://host.example.ts.net/api/quota.json";
const fixture = JSON.parse(
  readFileSync(
    resolve(
      import.meta.dirname,
      "../../fixtures/quota-snapshot-v1/all_pools.json",
    ),
    "utf8",
  ),
);
const NOW = Date.parse(fixture.now);
const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
const get = (
  reply: (init: RequestInit) => Response | Promise<Response>,
  over: { signal?: AbortSignal; memory?: RemoteMemory; now?: number } = {},
) => {
  const request = vi.fn(async (_url: unknown, init: unknown) =>
    reply(init as RequestInit),
  );
  const result = fetchRemote(URL, {
    now: NOW,
    signal: new AbortController().signal,
    ...over,
    fetch: request as unknown as typeof fetch,
  });
  return { request, result };
};

describe("remote source", () => {
  it("reads a snapshot", async () => {
    expect(await get(() => json(fixture.input)).result).toMatchObject({
      pools: {
        claude: { windows: [{ remaining: 0.62 }] },
        openrouter: { usd_left: 18.4, usd_per_day: 0.45 },
      },
    });
  });

  it("does not follow a redirect", async () => {
    const { request, result } = get(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://elsewhere.example/" },
        }),
    );
    expect(await result).toEqual({ error: "offline" });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]![1]).toMatchObject({ redirect: "manual" });
  });

  it.each<[string, string, () => Response | Promise<Response>]>([
    [
      "a web page",
      "bad_output",
      () => new Response("{}", { headers: { "content-type": "text/html" } }),
    ],
    [
      "broken JSON",
      "bad_output",
      () =>
        new Response("{", { headers: { "content-type": "application/json" } }),
    ],
    ["another version", "bad_output", () => json({ ...fixture.input, v: 2 })],
    ["a server error", "offline", () => new Response("", { status: 503 })],
    [
      "no connection",
      "offline",
      () => Promise.reject(new TypeError("fetch failed")),
    ],
  ])("reports %s as %s", async (_name, error, reply) => {
    expect(await get(reply).result).toEqual({ error });
  });

  it("stops reading at 64 KB", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({
      pull: (controller) => controller.enqueue(new Uint8Array(1024).fill(32)),
      cancel,
    });
    const { result } = get(
      () =>
        new Response(body, { headers: { "content-type": "application/json" } }),
    );
    expect(await result).toEqual({ error: "bad_output" });
    expect(cancel).toHaveBeenCalled();
  });

  it("gives up when told to stop", async () => {
    const controller = new AbortController();
    const { result } = get(
      (init) =>
        new Promise((_done, fail) =>
          init.signal!.addEventListener("abort", () => fail(new Error("stop"))),
        ),
      { signal: controller.signal },
    );
    controller.abort();
    expect(await result).toEqual({ error: "timeout" });
  });

  it("reuses the last document on 304, and lets it age", async () => {
    const memory: RemoteMemory = new Map();
    await get(() => json(fixture.input, { etag: '"abc"' }), { memory }).result;
    const { request, result } = get(() => new Response(null, { status: 304 }), {
      memory,
      now: NOW + 3_600_000,
    });
    expect(await result).toMatchObject({
      pools: { claude: { state: "stale", windows: [{ remaining: 0.62 }] } },
    });
    expect(request.mock.calls[0]![1]).toMatchObject({
      headers: { "If-None-Match": '"abc"' },
    });
  });

  it("calls an unexpected 304 offline", async () => {
    expect(await get(() => new Response(null, { status: 304 })).result).toEqual(
      { error: "offline" },
    );
  });
});

describe("mixed origins", () => {
  const none = async () => ({ pools: {} });
  const remote = async () =>
    fetchRemote(URL, {
      now: NOW,
      signal: new AbortController().signal,
      fetch: (async () => json(fixture.input)) as unknown as typeof fetch,
    });
  const config = {
    remote: { url: URL, label: "HOST" },
    sources: { default: "local" as const, gemini: "remote" as const },
  };
  const go = (
    sources: Partial<Sources>,
    dir: string,
    now: number,
    pools: PoolName[],
  ) =>
    collect({
      now,
      dir,
      config,
      pools: new Set(pools),
      sources: {
        agy: none,
        codex: none,
        claude: none,
        openrouter: none,
        remote: none,
        ...sources,
      },
    });

  it("takes only the chosen pool from the remote, and never falls back", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dm-mixed-"));
    const agy = vi.fn(none);
    const first = await go({ remote, agy }, dir, NOW, ["gemini", "claude"]);
    expect(first.snapshot.pools.gemini.windows).toHaveLength(2);
    expect(first.snapshot.pools.claude.state).toBe("missing");
    const later = await go(
      { remote: async () => ({ error: "offline" }), agy },
      dir,
      NOW + 61_000,
      ["gemini"],
    );
    expect(later.snapshot.pools.gemini.windows![0]!.remaining).toBe(0.71);
    expect(later.sources.remote?.error).toBe("offline");
    expect(agy).not.toHaveBeenCalled();
  });
});
