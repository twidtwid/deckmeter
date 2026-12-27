import {
  type Action,
  SingletonAction,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import {
  forgetRender,
  renderFeedback,
  renderKey,
  resetRender,
} from "../lib/render-cache.js";
import {
  DIAL_LAYOUT,
  meterFeedback,
  meterKeySvg,
  PROVIDER_ACCENT,
  svgDataUrl,
} from "../lib/visuals.js";
import type { MeterView } from "../telemetry/view.js";

/** Desktop controls that 0.6.0 removed. Old profiles still hold them. */
export const RETIRED = [
  "approval-mode",
  "command",
  "workflow",
  "keycap",
  "model",
  "reasoning",
  "antigravity-permissions",
  "antigravity-context",
  "agent-status",
  "agent-navigator",
] as const;

type Settings = Record<string, never>;

const VIEW: MeterView = {
  heading: "DECKMETER",
  value: "RETIRED",
  footer: "REMOVE KEY",
  bar: null,
  tone: "dim",
};

/** Says that the control is gone. A press or a turn does nothing. */
export class RetiredAction extends SingletonAction<Settings> {
  override readonly manifestId: string;

  constructor(idSuffix: (typeof RETIRED)[number]) {
    super();
    this.manifestId = `com.todd.streamdeckcodex.${idSuffix}`;
  }

  override async onWillAppear({
    action,
  }: WillAppearEvent<Settings>): Promise<void> {
    await resetRender(action);
    await draw(action);
  }

  override onWillDisappear({ action }: WillDisappearEvent<Settings>): void {
    forgetRender(action);
  }
}

async function draw(action: Action<Settings>): Promise<void> {
  if (action.isKey())
    await renderKey(
      action,
      svgDataUrl(meterKeySvg(VIEW, PROVIDER_ACCENT.neutral)),
    );
  else if (action.isDial())
    await renderFeedback(
      action,
      meterFeedback(
        { ...VIEW, footer: "" },
        PROVIDER_ACCENT.neutral,
        "REMOVE THIS DIAL",
      ),
      DIAL_LAYOUT,
    );
}
