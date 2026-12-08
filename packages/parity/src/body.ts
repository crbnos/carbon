// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Body, Headers } from "./types.ts";

/** Stored in the form a reader can diff: JSON as JSON, text as text. */
export function decodeBody(bytes: Uint8Array, contentType = ""): Body {
  if (bytes.byteLength === 0) return { kind: "empty" };
  const buffer = Buffer.from(bytes);
  if (/\bjson\b/i.test(contentType)) {
    try {
      return { kind: "json", value: JSON.parse(buffer.toString("utf8")) };
    } catch {
      // A body that claims JSON and is not is itself behavior worth comparing.
    }
  }
  if (/^text\/|xml|x-www-form-urlencoded|json/i.test(contentType)) {
    return { kind: "text", value: buffer.toString("utf8") };
  }
  return { kind: "base64", value: buffer.toString("base64") };
}

export function encodeBody(body: Body): Uint8Array<ArrayBuffer> | undefined {
  switch (body.kind) {
    case "empty":
      return undefined;
    case "json":
      return new TextEncoder().encode(JSON.stringify(body.value));
    case "text":
      return new TextEncoder().encode(body.value);
    case "base64":
      return new Uint8Array(Buffer.from(body.value, "base64"));
  }
}

/** Set per connection or recomputed by whoever sends the message on. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "host",
  "content-length",
  // fetch decodes the body, so the encoding no longer describes it.
  "content-encoding"
]);

export function cleanHeaders(headers: Iterable<[string, string]>): Headers {
  const out: Headers = {};
  for (const [name, value] of headers) {
    const key = name.toLowerCase();
    if (HOP_BY_HOP.has(key)) continue;
    out[key] = out[key] === undefined ? value : `${out[key]}\n${value}`;
  }
  return out;
}

/** `Headers` joins repeated Set-Cookie with a comma, which cookie dates also contain. */
export function responseHeaders(headers: globalThis.Headers): Headers {
  return cleanHeaders([
    ...[...headers].filter(([k]) => k !== "set-cookie"),
    ...headers.getSetCookie().map((c): [string, string] => ["set-cookie", c])
  ]);
}

/** Repeated headers are stored joined by newlines, which Node refuses in a value. */
export function toNodeHeaders(
  headers: Headers
): Record<string, string | string[]> {
  return Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [
      k,
      v.includes("\n") ? v.split("\n") : v
    ])
  );
}

const SECRET_HEADERS = new Set(["authorization", "apikey", "x-api-key"]);
const SECRET_KEY =
  /^(.*password.*|.*secret.*|refresh_token|access_token|api_?key|otp|token_hash|code_verifier)$/i;
export const REDACTED = "<redacted>";

/** A cookie keeps its name and attributes, which are behavior to compare. */
function redactHeader(name: string, value: string): string {
  if (SECRET_HEADERS.has(name)) return REDACTED;
  if (name === "set-cookie")
    return value.replace(/^([^=\s]+)=[^;\n]*/gm, `$1=${REDACTED}`);
  if (name === "cookie")
    return value.replace(/([^=;\s]+)=[^;]*/g, `$1=${REDACTED}`);
  return value;
}

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        SECRET_KEY.test(k) ? REDACTED : redactValue(v)
      ])
    );
  }
  return value;
}

/** For a corpus that will be shared: replays then need `--header` or hooks to authenticate. */
export function redact<T extends { headers: Headers; body: Body }>(
  message: T
): T {
  const headers = Object.fromEntries(
    Object.entries(message.headers).map(([k, v]) => [k, redactHeader(k, v)])
  );
  const body =
    message.body.kind === "json"
      ? { kind: "json" as const, value: redactValue(message.body.value) }
      : message.body;
  return { ...message, headers, body };
}
