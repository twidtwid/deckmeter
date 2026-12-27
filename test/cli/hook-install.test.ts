import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  hookStatus,
  installHook,
  uninstallHook,
  type HookOptions,
} from "../../src/cli/hook-install.js";
import { loadConfig } from "../../src/telemetry/config.js";
import { bundleEntry } from "../helpers/bundle-entry.js";

describe.skipIf(process.platform === "win32")("Claude hook installer", () => {
  const bundles = mkdtempSync(join(tmpdir(), "dm-install-"));
  const hookSource = join(bundles, "claude-hook.mjs");
  let home: string;
  let options: HookOptions;
  const settings = () => readFileSync(options.settingsPath, "utf8");
  const command = () => JSON.parse(settings()).statusLine.command as string;
  const run = (text: string, stdin = "{}") =>
    spawnSync("/bin/sh", ["-c", text], {
      input: stdin,
      encoding: "utf8",
      env: {
        PATH: process.env["PATH"],
        HOME: home,
        DECKMETER_CACHE_DIR: join(home, "cache"),
      },
    });
  // Odd spacing on purpose: it must survive.
  const write = (statusLine: string) =>
    writeFileSync(
      options.settingsPath,
      `{\n  "model": "opus",\n${statusLine}  "env": {"TOKEN":   "s3cret"}\n}`,
    );
  const line = (text: string) =>
    `  "statusLine": {"type": "command", "command": ${JSON.stringify(text)}, "padding": 0},\n`;

  beforeAll(() => bundleEntry("src/hook/claude-hook.ts", hookSource));
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "dm home-"));
    options = {
      settingsPath: join(home, "settings.json"),
      shareDir: join(home, ".local/share/deckmeter"),
      configPath: join(home, "config.json"),
      nodePath: process.execPath,
      hookSource,
      home,
    };
  });

  it.each([
    "echo hi",
    `sh -c 'echo "a b"' | tr a z`,
    `printf '%s\\n' "it's $((1+1))"; exit 3`,
    "cat",
  ])("keeps %j working, and restores the file exactly", (original) => {
    write(line(original));
    const before = settings();
    const wanted = run(original, '{"x":1}');
    expect(installHook(options).state).toBe("installed");
    const pick = ({ stdout, status }: typeof wanted) => ({ stdout, status });
    expect(pick(run(command(), '{"x":1}'))).toEqual(pick(wanted));
    expect(JSON.parse(settings()).statusLine.padding).toBe(0);
    expect(hookStatus(options)).toBe("installed");

    // The settings file can reach a Mac that has no hook.
    rmSync(options.shareDir, { recursive: true });
    expect(pick(run(command(), '{"x":1}'))).toEqual(pick(wanted));
    expect(hookStatus(options)).toBe("absent");
    expect(uninstallHook(options)).toBe(true);
    expect(settings()).toBe(before);
  });

  it("restores exact bytes through its backup", () => {
    write(line("echo hi"));
    const before = settings();
    installHook(options);
    expect(settings()).toContain('{"TOKEN":   "s3cret"}');
    uninstallHook(options);
    expect(settings()).toBe(before);
    expect(readdirSync(options.shareDir)).toEqual([]);
    expect(uninstallHook(options)).toBe(false);
  });

  it("keeps edits made after the install", () => {
    write(line("echo hi"));
    installHook(options);
    writeFileSync(options.settingsPath, settings().replace("opus", "sonnet"));
    uninstallHook(options);
    expect(JSON.parse(settings())).toEqual({
      model: "sonnet",
      statusLine: { type: "command", command: "echo hi", padding: 0 },
      env: { TOKEN: "s3cret" },
    });
  });

  it("changes nothing when installed twice", () => {
    write(line("echo hi"));
    installHook(options);
    const once = settings();
    expect(installHook(options).state).toBe("already");
    expect(settings()).toBe(once);
    expect(run(command()).stdout).toBe("hi\n");
  });

  it("repairs a Mac that only received the settings", () => {
    write(line("echo it's"));
    write(line('echo "hi there"'));
    installHook(options);
    rmSync(options.shareDir, { recursive: true });
    expect(installHook(options).state).toBe("already");
    expect(hookStatus(options)).toBe("installed");
    expect(run(command()).stdout).toBe("hi there\n");
  });

  it("installs with no existing status line", () => {
    write("");
    const before = settings();
    installHook(options);
    const stdin = JSON.stringify({
      rate_limits: { seven_day: { used_percentage: 5, resets_at: 1798491600 } },
    });
    expect(run(command(), stdin)).toMatchObject({ stdout: "", status: 0 });
    expect(existsSync(join(home, "cache/claude-quota.json"))).toBe(true);
    uninstallHook(options);
    expect(settings()).toBe(before);
  });

  it("creates and then removes a missing settings file", () => {
    installHook(options);
    expect(command()).toContain("claude-hook");
    uninstallHook(options);
    expect(existsSync(options.settingsPath)).toBe(false);
  });

  it("refuses invalid JSON", () => {
    writeFileSync(options.settingsPath, "{ // note\n}");
    expect(installHook(options).state).toBe("invalid");
    expect(settings()).toBe("{ // note\n}");
  });

  it("changes nothing on a dry run", () => {
    write(line("echo hi"));
    const before = settings();
    expect(installHook({ ...options, dryRun: true })).toMatchObject({
      state: "installed",
      before: "echo hi",
    });
    expect(settings()).toBe(before);
    expect(existsSync(options.shareDir)).toBe(false);
  });

  it("stops at a link unless told to follow it", () => {
    write(line("echo hi"));
    const target = options.settingsPath;
    options.settingsPath = join(home, "link.json");
    symlinkSync(target, options.settingsPath);
    const before = settings();
    const plan = installHook(options);
    expect(plan.state).toBe("symlink");
    expect(plan.target).toMatch(/settings\.json$/);
    expect(settings()).toBe(before);
    expect(installHook({ ...options, followSymlink: true }).state).toBe(
      "installed",
    );
    expect(lstatSync(options.settingsPath).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf8")).toContain("claude-hook");
    uninstallHook(options);
    expect(lstatSync(options.settingsPath).isSymbolicLink()).toBe(true);
    expect(settings()).toBe(before);
  });

  it("reads another hook's file instead of wrapping it", () => {
    write(line("$HOME/.local/bin/claude-statusline-tee"));
    const before = settings();
    expect(installHook(options).state).toBe("external");
    expect(settings()).toBe(before);
    expect(hookStatus(options)).toBe("external");
    expect(loadConfig(options.configPath).claude_quota_file).toBe(
      "~/.local/state/herdr-fleet/claude-quota.json",
    );
  });
});
