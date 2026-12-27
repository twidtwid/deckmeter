import {
  type Action,
  type DidReceiveSettingsEvent,
  type KeyDownEvent,
  SingletonAction,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import { codexStore } from "../lib/codex-store.js";
import {
  CONTEXT_STALE_MS,
  pickContext,
  toggleContextView,
  type ContextView,
} from "../lib/context.js";
import { renderKey, resetRender } from "../lib/render-cache.js";
import { contextKeySvg, PROVIDER_ACCENT, svgDataUrl } from "../lib/visuals.js";
import { readClaudeContext } from "../telemetry/sources/claude.js";
import { readLatestCodexContext } from "../telemetry/sources/codex.js";
import type { ContextSnapshot } from "../types.js";
import { chosenApp, pickAppSvg, type MeterSettings } from "./meter-key.js";

function claudeContextSvg(dir: string, view: ContextView, now: number): string {
  const reading = readClaudeContext(dir, now);
  const labels = {
    heading: view === "exact" ? "CLAUDE TOKENS" : "CLAUDE CONTEXT",
    accent: PROVIDER_ACCENT.claude,
  };
  if (!reading) return contextKeySvg(undefined, view, labels);
  const observedAt = Date.parse(reading.sampled_at);
  const cached = now - observedAt > CONTEXT_STALE_MS;
  const snapshot: ContextSnapshot = {
    threadId: "claude",
    observedAt,
    remainingPercent: Math.round(reading.remaining * 100),
    ...(reading.maxTokens
      ? {
          maxTokens: reading.maxTokens,
          usedTokens: Math.round((1 - reading.remaining) * reading.maxTokens),
        }
      : {}),
    ...(cached ? { cached } : {}),
  };
  return contextKeySvg(snapshot, view, {
    ...labels,
    ...(reading.model && !cached
      ? { footer: reading.model.toUpperCase().slice(0, 18) }
      : {}),
  });
}

async function codexContext(): Promise<ContextSnapshot | undefined> {
  const now = Date.now();
  const desktop = codexStore.contextSnapshot();
  return pickContext(desktop, await readLatestCodexContext(now), now);
}

/** A context key. Press to switch between percent left and token counts. */
export class MeterContextAction extends SingletonAction<MeterSettings> {
  override readonly manifestId: string;
  readonly #visible = new Map<
    string,
    { settings: MeterSettings; view: ContextView }
  >();

  constructor(
    idSuffix: string,
    private readonly cacheDir: string,
    private readonly provider?: "codex" | "claude",
  ) {
    super();
    this.manifestId = `com.todd.streamdeckcodex.${idSuffix}`;
  }

  override async onWillAppear(
    event: WillAppearEvent<MeterSettings>,
  ): Promise<void> {
    if (!event.action.isKey()) return;
    await resetRender(event.action);
    this.#set(event.action.id, event.payload.settings);
    await this.#draw(event.action);
  }

  override onWillDisappear(event: WillDisappearEvent<MeterSettings>): void {
    this.#visible.delete(event.action.id);
  }

  override async onDidReceiveSettings(
    event: DidReceiveSettingsEvent<MeterSettings>,
  ): Promise<void> {
    this.#set(event.action.id, event.payload.settings);
    await this.#draw(event.action);
  }

  override async onKeyDown(event: KeyDownEvent<MeterSettings>): Promise<void> {
    const entry =
      this.#visible.get(event.action.id) ??
      this.#set(event.action.id, event.payload.settings);
    entry.view = toggleContextView(entry.view);
    await this.#draw(event.action);
  }

  async refreshAll(): Promise<void> {
    await Promise.all([...this.actions].map((visible) => this.#draw(visible)));
  }

  #set(id: string, settings: MeterSettings | undefined) {
    const entry = {
      settings: settings ?? {},
      view: "remaining" as ContextView,
    };
    this.#visible.set(id, entry);
    return entry;
  }

  async #draw(action: Action<MeterSettings>): Promise<void> {
    if (!action.isKey()) return;
    const { settings, view } = this.#visible.get(action.id) ?? {
      settings: {},
      view: "remaining" as const,
    };
    const app = this.provider ?? chosenApp(settings);
    const svg =
      app === "claude"
        ? claudeContextSvg(this.cacheDir, view, Date.now())
        : app === "codex"
          ? contextKeySvg(await codexContext(), view)
          : pickAppSvg("LIVE CONTEXT");
    await renderKey(action, svgDataUrl(svg));
  }
}
