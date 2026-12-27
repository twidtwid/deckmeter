import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ERROR_CODES } from "../../src/telemetry/cache.js";
import { iso, parseSnapshot, POOLS } from "../../src/telemetry/contract.js";
import { writeHeartbeat } from "../../src/telemetry/heartbeat.js";
import { bundleEntry } from "../helpers/bundle-entry.js";

const cli = join(mkdtempSync(join(tmpdir(), "dm-cli-")), "deckmeter.mjs");
let home: string;
let cache: string;
let config: string;

const run = (...args: string[]) => {
  const { stdout, stderr, status } = spawnSync(
    process.execPath,
    [cli, ...args],
    {
      encoding: "utf8",
      env: {
        PATH: process.env["PATH"],
        SystemRoot: process.env["SystemRoot"],
        HOME: home,
        USERPROFILE: home,
        DECKMETER_CACHE_DIR: cache,
        DECKMETER_CONFIG: config,
      },
    },
  );
  return { stdout, stderr, status };
};

/** Save one Claude sample, as the plugin does. */
const save = (ageMs = 0, origin = "local") => {
  const now = Date.now();
  mkdirSync(cache, { recursive: true });
  writeFileSync(
    join(cache, "quota.json"),
    JSON.stringify({
      v: 1,
      at: iso(now - ageMs),
      pools: {
        claude: {
          state: "fresh",
          sampled_at: iso(now - ageMs),
          limit_reached: false,
          windows: [
            {
              id: "7d",
              remaining: 0.83,
              resets_at: iso(now + 2 * 86_400_000 - 60_000),
              length_s: 604_800,
            },
          ],
        },
      },
      sources: {
        claude: { attempted_at: now, error: null },
        agy: { attempted_at: now, error: "signed_out" },
      },
      origins: { claude: origin },
    }),
  );
};

/** An `agy` that counts its runs. */
const fakeAgy = () => {
  const path = join(home, "agy");
  writeFileSync(
    path,
    `#!/bin/sh
echo run >> "${home}/runs"
echo '{"command":{"data":{"groups":[{"buckets":[{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.5}]}]}}}'
`,
  );
  chmodSync(path, 0o755);
  writeFileSync(config, JSON.stringify({ agy_path: path }));
};
const runs = () =>
  existsSync(join(home, "runs"))
    ? readFileSync(join(home, "runs"), "utf8").trim().split("\n").length
    : 0;

beforeAll(() => bundleEntry("src/cli/main.ts", cli));
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "dm-home-"));
  cache = join(home, "cache");
  config = join(home, "config.json");
});

