import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { format } from "prettier";

const root = resolve(".");
const sourceRoot = resolve(
  process.env.STREAMDECK_PROFILE_SOURCE_ROOT ??
    join(root, "profile-src", "streamdeckcodex-plus"),
);
const contract = JSON.parse(
  await readFile(join(root, "profile-src", "profile-contract.json"), "utf8"),
);
const check = process.argv.includes("--check");
const rootManifestPath = join(sourceRoot, "manifest.json");
const rootManifest = JSON.parse(await readFile(rootManifestPath, "utf8"));

rootManifest.Name = contract.profile.name;
rootManifest.PreconfiguredName = contract.profile.preconfiguredName;
rootManifest.Pages.Pages = contract.pages.map((page) => page.id);
rootManifest.Pages.Current = contract.pages[0].id;

await writeExpected(rootManifestPath, rootManifest);
const action = (entry) => ({
  ActionID: entry.actionId,
  LinkedTitle: false,
  Name: entry.name,
  Resources: null,
  Settings: entry.settings,
  State: 0,
  States: [{ Image: "", TitleAlignment: "bottom" }],
  UUID: entry.uuid,
});
const COLUMNS = contract.pages[0].columns;
const byPosition = (entries) =>
  Object.fromEntries(
    entries.map((entry, index) => [
      `${index % COLUMNS},${Math.floor(index / COLUMNS)}`,
      action(entry),
    ]),
  );
const pagePath = (id) => join(sourceRoot, "Profiles", id, "manifest.json");
await writeExpected(pagePath(rootManifest.Pages.Default), {
  Controllers: [
    { Actions: null, Type: "Keypad" },
    { Actions: null, Type: "Encoder" },
  ],
  Icon: "",
  Name: "",
});
for (const page of contract.pages)
  await writeExpected(pagePath(page.id), {
    Controllers: [
      { Actions: byPosition(page.keys), Type: "Keypad" },
      { Actions: byPosition(contract.dials), Type: "Encoder" },
    ],
    Icon: "",
    Name: page.name,
  });

if (check) {
  console.log(
    `Profile source matches ${contract.pages.length} contract pages.`,
  );
} else {
  console.log(`Generated ${contract.pages.length} contract pages.`);
}

async function writeExpected(path, value) {
  const expected = await format(JSON.stringify(value), { parser: "json" });
  if (check) {
    const actual = await readFile(path, "utf8").catch(() => undefined);
    if (actual !== expected)
      throw new Error(`${path} is stale; run npm run profile:generate.`);
    return;
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, expected);
}
