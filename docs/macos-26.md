# DeckMeter on macOS

DeckMeter 0.6 needs no macOS permission, helper program or background job, on
macOS 13 or later. Start with [installation](../README.md#install-from-github)
and [usage setup](../README.md#usage-setup).

## Remove what 0.3 needed

1. **Background job.** Version 0.3 could install one for Codex usage on
   macOS 26. If the Health key shows **OLD HELPER**, run:

   ```sh
   node "$HOME/Library/Application Support/com.elgato.StreamDeck/Plugins/com.todd.streamdeckcodex.sdPlugin/bin/deckmeter.mjs" cleanup-legacy
   ```

   The command stops `com.todd.streamdeckcodex.usage-helper`, then removes its
   settings file and its saved usage. It changes nothing else.

2. **Accessibility.** Open **System Settings → Privacy & Security →
   Accessibility** and remove **codex-ui-control**. DeckMeter does not need
   **Stream Deck** or **trampoline_handler** there either. Leave those on if
   another plugin uses them.

## If a key finds no data

- Stream Deck does not load your shell settings, so DeckMeter looks for `agy` in
  the usual install folders. If the key shows **NO CLI**, set the full path:

  ```sh
  node "$HOME/Library/Application Support/com.elgato.StreamDeck/Plugins/com.todd.streamdeckcodex.sdPlugin/bin/deckmeter.mjs" config set agy_path /path/to/agy
  ```

- For Codex, use Codex once on this Mac. For Claude, reply once in a Claude Code
  terminal session after you install the hook.
