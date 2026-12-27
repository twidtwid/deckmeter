import {
  type Action,
  type DialDownEvent,
  type DialRotateEvent,
  type DidReceiveSettingsEvent,
  SingletonAction,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import {
  forgetRender,
  renderFeedback,
  resetRender,
} from "../lib/render-cache.js";
import { DIAL_LAYOUT, meterFeedback, POOL_ACCENT } from "../lib/visuals.js";
import type { PoolName } from "../telemetry/contract.js";
import type { QuotaService } from "../telemetry/service.js";
import { meterView, viewCount } from "../telemetry/view.js";

/** Turning order. */
const POOLS = [
  "claude",
  "codex",
  "gemini",
  "agy-3p",
  "openrouter",
] as const satisfies readonly PoolName[];
type DialPool = (typeof POOLS)[number];

export type QuotaDialSettings = { pool?: DialPool };

const poolFrom = (settings: QuotaDialSettings | undefined): DialPool =>
  POOLS.find((pool) => pool === settings?.pool) ?? "claude";

type Entry = { pool: DialPool; step: number; error?: string };

export interface DialLog {
  info(message: string): void;
  warn(message: string): void;
}

const SETTINGS_WAIT_MS = 1_000;

/** Where a dial is, for the log. No usage and no settings. */
function place(action: Action<QuotaDialSettings>): string {
  const at = action.isDial() ? action.coordinates : undefined;
  return `type ${action.device?.type ?? "?"} at ${at ? `${at.column},${at.row}` : "?"} (${action.controllerType})`;
}

/** A usage dial. Turn to choose a pool; press to step through its limits. */
export class QuotaDialAction extends SingletonAction<QuotaDialSettings> {
  override readonly manifestId = "com.todd.streamdeckcodex.quota-dial";
  readonly #visible = new Map<string, Entry>();
  /** Waits in progress. A dial that disappears meanwhile must stay gone. */
  readonly #waits = new Set<{ id: string; gone: boolean }>();

  constructor(
    private readonly service: QuotaService,
    private readonly log?: DialLog,
  ) {
    super();
  }

  override async onWillAppear(
    event: WillAppearEvent<QuotaDialSettings>,
  ): Promise<void> {
    const pool = poolFrom(event.payload.settings);
    this.log?.info(`Dial ${place(event.action)} appeared: ${pool}`);
    if (await this.#leftDuring(event.action, resetRender(event.action))) return;
    await this.#show(event.action, pool);
  }

  override onWillDisappear(event: WillDisappearEvent<QuotaDialSettings>): void {
    forgetRender(event.action);
    this.#visible.delete(event.action.id);
    for (const wait of this.#waits)
      if (wait.id === event.action.id) wait.gone = true;
    this.service.unwatch(event.action.id);
  }

  override async onDidReceiveSettings(
    event: DidReceiveSettingsEvent<QuotaDialSettings>,
  ): Promise<void> {
    await this.#show(event.action, poolFrom(event.payload.settings));
  }

  override async onDialRotate(
    event: DialRotateEvent<QuotaDialSettings>,
  ): Promise<void> {
    const { action, payload } = event;
    const now =
      this.#visible.get(action.id)?.pool ?? poolFrom(payload.settings);
    const moved = (POOLS.indexOf(now) + payload.ticks) % POOLS.length;
    const pool = POOLS.at(moved)!;
    // Show it first: saving the choice must not slow down the dial.
    await this.#show(action, pool);
    await action.setSettings({ ...payload.settings, pool });
  }

  override async onDialDown(
    event: DialDownEvent<QuotaDialSettings>,
  ): Promise<void> {
    const { action, payload } = event;
    const entry =
      this.#visible.get(action.id) ??
      this.#track(action, poolFrom(payload.settings));
    const read = () => this.service.current().snapshot.pools[entry.pool];
    if (read().state === "missing") {
      await this.service.retry(entry.pool);
    } else {
      if (entry.pool === "openrouter")
        await this.service.retryOpenRouterSpend();
      entry.step = (entry.step + 1) % viewCount(entry.pool, read());
    }
    // During a read, the dial can disappear or turn to another pool.
    if (this.#visible.get(action.id) === entry) await this.#draw(action);
  }

  async refreshAll(): Promise<void> {
    await Promise.all([...this.actions].map((visible) => this.#draw(visible)));
  }

  /** The device came back and may have lost its picture: send everything. */
  async redraw(action: Action<QuotaDialSettings>): Promise<void> {
    this.log?.info(`Dial ${place(action)} reconnected`);
    if (await this.#leftDuring(action, resetRender(action))) return;
    await this.#draw(action);
  }

  /** Wait for `work`. True if the dial disappeared before it ended. */
  async #leftDuring(
    action: Action<QuotaDialSettings>,
    work: Promise<unknown>,
  ): Promise<boolean> {
    const wait = { id: action.id, gone: false };
    this.#waits.add(wait);
    try {
      await work;
      return wait.gone;
    } finally {
      this.#waits.delete(wait);
    }
  }

  #track(action: Action<QuotaDialSettings>, pool: DialPool): Entry {
    const entry: Entry = { pool, step: 0 };
    this.#visible.set(action.id, entry);
    this.service.watch(action.id, [pool]);
    return entry;
  }

  /**
   * Stream Deck shows this dial, but no appearance is on record. Draw it anyway
   * from its saved settings. With no answer, draw the default and ask again on
   * the next refresh. Undefined if there is nothing left to draw.
   */
  async #heal(action: Action<QuotaDialSettings>): Promise<Entry | undefined> {
    let timer: NodeJS.Timeout | undefined;
    let settings: QuotaDialSettings | undefined;
    const answer = Promise.race([
      action.getSettings().catch(() => undefined),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), SETTINGS_WAIT_MS);
      }),
    ])
      .then((value) => (settings = value))
      .finally(() => clearTimeout(timer));
    const left = await this.#leftDuring(action, answer);
    // A dial that appeared meanwhile has drawn itself.
    if (left || this.#visible.has(action.id)) return undefined;
    if (!settings) return { pool: "claude", step: 0 };
    const pool = poolFrom(settings);
    this.log?.info(`Dial ${place(action)} recovered: ${pool}`);
    if (
      (await this.#leftDuring(action, resetRender(action))) ||
      this.#visible.has(action.id)
    )
      return undefined;
    return this.#track(action, pool);
  }

  /** A new pool always opens on its longest limit. */
  async #show(
    action: Action<QuotaDialSettings>,
    pool: DialPool,
  ): Promise<void> {
    this.#track(action, pool);
    await this.#draw(action);
    this.service.tick();
  }

  async #draw(action: Action<QuotaDialSettings>): Promise<void> {
    if (!action.isDial()) return;
    const entry = this.#visible.get(action.id) ?? (await this.#heal(action));
    if (!entry) return;
    const view = meterView(
      entry.pool,
      entry.step,
      this.service.current(),
      this.service.config(),
      this.service.now(),
    );
    const { state } = this.service.current().snapshot.pools[entry.pool];
    try {
      await renderFeedback(
        action,
        meterFeedback(
          view,
          POOL_ACCENT[entry.pool],
          state === "missing" ? "PRESS TO TRY AGAIN" : undefined,
        ),
        DIAL_LAYOUT,
        (what) =>
          this.log?.info(`Dial ${place(action)} ${entry.pool}: ${what} sent`),
      );
      delete entry.error;
    } catch (error) {
      // One dial must not stop the others. The next refresh sends it again.
      const message = error instanceof Error ? error.message : "unknown error";
      if (message !== entry.error)
        this.log?.warn(
          `Dial ${place(action)} ${entry.pool}: send failed (${message})`,
        );
      entry.error = message;
    }
  }
}
