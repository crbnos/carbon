// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { setTimeout as sleep } from "node:timers/promises";
import type { ClientBase } from "pg";
import { decodeBody, encodeBody, responseHeaders } from "./body.ts";
import { changes, primaryKeys, snapshot } from "./effects.ts";
import type { Exchange, Headers, Hooks } from "./types.ts";

export type ReplayOptions = {
  target: string;
  /** Set on every request, after the recorded ones: credentials for the target. */
  headers?: Headers;
  hooks?: Hooks;
  /** Tables whose row changes are captured per case. Needs `db`. */
  tables?: string[];
  db?: ClientBase;
  /** Waited after each response before the snapshot, for work the request queues. */
  settleMs?: number;
  timeoutMs?: number;
};

/**
 * Sends each case in order, one at a time: cases share a database, so a later
 * one may depend on what an earlier one wrote. The after-snapshot of one case is
 * the before-snapshot of the next.
 */
export async function* replay(
  corpus: Iterable<Exchange>,
  options: ReplayOptions
): AsyncGenerator<Exchange> {
  const keys =
    options.db && options.tables?.length
      ? await primaryKeys(options.db, options.tables)
      : null;
  let before = keys ? await snapshot(options.db!, keys) : null;

  for (const recorded of corpus) {
    let request = {
      ...recorded.request,
      headers: { ...recorded.request.headers, ...options.headers }
    };
    if (options.hooks?.prepare)
      request = await options.hooks.prepare(request, {
        target: options.target
      });

    const result: Exchange = { id: recorded.id, request };
    try {
      const response = await fetch(new URL(request.path, options.target), {
        method: request.method,
        headers: { ...request.headers, "accept-encoding": "identity" },
        body: encodeBody(request.body),
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs ?? 30_000)
      });
      const headers = responseHeaders(response.headers);
      const bytes = new Uint8Array(await response.arrayBuffer());
      result.response = {
        status: response.status,
        headers,
        body: decodeBody(bytes, headers["content-type"])
      };
    } catch (error) {
      result.error = error instanceof Error ? error.name : String(error);
    }

    if (keys && before) {
      if (options.settleMs) await sleep(options.settleMs);
      const after = await snapshot(options.db!, keys);
      result.effects = changes(before, after, keys);
      before = after;
    }
    yield result;
  }
}
