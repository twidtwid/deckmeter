import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

// Checks the drawings from render-profile-visuals.mjs: no text may be cut off
// or touch the edge, at full size and at the size of a small key.
const { keys, strips } = JSON.parse(
  await readFile(resolve(".cache", "profile-visual-qa", "report.json"), "utf8"),
);
const failures = [];
const colors = (png, crop) => Number(magick(png, crop, "%k"));

for (const { name, svg } of keys) {
  const source = await readFile(svg, "utf8");
  if (source.includes("…")) failures.push(`${name}: text is shortened`);
  // Only the app's colour stripe may reach the edge.
  const stripe = /<rect width="144" height="6" fill="#([A-F0-9]{6})"\/>/.exec(
    source,
  )?.[1];
  for (const size of [144, 72]) {
    const png = svg.replace(/\.svg$/, `-${size}.png`);
    const margin = size / 12;
    const top = stripe ? size / 24 : 0;
    if (colors(png, `${size}x${size}+0+0`) < 8)
      failures.push(`${name} at ${size}: blank`);
    if (stripe) {
      const found = magick(png, `${size}x${top}+0+0`, "%k %[hex:p{0,0}]");
      if (!found.startsWith(`1 ${stripe}`))
        failures.push(`${name} at ${size}: stripe is ${found}`);
    }
    for (const [edge, crop] of [
      ["top", `${size}x${margin - top}+0+${top}`],
      ["bottom", `${size}x${margin}+0+${size - margin}`],
      ["left", `${margin}x${size - top}+0+${top}`],
      ["right", `${margin}x${size - top}+${size - margin}+${top}`],
    ])
      if (colors(png, crop) !== 1)
        failures.push(`${name} at ${size}: drawing touches the ${edge} edge`);
  }
}
for (const { name, png, svg } of strips) {
  // Inside the card's border, the side margins must stay empty.
  for (const x of [6, 189])
    if (colors(png, `5x78+${x}+12`) !== 1)
      failures.push(`${name}: drawing touches the side of the card`);
  // The name must end before the pill starts.
  const pill = /<rect x="(\d+)" y="13"/.exec(await readFile(svg, "utf8"))?.[1];
  if (pill && colors(png, `4x19+${pill - 5}+13`) !== 1)
    failures.push(`${name}: the name runs into the pill`);
}

if (failures.length)
  throw new Error(`Design check failed:\n${failures.join("\n")}`);
console.log(
  `Design check passed for ${keys.length} keys and ${strips.length} dial strips.`,
);

function magick(png, crop, format) {
  const result = spawnSync(
    process.env.MAGICK ?? "magick",
    [png, "-crop", crop, "+repage", "-depth", "8", "-format", format, "info:"],
    { encoding: "utf8" },
  );
  if (result.status !== 0) throw new Error(result.stderr || "magick failed");
  return result.stdout.trim();
}
