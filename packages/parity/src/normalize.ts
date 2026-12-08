// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Two runs of the same request never agree byte for byte: ids, tokens and
 * timestamps are minted fresh. Normalizing masks those while keeping what
 * matters about them: an id in the response that names a row the request
 * inserted gets the same placeholder in both places, so a run that links the
 * wrong row still differs.
 */

import type { Body, Exchange, Headers, Hooks } from "./types.ts";

export type Options = Required<
  Pick<Hooks, "ignore" | "compareHeaders" | "idKey" | "unorderedArrays">
>;

export const DEFAULT_OPTIONS: Options = {
  ignore: [],
  compareHeaders: [
    "content-type",
    "location",
    "content-range",
    "cache-control",
    "www-authenticate",
    "content-disposition",
    "set-cookie"
  ],
  idKey: /^(id|.+Id|.+_id|.*[tT]oken|nonce|etag)$/,
  unorderedArrays: false
};

const TIME_KEY = /(_at|At|^iat|^exp)$/;
const JWT = /eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/g;
/** Minted ids found inside text, such as a constraint error's row: UUIDs and
 *  Carbon's `id('uom')` (`uom_` + base62) and `xid()` (20 base32hex). */
const MINTED_ID =
  /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[a-z]{1,12}_[A-Za-z0-9]{16,}|[0-9a-v]{20})\b/gi;
const TIMESTAMP_IN_TEXT =
  /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)?/g;
const TIMESTAMP = new RegExp(`^${TIMESTAMP_IN_TEXT.source}$`);

/** Maps each distinct minted value to a placeholder numbered by first use;
 *  `null` masks without numbering, for sort keys. */
type Symbols = Map<string, string> | null;

function symbol(symbols: Symbols, kind: string, value: string): string {
  if (!symbols) return `<${kind}>`;
  let s = symbols.get(value);
  if (!s) symbols.set(value, (s = `<${kind}#${symbols.size + 1}>`));
  return s;
}

function maskString(value: string, symbols: Symbols): string {
  if (TIMESTAMP.test(value)) return "<ts>";
  return value
    .replace(JWT, (m) => symbol(symbols, "jwt", m))
    .replace(TIMESTAMP_IN_TEXT, "<ts>")
    .replace(MINTED_ID, (m) => symbol(symbols, "id", m));
}

function mask(
  value: unknown,
  symbols: Symbols,
  options: Options,
  key = ""
): unknown {
  if (typeof value === "string" || typeof value === "number") {
    if (key && TIME_KEY.test(key)) return "<ts>";
    if (key && options.idKey.test(key))
      return symbol(symbols, "id", String(value));
    return typeof value === "string" ? maskString(value, symbols) : value;
  }
  if (Array.isArray(value)) {
    const items = options.unorderedArrays ? stableOrder(value, options) : value;
    // Items inherit the key: `changes.companyId` is `[before, after]`.
    return items.map((v) => mask(v, symbols, options, key));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) {
      out[k] = mask((value as Record<string, unknown>)[k], symbols, options, k);
    }
    return out;
  }
  return value;
}

export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]])
        )
      : v
  );
}

/** An order both runs agree on, before placeholders are numbered: sorted by the
 *  item with every minted value masked alike. */
function stableOrder<T>(items: T[], options: Options): T[] {
  return items
    .map((item) => ({
      item,
      key: canonical(mask(item, null, { ...options, unorderedArrays: true }))
    }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ item }) => item);
}

function glob(pattern: string): RegExp {
  const source = pattern
    .split(/(\*\*|\*)/)
    .map((part) =>
      part === "**"
        ? ".*"
        : part === "*"
          ? "[^.]+"
          : part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    )
    .join("");
  return new RegExp(`^${source}$`);
}

export function matcher(patterns: string[]): (path: string) => boolean {
  const regexes = patterns.map(glob);
  return (path) => regexes.some((r) => r.test(path));
}

function prune(
  value: unknown,
  ignored: (path: string) => boolean,
  path: string
): unknown {
  if (Array.isArray(value)) {
    return value.flatMap((v, i) =>
      ignored(`${path}.${i}`) ? [] : [prune(v, ignored, `${path}.${i}`)]
    );
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const p = path ? `${path}.${k}` : k;
      if (!ignored(p)) out[k] = prune(v, ignored, p);
    }
    return out;
  }
  return value;
}

function pickHeaders(headers: Headers, names: string[]): Headers {
  const out: Headers = {};
  for (const name of names) {
    const value = headers[name];
    if (value === undefined) continue;
    // A cookie's value is minted; its name and attributes are behavior.
    out[name] =
      name === "set-cookie"
        ? value
            .replace(/^([^=\s]+)=[^;\n]*/gm, "$1=<value>")
            .replace(/expires=[^;\n]+/gi, "Expires=<ts>")
        : value;
  }
  return out;
}

function bodyValue(body: Body): unknown {
  return body.kind === "empty" ? null : body.value;
}

/** What `diff` compares for one exchange: the response, its row changes and any
 *  failure to send, with minted values masked under one symbol table. */
export function normalize(
  exchange: Exchange,
  options: Options,
  effects = true
): unknown {
  const view: Record<string, unknown> = {};
  if (exchange.response) {
    view.response = {
      status: exchange.response.status,
      headers: pickHeaders(exchange.response.headers, options.compareHeaders),
      body: bodyValue(exchange.response.body)
    };
  }
  if (effects && exchange.effects) {
    const tables: Record<string, unknown> = {};
    for (const table of Object.keys(exchange.effects).sort()) {
      const { inserted, deleted, updated } = exchange.effects[table]!;
      // Rows come back in no promised order.
      tables[table] = {
        inserted: stableOrder(inserted, options),
        deleted: stableOrder(deleted, options),
        updated: stableOrder(updated, options)
      };
    }
    view.effects = tables;
  }
  if (exchange.error) view.error = exchange.error;
  return mask(prune(view, matcher(options.ignore), ""), new Map(), options);
}
