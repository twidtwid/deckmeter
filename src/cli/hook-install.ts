import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setConfig } from "../telemetry/config.js";
import { isObject } from "../telemetry/contract.js";
import { configPath, readJson, writePrivate } from "../telemetry/files.js";

const DEFAULT_SHARE = ".local/share/deckmeter";
const EXTERNAL_HOOK = "claude-statusline-tee";
const EXTERNAL_FILE = "~/.local/state/herdr-fleet/claude-quota.json";

export interface HookOptions {
  settingsPath: string;
  shareDir: string;
  configPath: string;
  nodePath: string;
  /** The bundled claude-hook.mjs to copy into shareDir. */
  hookSource: string;
  home?: string;
  dryRun?: boolean;
  followSymlink?: boolean;
}

/** Where everything is on this machine. The hook ships beside this file. */
export function hookOptions(): HookOptions {
  const home = homedir();
  const claude = process.env["CLAUDE_CONFIG_DIR"] || join(home, ".claude");
  return {
    settingsPath: join(claude, "settings.json"),
    shareDir: process.env["DECKMETER_SHARE_DIR"] || join(home, DEFAULT_SHARE),
    configPath: configPath(),
    nodePath: process.execPath,
    hookSource: resolve(
      dirname(fileURLToPath(import.meta.url)),
      "claude-hook.mjs",
    ),
    home,
  };
}

export interface HookPlan {
  state:
    | "installed"
    | "already"
    | "external"
    | "symlink"
    | "invalid"
    | "unsupported";
  before?: string;
  after?: string;
  /** Where a linked settings file really is. */
  target?: string;
}

interface Install {
  v: 1;
  /** The user's own status line command; null when there was none. */
  command: string | null;
  statusLine: unknown;
  createdFile: boolean;
  settingsHash: string;
}

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
const hash = (data: Buffer | string) =>
  createHash("sha256").update(data).digest("hex");
const isLink = (path: string) => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};

/** Written with $HOME when possible: settings are often shared across Macs. */
function hookPath(options: HookOptions): string {
  const home = options.home ?? homedir();
  return options.shareDir === join(home, DEFAULT_SHARE)
    ? `"$HOME/${DEFAULT_SHARE}/claude-hook"`
    : quote(join(options.shareDir, "claude-hook"));
}

/** The user's command still runs if the hook is missing. */
function wrap(options: HookOptions, original: string | null): string {
  const script = `h=${hookPath(options)}; if [ -x "$h" ]; then exec "$h"; fi; ${original ?? ":"}`;
  return `sh -c ${quote(script)}`;
}

const isOurs = (command: string) =>
  command.includes("claude-hook") && command.includes('[ -x "$h" ]');

function launcher(nodePath: string, original: string | null): string {
  return `#!/bin/sh
# DeckMeter usage hook for Claude Code. To remove: deckmeter claude-hook uninstall
d=$(dirname "$0")
for n in ${quote(nodePath)} /opt/homebrew/bin/node /usr/local/bin/node "$(command -v node)"; do
  if [ -x "$n" ] && [ -f "$d/claude-hook.mjs" ]; then exec "$n" "$d/claude-hook.mjs"; fi
done
${original === null ? "exit 0" : `exec /bin/sh -c ${quote(original)}`}
`;
}

