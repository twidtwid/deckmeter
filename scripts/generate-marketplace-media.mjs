import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import opentype from "opentype.js";
import { meterMark, pluginArtwork } from "./lib/deckmeter-mark.mjs";
import {
  bundledPages,
  createSamples,
  GALLEON,
  loadDrawing,
  MINI,
  PLUS,
} from "./lib/sample-keys.mjs";

// Draws the social preview and the Marketplace images from the bundled
// profiles. `--check` fails if the saved images are older than the drawings.
const v = await loadDrawing();
const { claude, codex, antigravity, openrouter } = v.PROVIDER_ACCENT;
const colors = [claude, codex, antigravity, openrouter];
const names = ["Claude", "Codex", "Antigravity", "OpenRouter"];
const font = opentype.parse(
  readFileSync("assets/fonts/barlow-condensed/BarlowCondensed-BlackItalic.otf")
    .buffer,
);
const directory = "marketplace/media";
const magick = process.env.MAGICK ?? "magick";

function render(svg, file, width) {
  const pixels = execFileSync("rsvg-convert", ["-w", String(width * 2)], {
    input: svg,
    maxBuffer: 32 * 1024 * 1024,
  });
  execFileSync(
    magick,
    [
      "png:-",
      "-resize",
      width + "x",
      "-strip",
      "-define",
      "png:exclude-chunks=date,time",
      "-quality",
      "95",
      file,
    ],
    { input: pixels },
  );
}
const { draw, meter } = createSamples(v, Date.UTC(2026, 0, 1));
const [plusPage] = await bundledPages(PLUS);
const [galleonPage] = await bundledPages(GALLEON);
const [miniPage] = await bundledPages(MINI);
const EMPTY_KEY = '<rect width="144" height="144" fill="#06080C"/>';
const drawKeys = ({ keys }) =>
  keys.map((action) => (action ? draw(action) : EMPTY_KEY));
const drawCards = ({ dials }) => dials.map(([, action]) => draw(action));
const galleonKeys = drawKeys(galleonPage);
const white = "#F6F9FF",
  muted = "#B6C5DB";
function group(x, y, body, scale = 1) {
  return `<g transform="translate(${x} ${y}) scale(${scale})">${body}</g>`;
}
function rect(x, y, w, h, r, c, other = "") {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${c}" ${other}/>`;
}
function label(
  text,
  x,
  y,
  size,
  color = white,
  weight = 600,
  anchor = "start",
  space = 0,
) {
  return `<text x="${x}" y="${y}" fill="${color}" text-anchor="${anchor}" letter-spacing="${space}" font-family="Helvetica Neue,Helvetica,Arial,sans-serif" font-size="${size}" font-weight="${weight}">${text.replaceAll("&", "&amp;")}</text>`;
}
// Position display text by the actual ink bounds of the bundled typeface.
function headline(text, x, y, width, color = white) {
  const path = font.getPath(text, 0, 0, 150);
  const box = path.getBoundingBox();
  return group(
    x,
    y,
    `<path fill="${color}" transform="translate(${-box.x1} ${-box.y1})" d="${path.toPathData(2)}"/>`,
    width / (box.x2 - box.x1),
  );
}
function brand(x, y) {
  return group(
    x,
    y,
    group(
      4,
      0,
      `<g transform="skewX(-10)">${meterMark(colors.slice(0, 3))}</g>`,
      0.78,
    ) + headline("DECKMETER", 48, 5, 153),
  );
}
function chips(x, y) {
  return group(
    x,
    y,
    names
      .map((name, i) => {
        const w = [136, 128, 192, 190][i],
          c = colors[i];
        return group(
          [0, 149, 290, 495][i],
          0,
          rect(
            0,
            0,
            w,
            48,
            24,
            c,
            `fill-opacity=".09" stroke="${c}" stroke-opacity=".52"`,
          ) +
            `<circle cx="23" cy="24" r="5" fill="${c}"/>` +
            label(name, 39, 31, 21, c, 700),
        );
      })
      .join(""),
    0.83,
  );
}
const defs = `<defs>
 <linearGradient id="bg" x2="1" y2=".6"><stop stop-color="#080C14"/><stop offset="1" stop-color="#121B2C"/></linearGradient>
 <radialGradient id="glow"><stop stop-color="#217D9D" stop-opacity=".58"/><stop offset="1" stop-color="#132E44" stop-opacity="0"/></radialGradient>
 <radialGradient id="violet"><stop stop-color="#7746B3" stop-opacity=".58"/><stop offset="1" stop-color="#3F2A6F" stop-opacity="0"/></radialGradient>
 <linearGradient id="rim" x2=".15" y2="1"><stop stop-color="#708298"/><stop offset=".18" stop-color="#374457"/><stop offset=".6" stop-color="#1A2230"/><stop offset="1" stop-color="#3B4759"/></linearGradient>
 <linearGradient id="case" x2=".5" y2="1"><stop stop-color="#2A3342"/><stop offset="1" stop-color="#10151E"/></linearGradient>
 <linearGradient id="edge" x2="0" y2="1"><stop stop-color="#586171"/><stop offset=".3" stop-color="#303745"/><stop offset="1" stop-color="#171C26"/></linearGradient>
 <pattern id="mesh" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="#ABC4FF" opacity=".14"/></pattern>
 <clipPath id="face"><rect width="144" height="144" rx="12"/></clipPath>
 </defs>`;
