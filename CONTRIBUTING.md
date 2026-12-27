# Contributing

DeckMeter shows usage and context for Claude Code, Codex, Google Antigravity
and OpenRouter.
You can help by testing an existing layout on real hardware.

## Hardware credits

We've verified DeckMeter on the **Corsair Galleon 100 SD**, **Stream Deck +**
and **Stream Deck Mini**. Those tests used version 0.3.
Version 0.6 has new keys, dials and profiles, so results on any device help.

**Stream Deck XL, MK.2, Neo and Studio owners** — please send a hardware PR.
You can contribute a test result without changing the plugin.

1. Follow [installation and setup](README.md#install-from-github). Use a spare
   profile. Record the device model, macOS, Stream Deck and DeckMeter versions.
2. Try the [three rows](README.md#build-a-33-layout) with the apps you use.
   Note which keys you pressed, what changed on screen and what you didn't test.
3. Open a PR updating this section with your results. Include a GitHub handle if
   you'd like credit. If a key fails, link a sanitized issue with steps to reproduce.

XL and Neo have generated layouts. Check how the 15-key layout fits MK.2.
Studio has no bundled profile. Reports on device recognition and manual
placement are useful even if setup stops there.

## Before opening an issue

- Search existing issues first.
- Use the bug-report template for reproducible defects.
- Use the feature-request template for proposed behavior.
- Do not include transcripts, rollout data, credentials, account
  details, or private filesystem paths.

## Development setup

Requirements:

- macOS 13 or newer
- Node.js 24 (the plugin runs on Stream Deck's embedded Node 24)
- librsvg and ImageMagick (`brew install librsvg imagemagick`), for visual QA
- Stream Deck 7.1 or newer for connected-device testing

Install dependencies and run the automated gate:

```sh
npm ci
npm run check
```

Useful loops:

```sh
npm run test:fast              # unit tests only
npm test                       # every test
npx vitest run test/<name>.test.ts
```

The bundled layouts use `profile-src/profile-contract.json`. Adding, moving,
or relabeling a key means editing the contract and running
`npm run profile:generate` so every device profile is regenerated; `check`
fails if the generated sources are stale.

DeckMeter only reads. A change must not control another app, read its window or
need a macOS permission. `test/no-native.test.ts` checks this.

After updating `lucide-static`, run `npm run icons:static`. Review and commit
any changes to the action icons with the lockfile.

After changing how a key or dial looks, run `npm run marketplace:media` and look
at every image. `check` fails if the Marketplace images are older than the
drawing code or the bundled profiles.

Read [ARCHITECTURE.md](ARCHITECTURE.md) before you add a usage source, a
program or a network request.

## Pull requests

- Keep each pull request focused.
- Add or update tests for behavior changes.
- Update the README or QA documentation when user-visible behavior changes.
- Run `npm run check` before submitting.
- Do not copy assets or source from the ChatGPT/Codex desktop application,
  Codex Micro, or third-party projects.
- Keep processing local. Read keys and tokens only from a private file, and only
  when the user chose to save one.

By participating, you agree to follow the
[Code of Conduct](CODE_OF_CONDUCT.md).
