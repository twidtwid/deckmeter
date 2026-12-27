import { describe, expect, it } from "vitest";

// The Marketplace images and the visual checks draw these.
const { bundledPages, createSamples, GALLEON, loadDrawing, PLUS } =
  await import(new URL("../scripts/lib/sample-keys.mjs", import.meta.url).href);
const { draw } = createSamples(await loadDrawing(), Date.UTC(2026, 0, 1));
const text = (svg: string) =>
  [...svg.matchAll(/<text[^>]*>([^<]*)/g)].map(([, words]) => words ?? "");
const heading = (action: { UUID: string } | undefined) =>
  action &&
  (action.UUID.endsWith(".dayward") ? "DAYWARD" : text(draw(action))[0]);

describe("sample keys", () => {
  it("draws the bundled Galleon profile, with its last row open", async () => {
    const [{ keys, dials }] = await bundledPages(GALLEON);
    expect(keys.map(heading)).toEqual([
      ...["CLAUDE WEEKLY", "CODEX WEEKLY", "GEMINI WEEKLY"],
      ...["CLAUDE CONTEXT", "CODEX CONTEXT", "AGY CLAUDE WK"],
      ...["OPENROUTER", "HEALTH", "DAYWARD"],
      ...[undefined, undefined, undefined],
    ]);
    expect(
      dials.map(([, action]: [string, { UUID: string }]) => heading(action)),
    ).toEqual(["CLAUDE WEEKLY", "CODEX WEEKLY", "GEMINI WEEKLY", "OPENROUTER"]);
  });

  it("draws current labels only", async () => {
    const words: string[] = [];
    for (const device of [GALLEON, PLUS])
      for (const { keys } of await bundledPages(device))
        for (const action of keys)
          if (action) words.push(...text(draw(action)));
    expect(words).toEqual(
      expect.arrayContaining(["RESETS IN 2D", "BALANCE", "ALL OK"]),
    );
    expect(words.join("\n")).not.toMatch(/DAYS? LEFT|3P|CHAT|RUNNING|UNREAD/);
  });
});
