import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  bundledPages,
  createSamples,
  loadDrawing,
  PLUS,
} from "./lib/sample-keys.mjs";

// Draws every bundled page, every message a key can show, and the touch strip,
// with the plugin's own drawing code. Look at the sheets before a release.
const outputRoot = resolve(process.argv[2] ?? ".cache/profile-visual-qa");
const rasterizer = process.env.RSVG_CONVERT ?? "rsvg-convert";
const imageMagick = process.env.MAGICK ?? "magick";
const GAP = "#202327";

await rm(outputRoot, { recursive: true, force: true });
await mkdir(outputRoot, { recursive: true });
const v = await loadDrawing();
const now = Date.now();
const HOUR = 3_600_000;
const { card, draw, health, meter, windows } = createSamples(v, now);

const past = v.iso(now - HOUR);
const MESSAGES = {
  "dayward-url": v.daywardKeySvg(true),
  "5-hour": meter("claude", {}, null, 1),
  low: meter("agy-3p", {}, null, 1),
  full: meter("codex", { windows: windows(1) }),
  limit: meter("codex", { limit_reached: true, windows: windows(0) }),
  old: meter("claude", {
    state: "stale",
    sampled_at: v.iso(now - 3 * HOUR),
  }),
  "reset-passed": meter("codex", {
    windows: [{ ...windows(0.2)[0], resets_at: past }],
  }),
  "sign-in": meter("gemini", null, "signed_out"),
  "no-cli": meter("gemini", null, "cli_not_found"),
  "no-key": meter("openrouter", null, "no_key"),
  offline: meter("claude", null, "offline"),
  "no-data": meter("claude", null),
  "openrouter-low": meter("openrouter", { usd_left: 3.1 }),
  "openrouter-rich": meter("openrouter", { usd_left: 1234.56, usd_per_day: 0 }),
  "pick-app": v.meterKeySvg(
    {
      heading: "LIVE USAGE",
      value: "PICK APP",
      footer: "",
      bar: null,
      tone: "dim",
    },
    v.PROVIDER_ACCENT.neutral,
  ),
  retired: v.meterKeySvg(
    {
      heading: "DECKMETER",
      value: "RETIRED",
      footer: "REMOVE KEY",
      bar: null,
      tone: "dim",
    },
    v.PROVIDER_ACCENT.neutral,
  ),
  "health-old-helper": health("REMOVE", "CHECK", 0, "OLD HELPER"),
  "health-hook": health("NOT INSTALLED", "CHECK", 0, "CLAUDE HOOK"),
  "health-item": health("OK", "$18.40 LEFT", 1, "OPENROUTER"),
  "health-issue": health("1 ISSUE", "4/5 READY", 0.8),
};

const keypads = JSON.parse(
  await readFile(resolve("profile-src", "keypad-profiles.json"), "utf8"),
).devices;
const devices = [PLUS, ...keypads];
const layout = JSON.parse(
  await readFile(
    resolve("com.todd.streamdeckcodex.sdPlugin/layouts/meter-card-v1.json"),
    "utf8",
  ),
);
const keys = [];
const strips = [];
const sheets = [];

for (const device of devices) {
  for (const [index, page] of (await bundledPages(device)).entries()) {
    const name = `${device.slug}-${index + 1}`;
    const cells = [];
    for (const [cell, action] of page.keys.entries())
      cells.push(
        action
          ? await key(`${name}-${cell + 1}`, draw(action))
          : "canvas:black",
      );
    const dials = [];
    for (const [position, action] of page.dials)
      dials.push(
        await strip(`${name}-dial-${position.replace(",", "-")}`, draw(action)),
      );
    sheets.push(
      await sheet(
        name,
        cells,
        device.columns,
        dials,
        "144x144",
        device.encoderColumns,
      ),
    );
  }
}
const messages = [];
for (const [name, svg] of Object.entries(MESSAGES))
  messages.push(await key(`message-${name}`, svg));
