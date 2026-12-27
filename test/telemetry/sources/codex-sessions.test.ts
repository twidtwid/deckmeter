import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { readdir, stat, open } = vi.hoisted(() => ({
  readdir: vi.fn(),
  stat: vi.fn(),
  open: vi.fn(),
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  readdir.mockImplementation(real.readdir as never);
  stat.mockImplementation(real.stat as never);
  open.mockImplementation(real.open as never);
  return { ...real, readdir, stat, open };
});

import {
  readCodexRoot,
  readLatestCodexContext,
} from "../../../src/telemetry/sources/codex.js";
import {
  FULL_SCAN_EVERY_MS,
  LIST_EVERY_MS,
  listSessions,
  mapLimited,
  sessionList,
} from "../../../src/telemetry/sources/codex-sessions.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dm-sessions-"));
  writeFileSync(join(root, "a.jsonl"), "{}");
  for (const call of [readdir, stat, open]) call.mockClear();
});

describe("codex session list", () => {
  it("shares one scan between keys that ask together", async () => {
    const lists = await Promise.all(
      Array.from({ length: 6 }, () => sessionList(root, 0)),
    );
    expect(lists.every((files) => files.length === 1)).toBe(true);
    expect(readdir).toHaveBeenCalledTimes(1);
  });

  it("scans again only when the list is old, and never waits for it", async () => {
    await sessionList(root, 0);
    writeFileSync(join(root, "b.jsonl"), "{}");
    expect(await sessionList(root, LIST_EVERY_MS - 1)).toHaveLength(1);
    expect(readdir).toHaveBeenCalledTimes(1);
    expect(await sessionList(root, LIST_EVERY_MS)).toHaveLength(1);
    expect(readdir).toHaveBeenCalledTimes(2);
    await vi.waitFor(async () =>
      expect(await sessionList(root, LIST_EVERY_MS)).toHaveLength(2),
    );
  });

  it("uses one scan and one read of a file for usage and context", async () => {
    const now = Date.now();
    writeFileSync(
      join(root, "a.jsonl"),
      JSON.stringify({
        timestamp: new Date(now).toISOString(),
        payload: {
          type: "token_count",
          info: {
            last_token_usage: { total_tokens: 250 },
            model_context_window: 1_000,
          },
          rate_limits: {
            limit_id: "codex",
            primary: { used_percent: 40, window_minutes: 10_080 },
          },
        },
      }) + "\n",
    );
    const [context, usage] = await Promise.all([
      readLatestCodexContext(now, root),
      readCodexRoot(root, 1_000),
    ]);
    expect(context).toMatchObject({ remainingPercent: 75 });
    expect(usage).toMatchObject({
      pools: { codex: { windows: [{ remaining: 0.6 }] } },
    });
    await readCodexRoot(root, 1_000);
    expect(readdir).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("reads a file again after a failed read", async () => {
    open.mockRejectedValueOnce(new Error("busy"));
    await readCodexRoot(root);
    await readCodexRoot(root);
    await readCodexRoot(root);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("checks old files only in a full scan, and new ones every time", async () => {
    const add = (name: string, modified: number) => {
      const path = join(root, name);
      writeFileSync(path, "{}");
      utimesSync(path, modified, modified);
      return path;
    };
    for (let index = 0; index < 100; index += 1)
      add(`s${index}.jsonl`, 2e9 + index);
    await listSessions(root, 0);
    expect(stat).toHaveBeenCalledTimes(101);

    stat.mockClear();
    const added = add("new.jsonl", 3e9);
    const resumed = join(root, "s1.jsonl");
    utimesSync(resumed, 4e9, 4e9);
    const soon = await listSessions(root, LIST_EVERY_MS);
    expect(stat).toHaveBeenCalledTimes(61);
    expect(soon[0]!.path).toBe(added);

    const later = await listSessions(root, FULL_SCAN_EVERY_MS);
    expect(later.slice(0, 2).map(({ path }) => path)).toEqual([resumed, added]);
  });

  it("keeps the 60 newest sessions and limits the work in progress", async () => {
    for (let index = 0; index < 100; index += 1) {
      const path = join(root, `s${index}.jsonl`);
      writeFileSync(path, "{}");
      utimesSync(path, 2e9 + index, 2e9 + index);
    }
    const files = await listSessions(root);
    expect(files).toHaveLength(60);
    expect(files[0]!.path).toBe(join(root, "s99.jsonl"));

    let active = 0;
    let most = 0;
    const doubled = await mapLimited(
      Array.from({ length: 50 }, (_, index) => index),
      async (value) => {
        most = Math.max(most, (active += 1));
        await new Promise((done) => setTimeout(done, 1));
        active -= 1;
        return value * 2;
      },
      4,
    );
    expect(most).toBe(4);
    expect(doubled[49]).toBe(98);
  });
});
