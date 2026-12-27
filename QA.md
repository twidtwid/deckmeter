# Release checks

## On any computer

```sh
npm ci
npm run release:verify
```

`npm run check`, which this includes, renders every bundled key at 144 and 72
pixels and every touch-strip message. The check fails if text touches an edge,
two keys look the same or a key has no registered action. It also starts the
built plugin against a stand-in for Stream Deck, presses every key and turns
every dial.

## On a real device

Automated checks can't press a button. Use a spare profile and record the
device, the app versions and what you didn't test. Add the result to the
[hardware credits](CONTRIBUTING.md#hardware-credits).

| Surface          | Check                                                                                                                                                                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Profile          | The DeckMeter profile for the device opens, and every key draws.                                                                                                                                                                                              |
| Claude Left      | Install the hook and finish a turn in a terminal. Step through each limit. Compare `settings.json` before the install and after an uninstall.                                                                                                                 |
| Codex Left       | Step through each limit. With one limit, a press shows its local reset time. An old reading shows its age.                                                                                                                                                    |
| Antigravity Left | Step through Gemini and AGY CLAUDE. Sign out of `agy`, and check for SIGN IN.                                                                                                                                                                                 |
| OpenRouter Left  | Check the balance and the three spend amounts against openrouter.ai. Move the key file away, and check for NO KEY.                                                                                                                                            |
| Context keys     | Press for tokens and again for percent. Run a Codex turn in a terminal, and check that the key follows.                                                                                                                                                       |
| Health           | Check for ALL OK, then press through every source.                                                                                                                                                                                                            |
| Dayward          | Press for daywardai.com, and again for the logo.                                                                                                                                                                                                              |
| Dials            | Test Stream Deck + and the Galleon. Each dial draws its card, and the plugin log says `layout sent` and `feedback sent` for its device type. Turn a Quota Dial through all five choices and press it. Restart Stream Deck, and check that it kept the choice. |
| Old profile      | Open a 0.3 profile. Old control keys and dials show RETIRED, and a press does nothing.                                                                                                                                                                        |
| Remote           | Set a remote source. Turn that machine off, and check for OFFLINE.                                                                                                                                                                                            |

A release note may name the device, the software versions and the result. Leave
out serial numbers, chat names, private paths and account data.
