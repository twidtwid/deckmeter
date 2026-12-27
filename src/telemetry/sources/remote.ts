import type { Source, SourceResult } from "../collect.js";
import { parseSnapshot, type QuotaSnapshot } from "../contract.js";

const TIMEOUT_MS = 2_000;
const MAX_BYTES = 64 * 1024;

/** The last document from each address, for a 304 Not Modified reply. */
export type RemoteMemory = Map<string, { etag: string; body: unknown }>;

async function readLimited(response: Response): Promise<string | undefined> {
  if (!response.body) return undefined;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const result = (snapshot: QuotaSnapshot | undefined): SourceResult =>
  snapshot ? { pools: snapshot.pools } : { error: "bad_output" };

/** Read another machine's quota-snapshot.v1. It sends nothing about this one. */
export async function fetchRemote(
  url: string,
  options: {
    now: number;
    signal: AbortSignal;
    memory?: RemoteMemory;
    fetch?: typeof fetch;
  },
): Promise<SourceResult> {
  const { now, signal, memory, fetch: request = fetch } = options;
  const limit = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
  const last = memory?.get(url);
  try {
    const response = await request(url, {
      headers: {
        Accept: "application/json",
        ...(last ? { "If-None-Match": last.etag } : {}),
      },
      redirect: "manual", // a redirect could lead to someone else's server
      signal: limit,
    });
    if (response.status === 304 && last)
      return result(parseSnapshot(last.body, now));
    if (response.status !== 200) {
      await response.body?.cancel();
      return { error: "offline" };
    }
    const type = response.headers.get("content-type") ?? "";
    if (!/^application\/json\b/i.test(type)) {
      await response.body?.cancel();
      return { error: "bad_output" };
    }
    const text = await readLimited(response);
    if (text === undefined) return { error: "bad_output" };
    const body = JSON.parse(text) as unknown;
    const snapshot = parseSnapshot(body, now);
    const etag = response.headers.get("etag");
    if (snapshot && etag) memory?.set(url, { etag, body });
    else memory?.delete(url);
    return result(snapshot);
  } catch (error) {
    if (limit.aborted) return { error: "timeout" };
    return { error: error instanceof SyntaxError ? "bad_output" : "offline" };
  }
}

const memory: RemoteMemory = new Map();

export const remoteSource: Source = async ({ now, config, signal }) =>
  config.remote
    ? fetchRemote(config.remote.url, { now, signal, memory })
    : { error: "offline" };
