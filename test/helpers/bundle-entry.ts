import { build } from "esbuild";
import { resolve } from "node:path";

/** Bundle one entry point into a scratch folder, as the release build does. */
export async function bundleEntry(entry: string, outfile: string) {
  await build({
    entryPoints: [resolve(import.meta.dirname, "../..", entry)],
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    banner: { js: "#!/usr/bin/env node" },
    define: {
      __STREAMDECK_CODEX_BUILD__: JSON.stringify({
        schemaVersion: 1,
        pluginVersion: "0.0.0.0",
        commit: "test",
        treeState: "clean",
      }),
    },
    outfile,
  });
  return outfile;
}
