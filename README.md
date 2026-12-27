# DeckMeter

[![CI](https://github.com/twidtwid/deckmeter/actions/workflows/ci.yml/badge.svg)](https://github.com/twidtwid/deckmeter/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**DeckMeter v0.6.0** shows how much usage and context you have left in Claude
Code, Codex, Google Antigravity and OpenRouter, on your Stream Deck.

[**Download DeckMeter for Mac**](https://github.com/twidtwid/deckmeter/releases/download/v0.6.0/com.todd.streamdeckcodex.streamDeckPlugin)
· [Release files and checksums](https://github.com/twidtwid/deckmeter/releases/tag/v0.6.0)
· [Support](https://deckmeter.dev/support.html)
· [Privacy](https://deckmeter.dev/privacy.html)

Free and open source. It will also be free on Elgato Marketplace. That listing is
queued for January 2027, when Elgato review reopens.

Requires macOS 13 or later and Stream Deck 7.1 or later.
DeckMeter needs no macOS permission. It reads command-line tools and files, and
never controls your apps.

![DeckMeter showing nine keys: usage for Claude Code, Codex and Antigravity, context, OpenRouter balance, health and Dayward](assets/social-preview.png)

**Upgrading from 0.3?** Desktop controls are gone. Read
[upgrading](#upgrading-from-03) first.

## Install from GitHub

1. Double-click `com.todd.streamdeckcodex.streamDeckPlugin` and approve the
   installation in Stream Deck. DeckMeter keeps the original Stream Deck Codex
   plugin ID `com.todd.streamdeckcodex`, so your saved keys still work.
2. Set up [each app you use](#usage-setup).
3. Use the [bundled profile](#included-profiles) for your device, or drag
   actions from **DeckMeter** onto your own keys.

### Build a 3×3 layout

The top stripe shows the app: peach for Claude Code, cyan for Codex, violet for
Antigravity and blue for OpenRouter.

| Row   | Claude Code     | Codex            | Antigravity               |
| ----- | --------------- | ---------------- | ------------------------- |
| One   | Claude Left     | Codex Left       | Antigravity Left (Gemini) |
| Two   | Claude Context  | Codex Context    | Antigravity Left (Claude) |
| Three | OpenRouter Left | DeckMeter Health | Dayward                   |

### Stream Deck 8.0 AI / MCP Setup

In **Preferences → AI**, connect your AI app and restart it. Back up your
profile first. A connected app can edit any profile.

Ask it to use the [3×3 layout above](#build-a-33-layout) on a blank page. These
keys need no settings except the pool of each **Antigravity Left** key: `gemini`
or `agy-3p`. If the app
filters for AI-ready actions, drag the keys into place yourself.

## Usage setup

Usage and context come from each app's own command-line tool or files. The
desktop app can be closed. Set up only the apps you use.

| Key                  | What you need                                              |
| -------------------- | ---------------------------------------------------------- |
| Codex Left           | Use Codex on this Mac. DeckMeter reads its session files.  |
| Antigravity Left     | Install `agy` and sign in: run `agy` once in Terminal.     |
| Claude Left, Context | Use Claude Code in a terminal, and install the hook below. |
| OpenRouter Left      | Save an API key in the file below.                         |

**Claude Desktop alone is not enough.** DeckMeter does not read its window. Claude keys update after a reply in a Claude Code
terminal session, and only for subscribers.

Install the Claude hook once:

```sh
node "$HOME/Library/Application Support/com.elgato.StreamDeck/Plugins/com.todd.streamdeckcodex.sdPlugin/bin/deckmeter.mjs" claude-hook install
```

It needs Node 24. It shows the change to Claude's `settings.json` and asks
first. Your status line looks the same as before. Replace `install` with
`status` to check it, or `uninstall` to restore your file. If `settings.json`
is a link, the command stops; add `--follow-symlink` to change the linked file.

For OpenRouter, put a key in `~/.config/deckmeter/openrouter.key` and run
`chmod 600` on it. DeckMeter ignores a file that other people can read, and
sends the key only to `openrouter.ai`. If OpenRouter refuses to show your
balance, the key shows that API key's own limit. Press it for the amount spent
today, this week and this month, when OpenRouter reports them.

**Quota Dial** puts the same meters on a Stream Deck + dial. Turn it to choose
Claude, Codex, Gemini, Antigravity's other models or OpenRouter. Press it to
step through the limits. Each dial remembers its choice.

### What a usage key says

| Key text       | Meaning                                                               |
| -------------- | --------------------------------------------------------------------- |
| `SIGN IN`      | `agy` is signed out. Sign in, then press the key to retry.            |
| `NO CLI`       | `agy` was not found. Set `agy_path` in the config file.               |
| `LIMIT`        | The provider says you have reached a limit.                           |
| `3H OLD`       | The last reading is three hours old.                                  |
| `RESET PASSED` | The limit should have reset, but there is no new reading yet.         |
| `OFFLINE`      | The other machine did not answer.                                     |
| `PICK APP`     | Choose Codex or Claude Code in the key's inspector.                   |
| `NO KEY`       | The OpenRouter key file is missing or not private.                    |
| `KEY LIMIT`    | OpenRouter shows this API key's own limit, not your balance.          |
| `NO DATA`      | There is no reading yet.                                              |
| `RETIRED`      | This key controlled a desktop app. Remove it.                         |
| `OLD HELPER`   | Health found the old background job. [Remove it](#upgrading-from-03). |

### Show another machine's usage

Every key uses this Mac by default. To show another machine that serves the
same usage format, create `~/.config/deckmeter/config.json`:

```json
{
  "remote": {
    "url": "https://host.example.ts.net/api/quota.json",
    "label": "STUDIO"
  },
  "sources": { "default": "local", "gemini": "remote" }
}
```

Set `default` or a single pool (`claude`, `codex`, `gemini`, `agy-3p`) to
`remote`. The address must use HTTPS. Keys show the label (up to 6 characters), and DeckMeter never
switches between the two on its own.

### Health

**DeckMeter Health** shows **ALL OK**, or how many checks need you. Press to step
through them: Claude, Codex, Antigravity, OpenRouter and the Claude hook. A red
key shows the problem, such as `SIGN IN`, `NO CLI`, `NO KEY` or `STALE`. If the
old background job is still there, **OLD HELPER** comes first.

### Command line

The same readings work in a terminal, for you or for an agent. `deckmeter.mjs`
is in the plugin's `bin` folder and in each release. It needs Node 24, and
runs on macOS, Windows and Linux.

```sh
node deckmeter.mjs quota                     # a short table
node deckmeter.mjs quota --refresh --json    # read what is due, print JSON
node deckmeter.mjs status --json             # each source, the plugin, the hook
node deckmeter.mjs config set sources.gemini remote
```

`quota` prints saved readings unless you add `--refresh`. The keys use the same
saved readings, so they follow a refresh within two seconds. Add
`--pool <name>` for one pool, or `--source local` or `--source remote` to look
at one origin without changing the keys. It exits with 0 when any pool has
data, 2 for bad arguments or config, and 3 when there is no data.

## Keys and dials

| Action                   | Shows                                                              | Press                              |
| ------------------------ | ------------------------------------------------------------------ | ---------------------------------- |
| Claude Left              | Each limit Claude reports. Many accounts have only the weekly one. | Next limit, or the reset time      |
| Codex Left               | The newest reading in Codex's session files.                       | Next limit, or the reset time      |
| Antigravity Left         | Gemini, then **AGY CLAUDE**: Claude in Antigravity.                | Next limit                         |
| OpenRouter Left          | Your balance, or the key's own limit.                              | Spent today, this week, this month |
| Claude Context           | The terminal session that answered last.                           | Percent or tokens                  |
| Codex Context            | The chat open in ChatGPT, or a newer Codex terminal session.       | Percent or tokens                  |
| Live Usage, Live Context | Codex or Claude Code. Choose one in the inspector.                 | As above                           |
| DeckMeter Health         | **ALL OK**, or how many sources need you.                          | Next source                        |
| Quota Dial               | One app's usage. Turn to choose.                                   | Same as that app's key             |
| Dayward                  | The logo of DeckMeter's maker.                                     | daywardai.com, and back            |

When an app reports only one limit, a press shows the day and time it resets, in
your time zone. If a usage key or dial has no data, a press reads it again.

Codex Context marks an old reading **CACHED**. An ordinary Chat tab has no Codex
context. A swipe on the touch strip never changes anything.

## Upgrading from 0.3

It was too hard to keep up with fragile app scraping and automation. We removed
desktop controls in 0.6 so we could focus on reliable usage and context meters.

These are gone: permission, model and effort
controls, commands and workflows, push-to-talk, reset credits and Antigravity
Context. If you need them, keep
[0.3.3](https://github.com/twidtwid/deckmeter/releases/tag/v0.3.3).

1. Install 0.6. Your profiles stay as they are. Keys that controlled an app
   show **RETIRED**; remove them, or open the [new profile](#included-profiles).
2. If you installed the background job for Codex usage, remove it. The command
   shows what it will remove, and asks first:

   ```sh
   node "$HOME/Library/Application Support/com.elgato.StreamDeck/Plugins/com.todd.streamdeckcodex.sdPlugin/bin/deckmeter.mjs" cleanup-legacy
   ```

3. In **System Settings → Privacy & Security → Accessibility**, remove
   **codex-ui-control**. DeckMeter no longer needs **Stream Deck** or
   **trampoline_handler** there. Leave those on if another plugin uses them.
4. Install the [Claude hook](#usage-setup). Claude keys stay empty without it.

## Hardware and profiles

Verified on **Corsair Galleon 100 SD**, **Stream Deck +** and **Stream Deck Mini**.
Those tests used 0.3. Please [report](CONTRIBUTING.md#hardware-credits) how 0.6
works on your device.

Have a **Stream Deck XL, MK.2, Neo or Studio**? We welcome
[hardware test PRs and credits](CONTRIBUTING.md#hardware-credits).
Automated checks cover the six profile layouts below. They can't verify button presses.

### Included profiles

Stream Deck can install the matching **DeckMeter** profile automatically. It has
one page, with one column for each app: Claude Code, Codex, Antigravity, then
OpenRouter. Usage is on top and context is below it.

- **Stream Deck and XL:** Health is under OpenRouter, and Dayward is in the
  bottom-right corner.
- **Stream Deck + and Neo:** Dayward is under OpenRouter. On Stream Deck +, each
  column ends in its Quota Dial.
- **Corsair Galleon 100 SD:** OpenRouter, Health and Dayward are in row three. The
  last row is open for your own keys. The screen shows four Quota Dials.
- **Mini:** Six keys. Dayward is under Gemini.

![The Corsair Galleon 100 SD profile: four dial cards, nine keys and an open row](marketplace/media/gallery-01-live-status.png)

![The Stream Deck + profile: eight keys, and a card for each of the four dials](marketplace/media/gallery-03-workflows.png)

![The Stream Deck Mini profile: weekly usage for Claude, Codex and Gemini, context for Claude and Codex, and Dayward](assets/profile-mini.png)

If no profile appears, open the file for your device from the same release.

| Hardware               | Keys (columns × rows) | Dials | Manual profile asset                            |
| ---------------------- | --------------------- | ----- | ----------------------------------------------- |
| Stream Deck            | 5 × 3                 | —     | `streamdeckcodex-stream-deck.streamDeckProfile` |
| Stream Deck Mini       | 3 × 2                 | —     | `streamdeckcodex-mini.streamDeckProfile`        |
| Stream Deck Neo        | 4 × 2                 | —     | `streamdeckcodex-neo.streamDeckProfile`         |
| Corsair Galleon 100 SD | 3 × 4                 | 2     | `streamdeckcodex-galleon.streamDeckProfile`     |
| Stream Deck XL         | 8 × 4                 | —     | `streamdeckcodex-xl.streamDeckProfile`          |
| Stream Deck +          | 4 × 2                 | 4     | `streamdeckcodex-plus.streamDeckProfile`        |

**Neo and Plus** both have eight keys. The Neo profile leaves the Infobar
unchanged. Reinstalling a profile creates another copy instead of overwriting
your changes.

## Privacy and security

DeckMeter runs on your Mac without analytics or telemetry. Three things use the
network:

- `agy usage --json`, which asks Google for your Antigravity usage. DeckMeter
  normally runs it once a minute, and only while a key that needs it is visible.
- `openrouter.ai`, only if you save a key for it. DeckMeter normally asks every
  ten minutes while a key that needs it is visible. It asks sooner at setup, when
  you press a key that has no data, and when you press one that has a balance but
  no spend yet (at most once a minute).
- The other machine's address, only if you set one.

Readings are saved in `~/.cache/deckmeter/`, readable only by you. They hold
percentages, reset times, OpenRouter amounts and the Claude model name. They never hold prompts,
folder names, session IDs or account names.

- **Claude Code** — The status line hook saves numbers only and makes no requests.
- **Codex** — DeckMeter opens the local SQLite index in read-only mode
  (`PRAGMA query_only`), and reads the end of recent session files and desktop
  logs. It never edits Codex's files.
- **OpenRouter** — The key stays in your file. DeckMeter never copies it into
  Stream Deck settings, logs or saved readings.

The plugin package is immutable at runtime and does not read its own manifest,
which keeps it compatible with Elgato Marketplace DRM packaging.

See [SECURITY.md](SECURITY.md) for private vulnerability reporting.

## Troubleshooting

### No profile appeared

Open the [matching profile](#included-profiles) from your release. If
the model-specific profile still does not appear, confirm the Stream Deck App
recognizes the device, then include its exact model in your bug report.

### Usage or context shows no data

See [what a usage key says](#what-a-usage-key-says), then press **DeckMeter
Health** to step through each source. For Codex Context, open a Codex chat in
ChatGPT. For Claude Context, check the [hook](#usage-setup). From a source
checkout you can also run the diagnostic command.

```sh
npm run doctor
```

The report shows the same items as the Health key. It is local and
omits task IDs, titles, prompts, transcripts, URLs, and full paths by default;
pass `--include-paths` to include the resolved install path, and `--json` for
the machine-readable form.

### Reporting a bug

Use the [bug report
template](https://github.com/twidtwid/deckmeter/issues/new?template=bug_report.yml).
Include your device, app versions and action name. Omit transcripts, rollout
files, credentials and private paths. For source builds,
include the build SHA printed by `npm run doctor -- --json`.

## Known limitations

- A change to an app's files or command-line tool can require a DeckMeter
  update. The key then shows no data or an old reading, never a made-up number.
- Codex usage is as new as your last Codex reply.
- Claude usage needs a subscription and a reply in a terminal session.
- Stream Deck keeps customized profiles during plugin upgrades. Profiles do not
  update in place.

## Build from source

Development requires Node.js 24, librsvg and ImageMagick. Stream Deck runs the plugin on its own embedded
Node 24, so verify on Node 24 before a release even when a newer Node is on
your PATH.

```sh
git clone https://github.com/twidtwid/deckmeter.git
cd deckmeter
npm ci
npm run check
npm run link
```

Already linked Stream Deck to an existing clone? Keep the folder in place
so the plugin link stays valid. For an HTTPS
checkout, run `git remote set-url origin https://github.com/twidtwid/deckmeter.git`
inside that folder. For SSH, use `git@github.com:twidtwid/deckmeter.git`.

Useful commands:

```sh
npm run check       # formatting, types, tests, visual QA, build, validation
npm test            # every test
npm run test:fast   # unit tests only
npm run pack        # create dist/com.todd.streamdeckcodex.streamDeckPlugin
npm run qa:design   # render and evaluate every profile key
npm run doctor      # read-only installed/runtime health and build identity
```

Run a single test file with `npx vitest run test/<name>.test.ts`.

### Environment variables

| Variable                | Read by        | Effect                                                          |
| ----------------------- | -------------- | --------------------------------------------------------------- |
| `CODEX_HOME`            | plugin, doctor | Codex home directory (default `~/.codex`)                       |
| `CODEX_SQLITE_HOME`     | plugin, doctor | Directory or file for `state_5.sqlite`; overrides `config.toml` |
| `CLAUDE_CONFIG_DIR`     | command line   | Folder of Claude's `settings.json` (default `~/.claude`)        |
| `DECKMETER_CONFIG`      | all            | Path of the config file                                         |
| `DECKMETER_CACHE_DIR`   | all            | Folder for saved readings                                       |
| `STREAMDECK_CODEX_ROOT` | doctor         | Repository root the doctor reports against                      |

See [ARCHITECTURE.md](ARCHITECTURE.md) for the runtime boundaries, source
layout and refresh model. See [QA.md](QA.md) for checks on a real device.

## Release checklist

```sh
npm ci
npm run release:verify
```

`release:verify` runs dependency audits, generated-source parity, types, tests,
visual checks, the official Elgato validator, package creation, documentation
checks and a read-only doctor report.

Pushing a `v*` tag runs `release:bundle` in GitHub Actions and creates a
**draft**. Check it for these files before you publish it.

- `com.todd.streamdeckcodex.streamDeckPlugin`
- `streamdeckcodex-stream-deck.streamDeckProfile`
- `streamdeckcodex-mini.streamDeckProfile`
- `streamdeckcodex-neo.streamDeckProfile`
- `streamdeckcodex-galleon.streamDeckProfile`
- `streamdeckcodex-xl.streamDeckProfile`
- `streamdeckcodex-plus.streamDeckProfile`
- `deckmeter.mjs`, the command line
- `SHA256SUMS.txt`
- release notes that name the tested devices and app versions

The package includes this project's MIT license and complete license texts for
bundled runtime dependencies. Elgato's CLI validates the manifest and package
before creating the installer.

## Attribution

[DeckMeter](https://deckmeter.dev) is an independent project with no affiliation
to Anthropic, OpenAI, Google, Work Louder, Elgato or Corsair.

The DeckMeter mark uses three rising meters. Action pictograms come from
[Lucide](https://lucide.dev/). No ChatGPT, Codex or Codex Micro artwork is
embedded.

Implementation research included the official
[Stream Deck SDK](https://docs.elgato.com/streamdeck/sdk/),
[Marketplace plugin guidelines](https://docs.elgato.com/guidelines/stream-deck/plugins/),
and public open-source Stream Deck integrations listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The current requirement-by-requirement release audit is in
[MARKETPLACE.md](MARKETPLACE.md).

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and the
[Code of Conduct](CODE_OF_CONDUCT.md) first.
