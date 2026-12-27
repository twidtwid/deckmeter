import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { ContextSnapshot } from "../types.js";
import { activeDesktopThreadId } from "./desktop-active.js";
import {
  contextAvailabilityFromLines,
  contextDisplayFromLines,
} from "./context.js";
import { unavailable, type Availability } from "./availability.js";

/** Cheap SQLite and desktop-log projections are reused within one tick. */
const STORE_CACHE_MS = 700;

/** The open Codex chat and its session file. */
export interface FocusedThread {
  id: string;
  rolloutPath: string;
}

interface ThreadRow {
  id: string;
  rollout_path: string;
}

interface ThreadSchema {
  columns: Set<string>;
  spawnColumns: Set<string>;
}

interface SqliteNamedRow {
  name: string;
}

/** Root user chats use `/root` or leave this unset; nested paths are sub-sessions. */
const ROOT_AGENT_PATH = "/root";

function tableColumns(database: StoreDatabase, table: string): Set<string> {
  return new Set(
    (
      database
        .prepare(`PRAGMA table_info(${table})`)
        .all() as unknown as SqliteNamedRow[]
    )
      .map((column) => column.name)
      .filter(Boolean),
  );
}

function inspectThreadSchema(database: StoreDatabase): ThreadSchema {
  const columns = tableColumns(database, "threads");
  const spawnTable = database
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name = 'thread_spawn_edges'`,
    )
    .get() as SqliteNamedRow | undefined;
  return {
    columns,
    spawnColumns:
      spawnTable?.name === "thread_spawn_edges"
        ? tableColumns(database, "thread_spawn_edges")
        : new Set(),
  };
}

/**
 * Exclude Codex-internal sub-sessions using structured metadata only.
 * Titles are never consulted: a user chat named "Guardian" must remain visible.
 *
 * Signals, each optional and used only when present in this database:
 * - threads.archived = 1
 * - threads.thread_source = 'subagent'
 * - threads.source JSON with a `subagent` property
 * - threads.agent_path set to a non-root path
 * - a row in thread_spawn_edges whose child is this thread
 */
function userFacingThreadPredicate(schema: ThreadSchema): string {
  const clauses: string[] = [];
  if (schema.columns.has("archived")) {
    clauses.push(`t.archived = 0`);
  }
  if (schema.columns.has("thread_source")) {
    clauses.push(`t.thread_source IS NOT 'subagent'`);
  }
  if (schema.columns.has("source")) {
    clauses.push(
      `CASE
         WHEN json_valid(t.source)
         THEN json_extract(t.source, '$.subagent')
       END IS NULL`,
    );
  }
  if (schema.columns.has("agent_path")) {
    clauses.push(
      `(t.agent_path IS NULL OR t.agent_path = '' OR t.agent_path = '${ROOT_AGENT_PATH}')`,
    );
  }
  if (schema.spawnColumns.has("child_thread_id")) {
    clauses.push(
      `NOT EXISTS (
             SELECT 1 FROM thread_spawn_edges child
             WHERE child.child_thread_id = t.id
           )`,
    );
  }
  return clauses.length === 0 ? "" : `AND ${clauses.join("\n           AND ")}`;
}

function focusedThreadSql(schema: ThreadSchema): string {
  return `SELECT t.id, t.rollout_path
         FROM threads t
         WHERE t.id = ?
           ${userFacingThreadPredicate(schema)}
         LIMIT 1`;
}

function expandHome(path: string): string {
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

export function resolveCodexHome(): string {
  const configured = process.env["CODEX_HOME"];
  return resolve(expandHome(configured || join(homedir(), ".codex")));
}

const STATE_SQLITE_NAME = /^state_(\d+)\.sqlite$/;
const DEFAULT_STATE_SQLITE = "state_5.sqlite";

function resolveSqliteInDirectory(directory: string): string {
  const preferred = join(directory, DEFAULT_STATE_SQLITE);
  if (existsSync(preferred)) return preferred;
  try {
    let highest: { name: string; generation: number } | undefined;
    for (const name of readdirSync(directory)) {
      const match = STATE_SQLITE_NAME.exec(name);
      if (!match) continue;
      const generation = Number(match[1]);
      if (!highest || generation > highest.generation) {
        highest = { name, generation };
      }
    }
    if (highest) return join(directory, highest.name);
  } catch {
    // An unreadable directory still resolves to the default filename.
  }
  return preferred;
}

export function resolveStateDatabase(codexHome = resolveCodexHome()): string {
  const explicit = process.env["CODEX_SQLITE_HOME"];
  if (explicit) {
    const expanded = resolve(expandHome(explicit));
    return expanded.endsWith(".sqlite")
      ? expanded
      : resolveSqliteInDirectory(expanded);
  }

  try {
    const config = readFileSync(join(codexHome, "config.toml"), "utf8");
    const match = config.match(/^\s*sqlite_home\s*=\s*["']([^"']+)["']/m);
    if (match?.[1]) {
      return resolveSqliteInDirectory(resolve(expandHome(match[1])));
    }
  } catch {
    // The default location remains authoritative when no readable config exists.
  }
  return resolveSqliteInDirectory(codexHome);
}

export function readFileTail(path: string, maxBytes = 512 * 1024): string {
  let file: number | undefined;
  try {
    file = openSync(path, "r");
    const size = fstatSync(file).size;
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    readSync(file, buffer, 0, buffer.length, start);
    const content = buffer.toString("utf8");
    if (start === 0) return content;
    const firstNewline = content.indexOf("\n");
    return firstNewline < 0 ? "" : content.slice(firstNewline + 1);
  } catch {
    return "";
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

export type FileIdentity = {
  dev?: number;
  ino?: number;
  size: number;
  mtimeMs: number;
};

export function observeFile(path: string): FileIdentity | undefined {
  try {
    const stat = statSync(path);
    return {
      ...(Number.isFinite(stat.dev) ? { dev: stat.dev } : {}),
      ...(Number.isFinite(stat.ino) ? { ino: stat.ino } : {}),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
    };
  } catch {
    return undefined;
  }
}

function sameFile(
  left: FileIdentity | undefined,
  right: FileIdentity | undefined,
): boolean {
  return (
    left !== undefined &&
    right !== undefined &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.dev === right.dev &&
    left.ino === right.ino
  );
}

interface StoreStatement {
  all: (...params: SQLInputValue[]) => unknown;
  get: (...params: SQLInputValue[]) => unknown;
}

interface StoreDatabase {
  prepare(sql: string): StoreStatement;
  exec(sql: string): void;
  close(): void;
}

const UNAVAILABLE_STORE_DATABASE: StoreDatabase = {
  prepare() {
    return { all: () => [], get: () => undefined };
  },
  exec() {},
  close() {},
};

function guardedStoreDatabase(
  database: DatabaseSync,
  onFailure: (error: unknown) => void,
): StoreDatabase {
  const statement = (sql: string): StoreStatement => {
    try {
      const prepared = database.prepare(sql);
      return {
        all: (...params: SQLInputValue[]) => {
          try {
            return prepared.all(...params);
          } catch (error) {
            onFailure(error);
            return [];
          }
        },
        get: (...params: SQLInputValue[]) => {
          try {
            return prepared.get(...params);
          } catch (error) {
            onFailure(error);
            return undefined;
          }
        },
      };
    } catch (error) {
      onFailure(error);
      return { all: () => [], get: () => undefined };
    }
  };
  return {
    prepare: statement,
    exec(sql: string) {
      try {
        database.exec(sql);
      } catch (error) {
        onFailure(error);
      }
    },
    close() {
      database.close();
    },
  };
}

export class CodexStore {
  readonly databasePath: string;
  #database: StoreDatabase | undefined;
  #threadSchema: ThreadSchema | undefined;
  readonly #activeThreadId: () => string | undefined;
  readonly #fileObserver: (path: string) => FileIdentity | undefined;
  readonly #rolloutReader: (path: string) => string;
  #activeDesktopCache: { at: number; threadId: string | undefined } | undefined;
  #focusedCache:
    { at: number; threadId: string; thread?: FocusedThread } | undefined;
  #contextCache:
    | { at: number; threadId: string; value: Availability<ContextSnapshot> }
    | undefined;
  #rollout: { path: string; identity: FileIdentity; tail: string } | undefined;

  constructor(
    options: {
      codexHome?: string;
      databasePath?: string;
      activeThreadId?: () => string | undefined;
      fileObserver?: (path: string) => FileIdentity | undefined;
      rolloutReader?: (path: string) => string;
    } = {},
  ) {
    this.databasePath =
      options.databasePath ??
      resolveStateDatabase(options.codexHome ?? resolveCodexHome());
    this.#activeThreadId = options.activeThreadId ?? activeDesktopThreadId;
    this.#fileObserver = options.fileObserver ?? observeFile;
    this.#rolloutReader = options.rolloutReader ?? readFileTail;
  }

  close(): void {
    this.#database?.close();
    this.#database = undefined;
    this.#threadSchema = undefined;
  }

  /** One bounded tail read per version of the focused session file. */
  #rolloutTail(path: string): string {
    const canonicalPath = resolve(path);
    const identity = this.#fileObserver(canonicalPath);
    const cached = this.#rollout;
    if (cached?.path === canonicalPath && sameFile(cached.identity, identity))
      return cached.tail;
    const tail = this.#rolloutReader(canonicalPath);
    // The reader reports a failed read as an empty tail. Never pin that for a
    // file the stat says has content, or a transient error would stick until
    // the file changed.
    this.#rollout =
      identity && (tail !== "" || identity.size === 0)
        ? { path: canonicalPath, identity, tail }
        : undefined;
    return tail;
  }

  /** The chat that is open in the desktop app. Never an internal sub-session. */
  focusedThread(): FocusedThread | undefined {
    const now = Date.now();
    const threadId = this.#focusedThreadId(now);
    if (!threadId) return undefined;
    const cached = this.#focusedCache;
    if (cached?.threadId === threadId && now - cached.at < STORE_CACHE_MS)
      return cached.thread;
    const database = this.#open();
    const row = this.#threadSchema
      ? (database
          .prepare(focusedThreadSql(this.#threadSchema))
          .get(threadId) as ThreadRow | undefined)
      : undefined;
    const thread = row && { id: row.id, rolloutPath: row.rollout_path };
    this.#focusedCache = { at: now, threadId, ...(thread ? { thread } : {}) };
    return thread;
  }

  #focusedThreadId(now: number): string | undefined {
    if (
      !this.#activeDesktopCache ||
      now - this.#activeDesktopCache.at >= STORE_CACHE_MS
    )
      this.#activeDesktopCache = { at: now, threadId: this.#activeThreadId() };
    return this.#activeDesktopCache.threadId;
  }

  contextAvailability(): Availability<ContextSnapshot> {
    const now = Date.now();
    const threadId = this.#focusedThreadId(now);
    if (!threadId) return unavailable("no-focus", now);
    const thread = this.focusedThread();
    if (!thread) return unavailable("not-exposed", now);
    if (
      this.#contextCache?.threadId !== threadId ||
      now - this.#contextCache.at >= 1_000
    )
      this.#contextCache = {
        at: now,
        threadId,
        value: contextAvailabilityFromLines(
          this.#rolloutTail(thread.rolloutPath),
          threadId,
          now,
        ),
      };
    return this.#contextCache.value;
  }

  contextSnapshot(): ContextSnapshot | undefined {
    const availability = this.contextAvailability();
    if (availability.state === "ready") return availability.value;
    if (availability.reason !== "stale") return undefined;
    const thread = this.focusedThread();
    return thread
      ? contextDisplayFromLines(
          this.#rolloutTail(thread.rolloutPath),
          thread.id,
        )
      : undefined;
  }

  /** Drop a failed or unusable database. The next read opens it again. */
  #discardDatabase(): void {
    const database = this.#database;
    this.#database = undefined;
    this.#threadSchema = undefined;
    try {
      database?.close();
    } catch {
      // A handle that failed may not close either.
    }
  }

  #open(): StoreDatabase {
    if (this.#database) return this.#database;
    if (!existsSync(this.databasePath)) return UNAVAILABLE_STORE_DATABASE;
    let opened: DatabaseSync | undefined;
    try {
      opened = new DatabaseSync(this.databasePath, {
        readOnly: true,
        timeout: 1000,
      });
      opened.exec("PRAGMA query_only = ON");
    } catch {
      try {
        opened?.close();
      } catch {
        // A handle that failed may not close either.
      }
      return UNAVAILABLE_STORE_DATABASE;
    }
    this.#database = guardedStoreDatabase(opened, () =>
      this.#discardDatabase(),
    );
    const schema = inspectThreadSchema(this.#database);
    // A failed read during the inspection has already dropped the database.
    if (!this.#database) return UNAVAILABLE_STORE_DATABASE;
    this.#threadSchema = schema;
    return this.#database;
  }
}

export const codexStore = new CodexStore();
