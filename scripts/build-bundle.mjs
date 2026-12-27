import { rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { build } from "esbuild";
import { buildInfo as sharedBuildInfo } from "./lib/bundle-entry.mjs";

const root = resolve(import.meta.dirname, "..");

const buildInfo = sharedBuildInfo(root);

const bin = resolve(root, "com.todd.streamdeckcodex.sdPlugin", "bin");
const outfile =
  process.env.STREAMDECK_BUNDLE_OUTFILE ?? resolve(bin, "plugin.js");
// The whole folder is packed, so a file from an older build must not stay.
if (dirname(outfile) === bin) rmSync(bin, { recursive: true, force: true });
await build({
  entryPoints: [resolve(root, "src", "plugin.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
  define: {
    __STREAMDECK_CODEX_BUILD__: JSON.stringify(buildInfo),
  },
  outfile,
  sourcemap: true,
});

// The status line hook is copied out of the plugin folder, so it is one file.
for (const [entry, name] of [
  ["src/hook/claude-hook.ts", "claude-hook.mjs"],
  ["src/cli/main.ts", "deckmeter.mjs"],
])
  await build({
    entryPoints: [resolve(root, entry)],
    platform: "node",
    target: "node24",
    format: "esm",
    bundle: true,
    banner: { js: "#!/usr/bin/env node" },
    define: { __STREAMDECK_CODEX_BUILD__: JSON.stringify(buildInfo) },
    outfile: resolve(dirname(outfile), name),
  });

console.log(
  `Built DeckMeter ${buildInfo.pluginVersion} ${buildInfo.commit} (${buildInfo.treeState})`,
);
