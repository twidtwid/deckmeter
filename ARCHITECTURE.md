# Architecture

DeckMeter is a Stream Deck plugin in TypeScript. It reads usage and context from
command-line tools and files, and draws them as SVG. It has no native code, needs
no macOS permission and never controls another app. `test/no-native.test.ts`
keeps it that way.

DeckMeter has no cloud service or telemetry. It never writes directly to
Codex's database, rollouts or configuration, and never starts Codex to ask for usage.

## Usage data

`src/telemetry/` reads each provider into one document, `quota-snapshot.v1`
(`contract.ts`). Only pools on a visible key are read. `collect.ts` runs the due
sources together, keeps the last good sample when one fails, and saves the
result in `~/.cache/deckmeter/quota.json`. A lock stops two processes from
reading the same source at once. Keys draw from memory and never wait.

| Source                  | Reads                                               | At most every |
| ----------------------- | --------------------------------------------------- | ------------- |
| `sources/agy.ts`        | `agy usage --json`                                  | 60 s          |
| `sources/codex.ts`      | The last 64 KB of the 60 newest Codex session files | 5 s           |
| `sources/claude.ts`     | The file saved by `src/hook/claude-hook.ts`         | 2 s           |
| `sources/openrouter.ts` | OpenRouter balance and spend, with the user's key   | 10 min        |
| `sources/remote.ts`     | Another machine's snapshot, if the user set one     | 60 s          |

A press on a key without data reads its source at once. Presses that need the
same source share one read. A press on an OpenRouter key that has a balance but no
spend reads again at most once a minute.

Codex usage and Codex Context share one list of session files and one read of
each changed file. The list looks for new files every 5 seconds, and checks every
old file every 30 seconds, so a large archive costs little.

A failed source keeps its last good sample and records an error code. Codes, not
messages, reach the key, the log and the command line.

## Source layout

| Path                                      | Responsibility                                                       |
| ----------------------------------------- | -------------------------------------------------------------------- |
| `src/plugin.ts`                           | Action registration, refresh lifecycle, heartbeat, cleanup           |
| `src/actions/`                            | Key and dial event handlers, one file per kind of action             |
| `src/actions/retired.ts`                  | Hidden actions for old profiles; they draw RETIRED and do nothing    |
| `src/telemetry/`                          | Usage sources, cache, config, and the text on each meter (`view.ts`) |
| `src/hook/claude-hook.ts`                 | Claude Code status line hook, built as one file                      |
| `src/cli/`                                | The `deckmeter` command: quota, status, config, hook, cleanup        |
| `src/lib/codex-store.ts`                  | The open Codex chat, from Codex's local index, and its context       |
| `src/lib/desktop-active.ts`               | The focused Codex chat, from the desktop app's logs                  |
| `src/lib/context.ts`                      | Token-context parsing                                                |
| `src/lib/health.ts`                       | Items for the Health key and the doctor                              |
| `src/lib/visuals.ts`                      | SVG keys, dial feedback and colors                                   |
| `src/telemetry/sources/codex-sessions.ts` | One shared, throttled list of Codex session files                    |
| `src/lib/render-cache.ts`                 | Deduplicated, serialized key and dial updates                        |
| `src/lib/refresh-coordinator.ts`          | Serial tick runner that collapses overlapping refreshes              |
| `profile-src/`                            | `profile-contract.json` and the six generated device profiles        |
| `com.todd.streamdeckcodex.sdPlugin/`      | Manifest, artwork, touch-strip layout and property inspector         |
| `scripts/`                                | Generated assets and profiles, packaging, checks and the doctor      |
| `test/`                                   | Unit, build, profile and visual tests                                |

## Refresh flow

The refresh coordinator runs every 1.25 seconds and collapses overlapping ticks
into one queued refresh. A tick starts the sources that are due and redraws the
visible keys from saved readings. An unchanged image is not sent again.

## Safety rules

- Only three files start a program: `sources/agy.ts` runs `agy usage --json`,
  the Claude hook runs the user's earlier status line, and `cleanup-legacy` runs
  `launchctl`. None takes text from a key's settings.
- Only `sources/openrouter.ts` and `sources/remote.ts` make requests. Both use
  HTTPS and never follow a redirect.
- Child output and replies have size and time limits.
- Missing data is shown as missing. It never looks like 0%, 100% or $0.
- A key never moves between this Mac and the remote machine on its own.
- The plugin folder never changes at run time.

## Build and verification

`npm run check` verifies generated files, formatting and types, runs the tests
and the visual check, builds the bundles and runs Elgato's validator.
`npm run release:verify` adds dependency audits, documentation checks, packaging
and a read-only doctor report. See [QA.md](QA.md) for checks on a real device.
