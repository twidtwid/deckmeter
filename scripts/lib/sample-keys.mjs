import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

// One set of made-up readings, drawn with the plugin's own code on the bundled
// profiles. The visual checks and the Marketplace images both use it, so an
// image can't show a key or a layout that DeckMeter does not have.
const HOUR = 3_600_000;
const root = resolve(import.meta.dirname, "../..");

/** The shipped drawing code, without Stream Deck and without live accounts. */
export async function loadDrawing() {
  const outfile = join(root, ".cache/deckmeter/drawing.mjs");
  await mkdir(join(outfile, ".."), { recursive: true });
  await build({
    stdin: {
      contents: `
        export * from "./src/lib/visuals.ts";
        export { meterView, viewCount } from "./src/telemetry/view.ts";
        export { emptySnapshot, iso } from "./src/telemetry/contract.ts";
        export { healthItemView, healthSummaryView } from "./src/lib/health.ts";
      `,
      resolveDir: root,
      sourcefile: "drawing-entry.ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    outfile,
  });
  return import(pathToFileURL(outfile).href);
}

export function createSamples(v, now) {
  const window = (id, remaining, hours, length_s) => ({
    id,
    remaining,
    resets_at: v.iso(now + hours * HOUR),
    length_s,
  });
  const windows = (weekly, short, hours = 47) => [
    window("7d", weekly, hours, 604_800),
    ...(short === undefined ? [] : [window("5h", short, 3, 18_000)]),
  ];
  const pool = (over) => ({
    state: "fresh",
    sampled_at: v.iso(now),
    limit_reached: false,
    ...over,
  });
  const pools = {
    claude: pool({ windows: windows(0.83, 0.61) }),
    codex: pool({ windows: windows(0.46, undefined, 95) }),
    gemini: pool({ windows: windows(0.71, 0.72, 71) }),
    "agy-3p": pool({ windows: windows(0.24, 0.09, 119) }),
    openrouter: pool({
      usd_left: 18.4,
      usd_per_day: 0.45,
      usd_today: 0.62,
      usd_week: 3.15,
      usd_month: 11.8,
    }),
  };
  /** `over` changes the reading; null removes it. */
  function view(name, over = {}, error = null, step = 0) {
    const snapshot = v.emptySnapshot(now);
    if (over !== null) snapshot.pools[name] = { ...pools[name], ...over };
    const meta = { attempted_at: now, error };
    const sources = Object.fromEntries(
      ["agy", "codex", "claude", "openrouter", "remote"].map((id) => [
        id,
        meta,
      ]),
    );
    const config = { sources: { default: "local" } };
    return v.meterView(
      name,
      step,
      { snapshot, sources, origins: {} },
      config,
      now,
    );
  }
  const meter = (name, ...rest) =>
    v.meterKeySvg(view(name, ...rest), v.POOL_ACCENT[name]);
  const card = (name, ...rest) =>
    v.dialCardSvg(
      view(name, ...rest),
      v.POOL_ACCENT[name],
      rest[0] === null ? "PRESS TO TRY AGAIN" : undefined,
    );
  const context = (left, labels = {}, mode = "remaining") =>
    v.contextKeySvg(
      {
        threadId: "sample",
        observedAt: now,
        remainingPercent: left,
        usedTokens: (100 - left) * 2_000,
        maxTokens: 200_000,
      },
      mode,
      labels,
    );
  const claudeContext = (mode) =>
    context(
      42,
      {
        heading: mode === "exact" ? "CLAUDE TOKENS" : "CLAUDE CONTEXT",
        accent: v.PROVIDER_ACCENT.claude,
        footer: "OPUS 5.6",
      },
      mode,
    );
  const health = (value, footer, bar, heading = "HEALTH") =>
    v.healthKeySvg({
      heading,
      value,
      footer,
      bar,
      tone: bar === 1 ? "ok" : "low",
    });

  const keys = {
    "codex-weekly": () => meter("codex"),
    "claude-weekly": () => meter("claude"),
    "antigravity-usage": ({ pool: name = "gemini" }) => meter(name),
    "openrouter-usage": () => meter("openrouter"),
    "codex-context": () => context(68),
    "claude-context": () => claudeContext(),
    dayward: () => v.daywardKeySvg(false),
    health: () => health("ALL OK", "5/5 READY", 1),
  };
  /** The first picture of a key or dial in a bundled profile. */
  function draw(action) {
    const name = action.UUID.split(".").at(-1);
    if (name === "quota-dial") return card(action.Settings.pool);
    if (!keys[name]) throw new Error(`No sample for ${action.UUID}`);
    return keys[name](action.Settings);
  }
  return {
    card,
    claudeContext,
    context,
    draw,
    health,
    meter,
    pools,
    view,
    windows,
  };
}

/** Every page of a bundled profile: its keys in reading order, then its dials. */
export async function bundledPages({ archiveName, columns, rows }) {
  const source = join(root, "profile-src", archiveName);
  const read = async (...path) =>
    JSON.parse(await readFile(join(source, ...path, "manifest.json"), "utf8"));
  const order = ([left], [right]) => {
    const [x, y] = left.split(",").map(Number);
    const [otherX, otherY] = right.split(",").map(Number);
    return y - otherY || x - otherX;
  };
  return Promise.all(
    (await read()).Pages.Pages.map(async (id) => {
      const { Controllers } = await read("Profiles", id);
      const actions = (type) =>
        Controllers.find(({ Type }) => Type === type)?.Actions ?? {};
      return {
        keys: Array.from(
          { length: columns * rows },
          (_, cell) =>
            actions("Keypad")[
              `${cell % columns},${Math.floor(cell / columns)}`
            ],
        ),
        dials: Object.entries(actions("Encoder")).sort(order),
      };
    }),
  );
}

export const PLUS = {
  archiveName: "streamdeckcodex-plus",
  slug: "plus",
  columns: 4,
  rows: 2,
};
export const GALLEON = {
  archiveName: "streamdeckcodex-galleon",
  columns: 3,
  rows: 4,
};
export const MINI = {
  archiveName: "streamdeckcodex-mini",
  columns: 3,
  rows: 2,
};
