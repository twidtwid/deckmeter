import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeStreamDeckAction } from "./helpers/fake-streamdeck-action.js";

vi.mock("@elgato/streamdeck", () => ({
  SingletonAction: class {
    actions: unknown[] = [];
  },
}));

import { QuotaDialAction } from "../src/actions/quota-dial.js";
import { iso, type Pool } from "../src/telemetry/contract.js";
import { QuotaService } from "../src/telemetry/service.js";

const NOW = Date.now();
const pool = (...left: [remaining: number, length_s: number][]): Pool => ({
  state: "fresh",
  sampled_at: iso(NOW),
  limit_reached: false,
  windows: left.map(([remaining, length_s]) => ({
    id: String(length_s),
    remaining,
    length_s,
    resets_at: iso(NOW + (length_s === 604_800 ? 47 : 3) * 3_600_000),
  })),
});

class Dial extends FakeStreamDeckAction<Record<string, unknown>> {
  override readonly id: string;
  constructor(id: string, settings: Record<string, unknown> = {}) {
    super(settings, "dial");
    this.id = id;
  }
}
const event = (dial: Dial, ticks = 0) =>
  ({
    action: dial,
    payload: { settings: dial.currentSettings(), ticks },
  }) as never;
/** The words on the card that was sent last: name, pill, amount and so on. */
const strip = (dial: Dial): string[] =>
  [...svg(dial).matchAll(/>([^<>]+?) ?</g)].flatMap(([, text]) =>
    text!.trim() ? [text!.trim()] : [],
  );
const svg = (dial: Dial): string => {
  const sent = dial.calls.findLast(({ method }) => method === "setFeedback")
    ?.value as Record<string, string>;
  expect(Object.keys(sent)).toEqual(["full-canvas"]);
  const [type, data] = sent["full-canvas"]!.split(",");
  expect(type).toBe("data:image/svg+xml;base64");
  return Buffer.from(data!, "base64").toString();
};
const sends = (dial: Dial) =>
  dial.calls
    .map(({ method }) => method)
    .filter((method) => method.startsWith("setFeedback"));

let action: QuotaDialAction;
const log = { info: vi.fn(), warn: vi.fn() };
const show = async (id: string, settings?: Record<string, unknown>) => {
  const dial = new Dial(id, settings);
  await action.onWillAppear(event(dial));
  return dial;
};
const turn = (dial: Dial, ticks: number) =>
  action.onDialRotate(event(dial, ticks));
const press = (dial: Dial) => action.onDialDown(event(dial));

beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), "dm-dial-"));
  const service = new QuotaService({
    dir,
    configPath: join(dir, "config.json"),
    now: () => NOW,
    sources: {
      agy: async () => ({
        pools: { gemini: pool([0.72, 18_000], [0.71, 604_800]) },
      }),
      claude: async () => ({ pools: { claude: pool([0.83, 604_800]) } }),
      codex: async () => ({ pools: { codex: pool([0.5, 604_800]) } }),
      openrouter: async () => ({ error: "no_key" }),
      remote: async () => ({ error: "offline" }),
    },
  });
  for (const name of ["gemini", "claude", "codex"] as const)
    await service.retry(name);
  action = new QuotaDialAction(service, log);
  log.info.mockClear();
  log.warn.mockClear();
});

