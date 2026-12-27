import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const manifest = JSON.parse(
  readFileSync(
    resolve("com.todd.streamdeckcodex.sdPlugin/manifest.json"),
    "utf8",
  ),
) as {
  Actions: Array<{
    UUID: string;
    Tooltip: string;
    Controllers?: string[];
    Encoder?: { layout?: string };
    Icon: string;
    VisibleInActionsList?: boolean;
  }>;
  Author: string;
  Category: string;
  Name: string;
  Description: string;
  CategoryIcon: string;
  Icon: string;
  Nodejs: { Version: string };
  Profiles: Array<{ DeviceType: number }>;
  SDKVersion: number;
  SupportURL: string;
  URL: string;
};

describe("Stream Deck manifest", () => {
  it("targets SDK 3, Node 24, and every supported Stream Deck family", () => {
    expect(manifest.SDKVersion).toBe(3);
    expect(manifest.Nodejs.Version).toBe("24");
    expect(
      manifest.Profiles.map((profile) => profile.DeviceType).sort(
        (left, right) => left - right,
      ),
    ).toEqual([0, 1, 2, 7, 9, 12]);
  });

  it("offers an OpenRouter key and a usage dial", () => {
    const find = (id: string) =>
      manifest.Actions.find(({ UUID }) => UUID.endsWith(`.${id}`));
    expect(find("openrouter-usage")?.Controllers).toEqual(["Keypad"]);
    expect(find("quota-dial")).toMatchObject({
      Controllers: ["Encoder"],
      Encoder: { layout: "layouts/meter-card-v1.json" },
      Tooltip: expect.stringContaining("dial"),
    });
  });

  it("identifies each action and controller in the public picker tooltip", () => {
    for (const action of manifest.Actions) {
      if (action.VisibleInActionsList === false) continue;
      const { Controllers, Tooltip, UUID } = action;
      expect(Tooltip, UUID).toMatch(/Codex|Claude|Antigravity|OpenRouter/);
      if (Controllers?.includes("Keypad"))
        expect(Tooltip, UUID).toMatch(/\bkey\b/i);
      if (Controllers?.includes("Encoder"))
        expect(Tooltip, UUID).toMatch(/\bdial\b/i);
    }
  });

  it("ships Marketplace-compliant metadata and action-list artwork", () => {
    expect(manifest.Author).toBe("Todd Dailey");
    expect(manifest.Name).toBe("DeckMeter");
    expect(manifest.Category).toBe(manifest.Name);
    for (const provider of ["Claude", "Codex", "Antigravity"]) {
      expect(manifest.Description).toContain(provider);
    }
    expect(manifest.SupportURL).toBe("https://deckmeter.dev/support.html");
    expect(manifest.URL).toBe("https://deckmeter.dev");

    const pluginIcon = readFileSync(
      resolve(`com.todd.streamdeckcodex.sdPlugin/${manifest.Icon}.png`),
    );
    const pluginIcon2x = readFileSync(
      resolve(`com.todd.streamdeckcodex.sdPlugin/${manifest.Icon}@2x.png`),
    );
    expect([pluginIcon.readUInt32BE(16), pluginIcon.readUInt32BE(20)]).toEqual([
      256, 256,
    ]);
    expect([
      pluginIcon2x.readUInt32BE(16),
      pluginIcon2x.readUInt32BE(20),
    ]).toEqual([512, 512]);

    const listIcons = [
      manifest.CategoryIcon,
      ...new Set(manifest.Actions.map((entry) => entry.Icon)),
    ];
    for (const icon of listIcons) {
      const svg = readFileSync(
        resolve(`com.todd.streamdeckcodex.sdPlugin/${icon}.svg`),
        "utf8",
      );
      expect(svg, icon).toContain('stroke="#FFFFFF"');
      expect(svg, icon).not.toContain('fill="#07090C"');
      expect(svg, icon).not.toContain("<linearGradient");
    }
  });

  it("ships the social preview, Marketplace artwork and icon at their upload sizes", () => {
    const dimensions = (file: string) => {
      const image = readFileSync(file);
      expect(image.subarray(1, 4).toString(), file).toBe("PNG");
      return [image.readUInt32BE(16), image.readUInt32BE(20)];
    };
    expect(dimensions("assets/social-preview.png")).toEqual([1280, 640]);
    expect(dimensions("marketplace/media/app-icon.png")).toEqual([288, 288]);
    for (const name of [
      "thumbnail",
      "gallery-01-live-status",
      "gallery-02-controls",
      "gallery-03-workflows",
      "gallery-04-key-actions",
    ]) {
      expect(dimensions("marketplace/media/" + name + ".png"), name).toEqual([
        1920, 960,
      ]);
    }
  });

  it("draws a dial as one full-size image, never with a reserved key", () => {
    const { items } = JSON.parse(
      readFileSync(
        resolve("com.todd.streamdeckcodex.sdPlugin/layouts/meter-card-v1.json"),
        "utf8",
      ),
    );
    expect(items).toEqual([
      {
        type: "pixmap",
        key: "full-canvas",
        rect: [0, 0, 200, 100],
        zOrder: 0,
      },
    ]);
    expect(items[0].value).toBeUndefined();
  });
});