function canvas(art) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="640" viewBox="0 0 1280 640">${defs}
 ${rect(0, 0, 1280, 640, 0, "url(#bg)")}
 <ellipse cx="924" cy="132" rx="610" ry="460" fill="url(#glow)"/>
 <ellipse cx="1110" cy="565" rx="570" ry="440" fill="url(#violet)"/>
 ${rect(0, 0, 1280, 640, 0, "url(#mesh)")}
 ${art}</svg>`;
}
function frame(w, h) {
  return (
    rect(-2, 9, w + 4, h + 3, 37, "#04070D", 'opacity=".85"') +
    rect(0, 0, w, h, 36, "url(#rim)") +
    rect(2, 2, w - 4, h - 4, 34, "url(#case)")
  );
}
function key(svg, x, y, size) {
  return group(
    x,
    y,
    rect(-9, -8, 162, 164, 19, "#04060A") +
      rect(-6, -6, 156, 156, 16, "url(#edge)") +
      `<g clip-path="url(#face)">${svg}</g>`,
    size / 144,
  );
}
function grid(keys, cols, x, y, width) {
  const w = cols * 176 + 30;
  return group(
    x,
    y,
    frame(w, Math.ceil(keys.length / cols) * 176 + 30) +
      keys
        .map((svg, i) =>
          key(svg, 31 + (i % cols) * 176, 31 + Math.floor(i / cols) * 176, 144),
        )
        .join(""),
    width / w,
  );
}

function hero(social) {
  const footer = social
    ? "No macOS permission · No telemetry · Stream Deck & Galleon 100 SD"
    : "Stream Deck, Mini, Neo, XL, + & Galleon 100 SD";
  return (
    group(
      65,
      0,
      group(
        6,
        110,
        `<g transform="skewX(-10)">${meterMark(colors.slice(0, 3))}</g>`,
        0.85,
      ) +
        label(
          "STREAM DECK   /   macOS",
          60,
          138,
          18,
          muted,
          700,
          "start",
          2.4,
        ) +
        headline("DECKMETER", 0, 187, 572) +
        label("Usage and context meters", 0, 344, 35, white, 700) +
        chips(0, 385) +
        rect(0, 485, 570, 1, 0, "#344057") +
        label(footer, 0, 528, social ? 17 : 24, muted),
    ) + grid(galleonKeys.slice(0, 9), 3, 696, 59, 520)
  );
}
function gallery(number, body) {
  return canvas(
    brand(64, 50) +
      label(`0${number}   /   04`, 1212, 77, 17, muted, 700, "end", 2) +
      body,
  );
}
/** The four cards on a Galleon's screen. */
function galleonScreen(x, y, width) {
  return group(
    x,
    y,
    rect(-10, -10, 420, 220, 16, "#04060A") +
      rect(-10, -10, 420, 220, 16, "none", 'stroke="#374457"') +
      drawCards(galleonPage)
        .map((svg, i) => group(200 * (i % 2), 100 * Math.floor(i / 2), svg))
        .join(""),
    width / 400,
  );
}
const status = gallery(
  1,
  headline("WHAT’S LEFT?", 63, 128, 465) +
    label("Usage and context for each app,", 66, 252, 27) +
    label("and what OpenRouter costs you.", 66, 289, 27) +
    galleonScreen(74, 330, 428) +
    label("Corsair Galleon 100 SD profile:", 66, 582, 19, muted, 500) +
    label(
      "four dial cards, nine keys, one open row.",
      66,
      607,
      19,
      muted,
      500,
    ) +
    grid(galleonKeys, 3, 730, 106, 390),
);
const problems = [
  [meter("gemini", null, "signed_out"), "Sign in to agy"],
  [
    meter("codex", {
      state: "stale",
      sampled_at: v.iso(Date.UTC(2026, 0, 1) - 9 * 3_600_000),
    }),
    "An old reading",
  ],
  [
    meter("claude", {
      limit_reached: true,
      windows: [
        {
          id: "5h",
          remaining: 0,
          resets_at: v.iso(Date.UTC(2026, 0, 1) + 2 * 3_600_000),
          length_s: 18_000,
        },
      ],
    }),
    "Limit reached",
  ],
];
const messages = gallery(
  2,
  headline("NO GUESSING", 64, 123, 520) +
    label("A key tells you what to fix.", 1214, 184, 24, muted, 500, "end") +
    problems
      .map(([svg, text], i) =>
        group(
          175 + 326 * i,
          253,
          key(svg, 0, 0, 234) + label(text, 117, 298, 25, white, 700, "middle"),
        ),
      )
      .join(""),
);

// The dial's own 200 × 100 card, above a drawing of the dial.
function dial(svg, index) {
  return group(
    index * 200,
    0,
    svg +
      `<circle cx="100" cy="186" r="66" fill="#030509"/><circle cx="100" cy="182" r="62" fill="url(#rim)"/>
 <circle cx="100" cy="181" r="57" fill="url(#case)" stroke="#070B10" stroke-width="4"/>
 <circle cx="100" cy="181" r="55" stroke="#627084" stroke-width="2" stroke-dasharray="1 7" fill="none"/>` +
      rect(98, 132, 4, 15, 2, white),
  );
}
function plus() {
  return group(
    566,
    97,
    frame(862, 662) +
      drawKeys(plusPage)
        .map((svg, i) =>
          key(svg, 59 + 200 * (i % 4), 34 + 174 * Math.floor(i / 4), 144),
        )
        .join("") +
      group(
        31,
        380,
        rect(0, 0, 800, 100, 12, "#06090F") +
          drawCards(plusPage).map(dial).join(""),
      ),
    0.745,
  );
}
const dials = gallery(
  3,
  headline("STREAM DECK +", 64, 178, 425) +
    label("Turn a dial to choose an app.", 66, 317, 29) +
    label("Press for its next limit.", 66, 359, 29) +
    label("One column for each app:", 66, 439, 23, muted, 500) +
    label("usage, context and its dial.", 66, 473, 23, muted, 500) +
    plus(),
);
function privacyMark() {
  const rings = colors
    .slice(0, 3)
    .map(
      (
        c,
        i,
      ) => `<circle r="${171 + i * 31}" fill="none" stroke="${c}" stroke-width="2" opacity=".23"/>
 <circle r="${171 + i * 31}" fill="none" stroke="${c}" stroke-width="6" stroke-linecap="round" stroke-dasharray="190 2000" transform="rotate(${-70 + 115 * i})"/>`,
    )
    .join("");
  return group(943, 332, rings + group(-133, -133, pluginArtwork, 266 / 512));
}
const privacy = gallery(
  4,
  headline("JUST METERS", 62, 171, 518) +
    label("No macOS permission. No telemetry.", 66, 342, 29) +
    label("It never controls your apps.", 66, 388, 29) +
    label("Usage comes from agy, Codex files and a", 66, 473, 23, muted, 500) +
    label(
      "Claude Code hook. OpenRouter is optional.",
      66,
      507,
      23,
      muted,
      500,
    ) +
    privacyMark(),
);
const mini = canvas(
  brand(64, 50) +
    headline("STREAM DECK MINI", 63, 190, 500) +
    label("Weekly usage for three apps,", 66, 330, 27) +
    label("and context for Claude and Codex.", 66, 367, 27) +
    grid(drawKeys(miniPage), 3, 650, 128, 570),
);
const images = {
  "assets/profile-mini.png": [mini, 1920],
  "assets/social-preview.png": [canvas(hero(true)), 1280],
  [`${directory}/app-icon.png`]: [pluginArtwork, 288],
  ...Object.fromEntries(
    Object.entries({
      thumbnail: canvas(hero(false)),
      "gallery-01-live-status": status,
      "gallery-02-controls": messages,
      "gallery-03-workflows": dials,
      "gallery-04-key-actions": privacy,
    }).map(([name, art]) => [`${directory}/${name}.png`, [art, 1920]]),
  ),
};
// The renderer and the fonts differ between computers, so compare the drawings.
const digests = `${JSON.stringify(
  Object.fromEntries(
    Object.entries(images).map(([file, [svg]]) => [
      file,
      createHash("sha256").update(svg).digest("hex"),
    ]),
  ),
  null,
  2,
)}\n`;
const record = process.env.STREAMDECK_MEDIA_RECORD ?? `${directory}/drawn.json`;
if (process.argv.includes("--check")) {
  if (readFileSync(record, "utf8") !== digests)
    throw new Error(
      "The Marketplace images are stale; run npm run marketplace:media and look at them.",
    );
} else {
  mkdirSync(directory, { recursive: true });
  for (const [file, [svg, width]] of Object.entries(images))
    render(svg, file, width);
  execFileSync(magick, [
    "assets/social-preview.png",
    "-strip",
    "-sampling-factor",
    "4:4:4",
    "-quality",
    "94",
    "assets/social-preview.jpg",
  ]);
  writeFileSync(record, digests);
  console.log(`Drew ${Object.keys(images).length} images.`);
}
