import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { FakeStreamDeckAction } from "./helpers/fake-streamdeck-action.js";

vi.mock("@elgato/streamdeck", () => ({ SingletonAction: class {} }));

import { RETIRED, RetiredAction } from "../src/actions/retired.js";

const manifest = JSON.parse(
  readFileSync("com.todd.streamdeckcodex.sdPlugin/manifest.json", "utf8"),
) as {
  Actions: {
    UUID: string;
    Tooltip: string;
    VisibleInActionsList?: boolean;
    Encoder?: { layout: string };
  }[];
};
const PREFIX = "com.todd.streamdeckcodex.";
const find = (id: string) =>
  manifest.Actions.find(({ UUID }) => UUID === PREFIX + id);

describe("retired controls", () => {
  it.each(RETIRED)("%s says RETIRED and has no other effect", async (id) => {
    const action = new RetiredAction(id);
    expect(action.manifestId).toBe(PREFIX + id);
    expect(action.onKeyDown).toBeUndefined();
    expect(action.onDialDown).toBeUndefined();
    expect(action.onDialRotate).toBeUndefined();

    const key = new FakeStreamDeckAction({});
    await action.onWillAppear({ action: key } as never);
    expect(key.calls.map(({ method }) => method)).toEqual([
      "setImage",
      "setTitle",
    ]);
    const image = String(key.calls[0]!.value).split(",")[1]!;
    expect(Buffer.from(image, "base64").toString()).toContain(">RETIRED<");

    const dial = new FakeStreamDeckAction({}, "dial");
    await action.onWillAppear({ action: dial } as never);
    expect(dial.calls.map(({ method }) => method)).toEqual([
      "setFeedbackLayout",
      "setFeedback",
    ]);
    const card = (dial.calls[1]!.value as Record<string, string>)[
      "full-canvas"
    ]!;
    expect(Buffer.from(card.split(",")[1]!, "base64").toString()).toContain(
      ">RETIRED<",
    );
  });

  it("hides them, and nothing else, from the action list", () => {
    const hidden = manifest.Actions.filter(
      ({ VisibleInActionsList }) => VisibleInActionsList === false,
    );
    expect(hidden.map(({ UUID }) => UUID).sort()).toEqual(
      RETIRED.map((id) => PREFIX + id).sort(),
    );
    for (const { Tooltip, Encoder } of hidden) {
      expect(Tooltip).toMatch(/^Retired/);
      if (Encoder) expect(Encoder.layout).toBe("layouts/meter-card-v1.json");
    }
  });

  it("keeps every action ID from 0.3.3, so old profiles still load", () => {
    for (const id of [
      ...RETIRED,
      "usage",
      "codex-weekly",
      "claude-weekly",
      "antigravity-usage",
      "context",
      "codex-context",
      "claude-context",
      "health",
    ])
      expect(find(id), id).toBeDefined();
  });
});
