import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

type ProfileDevice = {
  archiveName: string;
  columns: number;
  deviceType: number;
  dials?: boolean;
  encoderColumns?: number;
  encoderRows?: number;
  encoders?: Array<{
    name: string;
    settings: Record<string, unknown>;
    uuid: string;
  }>;
  model: string;
  name: string;
  rows: number;
  slug: string;
};

const configuration = JSON.parse(
  readFileSync(resolve("profile-src/keypad-profiles.json"), "utf8"),
) as { devices: ProfileDevice[] };
const pluginManifest = JSON.parse(
  readFileSync(
    resolve("com.todd.streamdeckcodex.sdPlugin/manifest.json"),
    "utf8",
  ),
) as { Profiles: Array<{ DeviceType: number; Name: string }> };
const temporaryRoots: string[] = [];

afterEach(() => {
  for (const path of temporaryRoots.splice(0)) spawnSync("trash", [path]);
});

describe("bundled keypad profiles", () => {
  it("declares a model-specific profile for every device", () => {
    for (const device of configuration.devices) {
      expect(pluginManifest.Profiles).toContainEqual({
        AutoInstall: true,
        DeviceType: device.deviceType,
        DontAutoSwitchWhenInstalled: true,
        Name: device.archiveName,
        Readonly: false,
      });
    }
  });

  it("uses valid positions, empty dials and a hidden V3 default page", () => {
    for (const device of configuration.devices) {
      const capacity = device.columns * device.rows;
      const source = loadSource(device);
      const { Pages } = source.manifest;

      expect(source.manifest.Device.Model, device.name).toBe(device.model);
      expect(Pages.Current, device.name).toBe(Pages.Pages[0]);
      expect(Pages.Pages, device.name).not.toContain(Pages.Default);
      const defaultDials = device.dials
        ? [{ Actions: null, Type: "Encoder" }]
        : [];
      const defaultPage = loadPage(device, Pages.Default);
      expect(defaultPage.Controllers).toEqual([
        { Actions: null, Type: "Keypad" },
        ...defaultDials,
      ]);

      const actionIds = new Set<string>();
      for (const pageId of Pages.Pages) {
        const page = loadPage(device, pageId);
        expect(page.Controllers[0]!.Type).toBe("Keypad");
        const entries = orderedActionEntries(page);
        expect(entries.length).toBeLessThanOrEqual(capacity);
        for (const [position, action] of entries) {
          const [col = -1, row = -1] = position.split(",").map(Number);
          expect(col, `${device.name} col ${position}`).toBeGreaterThanOrEqual(
            0,
          );
          expect(col, `${device.name} col ${position}`).toBeLessThan(
            device.columns,
          );
          expect(row, `${device.name} row ${position}`).toBeGreaterThanOrEqual(
            0,
          );
          expect(row, `${device.name} row ${position}`).toBeLessThan(
            device.rows,
          );
          expect(action.ActionID).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
          );
          expect(actionIds.has(action.ActionID), action.ActionID).toBe(false);
          actionIds.add(action.ActionID);
        }
        if (device.encoders) {
          expect(page.Controllers).toHaveLength(2);
          const enc = page.Controllers[1]!;
          expect(enc.Type).toBe("Encoder");
          const encEntries = Object.entries(enc.Actions ?? {});
          const encCols = device.encoderColumns ?? device.encoders.length;
          const encRows = device.encoderRows ?? 1;
          expect(encEntries).toHaveLength(device.encoders.length);
          expect(encEntries.length).toBeLessThanOrEqual(encCols * encRows);
          for (const [position, action] of encEntries) {
            const [col = -1, row = -1] = position.split(",").map(Number);
            expect(
              col,
              `${device.name} enc col ${position}`,
            ).toBeGreaterThanOrEqual(0);
            expect(col, `${device.name} enc col ${position}`).toBeLessThan(
              encCols,
            );
            expect(
              row,
              `${device.name} enc row ${position}`,
            ).toBeGreaterThanOrEqual(0);
            expect(row, `${device.name} enc row ${position}`).toBeLessThan(
              encRows,
            );
            expect(action.ActionID).toMatch(
              /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
            );
            expect(actionIds.has(action.ActionID), action.ActionID).toBe(false);
            actionIds.add(action.ActionID);
          }
        } else {
          expect(page.Controllers.slice(1), device.name).toEqual(defaultDials);
        }
      }
    }
  });

  it("builds reproducible, structurally valid archives for all supported devices", () => {
    const outputRoot = mkdtempSync(
      join(tmpdir(), "streamdeck-keypad-profiles-"),
    );
    temporaryRoots.push(outputRoot);
    const result = spawnSync(process.execPath, ["scripts/build-profile.mjs"], {
      encoding: "utf8",
      env: { ...process.env, STREAMDECK_PROFILE_OUTPUT_ROOT: outputRoot },
    });
    expect(result.status, result.stderr).toBe(0);

    const umbrellaUuids = new Set<string>();
    for (const archiveName of [
      "streamdeckcodex-plus",
      ...configuration.devices.map((device) => device.archiveName),
    ]) {
      const archive = join(outputRoot, `${archiveName}.streamDeckProfile`);
      expect(existsSync(archive), archiveName).toBe(true);
      const verification = spawnSync("/usr/bin/unzip", ["-t", archive], {
        encoding: "utf8",
      });
      expect(verification.status, verification.stderr).toBe(0);
      const listing = spawnSync("/usr/bin/unzip", ["-Z1", archive], {
        encoding: "utf8",
      });
      expect(listing.status, listing.stderr).toBe(0);
      const topLevels = new Set(
        listing.stdout
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => line.split("/")[0]),
      );
      expect([...topLevels], archiveName).toHaveLength(1);
      const [rootDir] = [...topLevels];
      expect(rootDir, archiveName).toMatch(
        /^[0-9A-F]{8}-[0-9A-F]{4}-[1-5][0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}\.sdProfile$/,
      );
      expect(umbrellaUuids.has(rootDir!), rootDir).toBe(false);
      umbrellaUuids.add(rootDir!);
    }
  });

  it("ships up-to-date .streamDeckProfile ZIPs with Dayward bottom-right on all 6 devices", () => {
    const expected: Record<
      string,
      { daywardAt: string; absent?: string; checkRow3Empty?: boolean }
    > = {
      "streamdeckcodex-plus": {
        daywardAt: "3,1",
        absent: "com.todd.streamdeckcodex.health",
      },
      "streamdeckcodex-neo": { daywardAt: "3,1" },
      "streamdeckcodex-mini": {
        daywardAt: "2,1",
        absent: "com.todd.streamdeckcodex.openrouter-usage",
      },
      "streamdeckcodex-galleon": { daywardAt: "2,2", checkRow3Empty: true },
      "streamdeckcodex-stream-deck": { daywardAt: "4,2" },
      "streamdeckcodex-xl": { daywardAt: "7,3" },
    };

    for (const [archiveName, rule] of Object.entries(expected)) {
      const archive = resolve(
        "com.todd.streamdeckcodex.sdPlugin",
        `${archiveName}.streamDeckProfile`,
      );
      expect(existsSync(archive), archiveName).toBe(true);
      const rootManifest = JSON.parse(
        readFileSync(
          resolve("profile-src", archiveName, "manifest.json"),
          "utf8",
        ),
      ) as { Pages: { Pages: string[] } };
      const pageId = rootManifest.Pages.Pages[0]!;
      const srcPage = JSON.parse(
        readFileSync(
          resolve(
            "profile-src",
            archiveName,
            "Profiles",
            pageId,
            "manifest.json",
          ),
          "utf8",
        ),
      ) as {
        Controllers: Array<{
          Type: string;
          Actions: null | Record<string, ProfileAction>;
        }>;
      };
      const listing = spawnSync("/usr/bin/unzip", ["-Z1", archive], {
        encoding: "utf8",
      });
      expect(listing.status, listing.stderr).toBe(0);
      const entry = listing.stdout
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line.endsWith(`/Profiles/${pageId}/manifest.json`));
      expect(entry, `${archiveName} missing page ${pageId}`).toBeDefined();
      const extracted = spawnSync("/usr/bin/unzip", ["-p", archive, entry!], {
        encoding: "utf8",
      });
      expect(extracted.status, extracted.stderr).toBe(0);
      const zipPage = JSON.parse(extracted.stdout) as typeof srcPage;
      expect(zipPage, `${archiveName} ZIP is stale vs profile-src`).toEqual(
        srcPage,
      );

      const keypad =
        zipPage.Controllers.find((c) => c.Type === "Keypad")?.Actions ?? {};
      expect(keypad[rule.daywardAt]?.UUID, archiveName).toBe(
        "com.todd.streamdeckcodex.dayward",
      );
      const uuids = Object.values(keypad).map((a) => a.UUID);
      if (rule.absent) expect(uuids, archiveName).not.toContain(rule.absent);
      if (rule.checkRow3Empty) {
        for (const pos of Object.keys(keypad)) {
          expect(
            Number(pos.split(",")[1]),
            `${archiveName} ${pos}`,
          ).toBeLessThan(3);
        }
      }
    }
  });
});

