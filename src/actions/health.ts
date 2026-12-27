import {
  type Action,
  type KeyDownEvent,
  SingletonAction,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import {
  HEALTH_POOLS,
  healthItemView,
  healthSummaryView,
  type HealthItem,
} from "../lib/health.js";
import { renderKey, resetRender } from "../lib/render-cache.js";
import { healthKeySvg, svgDataUrl } from "../lib/visuals.js";
import type { QuotaService } from "../telemetry/service.js";

type HealthSettings = Record<string, never>;

/** Shows overall DeckMeter health (ALL OK / N ISSUE). Press to inspect each check. */
export class HealthAction extends SingletonAction<HealthSettings> {
  override readonly manifestId = "com.todd.streamdeckcodex.health";
  readonly #step = new Map<string, number>();

  constructor(
    private readonly service: QuotaService,
    private readonly items: () => HealthItem[],
  ) {
    super();
  }

  override async onWillAppear(
    event: WillAppearEvent<HealthSettings>,
  ): Promise<void> {
    if (!event.action.isKey()) return;
    await resetRender(event.action);
    this.#step.set(event.action.id, 0);
    this.service.watch(event.action.id, HEALTH_POOLS);
    await this.#draw(event.action);
    this.service.tick();
  }

  override onWillDisappear(event: WillDisappearEvent<HealthSettings>): void {
    this.#step.delete(event.action.id);
    this.service.unwatch(event.action.id);
  }

  override async onKeyDown(event: KeyDownEvent<HealthSettings>): Promise<void> {
    const { id } = event.action;
    this.#step.set(id, (this.#step.get(id) ?? 0) + 1);
    await this.#draw(event.action);
  }

  async refreshAll(): Promise<void> {
    await Promise.all([...this.actions].map((visible) => this.#draw(visible)));
  }

  async #draw(action: Action<HealthSettings>): Promise<void> {
    if (!action.isKey()) return;
    const items = this.items();
    const index = (this.#step.get(action.id) ?? 0) % (items.length + 1);
    const view =
      index === 0
        ? healthSummaryView(items)
        : healthItemView(items[index - 1]!);
    await renderKey(action, svgDataUrl(healthKeySvg(view)));
  }
}
