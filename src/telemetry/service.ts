import type { Cached } from "./cache.js";
import { collect, currentCache, sourceFor, type Sources } from "./collect.js";
import { ConfigError, loadConfig, originFor, type Config } from "./config.js";
import type { PoolName } from "./contract.js";
import { cacheDir, configPath } from "./files.js";
import { agySource } from "./sources/agy.js";
import { claudeSource } from "./sources/claude.js";
import { codexSource } from "./sources/codex.js";
import { openrouterSource } from "./sources/openrouter.js";
import { remoteSource } from "./sources/remote.js";

export const SOURCES: Sources = {
  agy: agySource,
  codex: codexSource,
  claude: claudeSource,
  openrouter: openrouterSource,
  remote: remoteSource,
};

export interface QuotaServiceOptions {
  dir: string;
  configPath: string;
  sources: Sources;
  now?(): number;
  /** Called once per distinct problem. */
  warn?(message: string): void;
}

/**
 * Keeps the latest usage in memory for the keys. Reads happen in the
 * background and only for pools that a visible key shows.
 */
export class QuotaService {
  readonly dir: string;
  readonly #options: QuotaServiceOptions;
  readonly #watched = new Map<string, readonly PoolName[]>();
  #config: Config = { sources: { default: "local" } };
  #configUsable = true;
  #lastWarning: string | undefined;
  #cached: Cached;
  #running: Promise<void> | undefined;
  /** Manual reads that are waiting or running, by source. */
  readonly #retries = new Map<string, Promise<void>>();
  #lastOpenRouterSpendRetry: number | undefined;

  constructor(options: QuotaServiceOptions) {
    this.#options = options;
    this.dir = options.dir;
    this.#loadConfig();
    this.#cached = currentCache(this.dir, this.#config, this.now());
  }

  now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  watch(actionId: string, pools: readonly PoolName[]): void {
    this.#watched.set(actionId, pools);
  }

  unwatch(actionId: string): void {
    this.#watched.delete(actionId);
  }

  current(): Cached {
    return this.#cached;
  }

  config(): Config {
    return this.#config;
  }

  /** Start the due reads for visible keys. Never waits for them. */
  tick(): void {
    if (this.#running) return;
    const pools = new Set([...this.#watched.values()].flat());
    if (pools.size > 0) void this.#read(pools, false);
  }

  /**
   * Read one pool now, even if it was read or failed a moment ago. Presses that
   * need the same source share one read.
   */
  retry(pool: PoolName): Promise<void> {
    const source = sourceFor(this.#config, pool) ?? pool;
    const waiting = this.#retries.get(source);
    if (waiting) return waiting;
    const work = (async () => {
      // Every waiting caller wakes together. Look again, and start the read in
      // the same step, so that two reads never overlap.
      while (this.#running) await this.#running;
      await this.#read(new Set([pool]), true);
    })().finally(() => this.#retries.delete(source));
    this.#retries.set(source, work);
    return work;
  }

  /**
   * Refresh a healthy local OpenRouter pool that lacks spend fields, subject
   * to a shared 60s cooldown. Never bypasses cooldown for remote or errored pools.
   */
  async retryOpenRouterSpend(): Promise<void> {
    if (!this.#spendRetryDue()) return this.#retries.get("openrouter");
    // The read in progress can bring the spend, an error or a new origin.
    while (this.#running) await this.#running;
    if (!this.#spendRetryDue()) return this.#retries.get("openrouter");
    this.#lastOpenRouterSpendRetry = this.now();
    await this.retry("openrouter");
  }

  #spendRetryDue(): boolean {
    const last = this.#lastOpenRouterSpendRetry;
    return (
      this.#lacksSpend() &&
      !this.#retries.has("openrouter") &&
      (last === undefined || this.now() - last >= 60_000)
    );
  }

  #lacksSpend(): boolean {
    const pool = this.#cached.snapshot.pools.openrouter;
    return (
      originFor(this.#config, "openrouter") === "local" &&
      !this.#cached.sources.openrouter?.error &&
      pool.state !== "missing" &&
      pool.usd_today === undefined &&
      pool.usd_week === undefined &&
      pool.usd_month === undefined
    );
  }

  #read(pools: ReadonlySet<PoolName>, force: boolean): Promise<void> {
    const work = (async () => {
      this.#loadConfig();
      // With a broken config the origin is unknown, so read nothing.
      if (!this.#configUsable) return;
      try {
        this.#cached = await collect({
          now: this.now(),
          pools,
          config: this.#config,
          dir: this.dir,
          sources: this.#options.sources,
          force,
        });
      } catch (error) {
        this.#warn(
          `Usage cache failed (${(error as NodeJS.ErrnoException).code ?? "error"})`,
        );
      }
    })();
    const running = work.finally(() => {
      if (this.#running === running) this.#running = undefined;
    });
    this.#running = running;
    return running;
  }

  #loadConfig(): void {
    try {
      this.#config = loadConfig(this.#options.configPath);
      this.#configUsable = true;
    } catch (error) {
      this.#configUsable = false;
      this.#warn(
        `DeckMeter config: ${error instanceof ConfigError ? error.message : "unreadable"}`,
      );
    }
  }

  #warn(message: string): void {
    if (message === this.#lastWarning) return;
    this.#lastWarning = message;
    this.#options.warn?.(message);
  }
}

export function createQuotaService(
  warn: (message: string) => void,
): QuotaService {
  return new QuotaService({
    dir: cacheDir(),
    configPath: configPath(),
    sources: SOURCES,
    warn,
  });
}
