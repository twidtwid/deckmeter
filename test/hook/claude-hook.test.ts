import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeWindows } from "../../src/hook/claude-hook.js";
import {
  parseClaude,
  readClaudeContext,
} from "../../src/telemetry/sources/claude.js";
import { bundleEntry } from "../helpers/bundle-entry.js";

const RESET = 1798491600;
const input = (used: number, over: object = {}) =>
  JSON.stringify({
    session_id: "SECRET-session",
    transcript_path: "/SECRET/transcript.jsonl",
    workspace: { current_dir: "/SECRET/folder" },
    model: { display_name: "Opus 5.6" },
    context_window: { used_percentage: 32, context_window_size: 200000 },
    rate_limits: { seven_day: { used_percentage: used, resets_at: RESET } },
    ...over,
  });

describe("merging windows", () => {
  const w = (used_percentage: number, resets_at = RESET) => ({
    seven_day: { used_percentage, resets_at },
  });
  it("lets the later reset win, then the higher use", () => {
    const first = mergeWindows(undefined, w(60), "a");
    expect(mergeWindows(first, w(50), "b")["seven_day"]).toMatchObject({
      used_percentage: 60,
      at: "a",
    });
    expect(mergeWindows(first, w(60), "b")["seven_day"]!.at).toBe("b");
    expect(
      mergeWindows(first, w(5, RESET + 1), "b")["seven_day"],
    ).toMatchObject({ used_percentage: 5 });
  });

  it("keeps a single window single", () => {
    expect(Object.keys(mergeWindows({}, w(1), "a"))).toEqual(["seven_day"]);
  });
});

describe("reading the hook's files", () => {
  const now = (RESET - 86400) * 1000;
  const at = (seconds: number) => new Date(now - seconds * 1000).toISOString();
  it("draws only the window Claude reports", () => {
    expect(
      parseClaude(
        {
          v: 1,
          windows: {
            seven_day: { used_percentage: 17, resets_at: RESET, at: at(5) },
          },
        },
        now,
      ),
    ).toMatchObject({
      pools: {
        claude: {
          limit_reached: false,
          windows: [{ id: "7d", remaining: 0.83 }],
        },
      },
    });
  });

  it("drops an ended window that Claude no longer reports", () => {
    const result = parseClaude(
      {
        windows: {
          seven_day: { used_percentage: 17, resets_at: RESET, at: at(5) },
          five_hour: {
            used_percentage: 90,
            resets_at: now / 1000 - 60,
            at: at(9000),
          },
        },
      },
      now,
    );
    expect(result).toHaveProperty("pools.claude.windows.length", 1);
  });

  it.each([
    undefined,
    null,
    {},
    { windows: {} },
    { windows: { seven_day: 3 } },
  ])("reads %j as no data", (raw) =>
    expect(parseClaude(raw, now)).toEqual({ pools: {} }),
  );
});

describe.skipIf(process.platform === "win32")("the hook as a command", () => {
  let hook: string;
  let share: string;
  let cache: string;
  const bundles = mkdtempSync(join(tmpdir(), "dm-hook-"));
  const env = () => ({ ...process.env, DECKMETER_CACHE_DIR: cache });
  const command = (text: string | null) =>
    writeFileSync(
      join(share, "install.json"),
      JSON.stringify({ v: 1, command: text }),
    );
  const run = (stdin: string) =>
    spawnSync(process.execPath, [hook], {
      input: stdin,
      env: env(),
      encoding: "utf8",
    });
  const quota = () =>
    JSON.parse(readFileSync(join(cache, "claude-quota.json"), "utf8"));

  beforeAll(async () => {
    await bundleEntry(
      "src/hook/claude-hook.ts",
      join(bundles, "claude-hook.mjs"),
    );
  });
  beforeEach(() => {
    share = mkdtempSync(join(tmpdir(), "dm-share-"));
    cache = join(mkdtempSync(join(tmpdir(), "dm-cache-")), "deckmeter");
    hook = join(share, "claude-hook.mjs");
    writeFileSync(hook, readFileSync(join(bundles, "claude-hook.mjs")));
    command("cat; echo err >&2; exit 7");
  });

  it("passes input, output and the exit code through", () => {
    const text = input(17) + "\n é\u0000 end";
    const result = run(text);
    expect(result).toMatchObject({ stdout: text, stderr: "err\n", status: 7 });
  });

  it("saves usage and context, and nothing private", () => {
    run(input(17));
    expect(quota().windows.seven_day).toMatchObject({
      used_percentage: 17,
      resets_at: RESET,
    });
    expect(readClaudeContext(cache, Date.now())).toMatchObject({
      remaining: 0.68,
      maxTokens: 200000,
      model: "Opus 5.6",
    });
    for (const name of readdirSync(cache))
      expect(readFileSync(join(cache, name), "utf8")).not.toContain("SECRET");
  });

  it("prints nothing when there was no status line", () => {
    command(null);
    expect(run(input(17))).toMatchObject({ stdout: "", status: 0 });
    expect(quota().windows.seven_day.used_percentage).toBe(17);
  });

  it("still shows the status line when saving fails", () => {
    command("echo line");
    expect(run("not json").stdout).toBe("line\n");
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, "claude-quota.lock"), "");
    expect(run(input(17)).stdout).toBe("line\n");
    expect(existsSync(join(cache, "claude-quota.json"))).toBe(false);
    chmodSync(cache, 0o500);
    expect(run(input(17)).stdout).toBe("line\n");
    chmodSync(cache, 0o700);
  });

  it("saves before it runs the status line", async () => {
    command("sleep 5");
    const child = spawn(process.execPath, [hook], {
      env: env(),
      stdio: ["pipe", "ignore", "ignore"],
    });
    child.stdin.end(input(17));
    const exited = new Promise((done) => child.on("exit", done));
    await vi.waitFor(() => quota(), { timeout: 3000 });
    child.kill("SIGTERM");
    await exited;
    expect(quota().windows.seven_day.used_percentage).toBe(17);
  });

  it("is safe with eight sessions at once", async () => {
    command("true");
    await Promise.all(
      [11, 18, 13, 17, 12, 16, 14, 15].map(
        (used) =>
          new Promise((done) => {
            const child = spawn(process.execPath, [hook], {
              env: env(),
              stdio: ["pipe", "ignore", "ignore"],
            });
            child.stdin.end(input(used));
            child.on("exit", done);
          }),
      ),
    );
    expect(quota().windows.seven_day.used_percentage).toBe(18);
    expect(readdirSync(cache).sort()).toEqual([
      "claude-context.json",
      "claude-quota.json",
    ]);
  });
});