function loadSource(device: ProfileDevice) {
  return {
    manifest: JSON.parse(
      readFileSync(
        resolve("profile-src", device.archiveName, "manifest.json"),
        "utf8",
      ),
    ) as {
      Device: { Model: string };
      Pages: { Current: string; Default: string; Pages: string[] };
    },
  };
}

function loadPage(device: ProfileDevice, pageId: string) {
  return JSON.parse(
    readFileSync(
      resolve(
        "profile-src",
        device.archiveName,
        "Profiles",
        pageId,
        "manifest.json",
      ),
      "utf8",
    ),
  ) as {
    Controllers: Array<{
      Actions: null | Record<string, ProfileAction>;
      Type: string;
    }>;
    Name: string;
  };
}

type ProfileAction = {
  ActionID: string;
  Name: string;
  Settings: Record<string, unknown>;
  UUID: string;
};

function orderedActionEntries(page: ReturnType<typeof loadPage>) {
  return Object.entries(page.Controllers[0]!.Actions ?? {}).sort(
    ([left], [right]) => comparePositions(left, right),
  );
}

function comparePositions(left: string, right: string) {
  const [leftX = 0, leftY = 0] = left.split(",").map(Number);
  const [rightX = 0, rightY = 0] = right.split(",").map(Number);
  return leftY - rightY || leftX - rightX;
}