describe("Quota Dial", () => {
  it("shows Claude first: name, limit and reset, percent left and a bar", async () => {
    const dial = await show("a");
    expect(strip(dial)).toEqual(["CLAUDE WEEKLY", "RESETS 2D", "83%"]);
    expect(svg(dial)).toContain('fill="#FFB59E"');
    expect(svg(dial)).toMatch(/width="143" height="8" rx="4" fill="#35C759"/);
  });

  it.each([
    [1, "codex"],
    [-1, "openrouter"],
    [3, "agy-3p"],
    [7, "gemini"],
    [-12, "agy-3p"],
  ])("turns %i ticks from Claude to %s, and saves it", async (ticks, name) => {
    const dial = await show("a");
    await turn(dial, ticks);
    expect(dial.currentSettings()).toEqual({ pool: name });
  });

  it("steps through limits, and turning goes back to the longest", async () => {
    const dial = await show("a", { pool: "gemini" });
    const seen = [strip(dial)];
    for (let count = 0; count < 2; count += 1) {
      await press(dial);
      seen.push(strip(dial));
    }
    expect(seen).toEqual([
      ["GEMINI WEEKLY", "RESETS 2D", "71%"],
      ["GEMINI 5-HR", "RESETS 3H", "72%"],
      ["GEMINI WEEKLY", "RESETS 2D", "71%"],
    ]);
    await press(dial);
    await turn(dial, -1);
    await turn(dial, 1);
    expect(strip(dial)).toContain("71%");
  });

  it("cycles OpenRouter balance and spend views on press", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dm-dial-or-"));
    const service = new QuotaService({
      dir,
      configPath: join(dir, "config.json"),
      now: () => NOW,
      sources: {
        agy: async () => ({ error: "no_key" }),
        claude: async () => ({ error: "no_key" }),
        codex: async () => ({ error: "no_key" }),
        openrouter: async () => ({
          pools: {
            openrouter: {
              state: "fresh",
              sampled_at: iso(NOW),
              limit_reached: false,
              usd_left: 18.4,
              usd_per_day: 0.45,
              usd_today: 0.62,
              usd_week: 3.15,
              usd_month: 11.8,
            },
          },
        }),
        remote: async () => ({ error: "offline" }),
      },
    });
    await service.retry("openrouter");
    const orAction = new QuotaDialAction(service, log);
    const dial = new Dial("or", { pool: "openrouter" });
    await orAction.onWillAppear(event(dial));
    const seen = [strip(dial)];
    for (let i = 0; i < 4; i += 1) {
      await orAction.onDialDown(event(dial));
      seen.push(strip(dial));
    }
    expect(seen).toEqual([
      ["OPENROUTER", "BALANCE", "$18.40"],
      ["OPENROUTER", "SPENT TODAY", "$0.62"],
      ["OPENROUTER", "THIS WEEK", "$3.15"],
      ["OPENROUTER", "THIS MONTH", "$11.80"],
      ["OPENROUTER", "BALANCE", "$18.40"],
    ]);
  });

  it("cycles a 1-window dial to reset time and back on press", async () => {
    const dial = await show("one-win", { pool: "claude" });
    expect(strip(dial)[0]).toBe("CLAUDE WEEKLY");
    await press(dial);
    expect(strip(dial)[0]).toBe("CLAUDE RESET");
    expect(strip(dial)[1]).toBe("7D · 83%");
    await press(dial);
    expect(strip(dial)[0]).toBe("CLAUDE WEEKLY");
  });

  it("retries OpenRouter dial on press when cached pool lacks spend fields", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dm-dial-or-retry-"));
    const openrouter = vi
      .fn()
      .mockResolvedValueOnce({
        pools: {
          openrouter: {
            state: "fresh",
            sampled_at: iso(NOW),
            limit_reached: false,
            usd_left: 18.4,
            usd_per_day: 0,
          },
        },
      })
      .mockResolvedValueOnce({
        pools: {
          openrouter: {
            state: "fresh",
            sampled_at: iso(NOW),
            limit_reached: false,
            usd_left: 18.4,
            usd_per_day: 0.45,
            usd_today: 0.62,
            usd_week: 3.15,
            usd_month: 11.8,
          },
        },
      });
    const service = new QuotaService({
      dir,
      configPath: join(dir, "config.json"),
      now: () => NOW,
      sources: {
        agy: async () => ({ error: "no_key" }),
        claude: async () => ({ error: "no_key" }),
        codex: async () => ({ error: "no_key" }),
        openrouter,
        remote: async () => ({ error: "offline" }),
      },
    });
    await service.retry("openrouter");
    const orAction = new QuotaDialAction(service, log);
    const dial = new Dial("or-retry", { pool: "openrouter" });
    await orAction.onWillAppear(event(dial));
    expect(strip(dial)).toEqual(["OPENROUTER", "BALANCE", "$18.40"]);
    await orAction.onDialDown(event(dial));
    expect(openrouter).toHaveBeenCalledTimes(2);
    expect(strip(dial)).toEqual(["OPENROUTER", "SPENT TODAY", "$0.62"]);
  });

  it("keeps two dials apart", async () => {
    const left = await show("left");
    const right = await show("right", { pool: "codex" });
    await turn(left, 2);
    expect(strip(left)[0]).toBe("GEMINI WEEKLY");
    expect(strip(right)[0]).toBe("CODEX WEEKLY");
    expect(right.currentSettings()).toEqual({ pool: "codex" });
  });

  it("never draws missing data as a number", async () => {
    const dial = await show("a", { pool: "agy-3p" });
    expect(strip(dial)).toEqual([
      "AGY CLAUDE",
      "NO DATA",
      "PRESS TO TRY AGAIN",
    ]);
    await turn(dial, 1);
    await press(dial);
    expect(strip(dial)).toContain("NO KEY");
  });
});

