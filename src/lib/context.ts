import type { ContextSnapshot } from "../types.js";
import { ready, unavailable, type Availability } from "./availability.js";

export type ContextView = "remaining" | "exact";

export const CONTEXT_STALE_MS = 30 * 60 * 1000;

interface TokenCountEvent {
  timestamp?: string;
  payload?: {
    type?: string;
    info?: {
      last_token_usage?: {
        total_tokens?: number;
      } | null;
      model_context_window?: number;
    } | null;
  };
}

export function toggleContextView(view: ContextView): ContextView {
  return view === "remaining" ? "exact" : "remaining";
}

export function parseLatestContext(
  lines: string,
  threadId: string,
  now = Date.now(),
  maxAgeMs = CONTEXT_STALE_MS,
): ContextSnapshot | undefined {
  const availability = contextAvailabilityFromLines(
    lines,
    threadId,
    now,
    maxAgeMs,
  );
  return availability.state === "ready" ? availability.value : undefined;
}

// A saved token event remains useful while a chat is idle. Keep its exact
// thread identity and timestamp; freshness controls presentation, not existence.
export function contextDisplayFromLines(
  lines: string,
  threadId: string,
  now = Date.now(),
): ContextSnapshot | undefined {
  const value = parseLatestContext(lines, threadId, now, Infinity);
  return value && ageContext(value, now);
}

/** Age changes with the clock, so work it out on every read. Never save it. */
export function ageContext(
  snapshot: ContextSnapshot,
  now: number,
): ContextSnapshot {
  const { cached: _saved, ...value } = snapshot;
  return now - value.observedAt > CONTEXT_STALE_MS
    ? { ...value, cached: true }
    : value;
}

/** The open desktop chat, unless it is old and the CLI has a newer reading. */
export function pickContext(
  desktop: ContextSnapshot | undefined,
  cli: ContextSnapshot | undefined,
  now: number,
): ContextSnapshot | undefined {
  const open = desktop && ageContext(desktop, now);
  if (!cli || (open && !open.cached)) return open;
  return open && open.observedAt >= cli.observedAt
    ? open
    : ageContext(cli, now);
}

/**
 * Each token_count line in a session tail, newest first: its reading, or
 * undefined when the line is cut off or has another shape.
 */
function* tokenCounts(
  lines: string,
  threadId: string,
): Generator<ContextSnapshot | undefined> {
  const entries = lines.split("\n");
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const line = entries[index]!;
    if (line.includes('"token_count"')) yield parseTokenCount(line, threadId);
  }
}

function parseTokenCount(
  line: string,
  threadId: string,
): ContextSnapshot | undefined {
  let event: TokenCountEvent | null;
  try {
    event = JSON.parse(line) as TokenCountEvent | null;
  } catch {
    return undefined;
  }
  const info = event?.payload?.info;
  const usedTokens = info?.last_token_usage?.total_tokens;
  const maxTokens = info?.model_context_window;
  const observedAt = Date.parse(event?.timestamp ?? "");
  if (
    event?.payload?.type !== "token_count" ||
    typeof usedTokens !== "number" ||
    !Number.isFinite(usedTokens) ||
    usedTokens < 0 ||
    typeof maxTokens !== "number" ||
    !Number.isFinite(maxTokens) ||
    maxTokens <= 0 ||
    !Number.isFinite(observedAt)
  )
    return undefined;
  return {
    threadId,
    usedTokens,
    maxTokens,
    remainingPercent: Math.max(
      0,
      Math.min(100, Math.round((1 - usedTokens / maxTokens) * 100)),
    ),
    observedAt,
  };
}

/** All valid token_count context readings in a session tail, newest first. */
export function parseContextSnapshots(
  lines: string,
  threadId: string,
): ContextSnapshot[] {
  if (!threadId) return [];
  return [...tokenCounts(lines, threadId)].filter(
    (reading) => reading !== undefined,
  );
}

export function contextAvailabilityFromLines(
  lines: string,
  threadId: string,
  now = Date.now(),
  maxAgeMs = CONTEXT_STALE_MS,
): Availability<ContextSnapshot> {
  if (!threadId) return unavailable("no-focus", now);
  let sawTokenCount = false;
  let sawStale = false;
  for (const reading of tokenCounts(lines, threadId)) {
    sawTokenCount = true;
    // An older complete event can still give a valid sample.
    if (!reading || reading.observedAt > now + 60_000) continue;
    if (now - reading.observedAt <= maxAgeMs)
      return ready(reading, reading.observedAt);
    sawStale = true;
  }
  if (sawStale) return unavailable("stale", now);
  return unavailable(sawTokenCount ? "unsupported-schema" : "not-exposed", now);
}

export function compactTokenCount(value: number): string {
  if (value < 1_000) return String(Math.round(value));
  if (value < 1_000_000) return `${Math.round(value / 1_000)}K`;
  const millions = value / 1_000_000;
  return `${millions >= 10 ? Math.round(millions) : millions.toFixed(1)}M`;
}

export function compactContext(snapshot: ContextSnapshot | undefined): string {
  if (snapshot?.usedTokens === undefined || snapshot.maxTokens === undefined)
    return "--";
  return `${compactTokenCount(snapshot.usedTokens)}/${compactTokenCount(snapshot.maxTokens)}`;
}
