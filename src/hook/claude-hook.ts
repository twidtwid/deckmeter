/**
 * Claude Code status line hook. It saves a few usage numbers, then runs the
 * status line command the user already had, with the same input.
 *
 * The input also holds folder and transcript paths and a session ID. Never
 * store or print those. A failed save must never cost the status line.
 */
import { spawn } from "node:child_process";
import { closeSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import { constants } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isNumber, isObject } from "../telemetry/contract.js";
import { cacheDir, readJson, writePrivate } from "../telemetry/files.js";
import { mkdirSync } from "node:fs";

const WINDOWS = ["five_hour", "seven_day"] as const;
const LOCK_WAIT_MS = 100;
const LOCK_LIFE_MS = 2_000;

export interface HookWindow {
  used_percentage: number;
  resets_at: number;
  at: string;
}

function clean(raw: unknown, at?: string): Record<string, HookWindow> {
  const result: Record<string, HookWindow> = {};
  if (!isObject(raw)) return result;
  for (const name of WINDOWS) {
    const window = raw[name];
    if (!isObject(window)) continue;
    const { used_percentage: used, resets_at: reset } = window;
    const when = at ?? window["at"];
    if (isNumber(used) && used >= 0 && isNumber(reset) && reset >= 0)
      if (typeof when === "string")
        result[name] = { used_percentage: used, resets_at: reset, at: when };
  }
  return result;
}

/**
 * For each window the later reset wins, then the higher use. An idle session
 * reports old numbers, and this keeps it from replacing newer ones.
 */
export function mergeWindows(
  old: unknown,
  next: unknown,
  at: string,
): Record<string, HookWindow> {
  const merged = clean(old);
  for (const [name, window] of Object.entries(clean(next, at))) {
    const have = merged[name];
    if (
      !have ||
      window.resets_at > have.resets_at ||
      (window.resets_at === have.resets_at &&
        window.used_percentage >= have.used_percentage)
    )
      merged[name] = window;
  }
  return merged;
}

function lock(path: string): boolean {
  const end = Date.now() + LOCK_WAIT_MS;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      closeSync(openSync(path, "wx", 0o600));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    try {
      if (Date.now() - statSync(path).mtimeMs > LOCK_LIFE_MS)
        rmSync(path, { force: true });
    } catch {
      // The owner released it between the two calls.
    }
    if (Date.now() >= end) return false;
    Atomics.wait(pause, 0, 0, 3);
  }
}

function save(input: string): void {
  const data: unknown = JSON.parse(input);
  if (!isObject(data)) return;
  const at = new Date().toISOString();
  const dir = cacheDir();
  const context = data["context_window"];
  if (isObject(context) && isNumber(context["used_percentage"])) {
    const size = context["context_window_size"];
    const model = data["model"];
    const name = isObject(model) ? model["display_name"] : undefined;
    writePrivate(
      join(dir, "claude-context.json"),
      JSON.stringify({
        v: 1,
        used_percentage: context["used_percentage"],
        context_window_size: isNumber(size) ? size : null,
        model: typeof name === "string" ? name.slice(0, 40) : null,
        at,
      }) + "\n",
    );
  }
  const limits = data["rate_limits"];
  if (Object.keys(clean(limits, at)).length === 0) return;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lockPath = join(dir, "claude-quota.lock");
  if (!lock(lockPath)) return;
  try {
    const path = join(dir, "claude-quota.json");
    const old = readJson(path);
    const windows = mergeWindows(
      isObject(old) ? old["windows"] : undefined,
      limits,
      at,
    );
    writePrivate(path, JSON.stringify({ v: 1, windows }) + "\n");
  } finally {
    rmSync(lockPath, { force: true });
  }
}

/** Run the user's own command. Its output and exit code are passed through. */
function render(input: Buffer, command: string): void {
  const child = spawn("/bin/sh", ["-c", command], {
    stdio: ["pipe", "inherit", "inherit"],
  });
  child.stdin.on("error", () => undefined); // it may not read its input
  child.stdin.end(input);
  // Claude Code cancels an old status line: stop the command too.
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
    process.on(signal, () => child.kill(signal));
  child.on("error", () => {
    process.exitCode = 127;
  });
  child.on("exit", (code, signal) => {
    process.exit(code ?? 128 + (signal ? constants.signals[signal] : 0));
  });
}

function main(): void {
  const input = readFileSync(0);
  try {
    save(input.toString("utf8"));
  } catch {
    // The status line matters more than one sample.
  }
  const settings = readJson(
    join(dirname(fileURLToPath(import.meta.url)), "install.json"),
  );
  const command = isObject(settings) ? settings["command"] : undefined;
  if (typeof command === "string" && command) render(input, command);
}

if (process.argv[1]?.endsWith("claude-hook.mjs")) main();
