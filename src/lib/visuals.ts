import type { ContextSnapshot } from "../types.js";
import type { PoolName } from "../telemetry/contract.js";
import type { MeterView } from "../telemetry/view.js";
import { compactContext, type ContextView } from "./context.js";

function escapeXml(value: string): string {
  return value.replace(
    /[<>&'"]/g,
    (character) =>
      ({
        "<": "&lt;",
        ">": "&gt;",
        "&": "&amp;",
        "'": "&apos;",
        '"': "&quot;",
      })[character]!,
  );
}

export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

// The full-bleed stripe identifies the provider. Reserve the meter and
// shield colors for capacity and permission state, including warnings.
export const PROVIDER_ACCENT = {
  claude: "#FFB59E",
  codex: "#33D9FF",
  antigravity: "#D08AFF",
  openrouter: "#8FA3FF",
  neutral: "#B8C0CC",
} as const;

export const POOL_ACCENT: Record<PoolName, string> = {
  claude: PROVIDER_ACCENT.claude,
  codex: PROVIDER_ACCENT.codex,
  gemini: PROVIDER_ACCENT.antigravity,
  "agy-3p": PROVIDER_ACCENT.antigravity,
  openrouter: PROVIDER_ACCENT.openrouter,
  cursor: PROVIDER_ACCENT.neutral,
};

function providerHeader(heading: string, accent: string): string {
  const size =
    heading.length > 12
      ? Number(Math.min(12, 162 / heading.length).toFixed(1))
      : 14;
  return `<rect width="144" height="6" fill="${accent}"/>
    <text x="72" y="34" text-anchor="middle" fill="${accent}" font-family="-apple-system,system-ui,sans-serif" font-size="${size}" font-weight="750" letter-spacing=".25">${escapeXml(heading)}</text>`;
}

const TONE_COLOR: Record<MeterView["tone"], string> = {
  ok: "#35C759",
  warn: "#F4B740",
  low: "#F85149",
  dim: "#AAB3BF",
};

/** A usage meter: name, amount left, bar, and time to reset or age. */
export function meterKeySvg(view: MeterView, accent: string): string {
  const { heading, value, footer, bar, tone } = view;
  const color = TONE_COLOR[tone];
  const size =
    value.length <= 3
      ? 40
      : value.length <= 4
        ? 36
        : value.length <= 5 || (value.length === 6 && value.includes(" "))
          ? 30
          : Math.min(22, Number((160 / value.length).toFixed(1)));
  // Long footers, such as "7D · RESET PASSED", must stay off the key's edge.
  const footerSize = Math.min(12, 168 / (footer.length || 1)).toFixed(1);
  const text = tone === "dim" ? "#C6CCD5" : "#FFFFFF";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
    <rect width="144" height="144" fill="#090B0F"/>
    ${providerHeader(heading, accent)}
    <text x="72" y="82" text-anchor="middle" fill="${text}" font-family="-apple-system,system-ui,sans-serif" font-size="${size}" font-weight="800">${escapeXml(value)}</text>
    ${
      bar === null
        ? ""
        : `<rect x="20" y="96" width="104" height="8" rx="4" fill="#2B313B"/>
    <rect x="20" y="96" width="${Math.round(104 * bar)}" height="8" rx="4" fill="${color}"/>`
    }
    <text x="72" y="127" text-anchor="middle" fill="${color}" font-family="-apple-system,system-ui,sans-serif" font-size="${footerSize}" font-weight="750" letter-spacing=".35">${escapeXml(footer)}</text>
  </svg>`;
}

export function contextKeySvg(
  snapshot: ContextSnapshot | undefined,
  mode: ContextView = "remaining",
  labels: {
    heading?: string;
    accent?: string;
    footer?: string;
  } = {},
): string {
  const percentOnly =
    mode === "exact" && snapshot && snapshot.maxTokens === undefined;
  const footer =
    labels.footer ??
    (percentOnly
      ? "PERCENT ONLY"
      : snapshot?.cached
        ? "CACHED"
        : snapshot && mode === "remaining"
          ? "LEFT"
          : undefined);
  const known = snapshot !== undefined;
  const remaining = snapshot?.remainingPercent ?? 0;
  const used = Math.max(0, 100 - remaining);
  const color = !known
    ? "#6C7480"
    : used >= 90
      ? "#F85149"
      : used >= 70
        ? "#F4B740"
        : "#2F81F7";
  const compact = compactContext(snapshot).split("/");
  const usedValue = compact[0] ?? "--";
  const maxValue = compact[1] ?? "--";
  const barWidth = snapshot ? Math.round(104 * (used / 100)) : 0;
  const valueMarkup = !known
    ? `<text x="72" y="82" text-anchor="middle" fill="#FFFFFF" font-family="-apple-system,system-ui,sans-serif" font-size="21" font-weight="800">NO DATA</text>`
    : mode === "exact" && !percentOnly
      ? `<text x="72" y="65" text-anchor="middle" fill="#FFFFFF" font-family="-apple-system,system-ui,sans-serif" font-size="24" font-weight="800">${usedValue} <tspan fill="#9DA5B2" font-size="10" font-weight="700">USED</tspan></text>
         <text x="72" y="88" text-anchor="middle" fill="#FFFFFF" font-family="-apple-system,system-ui,sans-serif" font-size="21" font-weight="750">${maxValue} <tspan fill="#9DA5B2" font-size="10" font-weight="700">MAX</tspan></text>`
      : `<text x="72" y="82" text-anchor="middle" fill="#FFFFFF" font-family="-apple-system,system-ui,sans-serif" font-size="${remaining === 100 ? 36 : 38}" font-weight="800">${remaining}%</text>`;
  const heading =
    labels.heading ??
    (mode === "exact" && known && !percentOnly
      ? "CODEX TOKENS"
      : "CODEX CONTEXT");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
    <rect width="144" height="144" fill="#090B0F"/>
    ${providerHeader(heading, labels.accent ?? PROVIDER_ACCENT.codex)}
    ${valueMarkup}
    <rect x="20" y="96" width="104" height="8" rx="4" fill="#2B313B"/>
    <rect x="20" y="96" width="${barWidth}" height="8" rx="4" fill="${color}"/>
    ${footer ? `<text x="72" y="127" text-anchor="middle" fill="#B8C0CC" font-family="-apple-system,system-ui,sans-serif" font-size="12" font-weight="750">${escapeXml(footer)}</text>` : ""}
  </svg>`;
}

const DAYWARD_WORDMARK_D =
  "M96 0L96 687L464 687Q590 687 680.5 647.5Q771 608 819.5 531.5Q868 455 868 343Q868 232 819.5 155.5Q771 79 680.5 39.5Q590 0 464 0ZM252 129L455 129Q509 129 555 142Q601 155 635.5 180Q670 205 688.5 243.5Q707 282 707 332L707 355Q707 405 688.5 443.5Q670 482 635.5 507Q601 532 555 545Q509 558 455 558L252 558Z M1181.96 -12Q1134.96 -12 1093.96 -4.5Q1052.96 3 1022.96 20.5Q992.96 38 975.46 68Q957.96 98 957.96 143Q957.96 207 992.96 243Q1027.96 279 1091.96 295Q1155.96 311 1241.46 315Q1326.96 319 1426.96 319L1426.96 340Q1426.96 374 1410.46 394Q1393.96 414 1359.96 422.5Q1325.96 431 1270.96 431Q1226.96 431 1193.46 425Q1159.96 419 1140.96 407Q1121.96 395 1121.96 377L1121.96 366L979.96 366Q978.96 370 978.46 373.5Q977.96 377 977.96 382Q977.96 430 1012.46 465Q1046.96 500 1113.96 519.5Q1180.96 539 1281.96 539Q1374.96 539 1438.96 522Q1502.96 505 1535.96 466Q1568.96 427 1568.96 361L1568.96 136Q1568.96 117 1576.46 107Q1583.96 97 1602.96 97L1653.96 97L1653.96 5Q1643.96 1 1616.96 -5.5Q1589.96 -12 1557.96 -12Q1512.96 -12 1487.96 -1Q1462.96 10 1452.46 29Q1441.96 48 1437.96 71L1429.96 71Q1401.96 45 1362.96 26Q1323.96 7 1277.96 -2.5Q1231.96 -12 1181.96 -12ZM1217.96 96Q1248.96 96 1284.96 103Q1320.96 110 1353.46 123Q1385.96 136 1406.46 156Q1426.96 176 1426.96 204L1426.96 231Q1315.96 231 1243.46 223.5Q1170.96 216 1135.46 198Q1099.96 180 1099.96 148Q1099.96 126 1116.96 115Q1133.96 104 1161.46 100Q1188.96 96 1217.96 96Z M1784.96 -198Q1756.96 -198 1733.46 -193.5Q1709.96 -189 1689.96 -182L1689.96 -90L1759.96 -90Q1804.96 -90 1831.96 -79.5Q1858.96 -69 1875.46 -49.5Q1891.96 -30 1906.96 0L1648.96 527L1803.96 527L1916.96 273Q1925.96 255 1936.96 229Q1947.96 203 1959.96 176Q1971.96 149 1980.96 129L1988.96 129Q1988.96 130 1994.46 145.5Q1999.96 161 2009.46 184Q2018.96 207 2028.96 232Q2038.96 257 2046.96 276L2147.96 527L2296.96 527L2080.96 50Q2054.96 -9 2029.46 -55Q2003.96 -101 1971.46 -133Q1938.96 -165 1893.46 -181.5Q1847.96 -198 1784.96 -198Z M2515.17 0L2301.17 527L2453.17 527L2547.17 270Q2556.17 247 2563.17 225Q2570.17 203 2575.67 185.5Q2581.17 168 2583.17 157L2591.17 157Q2594.17 168 2599.67 185Q2605.17 202 2612.67 224Q2620.17 246 2628.17 268L2714.17 527L2871.17 527L2957.17 268Q2960.17 261 2966.17 242Q2972.17 223 2979.17 200Q2986.17 177 2991.17 157L2999.17 157Q3004.17 175 3011.17 195Q3018.17 215 3024.67 235Q3031.17 255 3035.17 268L3129.17 527L3271.17 527L3057.17 0L2918.17 0L2834.17 243Q2827.17 266 2818.67 290.5Q2810.17 315 2802.67 336.5Q2795.17 358 2790.17 372L2783.17 372Q2778.17 357 2770.67 334Q2763.17 311 2755.17 286.5Q2747.17 262 2740.17 242L2658.17 0Z M3531.65 -12Q3484.65 -12 3443.65 -4.5Q3402.65 3 3372.65 20.5Q3342.65 38 3325.15 68Q3307.65 98 3307.65 143Q3307.65 207 3342.65 243Q3377.65 279 3441.65 295Q3505.65 311 3591.15 315Q3676.65 319 3776.65 319L3776.65 340Q3776.65 374 3760.15 394Q3743.65 414 3709.65 422.5Q3675.65 431 3620.65 431Q3576.65 431 3543.15 425Q3509.65 419 3490.65 407Q3471.65 395 3471.65 377L3471.65 366L3329.65 366Q3328.65 370 3328.15 373.5Q3327.65 377 3327.65 382Q3327.65 430 3362.15 465Q3396.65 500 3463.65 519.5Q3530.65 539 3631.65 539Q3724.65 539 3788.65 522Q3852.65 505 3885.65 466Q3918.65 427 3918.65 361L3918.65 136Q3918.65 117 3926.15 107Q3933.65 97 3952.65 97L4003.65 97L4003.65 5Q3993.65 1 3966.65 -5.5Q3939.65 -12 3907.65 -12Q3862.65 -12 3837.65 -1Q3812.65 10 3802.15 29Q3791.65 48 3787.65 71L3779.65 71Q3751.65 45 3712.65 26Q3673.65 7 3627.65 -2.5Q3581.65 -12 3531.65 -12ZM3567.65 96Q3598.65 96 3634.65 103Q3670.65 110 3703.15 123Q3735.65 136 3756.15 156Q3776.65 176 3776.65 204L3776.65 231Q3665.65 231 3593.15 223.5Q3520.65 216 3485.15 198Q3449.65 180 3449.65 148Q3449.65 126 3466.65 115Q3483.65 104 3511.15 100Q3538.65 96 3567.65 96Z M4064.65 0L4064.65 527L4177.65 527L4188.65 434L4196.65 434Q4208.65 462 4229.65 486Q4250.65 510 4282.15 524.5Q4313.65 539 4352.65 539Q4371.65 539 4389.15 536.5Q4406.65 534 4420.65 529L4420.65 406L4350.65 406Q4310.65 406 4283.15 393Q4255.65 380 4238.65 357Q4221.65 334 4213.65 306.5Q4205.65 279 4205.65 250L4205.65 0Z M4729 -12Q4648 -12 4587.5 18Q4527 48 4493.5 109.5Q4460 171 4460 263Q4460 357 4493 418Q4526 479 4584.5 509Q4643 539 4722 539Q4762 539 4800 530Q4838 521 4869 503.5Q4900 486 4922 461L4930 461L4930 724L5071 724L5071 0L4957 0L4945 83L4937 83Q4899 31 4846.5 9.5Q4794 -12 4729 -12ZM4767 106Q4818 106 4854.5 123.5Q4891 141 4910.5 175.5Q4930 210 4930 259L4930 267Q4930 305 4919 333.5Q4908 362 4886.5 381Q4865 400 4834 410.5Q4803 421 4765 421Q4715 421 4679 403.5Q4643 386 4623.5 352.5Q4604 319 4604 271L4604 256Q4604 208 4624 174Q4644 140 4680 123Q4716 106 4767 106Z";

function daywardEmblem(
  x: number,
  y: number,
  scale: number,
  clipId: string,
): string {
  return `<g transform="translate(${x} ${y}) scale(${scale})">
    <defs><clipPath id="${clipId}"><circle cx="50" cy="50" r="42"/></clipPath></defs>
    <g clip-path="url(#${clipId})">
      <rect width="100" height="62" fill="#2443C4"/>
      <circle cx="50" cy="56" r="26" fill="#E06A42"/>
      <rect y="44" width="100" height="2" fill="#2443C4"/>
      <rect y="50" width="100" height="3" fill="#2443C4"/>
      <rect y="56" width="100" height="4" fill="#2443C4"/>
      <rect y="62" width="100" height="38" fill="#7A95EE"/>
    </g>
  </g>`;
}

/** Dayward brand key: sunrise emblem + wordmark, toggling to "from daywardai.com" on tap. */
export function daywardKeySvg(showUrl = false): string {
  if (showUrl) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
    <rect width="144" height="144" fill="#090B0F"/>
    <rect width="144" height="6" fill="#7A95EE"/>
    ${daywardEmblem(58, 22, 0.28, "dw-sm")}
    <text x="72" y="72" text-anchor="middle" fill="#9DA5B2" font-family="-apple-system,system-ui,sans-serif" font-size="12" font-weight="750" letter-spacing="1.2">FROM</text>
    <text x="72" y="96" text-anchor="middle" fill="#FFFFFF" font-family="-apple-system,system-ui,sans-serif" font-size="14" font-weight="800">daywardai.com</text>
    <rect x="46" y="110" width="52" height="3" rx="1.5" fill="#E06A42"/>
  </svg>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
    <rect width="144" height="144" fill="#090B0F"/>
    <rect width="144" height="6" fill="#7A95EE"/>
    ${daywardEmblem(36, 18, 0.72, "dw-lg")}
    <path transform="translate(18 116) scale(0.0209 -0.0209)" fill="#F4F4F1" d="${DAYWARD_WORDMARK_D}"/>
  </svg>`;
}

export function healthKeySvg(view: MeterView): string {
  const accent = view.tone === "ok" ? "#35C759" : "#FF7373";
  return meterKeySvg(view, accent);
}

/** The layout that every DeckMeter dial selects before it draws. */
export const DIAL_LAYOUT = "layouts/meter-card-v1.json";

/** Touch-strip payload for `DIAL_LAYOUT`. `title` is reserved by Stream Deck. */
export interface DialFeedback {
  "full-canvas": string;
}

/** A key's footer, shortened to fit the pill beside the name. */
function pillText(footer: string): string {
  return footer
    .replace(/^RESETS IN (?=\d)/, "RESETS ")
    .replace(/^WEEKLY · /, "7D · ")
    .replace(/^5-HR · /, "5H · ")
    .replace(/^BALANCE · /, "BAL · ")
    .replace(/^KEY LIMIT · /, "KEY · ")
    .replace(/^SPENT TODAY · /, "TODAY · ")
    .replace(/^THIS WEEK · /, "WEEK · ")
    .replace(/^THIS MONTH · /, "MONTH · ")
    .replace(/ · (\d+[MHD]) OLD$/, " · $1")
    .replace("RESET PASSED", "RESET")
    .replace("ESTIMATED", "EST");
}

/** Close enough to the system font's bold capitals to place the pill. */
const textWidth = (text: string, size: number): number =>
  [...text].reduce(
    (sum, character) => sum + (/[ ·.]/.test(character) ? 0.34 : 0.76),
    0,
  ) * size;

/**
 * The meter key as a 200 × 100 card: the same colors, type and bar. It uses
 * only plain shapes, so every Stream Deck SVG renderer can draw it.
 */
export function dialCardSvg(
  view: MeterView,
  accent: string,
  hint = "",
): string {
  const { value, footer, bar, tone } = view;
  const heading = view.heading.replace(/ LEFT$/, "");
  const pill = pillText(footer);
  const pillSize = 10;
  const pillWidth = pill ? Math.ceil(textWidth(pill, pillSize)) + 10 : 0;
  const room = 172 - (pill ? pillWidth + 6 : 0);
  const headingSize = Math.min(
    13,
    (13 * room) / textWidth(heading, 13),
  ).toFixed(1);
  const color = TONE_COLOR[tone];
  const pillColor = tone === "ok" ? "#C9D1DB" : color;
  const amount = /^[$\d]/.test(value);
  const size = amount
    ? value.length <= 6
      ? 36
      : 30
    : Math.min(26, Number((220 / Math.max(1, value.length)).toFixed(1)));
  const fill =
    bar === null || bar <= 0 ? 0 : Math.max(8, Math.round(172 * bar));
  const font = 'font-family="-apple-system,system-ui,sans-serif"';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100">
    <rect width="200" height="100" fill="#000000"/>
    <rect x="3.5" y="2.5" width="193" height="95" rx="10" fill="#10141B" stroke="#2A313C"/>
    <path d="M4.5 7A10.5 10.5 0 0 1 13.5 2H186.5A10.5 10.5 0 0 1 195.5 7Z" fill="${accent}"/>
    <text x="14" y="27" fill="${accent}" ${font} font-size="${headingSize}" font-weight="800" letter-spacing=".2">${escapeXml(heading)}</text>
    ${
      pill
        ? `<rect x="${186 - pillWidth}" y="13" width="${pillWidth}" height="19" rx="9.5" fill="#222934"/>
    <text x="${186 - pillWidth / 2}" y="26" text-anchor="middle" fill="${pillColor}" ${font} font-size="${pillSize}" font-weight="750">${escapeXml(pill)}</text>`
        : ""
    }
    <text x="14" y="${amount ? 68 : 65}" fill="${tone === "dim" ? "#C6CCD5" : "#FFFFFF"}" ${font} font-size="${size}" font-weight="800">${escapeXml(value)}</text>
    ${
      bar === null
        ? hint
          ? `<text x="14" y="85" fill="#9DA5B2" ${font} font-size="11" font-weight="700" letter-spacing=".25">${escapeXml(hint)}</text>`
          : ""
        : `<rect x="14" y="80" width="172" height="8" rx="4" fill="#2B313B"/>
    <rect x="14" y="80" width="${fill}" height="8" rx="4" fill="${color}"/>`
    }
  </svg>`;
}

export function meterFeedback(
  view: MeterView,
  accent: string,
  hint?: string,
): DialFeedback {
  return { "full-canvas": svgDataUrl(dialCardSvg(view, accent, hint)) };
}
