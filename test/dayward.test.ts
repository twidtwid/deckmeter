import { describe, expect, it, vi } from "vitest";
import { FakeStreamDeckAction } from "./helpers/fake-streamdeck-action.js";

vi.mock("@elgato/streamdeck", () => ({
  SingletonAction: class {
    actions: unknown[] = [];
  },
}));

import { DaywardAction } from "../src/actions/dayward.js";
import { daywardKeySvg } from "../src/lib/visuals.js";

function svgOf(deck: FakeStreamDeckAction): string {
  const call = deck.calls.findLast(({ method }) => method === "setImage");
  expect(call).toBeDefined();
  const [, b64] = String(call!.value).split(",");
  return Buffer.from(b64!, "base64").toString("utf8");
}

describe("Dayward marketing key", () => {
  it("renders the sunrise emblem + white wordmark by default and 'from daywardai.com' when toggled", () => {
    const logo = daywardKeySvg(false);
    expect(logo).toContain("#2443C4");
    expect(logo).toContain("#E06A42");
    expect(logo).toContain("#7A95EE");
    expect(logo).toContain('fill="#F4F4F1"');
    expect(logo).not.toContain("daywardai.com");

    const url = daywardKeySvg(true);
    expect(url).toContain("FROM");
    expect(url).toContain("daywardai.com");
  });

  it("toggles between logo and 'from daywardai.com' on tap and logs each press", async () => {
    const log = { info: vi.fn(), warn: vi.fn() };
    const action = new DaywardAction(log);
    const deck = new FakeStreamDeckAction({});
    const ev = { action: deck, payload: { settings: {} } } as never;

    await action.onWillAppear(ev);
    expect(svgOf(deck)).not.toContain("daywardai.com");

    await action.onKeyDown(ev);
    expect(svgOf(deck)).toContain("FROM");
    expect(svgOf(deck)).toContain("daywardai.com");
    expect(log.info).toHaveBeenCalledWith(
      expect.stringContaining("dayward: tap view logo -> url, setImage=sent"),
    );

    await action.onKeyDown(ev);
    expect(svgOf(deck)).not.toContain("daywardai.com");
    expect(log.info).toHaveBeenCalledWith(
      expect.stringContaining("dayward: tap view url -> logo, setImage=sent"),
    );

    action.onWillDisappear(ev);
  });
});
