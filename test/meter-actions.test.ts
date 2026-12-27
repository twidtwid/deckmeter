import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeStreamDeckAction } from "./helpers/fake-streamdeck-action.js";

vi.mock("@elgato/streamdeck", () => ({
  SingletonAction: class {
    actions: unknown[] = [];
  },
}));
vi.mock("../src/lib/codex-store.js", () => ({
  codexStore: {
    contextSnapshot: () => ({
      threadId: "qa",
      usedTokens: 20000,
      maxTokens: 100000,
      remainingPercent: 80,
      observedAt: Date.now(),
    }),
  },
}));

import { MeterContextAction } from "../src/actions/meter-context.js";
import { MeterKeyAction } from "../src/actions/meter-key.js";
import { SOURCE_NAMES, type SourceName } from "../src/telemetry/cache.js";
import type { Source, Sources } from "../src/telemetry/collect.js";
import { iso, type Pool } from "../src/telemetry/contract.js";
import { QuotaService } from "../src/telemetry/service.js";

let dir: string;
let service: QuotaService;
let sources: { [K in SourceName]: ReturnType<typeof vi.fn<Source>> };
const pool = (
  ...left: [id: string, remaining: number, length: number][]
): Pool => ({
  state: "fresh",
  sampled_at: iso(Date.now()),
  limit_reached: false,
  windows: left.map(([id, remaining, length_s]) => ({
    id,
    remaining,
    length_s,
    resets_at: null,
  })),
});
const WEEK = 604800;
const FIVE = 18000;
const key = (settings: Record<string, unknown> = {}) =>
  new FakeStreamDeckAction(settings);
const event = (action: FakeStreamDeckAction) =>
  ({ action, payload: { settings: action.currentSettings() } }) as never;
const shown = (action: FakeStreamDeckAction) =>
  Buffer.from(
    String(
      action.calls.filter(({ method }) => method === "setImage").at(-1)?.value,
    ).split(",")[1]!,
    "base64",
  ).toString();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dm-actions-"));
  sources = Object.fromEntries(
    SOURCE_NAMES.map((name) => [
      name,
      vi.fn<Source>(async () => ({ pools: {} })),
    ]),
  ) as typeof sources;
  sources.agy.mockImplementation(async () => ({
    pools: {
      gemini: pool(["gemini-weekly", 0.71, WEEK], ["gemini-5h", 0.72, FIVE]),
      "agy-3p": pool(["3p-weekly", 0.73, WEEK], ["3p-5h", 0.74, FIVE]),
    },
  }));
  service = new QuotaService({
    dir,
    configPath: join(dir, "config.json"),
    sources: sources as Sources,
  });
});

