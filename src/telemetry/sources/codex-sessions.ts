import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

export type SessionFile = { path: string; size: number; mtimeMs: number };

/** How long the context keys may reuse one list. */
export const LIST_EVERY_MS = 5_000;
/** A resumed chat older than the newest ones shows up within this time. */
export const FULL_SCAN_EVERY_MS = 30_000;
/** Only the newest sessions can hold the current usage or context. */
const MAX_FILES = 60;
/** File calls in progress at one time, so a large archive can't flood them. */
const MAX_CALLS = 32;

type Listing = {
  at: number;
  files?: SessionFile[];
  running?: Promise<SessionFile[]>;
  /** Every path that the last full scan or a later one has seen. */
  known?: ReadonlySet<string>;
  fullAt?: number;
};
const listings = new Map<string, Listing>();

/** `Promise.all` over a list, with a limit on the work in progress. */
export async function mapLimited<T, R>(
  items: readonly T[],
  work: (item: T) => Promise<R>,
  limit = MAX_CALLS,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]!);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}

/**
 * Find the newest sessions. Most scans check only new files and the newest
 * known ones, because an archive can hold thousands that never change.
 */
async function scan(
  root: string,
  listing: Listing,
  now: number,
): Promise<SessionFile[]> {
  let names: string[];
  try {
    names = await readdir(root, { recursive: true });
  } catch {
    return []; // Codex has not been used here
  }
  const paths = names
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => join(root, name));
  const { known, fullAt } = listing;
  const partial =
    known !== undefined &&
    fullAt !== undefined &&
    Math.abs(now - fullAt) < FULL_SCAN_EVERY_MS;
  const newest = new Set(listing.files?.map(({ path }) => path));
  const files = await mapLimited(
    partial
      ? paths.filter((path) => !known.has(path) || newest.has(path))
      : paths,
    async (path) => {
      const info = await stat(path).catch(() => undefined);
      return info?.isFile()
        ? { path, size: info.size, mtimeMs: info.mtimeMs }
        : undefined;
    },
  );
  listing.known = new Set(paths);
  if (!partial) listing.fullAt = now;
  return files
    .filter((file) => file !== undefined)
    .sort((left, right) => right.mtimeMs - left.mtimeMs)
    .slice(0, MAX_FILES);
}

/**
 * The newest sessions, no older than `maxAgeMs`. Usage and context share this
 * list, and callers share a scan that is running.
 */
export async function listSessions(
  root: string,
  now = Date.now(),
  maxAgeMs = 0,
): Promise<SessionFile[]> {
  const listing = listings.get(root) ?? { at: now };
  listings.set(root, listing);
  if (listing.running) return listing.running;
  if (listing.files && Math.abs(now - listing.at) < maxAgeMs)
    return listing.files;
  listing.at = now;
  listing.running = scan(root, listing, now)
    .then((files) => (listing.files = files))
    .finally(() => delete listing.running);
  return listing.running;
}

/**
 * The last list, at once. An old list starts one scan in the background, so a
 * key waits for the disk only the first time.
 */
export async function sessionList(
  root: string,
  now = Date.now(),
): Promise<SessionFile[]> {
  const files = listings.get(root)?.files;
  const fresh = listSessions(root, now, LIST_EVERY_MS);
  return files ?? fresh;
}
