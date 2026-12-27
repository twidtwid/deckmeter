import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  ConfigError,
  loadConfig,
  originFor,
  setConfig,
} from "../../src/telemetry/config.js";
import { POOLS } from "../../src/telemetry/contract.js";

const url = "https://host.example.ts.net/api/quota.json";
let path: string;
beforeEach(() => {
  path = join(mkdtempSync(join(tmpdir(), "dm-config-")), "sub", "config.json");
});

describe("config", () => {
  it("defaults to local with no file", () => {
    const config = loadConfig(path);
    for (const pool of POOLS) expect(originFor(config, pool)).toBe("local");
    expect(existsSync(path)).toBe(false);
  });

  it("lets one pool use the remote", () => {
    setConfig(path, "remote.url", url);
    const config = setConfig(path, "sources.gemini", "remote");
    expect(originFor(config, "gemini")).toBe("remote");
    expect(originFor(config, "claude")).toBe("local");
    expect(loadConfig(path)).toEqual(config);
  });

  it("writes a private file and leaves no temp file", () => {
    setConfig(path, "agy_path", "/opt/agy");
    if (process.platform !== "win32")
      expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(path, ".."))).toEqual(["config.json"]);
  });

  it.each([
    { remote: { url: "http://host.example.ts.net/q" } },
    { remote: { url: "https://user:pw@host.example.ts.net/q" } },
    { remote: { url: "nope" } },
    { remote: { url, label: "TOOLONG" } },
    { sources: { default: "remote" } },
    { sources: { default: "elsewhere" } },
    { sources: { mystery: "local" } },
    { controls: "off" },
    [],
  ])("rejects %j", (raw) => {
    const file = join(mkdtempSync(join(tmpdir(), "dm-config-")), "c.json");
    writeFileSync(file, JSON.stringify(raw));
    expect(() => loadConfig(file)).toThrow(ConfigError);
  });

  it("never repeats a password in its message", () => {
    expect(() =>
      setConfig(path, "remote.url", "https://user:hunter2@host.example.ts.net"),
    ).toThrow(/^(?!.*hunter2)/);
  });

  it("saves nothing when a value is invalid", () => {
    setConfig(path, "agy_path", "/opt/agy");
    const before = readFileSync(path, "utf8");
    for (const [key, value] of [
      ["sources.default", "nowhere"],
      ["remote.label", "X"],
      ["a.b.c", "1"],
      ["sources", "local"],
    ])
      expect(() => setConfig(path, key!, value!)).toThrow(ConfigError);
    expect(readFileSync(path, "utf8")).toBe(before);
  });
});