describe("deckmeter quota", () => {
  it("prints the contract, and nothing else, on stdout", () => {
    save();
    const { stdout, status } = run("quota", "--json");
    const document = JSON.parse(stdout);
    expect(status).toBe(0);
    expect(Object.keys(document)).toEqual(["v", "at", "pools"]);
    expect(Object.keys(document.pools)).toEqual([...POOLS]);
    const parsed = parseSnapshot(document, Date.now())!;
    expect(parsed.pools.claude.windows?.[0]?.remaining).toBe(0.83);
  });

  it("uses its exit codes", () => {
    const none = run("quota", "--json");
    expect(none.status).toBe(3);
    expect(parseSnapshot(JSON.parse(none.stdout), Date.now())).toBeDefined();
    save(3 * 3_600_000);
    const old = run("quota", "--json");
    expect(old.status).toBe(0);
    expect(JSON.parse(old.stdout).pools.claude.state).toBe("stale");
    for (const args of [
      ["quota", "--json", "--nope"],
      ["quota", "--json", "--pool", "nope"],
      ["quota", "--json", "--source", "nope"],
      ["quota", "--json", "--source", "remote"],
      ["nope"],
      [],
    ])
      expect(run(...args)).toMatchObject({ status: 2, stdout: "" });
    writeFileSync(config, "{");
    expect(run("quota", "--json")).toMatchObject({ status: 2, stdout: "" });
  });

  it("shows one pool on request", () => {
    save();
    const one = run("quota", "--json", "--pool", "claude");
    expect(Object.keys(JSON.parse(one.stdout).pools)).toEqual(["claude"]);
    expect(run("quota", "--pool", "codex", "--json").status).toBe(3);
  });

  it("prints a short table for people", () => {
    save();
    const { stdout } = run("quota");
    expect(stdout).toMatch(/^CLAUDE WEEKLY +83% +RESETS IN 2D$/m);
    expect(stdout).toMatch(/^GEMINI +SIGN IN$/m);
    expect(stdout).not.toContain("CURSOR");
  });

  it("prints every view that a key steps through", () => {
    save();
    const path = join(cache, "quota.json");
    const saved = JSON.parse(readFileSync(path, "utf8"));
    saved.pools.openrouter = {
      state: "fresh",
      sampled_at: iso(Date.now()),
      limit_reached: false,
      usd_left: 18.4,
      usd_per_day: 0.45,
      usd_today: 0.62,
      usd_week: 3.15,
      usd_month: 11.8,
    };
    saved.origins.openrouter = "local";
    writeFileSync(path, JSON.stringify(saved));
    expect(run("quota", "--pool", "openrouter").stdout).toBe(
      [
        "OPENROUTER            $18.40        BALANCE",
        "OPENROUTER            $0.62         SPENT TODAY",
        "OPENROUTER            $3.15         THIS WEEK",
        "OPENROUTER            $11.80        THIS MONTH",
        "",
      ].join("\n"),
    );
    expect(run("quota", "--pool", "claude").stdout).toMatch(
      /^CLAUDE WEEKLY .+\nCLAUDE RESET +[A-Z]{3} \d.+ WEEKLY · 83%\n$/,
    );
  });

  it.skipIf(process.platform === "win32")(
    "reads a source only with --refresh, and only when it is due",
    () => {
      fakeAgy();
      expect(run("quota", "--json", "--pool", "gemini").status).toBe(3);
      expect(runs()).toBe(0);
      const args = ["quota", "--refresh", "--json", "--pool", "gemini"];
      expect(JSON.parse(run(...args).stdout).pools.gemini).toMatchObject({
        state: "fresh",
        windows: [{ remaining: 0.5 }],
      });
      run(...args);
      expect(runs()).toBe(1);
      expect(run("quota", "--json", "--pool", "gemini").status).toBe(0);
    },
  );

  it.skipIf(process.platform === "win32")(
    "keeps a one-time source away from the samples that the keys show",
    () => {
      fakeAgy();
      writeFileSync(
        config,
        JSON.stringify({
          ...JSON.parse(readFileSync(config, "utf8")),
          remote: { url: "https://host.example/quota.json" },
          sources: { default: "remote" },
        }),
      );
      save(0, "remote");
      const before = readFileSync(join(cache, "quota.json"), "utf8");
      const local = ["quota", "--json", "--source", "local"];
      expect(run(...local, "--refresh", "--pool", "gemini").status).toBe(0);
      expect(run(...local, "--pool", "claude").status).toBe(3);
      expect(readFileSync(join(cache, "quota.json"), "utf8")).toBe(before);
    },
  );
});

describe("deckmeter status", () => {
  it("reports each part without private details", () => {
    save(42_000);
    writeHeartbeat(cache, Date.now() - 60_000, "1.2.3.0");
    writeFileSync(
      join(cache, "claude-context.json"),
      JSON.stringify({
        v: 1,
        used_percentage: 32,
        context_window_size: 200_000,
        model: "Opus 5.6",
        at: iso(Date.now()),
      }),
    );
    const { stdout, status } = run("status", "--json");
    const report = JSON.parse(stdout);
    expect(status).toBe(0);
    expect(report).toEqual({
      v: 1,
      at: expect.any(String),
      version: "0.0.0",
      plugin: { running: true, seen_at: expect.any(String) },
      pools: {
        gemini: {
          source: "local",
          state: "missing",
          age_s: null,
          error: "signed_out",
        },
        "agy-3p": expect.anything(),
        codex: { source: "local", state: "missing", age_s: null, error: null },
        claude: {
          source: "local",
          state: "fresh",
          age_s: expect.any(Number),
          error: null,
        },
        openrouter: expect.anything(),
      },
      context: {
        claude: {
          remaining: 0.68,
          model: "Opus 5.6",
          sampled_at: expect.any(String),
        },
      },
      claude_hook: "absent",
      legacy_agent: "absent",
    });
    expect(report.pools.claude.age_s).toBeGreaterThanOrEqual(41);
    for (const { error } of Object.values<{ error: string | null }>(
      report.pools,
    ))
      expect([null, ...ERROR_CODES]).toContain(error);
    expect(stdout).not.toContain(home);
  });

  it("says when the plugin has stopped", () => {
    writeHeartbeat(cache, Date.now() - 91_000, "1.2.3.0");
    expect(JSON.parse(run("status", "--json").stdout).plugin.running).toBe(
      false,
    );
    expect(run("status").stdout).toMatch(/^Plugin +not running$/m);
  });
});

describe("deckmeter config", () => {
  it("saves a good value and refuses a bad one", () => {
    expect(run("config", "set", "agy_path", "~/bin/agy").status).toBe(0);
    const before = readFileSync(config, "utf8");
    const bad = run("config", "set", "sources.default", "nowhere");
    expect(bad).toMatchObject({ status: 2, stdout: "" });
    expect(readFileSync(config, "utf8")).toBe(before);
    expect(JSON.parse(run("config", "get").stdout)).toEqual({
      sources: { default: "local" },
      agy_path: "~/bin/agy",
    });
  });
});
