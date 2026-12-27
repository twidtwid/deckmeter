import { describe, expect, it, vi } from "vitest";
import {
  forgetRender,
  renderFeedback,
  hasRetainedContext,
  renderKey,
  resetRender,
} from "../src/lib/render-cache.js";

describe("render transport cache", () => {
  it("deduplicates equal key and feedback payloads but retries failed sends", async () => {
    const calls: string[] = [];
    let fail = true;
    const key = {
      setImage: async (value: string) => {
        calls.push(`image:${value}`);
        if (fail) {
          fail = false;
          throw new Error("transport failed");
        }
      },
      setTitle: async (value: string) => {
        calls.push(`title:${value}`);
      },
    };
    await expect(renderKey(key, "one")).rejects.toThrow("transport failed");
    await renderKey(key, "one");
    await renderKey(key, "one");
    await renderKey(key, "two");
    expect(calls).toEqual(["image:one", "image:one", "title:", "image:two"]);

    const feedbacks: unknown[] = [];
    const dial = {
      setFeedback: async (value: unknown) => {
        feedbacks.push(value);
      },
    };
    await renderFeedback(dial, { title: "A", value: "1" });
    await renderFeedback(dial, { title: "A", value: "1" });
    await renderFeedback(dial, { title: "B", value: "1" });
    expect(feedbacks).toEqual([
      { title: "A", value: "1" },
      { title: "B", value: "1" },
    ]);

    let failFeedback = true;
    const retryingDial = {
      setFeedback: async () => {
        if (failFeedback) {
          failFeedback = false;
          throw new Error("feedback transport failed");
        }
      },
    };
    await expect(
      renderFeedback(retryingDial, { value: "retry" }),
    ).rejects.toThrow("feedback transport failed");
    await expect(
      renderFeedback(retryingDial, { value: "retry" }),
    ).resolves.toBeUndefined();
  });

  it("retries a failed title without resending the already acknowledged image", async () => {
    const calls: string[] = [];
    let failTitle = true;
    const key = {
      setImage: async (value: string) => {
        calls.push(`image:${value}`);
      },
      setTitle: async (value: string) => {
        calls.push(`title:${value}`);
        if (failTitle) {
          failTitle = false;
          throw new Error("title transport failed");
        }
      },
    };

    await expect(renderKey(key, "one")).rejects.toThrow(
      "title transport failed",
    );
    await renderKey(key, "one");
    expect(calls).toEqual(["image:one", "title:", "title:"]);
  });

  it("coalesces concurrent equal renders and serializes changed payloads", async () => {
    let releaseImage!: () => void;
    const images: string[] = [];
    const titles: string[] = [];
    const key = {
      setImage: async (value: string) => {
        images.push(value);
        if (value === "one") {
          await new Promise<void>((resolve) => {
            releaseImage = resolve;
          });
        }
      },
      setTitle: async (value: string) => {
        titles.push(value);
      },
    };
    const firstKey = renderKey(key, "one");
    const sameKey = renderKey(key, "one");
    const changedKey = renderKey(key, "two");
    await Promise.resolve();
    expect(images).toEqual(["one"]);
    releaseImage();
    await Promise.all([firstKey, sameKey, changedKey]);
    await renderKey(key, "two");
    expect(images).toEqual(["one", "two"]);
    expect(titles).toEqual([""]);

    let releaseFeedback!: () => void;
    const feedbacks: string[] = [];
    const dial = {
      setFeedback: async (value: unknown) => {
        const payload = value as { value: string };
        feedbacks.push(payload.value);
        if (payload.value === "one") {
          await new Promise<void>((resolve) => {
            releaseFeedback = resolve;
          });
        }
      },
    };
    const firstFeedback = renderFeedback(dial, { value: "one" });
    const sameFeedback = renderFeedback(dial, { value: "one" });
    const changedFeedback = renderFeedback(dial, { value: "two" });
    await Promise.resolve();
    expect(feedbacks).toEqual(["one"]);
    releaseFeedback();
    await Promise.all([firstFeedback, sameFeedback, changedFeedback]);
    await renderFeedback(dial, { value: "two" });
    expect(feedbacks).toEqual(["one", "two"]);
  });

  it("cancels pending layout reassertion on disappear or same-id replacement", async () => {
    vi.useFakeTimers();
    try {
      const sent: string[] = [];
      const makeDial = (label: string) => ({
        id: "shared-context-1",
        setFeedbackLayout: async () => undefined,
        setFeedback: async (value: unknown) => {
          sent.push(`${label}:${(value as { card: string }).card}`);
        },
      });

      const dialA = makeDial("A");
      await renderFeedback(
        dialA,
        { card: "frame-A" },
        "layouts/meter-card-v1.json",
      );
      expect(sent).toEqual(["A:frame-A"]);

      // Disappear cancels the 120ms reassertion timer for shared-context-1.
      forgetRender(dialA);

      // A brand-new SDK object with the same context ID draws frame B at t=50ms.
      await vi.advanceTimersByTimeAsync(50);
      const dialB = makeDial("B");
      await renderFeedback(
        dialB,
        { card: "frame-B" },
        "layouts/meter-card-v1.json",
      );

      // Advance past both 120ms windows: frame-A must NEVER be resent; final frame is frame-B.
      await vi.advanceTimersByTimeAsync(200);
      expect(sent.filter((entry) => entry === "A:frame-A")).toHaveLength(1);
      expect(sent.at(-1)).toBe("B:frame-B");
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves the 120ms reassertion timer on identical-payload refreshes", async () => {
    vi.useFakeTimers();
    try {
      const sent: string[] = [];
      const dial = {
        id: "dup-refresh-ctx",
        setFeedbackLayout: async () => undefined,
        setFeedback: async (value: unknown) => {
          sent.push((value as { card: string }).card);
        },
      };

      await renderFeedback(
        dial,
        { card: "same" },
        "layouts/meter-card-v1.json",
      );
      expect(sent).toEqual(["same"]);

      // Identical refresh at +50ms hits cache and must NOT cancel the 120ms reassertion.
      await vi.advanceTimersByTimeAsync(50);
      await renderFeedback(
        dial,
        { card: "same" },
        "layouts/meter-card-v1.json",
      );
      expect(sent).toEqual(["same"]);

      // At +120ms total, the reassertion fires once.
      await vi.advanceTimersByTimeAsync(80);
      expect(sent).toEqual(["same", "same"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts a deferred queued frame after disappear and same-id replacement without disturbing B", async () => {
    vi.useFakeTimers();
    try {
      const sent: string[] = [];
      let releaseA1!: () => void;
      let markA1Started!: () => void;
      const a1Started = new Promise<void>((resolve) => {
        markA1Started = resolve;
      });
      const dialA = {
        id: "deferred-race-ctx",
        setFeedbackLayout: async () => undefined,
        setFeedback: async (value: unknown) => {
          const card = (value as { card: string }).card;
          sent.push(`A:${card}`);
          if (card === "A1") {
            markA1Started();
            await new Promise<void>((resolve) => {
              releaseA1 = resolve;
            });
          }
        },
      };
      const dialB = {
        id: "deferred-race-ctx",
        setFeedbackLayout: async () => undefined,
        setFeedback: async (value: unknown) => {
          sent.push(`B:${(value as { card: string }).card}`);
        },
      };

      // Queue A1 (in-flight) and deferred A2 behind it.
      const pA1 = renderFeedback(
        dialA,
        { card: "A1" },
        "layouts/meter-card-v1.json",
      );
      const pA2 = renderFeedback(
        dialA,
        { card: "A2" },
        "layouts/meter-card-v1.json",
      );
      await a1Started;
      expect(sent).toEqual(["A:A1"]);

      // Disappear A, then mount replacement B with the same context ID.
      forgetRender(dialA);
      await renderFeedback(dialB, { card: "B1" }, "layouts/meter-card-v1.json");
      expect(sent).toEqual(["A:A1", "B:B1"]);

      // Now unblock A1: deferred A2 must abort without sending or cancelling B's reassertion.
      releaseA1();
      await Promise.all([pA1, pA2]);
      expect(sent).toEqual(["A:A1", "B:B1"]);

      // Advance past 120ms: B's reassertion fires cleanly and A2 never ran.
      await vi.advanceTimersByTimeAsync(150);
      expect(sent).toEqual(["A:A1", "B:B1", "B:B1"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("dial contexts", () => {
  const LAYOUT = "layouts/meter-card-v1.json";

  it("keeps none after repeated profile switches", async () => {
    const ids = Array.from({ length: 50 }, (_, index) => `switch-${index}`);
    for (const id of ids) {
      const dial = {
        id,
        setFeedbackLayout: async () => undefined,
        setFeedback: async () => undefined,
      };
      await resetRender(dial);
      await renderFeedback(dial, { card: id }, LAYOUT);
      expect(hasRetainedContext(id)).toBe(true);
      forgetRender({ id });
    }
    expect(ids.filter(hasRetainedContext)).toEqual([]);
  });

  it("ignores a late frame from an old dial after its ID is used again", async () => {
    const sent: string[] = [];
    let release!: () => void;
    const make = (label: string, wait?: Promise<void>) => ({
      id: "reused",
      setFeedbackLayout: async () => wait,
      setFeedback: async (value: unknown) => {
        sent.push(`${label}:${(value as { card: string }).card}`);
      },
    });
    const old = make("old", new Promise((resolve) => (release = resolve)));
    const late = renderFeedback(old, { card: "1" }, LAYOUT);
    await Promise.resolve();
    // The disappear event has its own object, as in the SDK.
    forgetRender({ id: "reused" });
    await renderFeedback(make("new"), { card: "2" }, LAYOUT);
    release();
    await late;
    expect(sent).toEqual(["new:2"]);
    expect(hasRetainedContext("reused")).toBe(true);
    forgetRender({ id: "reused" });
  });
});

describe("renderKey return value", () => {
  it("returns sent on first draw and unchanged on identical redraw", async () => {
    const setImage = vi.fn(async () => undefined);
    const setTitle = vi.fn(async () => undefined);
    const key = { id: "rk-1", setImage, setTitle };
    expect(await renderKey(key, "data:image/svg+xml;base64,AAA")).toBe("sent");
    expect(await renderKey(key, "data:image/svg+xml;base64,AAA")).toBe(
      "unchanged",
    );
    expect(await renderKey(key, "data:image/svg+xml;base64,BBB")).toBe("sent");
    expect(setImage).toHaveBeenCalledTimes(2);
  });
});

describe("key-only forgetRender", () => {
  it("does not allocate or retain a dial context slot for keypad actions", async () => {
    const setImage = vi.fn(async () => undefined);
    const setTitle = vi.fn(async () => undefined);
    const key = { id: "key-only-slot-check", setImage, setTitle };
    await resetRender(key);
    await renderKey(key, "data:image/svg+xml;base64,AAA");
    forgetRender(key);
    expect(hasRetainedContext("key-only-slot-check")).toBe(false);
  });
});