/** Replace a file in one step, keeping its permissions. */
function replaceFile(path: string, data: string | Buffer): void {
  const temp = `${path}.${process.pid}.deckmeter.tmp`;
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o600;
  try {
    writeFileSync(temp, data, { mode, flag: "wx" });
    chmodSync(temp, mode);
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

function serialize(value: unknown, like: string): string {
  const indent = /^[{[]\r?\n([ \t]+)/.exec(like)?.[1] ?? 2;
  return JSON.stringify(value, null, indent) + (/\n$/.test(like) ? "\n" : "");
}

/** Change one string in place when that is exact, so nothing else moves. */
function edit(
  text: string,
  settings: Record<string, unknown>,
  statusLine: unknown,
): string {
  const next = { ...settings };
  if (statusLine === undefined) delete next["statusLine"];
  else next["statusLine"] = statusLine;
  const old = settings["statusLine"];
  if (
    isObject(old) &&
    isObject(statusLine) &&
    typeof old["command"] === "string"
  ) {
    const from = JSON.stringify(old["command"]);
    const parts = text.split(from);
    if (parts.length === 2) {
      const edited = parts.join(JSON.stringify(statusLine["command"]));
      if (JSON.stringify(JSON.parse(edited)) === JSON.stringify(next))
        return edited;
    }
  }
  return serialize(next, text);
}

interface Settings {
  path: string;
  text: string;
  exists: boolean;
  value: Record<string, unknown>;
  command: string | null;
}

function readSettings(path: string): Settings | undefined {
  const exists = existsSync(path);
  const real = exists ? realpathSync(path) : path;
  const text = exists ? readFileSync(real, "utf8") : "{}\n";
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(value)) return undefined;
  const line = value["statusLine"];
  const command = isObject(line) ? line["command"] : undefined;
  return {
    path: real,
    text,
    exists,
    value,
    command: typeof command === "string" && command.trim() ? command : null,
  };
}

const installFile = (options: HookOptions) =>
  join(options.shareDir, "install.json");

export function installHook(options: HookOptions): HookPlan {
  if (process.platform === "win32") return { state: "unsupported" };
  const settings = readSettings(options.settingsPath);
  if (!settings) return { state: "invalid" };
  const { command } = settings;
  if (command?.includes(EXTERNAL_HOOK)) {
    if (!options.dryRun)
      setConfig(options.configPath, "claude_quota_file", EXTERNAL_FILE);
    return { state: "external" };
  }
  if (command && isOurs(command)) {
    if (!options.dryRun) refreshFiles(options);
    return { state: "already" };
  }
  const after = wrap(options, command);
  const plan = { ...(command === null ? {} : { before: command }), after };
  if (isLink(options.settingsPath) && !options.followSymlink)
    return { state: "symlink", target: settings.path, ...plan };
  if (options.dryRun) return { state: "installed", ...plan };

  mkdirSync(options.shareDir, { recursive: true, mode: 0o700 });
  // The backup can hold secrets from the settings file, so keep it private.
  if (settings.exists)
    writePrivate(join(options.shareDir, "settings-backup.json"), settings.text);
  const line = settings.value["statusLine"];
  const text = edit(settings.text, settings.value, {
    ...(isObject(line) ? line : { type: "command" }),
    command: after,
  });
  const install: Install = {
    v: 1,
    command,
    statusLine: line ?? null,
    createdFile: !settings.exists,
    settingsHash: hash(text),
  };
  writePrivate(installFile(options), JSON.stringify(install, null, 2) + "\n");
  refreshFiles(options);
  if (!settings.exists)
    mkdirSync(join(settings.path, ".."), { recursive: true });
  replaceFile(settings.path, text);
  return { state: "installed", ...plan };
}

/** Copy the hook and its launcher; running it again updates both. */
function refreshFiles(options: HookOptions): void {
  mkdirSync(options.shareDir, { recursive: true, mode: 0o700 });
  let install = readJson(installFile(options)) as Install | undefined;
  if (!install) {
    // Settings arrived from another Mac, already wrapped. Recover the command.
    const command = readSettings(options.settingsPath)?.command ?? "";
    install = {
      v: 1,
      command: unwrap(command),
      statusLine: undefined,
      createdFile: false,
      settingsHash: "",
    };
    writePrivate(installFile(options), JSON.stringify(install, null, 2) + "\n");
  }
  const module = join(options.shareDir, "claude-hook.mjs");
  copyFileSync(options.hookSource, `${module}.tmp`);
  renameSync(`${module}.tmp`, module);
  const script = join(options.shareDir, "claude-hook");
  writePrivate(script, launcher(options.nodePath, install.command));
  chmodSync(script, 0o700);
}

function unwrap(command: string): string | null {
  const inner = /^sh -c '([\s\S]*)'$/.exec(command)?.[1];
  const original = inner
    ?.replaceAll(`'\\''`, "'")
    .replace(/^h=[\s\S]*?; if \[ -x "\$h" \]; then exec "\$h"; fi; /, "");
  return !original || original === ":" ? null : original;
}

export function hookStatus(
  options: Pick<HookOptions, "settingsPath" | "shareDir">,
): "installed" | "external" | "absent" {
  const command = readSettings(options.settingsPath)?.command;
  if (command?.includes(EXTERNAL_HOOK)) return "external";
  return command &&
    isOurs(command) &&
    existsSync(join(options.shareDir, "claude-hook"))
    ? "installed"
    : "absent";
}

/** Put the user's own status line back. False when it was not installed. */
export function uninstallHook(options: HookOptions): boolean {
  const settings = readSettings(options.settingsPath);
  if (!settings?.command || !isOurs(settings.command)) return false;
  const install = readJson(installFile(options)) as Install | undefined;
  const backup = join(options.shareDir, "settings-backup.json");
  if (install && install.settingsHash === hash(settings.text)) {
    // Nothing else changed since, so restore the exact bytes.
    if (install.createdFile) rmSync(settings.path);
    else replaceFile(settings.path, readFileSync(backup));
  } else {
    const line = settings.value["statusLine"];
    const command = unwrap(settings.command);
    const original =
      command === null
        ? undefined
        : { ...(isObject(line) ? line : {}), command };
    replaceFile(settings.path, edit(settings.text, settings.value, original));
  }
  for (const name of [
    "claude-hook",
    "claude-hook.mjs",
    "install.json",
    "settings-backup.json",
  ])
    rmSync(join(options.shareDir, name), { force: true });
  return true;
}