describe("dial delivery", () => {
  const visible = (...dials: Dial[]) =>
    Object.assign(action, { actions: dials });

  it("selects the layout before the first card, then sends only changes", async () => {
    const dial = await show("a");
    visible(dial);
    await action.refreshAll();
    expect(sends(dial)).toEqual(["setFeedbackLayout", "setFeedback"]);
    expect(dial.calls[0]!.value).toBe("layouts/meter-card-v1.json");
  });

  it("sends everything again after an appearance or a reconnect", async () => {
    const dial = await show("a");
    await action.onWillAppear(event(dial));
    await action.redraw(dial as never);
    expect(sends(dial)).toEqual(
      Array(3).fill(["setFeedbackLayout", "setFeedback"]).flat(),
    );
  });

  it("draws a dial that Stream Deck shows but that never appeared", async () => {
    const lost = new Dial("lost", { pool: "codex" });
    visible(lost);
    await action.refreshAll();
    expect(sends(lost)).toEqual(["setFeedbackLayout", "setFeedback"]);
    expect(strip(lost)).toContain("50%");
    await action.refreshAll();
    expect(sends(lost)).toHaveLength(2);
  });

  it("draws a lost dial even if its settings can't be read", async () => {
    const lost = new Dial("lost", { pool: "codex" });
    vi.spyOn(lost, "getSettings").mockRejectedValueOnce(new Error("no answer"));
    visible(lost);
    await action.refreshAll();
    expect(strip(lost)[0]).toBe("CLAUDE WEEKLY");
    await action.refreshAll();
    expect(strip(lost)[0]).toBe("CODEX WEEKLY");
  });

  it("logs each appearance and send with the device type and place", async () => {
    const galleon = new Dial("g", { pool: "codex" });
    Object.assign(galleon, {
      device: { type: 12 },
      coordinates: { column: 1, row: 1 },
    });
    await action.onWillAppear(event(galleon));
    expect(log.info.mock.calls.flat()).toEqual([
      "Dial type 12 at 1,1 (Encoder) appeared: codex",
      "Dial type 12 at 1,1 (Encoder) codex: layout sent",
      "Dial type 12 at 1,1 (Encoder) codex: feedback sent",
    ]);
  });

  it("reports a failed send once, retries it and keeps other dials going", async () => {
    const bad = new Dial("bad");
    const good = new Dial("good");
    const fail = vi
      .spyOn(bad, "setFeedbackLayout")
      .mockRejectedValue(new Error("socket closed"));
    visible(bad, good);
    await action.refreshAll();
    await action.refreshAll();
    expect(sends(good)).toHaveLength(2);
    expect(log.warn.mock.calls.flat()).toEqual([
      "Dial type 7 at 0,0 (Encoder) claude: send failed (socket closed)",
    ]);
    fail.mockRestore();
    await action.refreshAll();
    expect(sends(bad)).toEqual(["setFeedbackLayout", "setFeedback"]);
  });

  it("stays gone when it disappears while its settings are read", async () => {
    const lost = new Dial("lost", { pool: "codex" });
    let answer!: () => void;
    vi.spyOn(lost, "getSettings").mockReturnValueOnce(
      new Promise((resolve) => (answer = () => resolve({ pool: "codex" }))),
    );
    visible(lost);
    const watch = vi.spyOn(QuotaService.prototype, "watch");
    const drawing = action.refreshAll();
    // The SDK sends its own action object with a disappear event.
    action.onWillDisappear(event(new Dial("lost")));
    answer();
    await drawing;
    expect(sends(lost)).toEqual([]);
    expect(watch).not.toHaveBeenCalled();
    watch.mockRestore();
  });

  it("does not draw a dial that disappears before its settings time out", async () => {
    const lost = new Dial("lost");
    vi.spyOn(lost, "getSettings").mockReturnValueOnce(new Promise(() => {}));
    visible(lost);
    vi.useFakeTimers();
    try {
      const drawing = action.refreshAll();
      action.onWillDisappear(event(new Dial("lost")));
      await vi.advanceTimersByTimeAsync(2_000);
      await drawing;
      expect(sends(lost)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves a replacement dial with the same ID alone", async () => {
    const old = new Dial("same", { pool: "codex" });
    let answer!: () => void;
    vi.spyOn(old, "getSettings").mockReturnValueOnce(
      new Promise((resolve) => (answer = () => resolve({ pool: "codex" }))),
    );
    visible(old);
    const drawing = action.refreshAll();
    action.onWillDisappear(event(new Dial("same")));
    const next = await show("same", { pool: "gemini" });
    answer();
    await drawing;
    expect(sends(old)).toEqual([]);
    expect(strip(next)[0]).toBe("GEMINI WEEKLY");
    await press(next);
    expect(strip(next)[0]).toBe("GEMINI 5-HR");
  });

  it("does not draw a dial that disappears during a press", async () => {
    const dial = await show("a", { pool: "openrouter" });
    const before = sends(dial).length;
    const pressed = press(dial);
    action.onWillDisappear(event(new Dial("a")));
    await pressed;
    expect(sends(dial)).toHaveLength(before);
    expect(dial.calls.map(({ method }) => method)).not.toContain("getSettings");
  });
});
