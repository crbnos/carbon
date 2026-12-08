// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createWriteStream } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import {
  cleanHeaders,
  decodeBody,
  redact,
  REDACTED,
  responseHeaders,
  toNodeHeaders
} from "./body.ts";
import type { Exchange, HttpRequest } from "./types.ts";

export type RecordOptions = {
  upstream: string;
  port: number;
  out: string;
  /** Keep credentials in the corpus: only for one that never leaves the machine. */
  keepSecrets?: boolean;
  /** Only paths matching this are written; everything is still proxied. */
  include?: RegExp;
  prefix?: string;
};

// Not `code`: it is a column in PostgREST filters as often as an OAuth code.
const SECRET_PARAM =
  /^(apikey|api_key|token|access_token|refresh_token|password|secret)$/i;

function redactPath(path: string): string {
  const [base, query] = path.split("?", 2);
  if (!query) return path;
  const params = new URLSearchParams(query);
  for (const key of [...params.keys()])
    if (SECRET_PARAM.test(key)) params.set(key, REDACTED);
  return `${base}?${params}`;
}

async function readAll(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/**
 * A reverse proxy that writes every exchange to a JSONL corpus. Point a client
 * (an app's SUPABASE_URL, the e2e suite) at it instead of the upstream.
 * Buffers whole bodies: plain HTTP only, no streams or websockets.
 */
export function record(options: RecordOptions): Promise<Server> {
  const out = createWriteStream(options.out, { flags: "a" });
  let seq = 0;
  // Replays run in file order, so lines are written in arrival order, not in the
  // order concurrent requests finish. Every request emits, "" when skipped.
  const pending = new Map<number, string>();
  let next = 1;
  const emit = (n: number, line: string) => {
    pending.set(n, line);
    for (let l = pending.get(next); l !== undefined; l = pending.get(next)) {
      pending.delete(next++);
      if (l) out.write(l);
    }
  };

  const server = createServer(async (req, res) => {
    const n = ++seq;
    const id = `${options.prefix ?? "rec"}-${String(n).padStart(5, "0")}`;
    let line = "";
    try {
      const bytes = await readAll(req);
      const headers = cleanHeaders(
        Object.entries(req.headers).flatMap(([k, v]) =>
          v === undefined ? [] : [[k, String(v)]]
        )
      );
      const request: HttpRequest = {
        method: req.method ?? "GET",
        path: req.url ?? "/",
        headers,
        body: decodeBody(bytes, headers["content-type"])
      };
      // Asked for uncompressed, so the stored body is readable and replays match.
      const upstream = await fetch(new URL(request.path, options.upstream), {
        method: request.method,
        headers: { ...headers, "accept-encoding": "identity" },
        body: bytes.byteLength > 0 ? new Uint8Array(bytes) : undefined,
        redirect: "manual"
      });
      const responseBytes = new Uint8Array(await upstream.arrayBuffer());
      const headersOut = responseHeaders(upstream.headers);
      res.writeHead(upstream.status, {
        ...toNodeHeaders(headersOut),
        "content-length": responseBytes.byteLength
      });
      res.end(responseBytes);

      if (options.include && !options.include.test(request.path)) return;
      let exchange: Exchange = {
        id,
        request,
        response: {
          status: upstream.status,
          headers: headersOut,
          body: decodeBody(responseBytes, headersOut["content-type"])
        }
      };
      if (!options.keepSecrets) {
        exchange = {
          ...exchange,
          request: {
            ...redact(exchange.request),
            path: redactPath(request.path)
          },
          response: redact(exchange.response!)
        };
      }
      line = `${JSON.stringify(exchange)}\n`;
    } catch (error) {
      if (!res.headersSent)
        res.writeHead(502, { "content-type": "text/plain" });
      res.end(`parity: upstream failed: ${String(error)}`);
    } finally {
      emit(n, line);
    }
  });

  server.on("close", () => out.end());
  return new Promise((resolve) =>
    server.listen(options.port, () => resolve(server))
  );
}
