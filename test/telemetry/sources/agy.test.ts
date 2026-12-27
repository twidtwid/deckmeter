import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { iso } from "../../../src/telemetry/contract.js";
import {
  findAgy,
  parseAgy,
  runAgy,
} from "../../../src/telemetry/sources/agy.js";

const NOW = Date.parse("2026-12-26T22:00:00Z");
const bucket = (id: string, window: string, left: number, reset?: string) => ({
  id,
  window,
  name: "Limit",
  remaining_fraction: left,
  ...(reset ? { reset_time: reset } : {}),
});
const output = {
  conversation_id: "private",
  command: {
    data: {
      groups: [
        {
          buckets: [
            bucket(
              "gemini-weekly",
              "weekly",
              0.61234567,
              "2026-12-28T15:00:00Z",
            ),
            bucket("gemini-5h", "5h", 0.75, "2026-12-27T02:00:00Z"),
          ],
        },
        {
          buckets: [bucket("3p-weekly", "weekly", 1), bucket("3p-5h", "5h", 1)],
        },
      ],
    },
  },
};
const config = { sources: { default: "local" as const } };
const never = new AbortController().signal;

describe("agy parser", () => {
  it("splits the two groups and allows no reset time", () => {
    expect(parseAgy(output, NOW)).toEqual({
      pools: {
        gemini: {
          state: "fresh",
          sampled_at: iso(NOW),
          limit_reached: false,
          windows: [
            {
              id: "gemini-weekly",
              remaining: 0.6123,
              resets_at: "2026-12-28T15:00:00Z",
              length_s: 604800,
            },
            {
              id: "gemini-5h",
              remaining: 0.75,
              resets_at: "2026-12-27T02:00:00Z",
              length_s: 18000,
            },
          ],
        },
        "agy-3p": {
          state: "fresh",
          sampled_at: iso(NOW),
          limit_reached: false,
          windows: [
            {
              id: "3p-weekly",
              remaining: 1,
              resets_at: null,
              length_s: 604800,
            },
            { id: "3p-5h", remaining: 1, resets_at: null, length_s: 18000 },
          ],
        },
      },
    });
  });

  it.each([null, {}, { command: { data: { groups: [] } } }])(
    "calls %j bad output",
    (raw) => expect(parseAgy(raw, NOW)).toEqual({ error: "bad_output" }),
  );
});

describe("finding agy", () => {
  const find = (exists: (path: string) => boolean, agy_path?: string) =>
    findAgy({
      config: { ...config, ...(agy_path ? { agy_path } : {}) },
      home: "/home/me",
      path: ["/usr/bin", "/bin"].join(process.platform === "win32" ? ";" : ":"),
      exists,
    });

  it("finds it without help from PATH", () => {
    const expected = join("/home/me", ".local", "bin", "agy");
    expect(find((path) => path.startsWith(expected))).toContain(expected);
    expect(find(() => false)).toBeUndefined();
  });

  it("uses only the configured path when there is one", () => {
    expect(find((path) => path === "/x/agy", "/x/agy")).toBe("/x/agy");
    expect(find((path) => path !== "/x/agy", "/x/agy")).toBeUndefined();
  });
});

describe.skipIf(process.platform === "win32")("running agy", () => {
  const fake = (script: string) => {
    const path = join(mkdtempSync(join(tmpdir(), "dm-agy-")), "agy");
    writeFileSync(path, `#!/bin/sh\n${script}\n`);
    chmodSync(path, 0o755);
    return path;
  };

  it("reads real output", async () => {
    const path = fake(
      `[ "$*" = "usage --json" ] || exit 9\ncat <<'X'\n${JSON.stringify(output)}\nX`,
    );
    expect(await runAgy(path, NOW, never)).toHaveProperty("pools.gemini");
  });

  it.each([
    ["signed_out", "echo 'Error: Please sign in to view usage.' >&2; exit 1"],
    ["bad_output", "echo oops; exit 3"],
    ["bad_output", "echo not-json"],
    ["bad_output", "head -c 300000 /dev/zero"],
  ])("reports %s", async (error, script) => {
    expect(await runAgy(fake(script), NOW, never)).toEqual({ error });
  });

  it("stops when it is too slow or missing", async () => {
    expect(await runAgy(fake("exec sleep 5"), NOW, never, 50)).toEqual({
      error: "timeout",
    });
    expect(await runAgy("/nope/agy", NOW, never)).toEqual({
      error: "cli_not_found",
    });
  });
});
