import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RETIRED } from "../src/actions/retired.js";

const { createStreamDeckActionHarness } = await import(
  new URL("../scripts/lib/streamdeck-action-harness.mjs", import.meta.url).href
);
const SOURCE = "com.todd.streamdeckcodex.sdPlugin";
const PREFIX = "com.todd.streamdeckcodex.";
type Message = { event: string; context: string; payload?: any };
type Action = { UUID: string; Controllers: ("Keypad" | "Encoder")[] };

/** The built plugin, talking to a stand-in for the Stream Deck app. */
describe("the built plugin", () => {
  const home = mkdtempSync(join(tmpdir(), "dm-plugin-"));
  const plugin = join(home, SOURCE);
  const manifest = JSON.parse(
    readFileSync(join(SOURCE, "manifest.json"), "utf8"),
  ) as { Actions: Action[] };
  const placed = manifest.Actions.flatMap(({ UUID, Controllers }) =>
    Controllers.map((controller) => ({
      action: UUID,
      controller,
      context: `${UUID}:${controller}`,
    })),
  );
  let deck: any;

  const send = (event: string, target: (typeof placed)[number], extra = {}) =>
    deck.send({
      event,
      action: target.action,
      context: target.context,
      device: "qa-stream-deck-plus",
      payload: {
        controller: target.controller,
        coordinates: { column: 0, row: 0 },
        isInMultiAction: false,
        settings: {},
        ...extra,
      },
    });
  const drawn = (context: string): string => {
    const last = (deck.outbound as Message[]).findLast(
      (message) =>
        message.context === context &&
        /^set(Image|Feedback)$/.test(message.event),
    );
    if (!last) return "";
    const picture = last.payload.image ?? last.payload["full-canvas"];
    return Buffer.from(picture.split(",")[1], "base64").toString();
  };

  beforeAll(async () => {
    mkdirSync(join(plugin, "bin"), { recursive: true });
    copyFileSync(join(SOURCE, "manifest.json"), join(plugin, "manifest.json"));
    cpSync(join(SOURCE, "layouts"), join(plugin, "layouts"), {
      recursive: true,
    });
    execFileSync(process.execPath, ["scripts/build-bundle.mjs"], {
      env: {
        ...process.env,
        STREAMDECK_BUNDLE_OUTFILE: join(plugin, "bin/plugin.js"),
      },
      stdio: "pipe",
    });
    // An empty home: no apps, no saved data, no keys and no network use.
    deck = await createStreamDeckActionHarness({
      plugin: join(plugin, "bin/plugin.js"),
      pluginContext: "qa",
      env: { HOME: home, PATH: "/usr/bin:/bin" },
    });
  }, 30_000);
  afterAll(() => deck?.close());

  it("draws every action on a fresh Mac", async () => {
    for (const target of placed) send("willAppear", target);
    for (const { context } of placed)
      await deck.waitFor(() => drawn(context), 5_000, context);
    for (const id of RETIRED)
      for (const { context } of placed.filter(
        ({ action }) => action === PREFIX + id,
      ))
        expect(drawn(context)).toContain("RETIRED");
    expect(drawn(`${PREFIX}codex-weekly:Keypad`)).toContain("NO DATA");
    expect(drawn(`${PREFIX}quota-dial:Encoder`)).toContain(">CLAUDE<");
  });

  it("survives a press and a turn of every action, with no alert", async () => {
    for (const target of placed)
      if (target.controller === "Keypad") {
        send("keyDown", target);
        send("keyUp", target);
      } else {
        send("dialRotate", target, { ticks: 1, pressed: false });
        send("dialDown", target);
        send("dialUp", target);
      }
    await deck.waitFor(
      () => drawn(`${PREFIX}quota-dial:Encoder`).includes(">CODEX<"),
      5_000,
      "the dial to turn",
    );
    expect(
      (deck.outbound as Message[]).filter(({ event }) => event === "showAlert"),
    ).toEqual([]);
    expect(drawn(`${PREFIX}command:Keypad`)).toContain("RETIRED");
    const heartbeat = join(home, ".cache/deckmeter/plugin.json");
    expect(existsSync(heartbeat)).toBe(true);
  });
});
