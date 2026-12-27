import { homedir } from "node:os";
import { basename } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { BUILD_INFO } from "../lib/build-info.js";
import { ConfigError, loadConfig, setConfig } from "../telemetry/config.js";
import { POOLS } from "../telemetry/contract.js";
import { cacheDir, configPath } from "../telemetry/files.js";
import {
  cleanupLegacy,
  LEGACY_LABEL,
  legacyAgent,
  runLaunchctl,
} from "./cleanup-legacy.js";
import {
  hookStatus,
  installHook,
  hookOptions,
  uninstallHook,
} from "./hook-install.js";
import { quotaReport, statusReport, statusText } from "./report.js";

export interface Io {
  stdout(text: string): void;
  stderr(text: string): void;
  confirm(question: string): Promise<boolean>;
}

const USAGE = `Usage:
  deckmeter quota [--json] [--refresh] [--pool <name>] [--source local|remote]
  deckmeter status [--json]
  deckmeter config get
  deckmeter config set <key> <value>
  deckmeter claude-hook install [--yes] [--follow-symlink]
  deckmeter claude-hook status
  deckmeter claude-hook uninstall
  deckmeter cleanup-legacy [--yes]
`;

async function claudeHook(args: string[], io: Io): Promise<number> {
  const [command, ...flags] = args;
  const allowed = command === "install" ? ["--yes", "--follow-symlink"] : [];
  if (flags.some((flag) => !allowed.includes(flag))) return usage(io);
  const options = {
    ...hookOptions(),
    followSymlink: flags.includes("--follow-symlink"),
  };
  if (command === "status") {
    io.stdout(`Claude hook: ${hookStatus(options)}\n`);
    return 0;
  }
  if (command === "uninstall") {
    io.stdout(
      uninstallHook(options)
        ? "Removed the Claude hook. Your status line is restored.\n"
        : "The Claude hook is not installed.\n",
    );
    return 0;
  }
  if (command !== "install") return usage(io);

  const plan = installHook({ ...options, dryRun: true });
  switch (plan.state) {
    case "invalid":
      io.stderr("Claude's settings.json is not valid JSON. Nothing changed.\n");
      return 2;
    case "unsupported":
      io.stderr("The Claude hook does not support Windows yet.\n");
      return 2;
    case "symlink":
      io.stderr(
        `Claude's settings.json is a link to ${plan.target}\n` +
          "Other machines may share that file. To change it, add --follow-symlink.\n",
      );
      return 2;
    case "already":
      installHook(options);
      io.stdout(
        "The Claude hook was already installed. Its files are current.\n",
      );
      return 0;
    case "external":
      installHook(options);
      io.stdout(
        "Another hook already saves Claude usage. DeckMeter will read its file.\n",
      );
      return 0;
  }
  io.stdout(
    `This changes the status line command in ${options.settingsPath}\n` +
      `  From: ${plan.before ?? "(none)"}\n  To:   ${plan.after}\n` +
      "Your status line looks the same. DeckMeter saves usage numbers only.\n",
  );
  if (!flags.includes("--yes") && !(await io.confirm("Install the hook?"))) {
    io.stderr("Nothing changed.\n");
    return 2;
  }
  installHook(options);
  io.stdout(
    "Installed. Claude keys update after the next reply in a terminal session.\n",
  );
  return 0;
}

function usage(io: Io): number {
  io.stderr(USAGE);
  return 2;
}

/** 0: some data, even old. 2: bad arguments or config. 3: no data. */
async function quota(args: string[], io: Io): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      json: { type: "boolean" },
      refresh: { type: "boolean" },
      pool: { type: "string" },
      source: { type: "string" },
    },
  });
  const { source } = values;
  const pools = POOLS.filter((name) => (values.pool ?? name) === name);
  if (pools.length === 0) {
    io.stderr(`--pool must be one of: ${POOLS.join(", ")}\n`);
    return 2;
  }
  if (source !== undefined && source !== "local" && source !== "remote") {
    io.stderr("--source must be local or remote\n");
    return 2;
  }
  const config = loadConfig(configPath());
  if (source === "remote" && !config.remote) {
    io.stderr("--source remote needs remote.url in the config\n");
    return 2;
  }
  const report = await quotaReport({
    dir: cacheDir(),
    config,
    now: Date.now(),
    pools,
    refresh: values.refresh ?? false,
    ...(source ? { source } : {}),
  });
  io.stdout(
    values.json ? JSON.stringify(report.document) + "\n" : report.table,
  );
  if (report.found) return 0;
  io.stderr(
    values.refresh
      ? "No usage data. Run: deckmeter status\n"
      : "No saved usage data. Add --refresh to read it now.\n",
  );
  return 3;
}

