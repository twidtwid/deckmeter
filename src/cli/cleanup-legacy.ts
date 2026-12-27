import { spawnSync } from "node:child_process";
import { lstatSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readSmall } from "../telemetry/files.js";

/** `foreign`: a job has our name, but runs something else. */
export type LegacyState = "absent" | "installed" | "foreign";

export const LEGACY_LABEL = "com.todd.streamdeckcodex.usage-helper";
const HELPER = "com.todd.streamdeckcodex.sdPlugin/bin/codex-usage-snapshot.mjs";
const NOT_LOADED = 113;

interface Where {
  home: string;
  platform: NodeJS.Platform;
}

const plistPath = (home: string) =>
  join(home, "Library", "LaunchAgents", `${LEGACY_LABEL}.plist`);

const unescape = (text: string) =>
  text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");

/**
 * Versions up to 0.3 could install a macOS LaunchAgent that saved Codex usage
 * each minute. Its helper file may be gone, so only the job itself is checked.
 */
export function legacyAgent({ home, platform }: Where): LegacyState {
  if (platform !== "darwin") return "absent";
  const path = plistPath(home);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return "absent";
  if (!stat.isFile() || stat.uid !== process.getuid?.()) return "foreign";
  const text = readSmall(path, 16_384) ?? "";
  const label = /<key>Label<\/key>\s*<string>([^<]*)<\/string>/.exec(text)?.[1];
  const list = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(
    text,
  )?.[1];
  const program = [...(list ?? "").matchAll(/<string>([^<]*)<\/string>/g)].map(
    ([, value]) => unescape(value!),
  );
  return label === LEGACY_LABEL &&
    program.length === 2 &&
    program[1]!.endsWith(`/${HELPER}`)
    ? "installed"
    : "foreign";
}

/** Returns launchctl's exit code. */
export function runLaunchctl(args: string[]): number {
  const { status } = spawnSync("launchctl", args, {
    stdio: "ignore",
    timeout: 10_000,
  });
  if (status === null) throw new Error("Could not run launchctl.");
  return status;
}

/** Stop the old job, then delete its two files. A stranger's job stays. */
export function cleanupLegacy(
  options: Where & { launchctl(args: string[]): number },
): { state: LegacyState; removed: string[] } {
  const { home, launchctl } = options;
  const state = legacyAgent(options);
  if (state !== "installed") return { state, removed: [] };
  const service = `gui/${process.getuid!()}/${LEGACY_LABEL}`;
  const loaded = launchctl(["print", service]);
  if (loaded !== 0 && loaded !== NOT_LOADED)
    throw new Error(
      "Cannot check the old job. Run this in Terminal on your logged-in Mac. Nothing changed.",
    );
  if (loaded === 0 && launchctl(["bootout", service]) !== 0)
    throw new Error("Could not stop the old job. Its files are still there.");
  const removed = [
    plistPath(home),
    join(home, ".cache", "streamdeckcodex", "codex-usage.json"),
  ].filter((path) => lstatSync(path, { throwIfNoEntry: false }));
  for (const path of removed) rmSync(path);
  return { state, removed };
}
