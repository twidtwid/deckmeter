import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

type Action = {
  ActionID: string;
  UUID: string;
  Settings: Record<string, unknown>;
};
const read = (...path: string[]) =>
  JSON.parse(
    readFileSync(resolve("profile-src", ...path, "manifest.json"), "utf8"),
  );
const { Actions: catalog } = JSON.parse(
  readFileSync("com.todd.streamdeckcodex.sdPlugin/manifest.json", "utf8"),
) as { Actions: { UUID: string; VisibleInActionsList?: boolean }[] };

/** Every visible page of a bundled profile, as position → action name. */
function pages(archive: string, type = "Keypad") {
  const { Pages } = read(archive);
  return (Pages.Pages as string[]).map((id) => {
    const { Controllers } = read(archive, "Profiles", id);
    return (
      Controllers as { Type: string; Actions: Record<string, Action> }[]
    ).find(({ Type }) => Type === type)!.Actions;
  });
}
const names = (page: Record<string, Action>) =>
  Object.fromEntries(
    Object.entries(page).map(([position, { UUID, Settings }]) => [
      position,
      Settings["pool"] ?? UUID.replace("com.todd.streamdeckcodex.", ""),
    ]),
  );
/** Rows of a page. Each column is one app. */
const at = (rows: string[][]) =>
  Object.fromEntries(
    rows.flatMap((row, y) => row.map((id, x) => [`${x},${y}`, id])),
  );
const FOUR_COLUMNS = at([
  ["claude-weekly", "codex-weekly", "gemini", "openrouter-usage"],
  ["claude-context", "codex-context", "agy-3p", "dayward"],
]);
const FULL_EIGHT = at([
  ["claude-weekly", "codex-weekly", "gemini", "openrouter-usage"],
  ["claude-context", "codex-context", "agy-3p", "health"],
]);
const DIAL_POOLS = ["claude", "codex", "gemini", "openrouter"];
const DEVICES = ["plus", "neo", "stream-deck", "xl", "mini", "galleon"].map(
  (slug) => `streamdeckcodex-${slug}`,
);

describe("bundled profiles", () => {
  it.each(["plus", "neo"])(
    "give %s one column for each app with Dayward bottom-right",
    (slug) => {
      expect(pages(`streamdeckcodex-${slug}`).map(names)).toEqual([
        FOUR_COLUMNS,
      ]);
    },
  );

  it.each([
    ["stream-deck", "4,2"],
    ["xl", "7,3"],
  ])(
    "give %s all eight meters plus Dayward at bottom-right %s",
    (slug, pos) => {
      expect(pages(`streamdeckcodex-${slug}`).map(names)).toEqual([
        { ...FULL_EIGHT, [pos]: "dayward" },
      ]);
    },
  );

  it("give Mini one page of five meters plus Dayward bottom-right (no OpenRouter)", () => {
    expect(pages("streamdeckcodex-mini").map(names)).toEqual([
      at([
        ["claude-weekly", "codex-weekly", "gemini"],
        ["claude-context", "codex-context", "dayward"],
      ]),
    ]);
  });

  it("give the Galleon a 3x3 grid with Dayward bottom-right and leave row four open", () => {
    expect(pages("streamdeckcodex-galleon").map(names)).toEqual([
      at([
        ["claude-weekly", "codex-weekly", "gemini"],
        ["claude-context", "codex-context", "agy-3p"],
        ["openrouter-usage", "health", "dayward"],
      ]),
    ]);
  });

  it.each([
    ["plus", at([DIAL_POOLS])],
    ["galleon", at([DIAL_POOLS.slice(0, 2), DIAL_POOLS.slice(2)])],
  ])("give %s four quota dials in the order of the columns", (slug, dials) => {
    const [page] = pages(`streamdeckcodex-${slug}`, "Encoder");
    expect(names(page!)).toEqual(dials);
    for (const { UUID } of Object.values(page!))
      expect(UUID).toBe("com.todd.streamdeckcodex.quota-dial");
  });

  it("never reuse a page ID from before the columns", () => {
    // Stream Deck 8.0 restored a backup after a page in use lost actions.
    for (const archive of DEVICES) {
      const { Pages } = read(archive);
      for (const id of [...Pages.Pages, Pages.Default])
        expect(id).not.toMatch(
          /^(137a2933|23dd244f|5bfeb414|cc3223e5|b234c85c|d51f9d77|BC456B61|EF2D8260|f70fbcd5|feb4f9e7|15d02371|8db37976)/i,
        );
    }
  });

  it("use only actions people can add, each with its own ID", () => {
    const offered = new Set(
      catalog
        .filter(({ VisibleInActionsList }) => VisibleInActionsList !== false)
        .map(({ UUID }) => UUID),
    );
    for (const archive of DEVICES) {
      const actions = pages(archive).flatMap((page) => Object.values(page));
      expect(actions.every(({ UUID }) => offered.has(UUID))).toBe(true);
      expect(new Set(actions.map(({ ActionID }) => ActionID)).size).toBe(
        archive.endsWith("mini")
          ? 6
          : archive.endsWith("plus") || archive.endsWith("neo")
            ? 8
            : 9,
      );
      const { Pages } = read(archive);
      expect(Pages.Current).toBe(Pages.Pages[0]);
      expect(Pages.Pages).not.toContain(Pages.Default);
    }
  });
});
