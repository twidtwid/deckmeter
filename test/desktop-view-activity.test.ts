import {
  readSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  appendFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { activeDesktopThreadId } from "../src/lib/desktop-active.js";
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, readSync: vi.fn(fs.readSync) };
});
import { describe, expect, it } from "vitest";
import { parseHostViewActivity } from "../src/lib/desktop-active.js";

const a = "11111111-2222-4333-a444-555555555555";
const b = "21111111-2222-4333-a444-555555555555";
const startup = "2026-11-14T17:00:00.000Z info Launching app packaged=true\n";
const event = (id: string, active: boolean) =>
  `2026-11-14T17:00:01.000Z info [host-app-server-manager] thread_stream_view_activity_changed active=${active} conversationId=${id} resumeState=resumed streamRole=owner\n`;

describe("host view discovery is not last-event focus guessing", () => {
  it.each([
    [event(a, true), a],
    [event(a, true) + event(b, true), undefined],
    [event(a, true) + event(b, true) + event(a, false), b],
    [event(a, true) + event(a, false), undefined],
    [event(a, true) + event(b, false), a],
  ])("reduces all active/inactive events consistently", (events, expected) => {
    expect(parseHostViewActivity(startup + events)?.threadId).toBe(expected);
  });
  it("requires complete startup and complete lines for discovery", () => {
    expect(parseHostViewActivity(event(a, true))).toBeUndefined();
    expect(
      parseHostViewActivity((startup + event(a, true)).trimEnd()),
    ).toBeUndefined();
    expect(
      parseHostViewActivity(startup + event(a, true) + event("bad", true))
        ?.threadId,
    ).toBeUndefined();
  });
});

const route = (id: string, window = "1", conversation = id) =>
  `2026-11-14T17:00:02.000Z info [electron-message-handler] IAB_LIFECYCLE received browser sidebar owner sync browserTabId=null conversationId=${conversation} originWebContentsId=${window} ownerRoutePath=/local/${id} windowId=${window}\n`;
describe("renderer route ownership with retained chats", () => {
  it.each([
    [route(a) + event(a, true) + route(b) + event(b, true), b],
    [route(a) + route(b) + route(a), a],
    [route(a, "1", `client-new-thread:${b}`), a],
    [route(a) + route("new"), undefined],
    [route(a) + route(b, "2"), undefined],
    [route(a, "1", b), undefined],
    [route(a, "null"), undefined],
    [route(a).replace("windowId=1", "windowId=1 windowId=2"), undefined],
    [route(a) + route(b).replace(`/local/${b}`, `/cloud/${b}`), undefined],
    [
      route(a) + route(b).replace(`/local/${b}`, `/local/${b}/extra`),
      undefined,
    ],
  ])(
    "uses an exact supported route or refuses ambiguity",
    (events, expected) => {
      expect(parseHostViewActivity(startup + events)?.threadId).toBe(expected);
    },
  );
});

describe("daily desktop log rotation", () => {
  it("continues the same process route across midnight instead of retaining yesterday's chat", async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { activeDesktopThreadId } =
      await import("../src/lib/desktop-active.js");
    const root = mkdtempSync(join(tmpdir(), "streamdeck-route-rollover-"));
    const old = join(root, "2026/11/14"),
      current = join(root, "2026/11/15");
    mkdirSync(old, { recursive: true });
    mkdirSync(current, { recursive: true });
    writeFileSync(
      join(old, "codex-desktop-session-42-t0-i1-170000-0.log"),
      startup + event(a, true) + route(a),
    );
    const continuation = join(
      current,
      "codex-desktop-session-42-t0-i1-000001-0.log",
    );
    writeFileSync(continuation, route(b));
    expect(activeDesktopThreadId(root, new Date("2026-11-15T00:01:00Z"))).toBe(
      b,
    );
    writeFileSync(continuation, route(b) + route("new"));
    expect(
      activeDesktopThreadId(root, new Date("2026-11-15T00:01:00Z")),
    ).toBeUndefined();
  });
});

describe("current Desktop route sync", () => {
  const sync = (prefix: string, id = a) =>
    route(id, "1", "client-new-thread:" + b).replace("/local/", prefix);
  it.each(["/c/", "/c/local-chatgpt%3A"])(
    "discovers %s with only an owner sync",
    (prefix) => {
      expect(parseHostViewActivity(sync(prefix))?.threadId).toBe(a);
    },
  );
  it("keeps PID and session separate after startup has aged out", () => {
    const root = mkdtempSync(join(tmpdir(), "desktop-"));
    const now = new Date("2026-11-16T00:05:00Z");
    const old = join(root, "2026/11/15"),
      today = join(root, "2026/11/16");
    mkdirSync(old, { recursive: true });
    mkdirSync(today, { recursive: true });
    writeFileSync(
      join(old, "codex-desktop-first-42-t0-i1-000001-0.log"),
      startup + route(b, "2"),
    );
    writeFileSync(
      join(old, "codex-desktop-second-42-t0-i1-000001-0.log"),
      route(b).replace("11-14", "11-15"),
    );
    writeFileSync(
      join(today, "codex-desktop-second-42-t0-i1-000002-0.log"),
      route(a).replace("11-14", "11-16"),
    );
    expect(activeDesktopThreadId(root, now)).toBe(a);
  });
  it("keeps the same process selection while the new daily fragment is still empty", () => {
    const root = mkdtempSync(join(tmpdir(), "desktop-"));
    const old = join(root, "2026/11/14"),
      today = join(root, "2026/11/15");
    mkdirSync(old, { recursive: true });
    mkdirSync(today, { recursive: true });
    writeFileSync(
      join(old, "codex-desktop-session-42-t0-i1-170000-0.log"),
      startup + route(a),
    );
    writeFileSync(
      join(today, "codex-desktop-session-42-t0-i1-000000-0.log"),
      "",
    );
    expect(activeDesktopThreadId(root, new Date("2026-11-15T00:00:01Z"))).toBe(
      a,
    );
  });
  it("reuses daily fragments and processes new records without rereading the previous day", () => {
    const root = mkdtempSync(join(tmpdir(), "desktop-"));
    const now = new Date("2026-11-15T01:00:00Z");
    const old = join(root, "2026/11/14"),
      today = join(root, "2026/11/15");
    mkdirSync(old, { recursive: true });
    mkdirSync(today, { recursive: true });
    const current = join(today, "codex-desktop-second-42-t0-i1-000002-0.log");
    writeFileSync(
      join(old, "codex-desktop-second-42-t0-i1-000001-0.log"),
      startup + route(b),
    );
    writeFileSync(current, route(a));
    expect(activeDesktopThreadId(root, now)).toBe(a);
    vi.mocked(readSync).mockClear();
    expect(activeDesktopThreadId(root, now)).toBe(a);
    expect(readSync).not.toHaveBeenCalled();
    appendFileSync(current, route(b));
    expect(activeDesktopThreadId(root, now)).toBe(b);
    expect(readSync).toHaveBeenCalledTimes(1);
  });
});
