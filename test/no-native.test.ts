import { execFileSync } from "node:child_process";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const PLUGIN = "com.todd.streamdeckcodex.sdPlugin";
const files = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "--deduplicate"],
  { encoding: "utf8" },
)
  .split("\n")
  .filter((path) => path && !isGone(path));

function isGone(path: string): boolean {
  try {
    closeSync(openSync(path, "r"));
    return false;
  } catch {
    return true;
  }
}

function firstBytes(path: string): string {
  const file = openSync(path, "r");
  const bytes = Buffer.alloc(4);
  readSync(file, bytes, 0, 4, 0);
  closeSync(file);
  return bytes.toString("hex");
}

/** DeckMeter reads files and command-line tools. It must never go back. */
describe("no desktop control", () => {
  it("has no native source or program", () => {
    expect(
      files.filter((path) => /\.(swift|applescript|m)$/.test(path)),
    ).toEqual([]);
    const machO = /^(cafebabe|cffaedfe|feedfacf|cefaedfe|feedface)$/;
    expect(files.filter((path) => machO.test(firstBytes(path)))).toEqual([]);
  });

  it("has none of the old ways to read or control an app", () => {
    const old =
      /codex-ui-control|osascript|AXUIElement|RetrieveUserQuotaSummary|AppServerRpcClient|account\/rateLimits|oauth\/usage/;
    const built = join(mkdtempSync(join(tmpdir(), "dm-guard-")), "plugin.js");
    execFileSync(process.execPath, ["scripts/build-bundle.mjs"], {
      env: { ...process.env, STREAMDECK_BUNDLE_OUTFILE: built },
      stdio: "pipe",
    });
    const shipped = [
      ...files.filter(
        (path) => path.startsWith("src/") || path.startsWith(`${PLUGIN}/`),
      ),
      ...["plugin.js", "deckmeter.mjs", "claude-hook.mjs"].map((name) =>
        join(built, "..", name),
      ),
    ];
    expect(shipped.length).toBeGreaterThan(40);
    expect(
      shipped.filter((path) => old.test(readFileSync(path, "latin1"))),
    ).toEqual([]);
  });

  it("starts programs in three known places only", () => {
    expect(
      files
        .filter(
          (path) =>
            path.startsWith("src/") &&
            /["'](?:node:)?child_process["']/.test(readFileSync(path, "utf8")),
        )
        .sort(),
    ).toEqual([
      "src/cli/cleanup-legacy.ts",
      "src/hook/claude-hook.ts",
      "src/telemetry/sources/agy.ts",
    ]);
  });

  it("does not watch other apps", () => {
    const manifest = JSON.parse(
      readFileSync(`${PLUGIN}/manifest.json`, "utf8"),
    );
    expect(manifest).not.toHaveProperty("ApplicationsToMonitor");
  });
});