describe("usage keys", () => {
  it("steps through every window of every pool, then starts again", async () => {
    await service.retry("gemini");
    const action = new MeterKeyAction("antigravity-usage", service, [
      "gemini",
      "agy-3p",
    ]);
    const deck = key();
    await action.onWillAppear(event(deck));
    const seen = [shown(deck)];
    for (let press = 0; press < 4; press += 1) {
      await action.onKeyDown(event(deck));
      seen.push(shown(deck));
    }
    expect(seen.map((svg) => /(\d+)%/.exec(svg)?.[1])).toEqual([
      "71",
      "72",
      "73",
      "74",
      "71",
    ]);
    expect(seen[2]).toContain("AGY CLAUDE");
  });

  it("draws at once while a read never finishes", async () => {
    sources.claude.mockReturnValue(new Promise(() => undefined));
    const action = new MeterKeyAction("claude-weekly", service, ["claude"]);
    const deck = key();
    await action.onWillAppear(event(deck));
    expect(shown(deck)).toContain("NO DATA");
  });

  it("retries at once when pressed after an error", async () => {
    const works = sources.agy.getMockImplementation()!;
    sources.agy.mockResolvedValue({ error: "signed_out" });
    await service.retry("gemini");
    const action = new MeterKeyAction("antigravity-usage", service, [
      "gemini",
      "agy-3p",
    ]);
    const deck = key();
    await action.onWillAppear(event(deck));
    expect(shown(deck)).toContain("SIGN IN");
    sources.agy.mockImplementation(works);
    await action.onKeyDown(event(deck));
    expect(shown(deck)).toContain("71%");
  });

  it("lets Live Usage follow its chosen app", async () => {
    sources.codex.mockResolvedValue({
      pools: { codex: pool(["7d", 0.5, WEEK]) },
    });
    sources.claude.mockResolvedValue({
      pools: { claude: pool(["7d", 0.6, WEEK]) },
    });
    await service.retry("codex");
    await service.retry("claude");
    const action = new MeterKeyAction("usage", service);
    for (const [settings, text] of [
      [{}, "CODEX WEEKLY"],
      [{ provider: "codex" }, "50%"],
      [{ provider: "claude" }, "60%"],
      [{ provider: "auto" }, "PICK APP"],
    ] as const) {
      const deck = key(settings);
      await action.onWillAppear(event(deck));
      expect(shown(deck)).toContain(text);
      await action.onKeyDown(event(deck));
      expect(deck.calls.map(({ method }) => method)).not.toContain("showAlert");
    }
  });

  it("cycles OpenRouter key through balance and spend views on tap", async () => {
    sources.openrouter.mockResolvedValue({
      pools: {
        openrouter: {
          state: "fresh",
          sampled_at: new Date().toISOString(),
          limit_reached: false,
          usd_left: 18.4,
          usd_per_day: 0.45,
          usd_today: 0.62,
          usd_week: 3.15,
          usd_month: 11.8,
        },
      },
    });
    await service.retry("openrouter");
    const action = new MeterKeyAction("openrouter-usage", service, [
      "openrouter",
    ]);
    const deck = key();
    await action.onWillAppear(event(deck));
    expect(shown(deck)).toContain("$18.40");
    expect(shown(deck)).toContain("BALANCE");
    await action.onKeyDown(event(deck));
    expect(shown(deck)).toContain("$0.62");
    expect(shown(deck)).toContain("SPENT TODAY");
    await action.onKeyDown(event(deck));
    expect(shown(deck)).toContain("$3.15");
    expect(shown(deck)).toContain("THIS WEEK");
    await action.onKeyDown(event(deck));
    expect(shown(deck)).toContain("$11.80");
    expect(shown(deck)).toContain("THIS MONTH");
    await action.onKeyDown(event(deck));
    expect(shown(deck)).toContain("$18.40");
    expect(shown(deck)).toContain("BALANCE");
  });

  it("cycles a 1-window provider through reset time and back on tap, logging each tap", async () => {
    sources.claude.mockResolvedValue({
      pools: { claude: pool(["7d", 0.82, WEEK]) },
    });
    await service.retry("claude");
    const log = { info: vi.fn(), warn: vi.fn() };
    const action = new MeterKeyAction(
      "claude-weekly",
      service,
      ["claude"],
      log,
    );
    const deck = key();
    await action.onWillAppear(event(deck));
    expect(shown(deck)).toContain("CLAUDE WEEKLY");
    expect(shown(deck)).toContain("82%");

    await action.onKeyDown(event(deck));
    expect(shown(deck)).toContain("CLAUDE RESET");
    expect(shown(deck)).toContain("WEEKLY · 82%");
    expect(log.info).toHaveBeenCalledWith(
      expect.stringContaining(
        "claude: tap step 0 -> 1 (2 views), setImage=sent",
      ),
    );

    await action.onKeyDown(event(deck));
    expect(shown(deck)).toContain("CLAUDE WEEKLY");
    expect(shown(deck)).toContain("82%");
  });

  it("cycles 2-window Gemini and Agy Claude cleanly without onDidReceiveSettings clobbering step", async () => {
    sources.agy.mockResolvedValue({
      pools: {
        gemini: pool(["7d", 0.6, WEEK], ["5h", 0.93, 18_000]),
        "agy-3p": pool(["7d", 1, WEEK], ["5h", 0.85, 18_000]),
      },
    });
    await service.retry("gemini");
    const action = new MeterKeyAction("antigravity-usage", service, [
      "gemini",
      "agy-3p",
    ]);
    const deck = key({ pool: "gemini" });
    await action.onWillAppear(event(deck));
    expect(shown(deck)).toContain("GEMINI WEEKLY");

    await action.onKeyDown(event(deck));
    expect(shown(deck)).toContain("GEMINI 5-HR");

    // Re-receiving unchanged settings must NOT reset the user's tapped step back to 0.
    await action.onDidReceiveSettings(event(deck));
    expect(shown(deck)).toContain("GEMINI 5-HR");

    // Switching to another pool resets cleanly to step 0 of the new pool.
    await deck.setSettings({ pool: "agy-3p" });
    await action.onDidReceiveSettings(event(deck));
    expect(shown(deck)).toContain("AGY CLAUDE WK");
    await action.onKeyDown(event(deck));
    expect(shown(deck)).toContain("AGY CLAUDE 5H");
  });

  it("retries OpenRouter immediately on tap when cached pool lacks spend fields", async () => {
    sources.openrouter.mockResolvedValueOnce({
      pools: {
        openrouter: {
          state: "fresh",
          sampled_at: new Date().toISOString(),
          limit_reached: false,
          usd_left: 18.4,
          usd_per_day: 0,
        },
      },
    });
    await service.retry("openrouter");
    sources.openrouter.mockResolvedValueOnce({
      pools: {
        openrouter: {
          state: "fresh",
          sampled_at: new Date().toISOString(),
          limit_reached: false,
          usd_left: 18.4,
          usd_per_day: 0.45,
          usd_today: 0.62,
          usd_week: 3.15,
          usd_month: 11.8,
        },
      },
    });
    const action = new MeterKeyAction("openrouter-usage", service, [
      "openrouter",
    ]);
    const deck = key();
    await action.onWillAppear(event(deck));
    expect(shown(deck)).toContain("BALANCE");

    await action.onKeyDown(event(deck));
    expect(sources.openrouter).toHaveBeenCalledTimes(2);
    expect(shown(deck)).toContain("$0.62");
    expect(shown(deck)).toContain("SPENT TODAY");
  });

  it("enforces cooldown and skips spendless OpenRouter retry for remote/offline pools", async () => {
    // 1. Local cooldown enforcement when API keeps omitting spend fields
    let now = Date.now();
    const localDir = mkdtempSync(join(tmpdir(), "dm-or-cool-"));
    const localOr = vi.fn(async () => ({
      pools: {
        openrouter: {
          state: "fresh" as const,
          sampled_at: new Date(now).toISOString(),
          limit_reached: false,
          usd_left: 18.4,
          usd_per_day: 0,
        },
      },
    }));
    const localService = new QuotaService({
      dir: localDir,
      configPath: join(localDir, "config.json"),
      now: () => now,
      sources: { ...sources, openrouter: localOr },
    });
    await localService.retry("openrouter");
    const log = { info: vi.fn(), warn: vi.fn() };
    const action = new MeterKeyAction(
      "openrouter-usage",
      localService,
      ["openrouter"],
      log,
    );
    const deck = key();
    await action.onWillAppear(event(deck));
    await action.onKeyDown(event(deck));
    expect(localOr).toHaveBeenCalledTimes(2);
    expect(log.info).toHaveBeenCalledWith(
      expect.stringContaining("setImage=unchanged"),
    );
    // Second tap within 60s must NOT force another retry.
    now += 10_000;
    await action.onKeyDown(event(deck));
    expect(localOr).toHaveBeenCalledTimes(2);
    // After 60s cooldown, retry is permitted again.
    now += 55_000;
    await action.onKeyDown(event(deck));
    expect(localOr).toHaveBeenCalledTimes(3);

    // 2. Remote spendless pool must NEVER trigger forced retry on tap
    const remoteDir = mkdtempSync(join(tmpdir(), "dm-or-remote-"));
    const remoteConfig = join(remoteDir, "config.json");
    writeFileSync(
      remoteConfig,
      JSON.stringify({
        remote: { url: "https://host.example.ts.net/q", label: "STUDIO" },
        sources: { default: "remote" },
      }),
    );
    const remoteFetch = vi.fn(async () => ({
      pools: {
        openrouter: {
          state: "fresh" as const,
          sampled_at: new Date(now).toISOString(),
          limit_reached: false,
          usd_left: 18.4,
          usd_per_day: 0,
        },
      },
    }));
    const remoteService = new QuotaService({
      dir: remoteDir,
      configPath: remoteConfig,
      now: () => now,
      sources: { ...sources, remote: remoteFetch },
    });
    await remoteService.retry("openrouter");
    const remoteAction = new MeterKeyAction("openrouter-usage", remoteService, [
      "openrouter",
    ]);
    const remoteDeck = key();
    await remoteAction.onWillAppear(event(remoteDeck));
    await remoteAction.onKeyDown(event(remoteDeck));
    expect(remoteFetch).toHaveBeenCalledTimes(1);
  });

  it("stops reading for a key that has gone", async () => {
    const action = new MeterKeyAction("antigravity-usage", service, ["gemini"]);
    const deck = key();
    await action.onWillAppear(event(deck));
    await vi.waitFor(() => expect(sources.agy).toHaveBeenCalledTimes(1));
    const unwatch = vi.spyOn(service, "unwatch");
    action.onWillDisappear(event(deck));
    expect(unwatch).toHaveBeenCalledWith("fake-key");
  });
});

