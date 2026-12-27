import {
  type Action,
  type DidReceiveSettingsEvent,
  type KeyDownEvent,
  SingletonAction,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import {
  type KeyRenderResult,
  renderKey,
  resetRender,
} from "../lib/render-cache.js";
import {
  meterKeySvg,
  POOL_ACCENT,
  PROVIDER_ACCENT,
  svgDataUrl,
} from "../lib/visuals.js";
import type { PoolName } from "../telemetry/contract.js";
import type { QuotaService } from "../telemetry/service.js";
import { meterView, viewCount } from "../telemetry/view.js";

const PREFIX = "com.todd.streamdeckcodex.";

export type MeterSettings = {
  provider?: string;
  pool?: PoolName;
  step?: number;
};

type KeyLog = {
  info(message: string): void;
  warn(message: string): void;
};

function initialStep(settings?: MeterSettings): number {
  const raw = Number(settings?.step ?? 0);
  return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 0;
}

function samePools(a: readonly PoolName[], b: readonly PoolName[]): boolean {
  return a.length === b.length && a.every((pool, index) => pool === b[index]);
}

function place(action: Action<MeterSettings>): string {
  const at =
    "coordinates" in action && action.coordinates
      ? `${action.coordinates.column},${action.coordinates.row}`
      : action.id;
  const device = action.device?.type;
  return device === undefined ? at : `type ${device} at ${at}`;
}

/** Which app a key without a fixed one shows. Older keys have no setting. */
export function chosenApp(
  settings: MeterSettings,
): "codex" | "claude" | undefined {
  const { provider = "codex" } = settings;
  return provider === "codex" || provider === "claude" ? provider : undefined;
}

export function pickAppSvg(heading: string): string {
  return meterKeySvg(
    { heading, value: "PICK APP", footer: "", bar: null, tone: "dim" },
    PROVIDER_ACCENT.neutral,
  );
}

/** A usage key. Press to step through the views of its pools. */
export class MeterKeyAction extends SingletonAction<MeterSettings> {
  override readonly manifestId: string;
  readonly #visible = new Map<
    string,
    { settings: MeterSettings; step: number }
  >();

  /** With no pools, the key's Application setting chooses one. */
  constructor(
    idSuffix: string,
    private readonly service: QuotaService,
    private readonly pools?: readonly PoolName[],
    private readonly log?: KeyLog,
  ) {
    super();
    this.manifestId = PREFIX + idSuffix;
  }

  override async onWillAppear(
    event: WillAppearEvent<MeterSettings>,
  ): Promise<void> {
    if (!event.action.isKey()) return;
    await resetRender(event.action);
    this.#set(
      event.action.id,
      event.payload.settings,
      initialStep(event.payload.settings),
    );
    await this.#draw(event.action);
    this.service.tick();
  }

  override onWillDisappear(event: WillDisappearEvent<MeterSettings>): void {
    this.#visible.delete(event.action.id);
    this.service.unwatch(event.action.id);
  }

  override async onDidReceiveSettings(
    event: DidReceiveSettingsEvent<MeterSettings>,
  ): Promise<void> {
    if (!event.action.isKey()) return;
    const prev = this.#visible.get(event.action.id);
    const nextSettings = event.payload.settings ?? {};
    const keepStep =
      prev !== undefined &&
      nextSettings.step === undefined &&
      samePools(this.#poolsFor(prev.settings), this.#poolsFor(nextSettings));
    this.#set(
      event.action.id,
      nextSettings,
      keepStep ? prev.step : initialStep(nextSettings),
    );
    await this.#draw(event.action);
    this.service.tick();
  }

  override async onKeyDown(event: KeyDownEvent<MeterSettings>): Promise<void> {
    const { action, payload } = event;
    const entry =
      this.#visible.get(action.id) ??
      this.#set(action.id, payload.settings, initialStep(payload.settings));
    let views = this.#views(entry.settings);
    const shown = views[entry.step % (views.length || 1)];
    if (!shown) return;
    const stepBefore = entry.step;
    const { snapshot } = this.service.current();
    const pool = snapshot.pools[shown.pool];
    if (pool.state === "missing") {
      await this.service.retry(shown.pool);
    } else {
      if (shown.pool === "openrouter") {
        await this.service.retryOpenRouterSpend();
        views = this.#views(entry.settings);
      }
      entry.step = (entry.step + 1) % views.length;
    }
    try {
      const result = await this.#draw(action);
      this.log?.info(
        `Key ${place(action)} ${shown.pool}: tap step ${stepBefore} -> ${entry.step} (${views.length} views), setImage=${result}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown error";
      this.log?.warn(
        `Key ${place(action)} ${shown.pool}: tap step ${stepBefore} -> ${entry.step} (${views.length} views), setImage=err (${message})`,
      );
      throw error;
    }
  }

  async refreshAll(): Promise<void> {
    await Promise.all(
      [...this.actions]
        .filter((visible) => visible.isKey())
        .map((visible) => this.#draw(visible)),
    );
  }

  #set(id: string, settings: MeterSettings | undefined, step: number) {
    const entry = { settings: settings ?? {}, step };
    this.#visible.set(id, entry);
    this.service.watch(id, this.#poolsFor(entry.settings));
    return entry;
  }

  #poolsFor(settings: MeterSettings): readonly PoolName[] {
    if (this.pools) {
      if (settings.pool && this.pools.includes(settings.pool))
        return [settings.pool];
      return this.pools;
    }
    const app = chosenApp(settings);
    return app ? [app] : [];
  }

  /** One entry per window or OpenRouter spend view; always at least one. */
  #views(settings: MeterSettings): { pool: PoolName; window: number }[] {
    const { pools } = this.service.current().snapshot;
    return this.#poolsFor(settings).flatMap((pool) =>
      Array.from({ length: viewCount(pool, pools[pool]) }, (_, window) => ({
        pool,
        window,
      })),
    );
  }

  async #draw(action: Action<MeterSettings>): Promise<KeyRenderResult> {
    if (!action.isKey()) return "unchanged";
    const { settings, step } = this.#visible.get(action.id) ?? {
      settings: {},
      step: 0,
    };
    const views = this.#views(settings);
    const shown = views[step % (views.length || 1)];
    const svg = shown
      ? meterKeySvg(
          meterView(
            shown.pool,
            shown.window,
            this.service.current(),
            this.service.config(),
            this.service.now(),
          ),
          POOL_ACCENT[shown.pool],
        )
      : pickAppSvg("LIVE USAGE");
    return renderKey(action, svgDataUrl(svg));
  }
}
