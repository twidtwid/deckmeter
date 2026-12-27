import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { CodexStore } from "../src/lib/codex-store.js";

describe("local Codex state integration", () => {
  it("selects Context from only the focused task", async () => {
    const root = mkdtempSync(join(tmpdir(), "streamdeck-context-"));
    const databasePath = join(root, "state.sqlite");
    const focusedRollout = join(root, "focused.jsonl");
    const unrelatedRollout = join(root, "unrelated.jsonl");
    const observedAt = new Date().toISOString();
    const tokenEvent = (used: number) =>
      JSON.stringify({
        timestamp: observedAt,
        payload: {
          type: "token_count",
          info: {
            last_token_usage: { total_tokens: used },
            model_context_window: 258_400,
          },
        },
      });
    writeFileSync(focusedRollout, tokenEvent(82_256));
    writeFileSync(unrelatedRollout, tokenEvent(200_000));

    const database = new DatabaseSync(databasePath);
    database.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, rollout_path TEXT, cwd TEXT, title TEXT,
        preview TEXT, recency_at_ms INTEGER, reasoning_effort TEXT,
        model TEXT, archived INTEGER
      );
      CREATE TABLE thread_spawn_edges (
        child_thread_id TEXT, status TEXT
      );
    `);
    const insert = database.prepare(
      `INSERT INTO threads
       (id, rollout_path, cwd, title, preview, recency_at_ms,
        reasoning_effort, model, archived)
       VALUES (?, ?, '/tmp', ?, ?, ?, 'high', 'gpt-5.6-sol', 0)`,
    );
    insert.run("focused", focusedRollout, "Focused", "Focused", Date.now() - 1);
    insert.run(
      "unrelated",
      unrelatedRollout,
      "Unrelated",
      "Unrelated",
      Date.now(),
    );
    database.close();

    const store = new CodexStore({
      databasePath,
      activeThreadId: () => "focused",
    });
    try {
      expect(store.contextSnapshot()).toMatchObject({
        threadId: "focused",
        usedTokens: 82_256,
      });
    } finally {
      store.close();
    }
  });

  it("finds the exact focused row and fails closed for archived or missing rows", async () => {
    const root = mkdtempSync(join(tmpdir(), "streamdeck-focused-row-"));
    const databasePath = join(root, "state.sqlite");
    const rollout = join(root, "rollout.jsonl");
    writeFileSync(rollout, "");
    const database = new DatabaseSync(databasePath);
    database.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, rollout_path TEXT, cwd TEXT, title TEXT,
        preview TEXT, recency_at_ms INTEGER, reasoning_effort TEXT,
        model TEXT, archived INTEGER
      );
      CREATE TABLE thread_spawn_edges (child_thread_id TEXT, status TEXT);
    `);
    const insert = database.prepare(
      `INSERT INTO threads VALUES (?, ?, '/tmp', ?, ?, ?, 'medium', 'gpt-5.6-sol', ?)`,
    );
    insert.run(
      "focused",
      rollout,
      "Focused old task",
      "",
      Date.now() - 1000,
      0,
    );
    for (let index = 0; index < 13; index += 1) {
      insert.run(
        `newer-${index}`,
        rollout,
        `Newer ${index}`,
        "preview",
        Date.now() + index,
        0,
      );
    }
    insert.run("archived", rollout, "Archived", "preview", Date.now(), 1);
    database.close();

    const focused = new CodexStore({
      databasePath,
      activeThreadId: () => "focused",
    });
    const archived = new CodexStore({
      databasePath,
      activeThreadId: () => "archived",
    });
    const missing = new CodexStore({
      databasePath,
      activeThreadId: () => "missing",
    });
    try {
      expect(focused.focusedThread()).toMatchObject({ id: "focused" });
      expect(archived.focusedThread()).toBeUndefined();
      expect(missing.focusedThread()).toBeUndefined();
    } finally {
      focused.close();
      archived.close();
      missing.close();
    }
  });

  it("reads the focused rollout again only after it changes", () => {
    const root = mkdtempSync(join(tmpdir(), "streamdeck-rollout-tail-"));
    const databasePath = join(root, "state.sqlite");
    const rollout = join(root, "rollout.jsonl");
    let now = Date.parse("2026-09-02T12:00:00Z");
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const tokenEvent = (used: number) =>
      JSON.stringify({
        timestamp: new Date(now).toISOString(),
        payload: {
          type: "token_count",
          info: {
            last_token_usage: { total_tokens: used },
            model_context_window: 1_000,
          },
        },
      });
    writeFileSync(rollout, tokenEvent(250));
    const database = new DatabaseSync(databasePath);
    database.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, rollout_path TEXT, cwd TEXT, title TEXT,
        preview TEXT, recency_at_ms INTEGER, reasoning_effort TEXT,
        model TEXT, archived INTEGER
      );
      CREATE TABLE thread_spawn_edges (child_thread_id TEXT, status TEXT);
    `);
    database
      .prepare(
        `INSERT INTO threads VALUES ('thread', ?, '/tmp', 'Thread', 'preview', ?, 'medium', 'gpt-5.6-sol', 0)`,
      )
      .run(rollout, now);
    database.close();

    let reads = 0;
    const store = new CodexStore({
      databasePath,
      activeThreadId: () => "thread",
      rolloutReader: (path) => {
        reads += 1;
        return readFileSync(path, "utf8");
      },
    });
    try {
      expect(store.contextAvailability()).toMatchObject({
        state: "ready",
        value: { remainingPercent: 75 },
      });
      now += 1_001;
      store.contextAvailability();
      expect(reads).toBe(1);

      now += 1_001;
      writeFileSync(rollout, `${tokenEvent(250)}\n${tokenEvent(500)}`);
      expect(store.contextAvailability()).toMatchObject({
        state: "ready",
        value: { remainingPercent: 50 },
      });
      expect(reads).toBe(2);
    } finally {
      clock.mockRestore();
      store.close();
    }
  });

  it("does not pin a transient empty read of a non-empty rollout", () => {
    const root = mkdtempSync(join(tmpdir(), "streamdeck-rollout-transient-"));
    const databasePath = join(root, "state.sqlite");
    const rollout = join(root, "rollout.jsonl");
    let now = Date.parse("2026-09-02T12:00:00Z");
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    writeFileSync(
      rollout,
      JSON.stringify({
        timestamp: new Date(now).toISOString(),
        payload: {
          type: "token_count",
          info: {
            last_token_usage: { total_tokens: 250 },
            model_context_window: 1_000,
          },
        },
      }),
    );
    const database = new DatabaseSync(databasePath);
    database.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, rollout_path TEXT, cwd TEXT, title TEXT,
        preview TEXT, recency_at_ms INTEGER, reasoning_effort TEXT,
        model TEXT, archived INTEGER
      );
      CREATE TABLE thread_spawn_edges (child_thread_id TEXT, status TEXT);
    `);
    database
      .prepare(
        `INSERT INTO threads VALUES ('thread', ?, '/tmp', 'Thread', 'preview', ?, 'medium', 'gpt-5.6-sol', 0)`,
      )
      .run(rollout, now);
    database.close();

    // An empty string is what readFileTail returns on a transient read error.
    let failing = true;
    const store = new CodexStore({
      databasePath,
      activeThreadId: () => "thread",
      rolloutReader: (path) => (failing ? "" : readFileSync(path, "utf8")),
    });
    try {
      expect(store.contextAvailability()).toMatchObject({
        state: "unavailable",
        reason: "not-exposed",
      });
      failing = false;
      now += 1_001;
      expect(store.contextAvailability()).toMatchObject({
        state: "ready",
        value: { remainingPercent: 75 },
      });
    } finally {
      clock.mockRestore();
      store.close();
    }
  });
});