sheets.push(await sheet("messages", messages, 7));
const stripMessages = [];
for (const [name, svg] of Object.entries({
  "5-hour": card("claude", {}, null, 1),
  "codex-reset": card("codex", {}, null, 1),
  low: card("agy-3p", {}, null, 1),
  money: card("openrouter"),
  "money-today": card("openrouter", {}, null, 1),
  "money-week": card("openrouter", {}, null, 2),
  "money-month": card("openrouter", {}, null, 3),
  "money-low": card("openrouter", { usd_left: 0.4 }),
  "money-rich": card("openrouter", { usd_left: 1234.56, usd_per_day: 0 }),
  old: card("agy-3p", { state: "stale", sampled_at: v.iso(now - 3 * HOUR) }),
  "reset-passed": card("codex", {
    windows: [{ ...windows(0.2)[0], resets_at: past }],
  }),
  "sign-in": card("gemini", null, "signed_out"),
  "no-data": card("claude", null),
  limit: card("codex", { limit_reached: true, windows: windows(0) }),
  full: card("claude", { windows: windows(1) }),
  retired: v.dialCardSvg(
    {
      heading: "DECKMETER",
      value: "RETIRED",
      footer: "",
      bar: null,
      tone: "dim",
    },
    v.PROVIDER_ACCENT.neutral,
    "REMOVE THIS DIAL",
  ),
}))
  stripMessages.push(await strip(`message-strip-${name}`, svg));
sheets.push(await sheet("strip-messages", stripMessages, 3, [], "200x100"));

const report = { keys, strips, sheets };
await writeFile(
  join(outputRoot, "report.json"),
  `${JSON.stringify(report, null, 2)}\n`,
);
console.log(
  `Drew ${keys.length} keys and ${strips.length} dial strips.\n${sheets.join("\n")}`,
);

async function key(name, svg) {
  const path = join(outputRoot, `${name}.svg`);
  await writeFile(path, svg);
  for (const size of [144, 72])
    run(rasterizer, [
      "-w",
      String(size),
      "-h",
      String(size),
      "-o",
      join(outputRoot, `${name}-${size}.png`),
      path,
    ]);
  keys.push({ name, svg: path });
  return join(outputRoot, `${name}-144.png`);
}

/** A dial's card, which must fill the one image in its layout. */
async function strip(name, svg) {
  const [item, ...others] = layout.items;
  if (
    others.length ||
    item.type !== "pixmap" ||
    item.key !== "full-canvas" ||
    item.rect.join() !== "0,0,200,100"
  )
    throw new Error("The dial layout and its card do not match");
  const path = join(outputRoot, `${name}.svg`);
  await writeFile(path, svg);
  const png = path.replace(/\.svg$/, ".png");
  run(rasterizer, ["-w", "200", "-h", "100", "-o", png, path]);
  strips.push({ name, png, svg: path });
  return png;
}

async function sheet(
  name,
  cells,
  columns,
  dials = [],
  size = "144x144",
  dialColumns,
) {
  const montage = (files, tile, geometry, output) =>
    run(imageMagick, [
      "montage",
      ...files,
      "-font",
      "/System/Library/Fonts/Supplemental/Arial.ttf",
      "-tile",
      tile,
      "-geometry",
      geometry,
      "-background",
      GAP,
      output,
    ]);
  const output = join(outputRoot, `${name}.png`);
  const files = cells.map((cell) =>
    cell === "canvas:black" ? "xc:black[144x144!]" : cell,
  );
  montage(files, `${columns}x`, `${size}+8+8`, output);
  if (dials.length) {
    const lower = join(outputRoot, `${name}-strip.png`);
    montage(dials, `${dialColumns ?? dials.length}x`, "+0+0", lower);
    run(imageMagick, [
      output,
      lower,
      "-background",
      GAP,
      "-gravity",
      "center",
      "-append",
      output,
    ]);
  }
  return output;
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(
      `${command} failed: ${result.stderr || result.stdout || result.error}`,
    );
  return result.stdout;
}
