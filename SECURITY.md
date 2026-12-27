# Security Policy

## Supported versions

Security fixes are made against the latest version on the default branch.

## Reporting a vulnerability

Please do not open a public issue for a suspected vulnerability.

Use GitHub's private vulnerability reporting feature on this repository:

1. Open the repository's **Security** tab.
2. Choose **Advisories**.
3. Select **Report a vulnerability**.

Include reproduction steps, affected versions, impact, and any suggested
mitigation. Use synthetic examples. Omit Claude Code transcripts, Codex rollouts and
usage snapshots, `~/.config/deckmeter` and other private data.

You should receive an initial response within seven days. A fix and disclosure
timeline will be coordinated based on severity and complexity.

## Scope

Please report any of these issues.

- changes to Claude Code, Codex or Antigravity files, except the status line
  setting that the user asks the hook installer to change
- the Claude status line hook saving anything except usage, context size and
  model name, or changing `settings.json` in a way that uninstall can't undo
- an API key in output, logs, saved readings or Stream Deck settings, or sent
  anywhere but `openrouter.ai`
- credential or transcript exposure
- unsafe command construction or arbitrary command execution
- network use beyond the list below

## What uses the network

- `agy usage --json`, at most once a minute, while an Antigravity meter is visible
- `openrouter.ai`, at most every ten minutes, only if the user saves a key
- the address that the user sets in `~/.config/deckmeter/config.json`

DeckMeter opens no port and sends no telemetry.

## What is stored

- `~/.cache/deckmeter/` holds percentages, dollar amounts, reset times, error
  codes and the Claude model name. Only the user can read it.
- `~/.config/deckmeter/` holds the user's settings and optional OpenRouter key.
- The Claude hook keeps a copy of the earlier status line setting for uninstall.
