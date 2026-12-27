import { homedir } from "node:os";
import streamDeck, { type Action } from "@elgato/streamdeck";
import { MeterContextAction } from "./actions/meter-context.js";
import { MeterKeyAction } from "./actions/meter-key.js";
import {
  QuotaDialAction,
  type QuotaDialSettings,
} from "./actions/quota-dial.js";
import { DaywardAction } from "./actions/dayward.js";
import { HealthAction } from "./actions/health.js";
import { RETIRED, RetiredAction } from "./actions/retired.js";
import { legacyAgent } from "./cli/cleanup-legacy.js";
import { hookOptions, hookStatus } from "./cli/hook-install.js";
import { codexStore } from "./lib/codex-store.js";
import { replayRender } from "./lib/render-cache.js";
import { createRefreshCoordinator } from "./lib/refresh-coordinator.js";
import { BUILD_INFO } from "./lib/build-info.js";
import { HEARTBEAT_EVERY_MS, writeHeartbeat } from "./telemetry/heartbeat.js";
import { createQuotaService } from "./telemetry/service.js";
import { collectHealth, HealthTransitionLogger } from "./lib/health.js";

const quota = createQuotaService((message) => streamDeck.logger.warn(message));
let setup = readSetup();
const healthItems = () =>
  collectHealth({
    cached: quota.current(),
    config: quota.config(),
    now: quota.now(),
    ...setup,
  });

/** These come from files outside the cache, so read them less often. */
function readSetup() {
  return {
    hook: hookStatus(hookOptions()),
    legacy: legacyAgent({ home: homedir(), platform: process.platform }),
  };
}

const context = new MeterContextAction("context", quota.dir);
const health = new HealthAction(quota, healthItems);
const dayward = new DaywardAction(streamDeck.logger);
const usage = new MeterKeyAction("usage", quota, undefined, streamDeck.logger);
const codexWeekly = new MeterKeyAction(
  "codex-weekly",
  quota,
  ["codex"],
  streamDeck.logger,
);
const claudeWeekly = new MeterKeyAction(
  "claude-weekly",
  quota,
  ["claude"],
  streamDeck.logger,
);
const antigravityUsage = new MeterKeyAction(
  "antigravity-usage",
  quota,
  ["gemini", "agy-3p"],
  streamDeck.logger,
);
const openrouterUsage = new MeterKeyAction(
  "openrouter-usage",
  quota,
  ["openrouter"],
  streamDeck.logger,
);
const quotaDial = new QuotaDialAction(quota, streamDeck.logger);
const codexContext = new MeterContextAction(
  "codex-context",
  quota.dir,
  "codex",
);
const claudeContext = new MeterContextAction(
  "claude-context",
  quota.dir,
  "claude",
);

streamDeck.logger.setLevel("info");
streamDeck.logger.info(
  `Starting DeckMeter ${BUILD_INFO.pluginVersion} ${BUILD_INFO.commit} (${BUILD_INFO.treeState})`,
);
streamDeck.actions.registerAction(context);
streamDeck.actions.registerAction(health);
streamDeck.actions.registerAction(dayward);
streamDeck.actions.registerAction(usage);
streamDeck.actions.registerAction(codexWeekly);
streamDeck.actions.registerAction(claudeWeekly);
streamDeck.actions.registerAction(codexContext);
streamDeck.actions.registerAction(claudeContext);
streamDeck.actions.registerAction(antigravityUsage);
streamDeck.actions.registerAction(openrouterUsage);
streamDeck.actions.registerAction(quotaDial);
for (const id of RETIRED)
  streamDeck.actions.registerAction(new RetiredAction(id));

/** Meters draw from memory, so they never wait for a desktop app. */
const refresh = async (): Promise<void> => {
  quota.tick();
  await Promise.all([
    usage.refreshAll(),
    codexWeekly.refreshAll(),
    claudeWeekly.refreshAll(),
    antigravityUsage.refreshAll(),
    openrouterUsage.refreshAll(),
    quotaDial.refreshAll(),
    context.refreshAll(),
    codexContext.refreshAll(),
    claudeContext.refreshAll(),
    health.refreshAll(),
  ]);
  healthTransitions.observe(healthItems(), (message) =>
    streamDeck.logger.info(message),
  );
};

const healthTransitions = new HealthTransitionLogger();

const refreshCoordinator = createRefreshCoordinator(refresh, 1250, (error) =>
  streamDeck.logger.error("Failed to refresh DeckMeter state", error),
);
// Reconnect can keep SDK actions alive without a new willAppear. Give the
// device time to wake, then replay the latest frames, including static keys.
streamDeck.devices.onDeviceDidConnect(({ device }) => {
  setTimeout(() => {
    for (const action of device.actions) {
      const redraw =
        action.manifestId === quotaDial.manifestId
          ? quotaDial.redraw(action as Action<QuotaDialSettings>)
          : action.isKey() || action.isDial()
            ? replayRender(action)
            : undefined;
      void redraw?.catch(() => streamDeck.logger.warn("Device redraw failed"));
    }
  }, 750).unref();
});
refreshCoordinator.start();
process.once("exit", () => {
  refreshCoordinator.stop();
  codexStore.close();
});

/** Lets `deckmeter status` report that the plugin runs. */
function heartbeat(): void {
  try {
    writeHeartbeat(quota.dir, Date.now(), BUILD_INFO.pluginVersion);
  } catch {
    // A full disk must not stop the keys.
  }
}

await streamDeck.connect();
heartbeat();
setInterval(() => {
  setup = readSetup();
  heartbeat();
}, HEARTBEAT_EVERY_MS).unref();
// Bundled profiles are opt-in. Never replace or switch a hand-built profile.
await refreshCoordinator.runNow();
