import { existsSync } from "node:fs";
import { isObject, POOLS, type PoolName } from "./contract.js";
import { readSmall, writePrivate } from "./files.js";

export type Origin = "local" | "remote";

export interface Config {
  remote?: { url: string; label: string };
  sources: { default: Origin } & Partial<Record<PoolName, Origin>>;
  agy_path?: string;
  claude_quota_file?: string;
}

/** Messages name the setting, never its value: a URL can hold a secret. */
export class ConfigError extends Error {}

const TOP_KEYS = new Set([
  "remote",
  "sources",
  "agy_path",
  "claude_quota_file",
]);

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new ConfigError(`${name} must be text`);
  return value;
}

function parseRemote(raw: unknown): Config["remote"] {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) throw new ConfigError("remote must be an object");
  let url: URL;
  try {
    url = new URL(text(raw["url"], "remote.url"));
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError("remote.url is not a web address");
  }
  if (url.protocol !== "https:")
    throw new ConfigError("remote.url must use https");
  if (url.username || url.password)
    throw new ConfigError(
      "remote.url must not contain a user name or password",
    );
  const label = raw["label"] ?? "REMOTE";
  if (typeof label !== "string" || !/^[\w .-]{1,6}$/.test(label))
    throw new ConfigError("remote.label must be 1 to 6 plain characters");
  return { url: url.href, label };
}

export function parseConfig(raw: unknown): Config {
  if (!isObject(raw)) throw new ConfigError("The config must be an object");
  for (const key of Object.keys(raw))
    if (!TOP_KEYS.has(key)) throw new ConfigError(`Unknown setting: ${key}`);
  const remote = parseRemote(raw["remote"]);
  const sources: Config["sources"] = { default: "local" };
  const rawSources = raw["sources"] ?? {};
  if (!isObject(rawSources)) throw new ConfigError("sources must be an object");
  for (const [key, origin] of Object.entries(rawSources)) {
    if (key !== "default" && !(POOLS as readonly string[]).includes(key))
      throw new ConfigError(`Unknown setting: sources.${key}`);
    if (origin !== "local" && origin !== "remote")
      throw new ConfigError(`sources.${key} must be local or remote`);
    if (origin === "remote" && !remote)
      throw new ConfigError(
        `sources.${key} is remote, but remote.url is not set`,
      );
    sources[key as "default" | PoolName] = origin;
  }
  return {
    ...(remote ? { remote } : {}),
    sources,
    ...(raw["agy_path"] === undefined
      ? {}
      : { agy_path: text(raw["agy_path"], "agy_path") }),
    ...(raw["claude_quota_file"] === undefined
      ? {}
      : {
          claude_quota_file: text(
            raw["claude_quota_file"],
            "claude_quota_file",
          ),
        }),
  };
}

function readRaw(path: string): unknown {
  if (!existsSync(path)) return {};
  const content = readSmall(path);
  if (content === undefined) throw new ConfigError("The config is unreadable");
  try {
    return JSON.parse(content) as unknown;
  } catch {
    throw new ConfigError("The config is not valid JSON");
  }
}

/** With no file, every pool is local. */
export function loadConfig(path: string): Config {
  return parseConfig(readRaw(path));
}

/** Set one dotted key, such as `sources.gemini`. Nothing is saved if invalid. */
export function setConfig(path: string, key: string, value: string): Config {
  const raw = readRaw(path);
  if (!isObject(raw)) throw new ConfigError("The config must be an object");
  const [group, name, ...rest] = key.split(".");
  if (!group || rest.length || (name !== undefined && !name))
    throw new ConfigError(`Unknown setting: ${key}`);
  let next: Record<string, unknown>;
  if (name === undefined) {
    if (group === "remote" || group === "sources")
      throw new ConfigError(`Name one setting inside ${group}`);
    next = { ...raw, [group]: value };
  } else {
    if (
      group !== "sources" &&
      !(group === "remote" && /^(url|label)$/.test(name))
    )
      throw new ConfigError(`Unknown setting: ${key}`);
    const inner = raw[group];
    next = {
      ...raw,
      [group]: { ...(isObject(inner) ? inner : {}), [name]: value },
    };
  }
  const config = parseConfig(next);
  writePrivate(path, JSON.stringify(next, null, 2) + "\n");
  return config;
}

export function originFor(config: Config, pool: PoolName): Origin {
  return config.sources[pool] ?? config.sources.default;
}
