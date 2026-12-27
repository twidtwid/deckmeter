import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanupLegacy,
  legacyAgent,
  LEGACY_LABEL,
} from "../../src/cli/cleanup-legacy.js";
import { bundleEntry } from "../helpers/bundle-entry.js";

const cli = join(mkdtempSync(join(tmpdir(), "dm-legacy-")), "deckmeter.mjs");
const HELPER =
  "/Users/example/A &amp; B/com.todd.streamdeckcodex.sdPlugin/bin/codex-usage-snapshot.mjs";
const platform = "darwin" as const;
let home: string;
let plist: string;
let saved: string;
let neighbour: string;

/** The file that 0.3 wrote. Its helper does not exist here. */
const install = (helper = HELPER) =>
  writeFileSync(
    plist,
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>${LEGACY_LABEL}</string>
	<key>ProcessType</key>
	<string>Background</string>
	<key>ProgramArguments</key>
	<array>
		<string>/usr/local/bin/node</string>
		<string>${helper}</string>
	</array>
</dict>
</plist>
`,
  );

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "dm home-"));
  mkdirSync(join(home, "Library/LaunchAgents"), { recursive: true });
  mkdirSync(join(home, ".cache/streamdeckcodex"), { recursive: true });
  plist = join(home, "Library/LaunchAgents", `${LEGACY_LABEL}.plist`);
  saved = join(home, ".cache/streamdeckcodex/codex-usage.json");
  neighbour = join(home, ".cache/streamdeckcodex/other.json");
  writeFileSync(saved, "{}");
  writeFileSync(neighbour, "{}");
});

describe.skipIf(process.platform === "win32")("old usage job", () => {
  it("stops our job and removes only its two files", () => {
    install();
    expect(legacyAgent({ home, platform })).toBe("installed");
    const launchctl = vi.fn(() => 0);
    expect(cleanupLegacy({ home, platform, launchctl })).toEqual({
      state: "installed",
      removed: [plist, saved],
    });
    const service = `gui/${process.getuid!()}/${LEGACY_LABEL}`;
    expect(launchctl.mock.calls).toEqual([
      [["print", service]],
      [["bootout", service]],
    ]);
    expect([plist, saved, neighbour].map((path) => existsSync(path))).toEqual([
      false,
      false,
      true,
    ]);
    expect(legacyAgent({ home, platform })).toBe("absent");
  });

  it("removes a job that is not running", () => {
    install();
    const launchctl = vi.fn(() => 113);
    cleanupLegacy({ home, platform, launchctl });
    expect(launchctl).toHaveBeenCalledTimes(1);
    expect(existsSync(plist)).toBe(false);
  });

  it("keeps the files when the job does not stop", () => {
    install();
    for (const launchctl of [
      () => 1,
      ([verb]: string[]) => (verb === "print" ? 0 : 5),
    ])
      expect(() => cleanupLegacy({ home, platform, launchctl })).toThrow();
    expect(existsSync(plist)).toBe(true);
    expect(existsSync(saved)).toBe(true);
  });

  it("leaves a stranger's job alone", () => {
    const launchctl = vi.fn(() => 0);
    for (const write of [
      () => install("/Users/example/other/job.mjs"),
      () => writeFileSync(plist, "bplist00 unreadable"),
    ]) {
      write();
      expect(cleanupLegacy({ home, platform, launchctl })).toEqual({
        state: "foreign",
        removed: [],
      });
    }
    expect(launchctl).not.toHaveBeenCalled();
    expect(existsSync(plist)).toBe(true);
  });

  it("finds nothing on other systems", () => {
    install();
    expect(legacyAgent({ home, platform: "linux" })).toBe("absent");
  });
});

describe.skipIf(process.platform !== "darwin")("cleanup-legacy", () => {
  beforeAll(() => bundleEntry("src/cli/main.ts", cli));
  // PATH holds only a fake launchctl, so the real one can never run.
  const run = (...flags: string[]) => {
    writeFileSync(
      join(home, "launchctl"),
      `#!/bin/sh\necho "$1" >> "${home}/calls"\n`,
      { mode: 0o700 },
    );
    return spawnSync(process.execPath, [cli, "cleanup-legacy", ...flags], {
      encoding: "utf8",
      env: { HOME: home, PATH: home },
    });
  };

  it("explains itself, and changes nothing without a yes", () => {
    install();
    const { stdout, status } = run();
    expect(stdout).toContain(LEGACY_LABEL);
    expect(status).toBe(2);
    expect(existsSync(plist)).toBe(true);
    expect(existsSync(join(home, "calls"))).toBe(false);
  });

  it("uses its exit codes", () => {
    install("/Users/example/other/job.mjs");
    expect(run("--yes").status).toBe(2);
    expect(existsSync(plist)).toBe(true);
    install();
    expect(run("--yes").status).toBe(0);
    expect(readFileSync(join(home, "calls"), "utf8")).toBe("print\nbootout\n");
    expect(existsSync(plist)).toBe(false);
    expect(run("--yes").stdout).toContain("Nothing to remove");
  });
});
