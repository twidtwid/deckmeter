import {
  type Action,
  type KeyDownEvent,
  SingletonAction,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import {
  forgetRender,
  type KeyRenderResult,
  renderKey,
  resetRender,
} from "../lib/render-cache.js";
import { daywardKeySvg, svgDataUrl } from "../lib/visuals.js";

type DaywardSettings = Record<string, never>;

type KeyLog = {
  info(message: string): void;
  warn(message: string): void;
};

function place(action: Action<DaywardSettings>): string {
  const at =
    "coordinates" in action && action.coordinates
      ? `${action.coordinates.column},${action.coordinates.row}`
      : action.id;
  const device = action.device?.type;
  return device === undefined ? at : `type ${device} at ${at}`;
}

/** Dayward brand key. Press to toggle between the Dayward logo and "from daywardai.com". */
export class DaywardAction extends SingletonAction<DaywardSettings> {
  override readonly manifestId = "com.todd.streamdeckcodex.dayward";
  readonly #showUrl = new Map<string, boolean>();

  constructor(private readonly log?: KeyLog) {
    super();
  }

  override async onWillAppear(
    event: WillAppearEvent<DaywardSettings>,
  ): Promise<void> {
    if (!event.action.isKey()) return;
    await resetRender(event.action);
    this.#showUrl.set(event.action.id, false);
    await this.#draw(event.action);
  }

  override onWillDisappear(event: WillDisappearEvent<DaywardSettings>): void {
    this.#showUrl.delete(event.action.id);
    forgetRender(event.action);
  }

  override async onKeyDown(
    event: KeyDownEvent<DaywardSettings>,
  ): Promise<void> {
    if (!event.action.isKey()) return;
    const before = this.#showUrl.get(event.action.id) ?? false;
    const next = !before;
    this.#showUrl.set(event.action.id, next);
    const fromLabel = before ? "url" : "logo";
    const toLabel = next ? "url" : "logo";
    try {
      const result = await this.#draw(event.action);
      this.log?.info(
        `Key ${place(event.action)} dayward: tap view ${fromLabel} -> ${toLabel}, setImage=${result}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown error";
      this.log?.warn(
        `Key ${place(event.action)} dayward: tap view ${fromLabel} -> ${toLabel}, setImage=err (${message})`,
      );
      throw error;
    }
  }

  async #draw(action: Action<DaywardSettings>): Promise<KeyRenderResult> {
    if (!action.isKey()) return "unchanged";
    const showUrl = this.#showUrl.get(action.id) ?? false;
    return renderKey(action, svgDataUrl(daywardKeySvg(showUrl)));
  }
}
