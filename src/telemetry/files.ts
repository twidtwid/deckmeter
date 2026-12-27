import { randomUUID } from "node:crypto";
import {
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

type Env = NodeJS.ProcessEnv;

export function cacheDir(env: Env = process.env, home = homedir()): string {
  return env["DECKMETER_CACHE_DIR"] || join(home, ".cache", "deckmeter");
}

export function configPath(env: Env = process.env, home = homedir()): string {
  return (
    env["DECKMETER_CONFIG"] || join(home, ".config", "deckmeter", "config.json")
  );
}

export function openRouterKeyPath(
  env: Env = process.env,
  home = homedir(),
): string {
  return join(dirname(configPath(env, home)), "openrouter.key");
}

export function expandHome(path: string, home = homedir()): string {
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

/** Replace a file in one step, readable only by its owner. */
export function writePrivate(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, text, { mode: 0o600, flag: "wx" });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Read a small regular file. Undefined when absent, odd or too large. */
export function readSmall(path: string, maxBytes = 65_536): string | undefined {
  let file: number | undefined;
  try {
    file = openSync(path, "r");
    const { size } = fstatSync(file);
    if (!fstatSync(file).isFile() || size > maxBytes) return undefined;
    const buffer = Buffer.alloc(size);
    return buffer.toString("utf8", 0, readSync(file, buffer, 0, size, 0));
  } catch {
    return undefined;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

export function readJson(path: string, maxBytes?: number): unknown {
  const text = readSmall(path, maxBytes);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
