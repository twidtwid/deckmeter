# DeckMeter Marketplace listing

## Product

- **Name:** DeckMeter
- **Subtitle:** Usage and context meters for Claude Code, Codex, Antigravity and OpenRouter
- **Price:** Free
- **Status:** Queued for January 2027, when Elgato review reopens
- **Type:** Stream Deck plugin · Development
- **Requirements:** macOS 13+, Stream Deck App 7.1+, and at least one supported app
- **Language:** English
- **Profiles:** Stream Deck, Mini, Neo, XL, Stream Deck + and Corsair Galleon 100 SD
- **Dials:** Stream Deck + and Corsair Galleon 100 SD

## Description

See how much usage and context you have left, without leaving your work.

- **Claude Code · peach** — Weekly and five-hour limits, and the context left in
  your terminal session.
- **Codex · cyan** — Your limits, and the context of the open chat or your newest
  terminal session.
- **Antigravity · violet** — Limits for Gemini and for Claude in Antigravity.
- **OpenRouter · blue** — Your balance, and what you spent today, this week and
  this month.

Press a key to step through its limits. If there is only one, a press shows when
it resets. On Stream Deck + and Galleon, turn a dial to choose
an app and press it for the next limit. A key shows the age of an old reading.
If something needs you, it says what: SIGN IN, NO CLI or NO KEY.

Start with the included one-page profile, or place keys yourself.

**What you need.** Codex: use it on this Mac. Antigravity: install the `agy`
command and sign in. Claude Code: install a small status line hook with one
Terminal command, and use Claude Code in a terminal with a subscription. Claude
Desktop alone is not enough. The hook command needs Node 24. OpenRouter: save an
API key in a private file.

DeckMeter needs no macOS permission and sends no telemetry. It asks Google for
Antigravity usage through `agy`, and OpenRouter for your balance if you save a
key. If you choose to show another machine's usage, it asks that machine too.
Everything else, and all context, comes from files on your Mac. DeckMeter shows
meters only; it does not control your apps.

Formerly Stream Deck Codex. The code and installer are free on GitHub.

DeckMeter is independent of Anthropic, OpenAI, Google, OpenRouter, Elgato and
Corsair.

## DeckMeter v0.6.0

It was too hard to keep up with fragile app scraping and automation. We removed
desktop controls so we could focus on reliable usage and context meters.

- **Removed:** permission, model and effort controls, commands, workflows,
  push-to-talk, reset credits and Antigravity Context. Old keys show RETIRED.
- No macOS Accessibility permission, helper program or background job.
- Claude usage and context now need the hook and a terminal session.
- New: OpenRouter balance and spend, Quota Dial, reset times, one-page profiles
  and a command line.
- Optional: show the usage of another machine that you run.

## Additional links

- **Website:** https://deckmeter.dev
- **Source:** https://github.com/twidtwid/deckmeter
- **Support:** https://deckmeter.dev/support.html
- **Setup guide:** https://github.com/twidtwid/deckmeter#install-from-github
- **Privacy:** https://deckmeter.dev/privacy.html

## Media

- **Thumbnail:** `marketplace/media/thumbnail.png`
- **Gallery 1:** `marketplace/media/gallery-01-live-status.png`
- **Gallery 2:** `marketplace/media/gallery-02-controls.png`
- **Gallery 3:** `marketplace/media/gallery-03-workflows.png`
- **Gallery 4:** `marketplace/media/gallery-04-key-actions.png`
- **App icon:** `marketplace/media/app-icon.png`

## Upload package

`dist/com.todd.streamdeckcodex.streamDeckPlugin`