describe("context keys", () => {
  it("reads Claude context from the hook", async () => {
    writeFileSync(
      join(dir, "claude-context.json"),
      JSON.stringify({
        v: 1,
        used_percentage: 32,
        context_window_size: 200000,
        model: "Opus 5.6",
        at: new Date().toISOString(),
      }),
    );
    const action = new MeterContextAction("claude-context", dir, "claude");
    const deck = key();
    await action.onWillAppear(event(deck));
    expect(shown(deck)).toContain("68%");
    expect(shown(deck)).toContain("OPUS 5.6");
    await action.onKeyDown(event(deck));
    expect(shown(deck)).toContain("CLAUDE TOKENS");
    expect(shown(deck)).toContain("64K");
  });

  it("says NO DATA without the hook", async () => {
    const action = new MeterContextAction("claude-context", dir, "claude");
    const deck = key();
    await action.onWillAppear(event(deck));
    expect(shown(deck)).toContain("NO DATA");
  });

  it("keeps Codex context, and asks for an app instead of guessing", async () => {
    const action = new MeterContextAction("context", dir);
    const codex = key();
    await action.onWillAppear(event(codex));
    expect(shown(codex)).toContain("80%");
    const auto = key({ provider: "auto" });
    await action.onWillAppear(event(auto));
    expect(shown(auto)).toContain("PICK APP");
  });

  it("honors initial step setting on appear", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dm-step-"));
    const now = Date.now();
    const service = new QuotaService({
      dir,
      configPath: join(dir, "config.json"),
      now: () => now,
      sources: {
        agy: async () => ({
          pools: {
            gemini: {
              state: "fresh",
              sampled_at: iso(now),
              limit_reached: false,
              windows: [
                {
                  id: "gemini-weekly",
                  remaining: 0.7,
                  resets_at: null,
                  length_s: 604_800,
                },
                {
                  id: "gemini-5h",
                  remaining: 0.5,
                  resets_at: null,
                  length_s: 18_000,
                },
              ],
            },
            "agy-3p": {
              state: "fresh",
              sampled_at: iso(now),
              limit_reached: false,
              windows: [
                {
                  id: "3p-weekly",
                  remaining: 0.9,
                  resets_at: null,
                  length_s: 604_800,
                },
              ],
            },
          },
        }),
        claude: async () => ({ pools: {} }),
        codex: async () => ({ pools: {} }),
        openrouter: async () => ({ pools: {} }),
        remote: async () => ({ pools: {} }),
      },
    });
    await service.retry("gemini");
    const action = new MeterKeyAction("antigravity-usage", service, [
      "gemini",
      "agy-3p",
    ]);
    const deck = new FakeStreamDeckAction({ step: 2 });
    await action.onWillAppear({
      action: deck,
      payload: { settings: { step: 2 } },
    } as never);
    const last = deck.calls
      .filter(({ method }) => method === "setImage")
      .at(-1)!;
    const svg = Buffer.from(
      String(last.value).split(",")[1]!,
      "base64",
    ).toString();
    expect(svg).toContain("AGY CLAUDE");
    expect(svg).toContain("90%");
  });

  it("pins a single pool when settings.pool is set", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dm-pool-"));
    const now = Date.now();
    const service = new QuotaService({
      dir,
      configPath: join(dir, "config.json"),
      now: () => now,
      sources: {
        agy: async () => ({
          pools: {
            gemini: {
              state: "fresh",
              sampled_at: iso(now),
              limit_reached: false,
              windows: [
                {
                  id: "gemini-weekly",
                  remaining: 0.7,
                  resets_at: null,
                  length_s: 604_800,
                },
              ],
            },
            "agy-3p": {
              state: "fresh",
              sampled_at: iso(now),
              limit_reached: false,
              windows: [
                {
                  id: "3p-weekly",
                  remaining: 0.9,
                  resets_at: null,
                  length_s: 604_800,
                },
              ],
            },
          },
        }),
        claude: async () => ({ pools: {} }),
        codex: async () => ({ pools: {} }),
        openrouter: async () => ({ pools: {} }),
        remote: async () => ({ pools: {} }),
      },
    });
    await service.retry("gemini");
    const action = new MeterKeyAction("antigravity-usage", service, [
      "gemini",
      "agy-3p",
    ]);
    const deck = new FakeStreamDeckAction({ pool: "agy-3p" });
    await action.onWillAppear({
      action: deck,
      payload: { settings: { pool: "agy-3p" } },
    } as never);
    const last = deck.calls
      .filter(({ method }) => method === "setImage")
      .at(-1)!;
    const svg = Buffer.from(
      String(last.value).split(",")[1]!,
      "base64",
    ).toString();
    expect(svg).toContain("AGY CLAUDE");
    expect(svg).toContain("90%");
  });
});