function status(args: string[], io: Io): number {
  const { values } = parseArgs({
    args,
    options: { json: { type: "boolean" } },
  });
  const report = statusReport({
    dir: cacheDir(),
    config: loadConfig(configPath()),
    now: Date.now(),
    // The manifest needs a fourth number; people don't.
    version: BUILD_INFO.pluginVersion.replace(/^(\d+\.\d+\.\d+)\.0$/, "$1"),
    hook: hookStatus(hookOptions()),
    legacy: legacyAgent({ home: homedir(), platform: process.platform }),
  });
  io.stdout(values.json ? JSON.stringify(report) + "\n" : statusText(report));
  return 0;
}

function config(args: string[], io: Io): number {
  const [command, key, value, ...extra] = args;
  if (command === "get" && key === undefined) {
    io.stdout(JSON.stringify(loadConfig(configPath()), null, 2) + "\n");
    return 0;
  }
  if (command !== "set" || !key || value === undefined || extra.length)
    return usage(io);
  setConfig(configPath(), key, value);
  io.stdout(`Saved ${key}.\n`);
  return 0;
}

async function cleanup(args: string[], io: Io): Promise<number> {
  const { values } = parseArgs({ args, options: { yes: { type: "boolean" } } });
  const where = { home: homedir(), platform: process.platform };
  const state = legacyAgent(where);
  if (state === "absent") {
    io.stdout("The old usage job is not installed. Nothing to remove.\n");
    return 0;
  }
  if (state === "foreign") {
    io.stderr(
      `A job named ${LEGACY_LABEL} exists, but DeckMeter did not make it. Nothing changed.\n`,
    );
    return 2;
  }
  io.stdout(
    `This stops the old background job ${LEGACY_LABEL}\n` +
      "and deletes its settings file and its saved Codex usage.\n" +
      "Usage keys no longer need it.\n",
  );
  if (!values.yes && !(await io.confirm("Remove the old job?"))) {
    io.stderr("Nothing changed.\n");
    return 2;
  }
  const { removed } = cleanupLegacy({ ...where, launchctl: runLaunchctl });
  io.stdout(removed.map((path) => `Removed ${path}\n`).join(""));
  return 0;
}

async function dispatch(argv: string[], io: Io): Promise<number> {
  const [command, ...rest] = argv;
  if (command === "quota") return quota(rest, io);
  if (command === "status") return status(rest, io);
  if (command === "config") return config(rest, io);
  if (command === "cleanup-legacy") return cleanup(rest, io);
  if (command === "claude-hook") return claudeHook(rest, io);
  return usage(io);
}

export async function main(argv: string[], io: Io): Promise<number> {
  try {
    return await dispatch(argv, io);
  } catch (error) {
    const badArguments =
      error instanceof TypeError &&
      String((error as NodeJS.ErrnoException).code).startsWith(
        "ERR_PARSE_ARGS",
      );
    if (badArguments) return usage(io);
    if (!(error instanceof ConfigError)) throw error;
    io.stderr(`${error.message}\n`);
    return 2;
  }
}

const terminal: Io = {
  stdout: (text) => void process.stdout.write(text),
  stderr: (text) => void process.stderr.write(text),
  confirm: async (question) => {
    if (!process.stdin.isTTY) return false;
    const prompt = createInterface({
      input: process.stdin,
      output: process.stderr,
    });
    try {
      return /^y(es)?$/i.test(
        (await prompt.question(`${question} [y/N] `)).trim(),
      );
    } finally {
      prompt.close();
    }
  },
};

// People may link it into a folder on PATH as plain "deckmeter".
if (/^deckmeter(?:\.mjs)?$/.test(basename(process.argv[1] ?? "")))
  main(process.argv.slice(2), terminal).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(
        `deckmeter: ${error instanceof Error ? error.message : "failed"}\n`,
      );
      process.exitCode = 2;
    },
  );
