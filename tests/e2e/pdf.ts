// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { inflateSync } from "node:zlib";

/**
 * The text a PDF the app makes prints, its spaces collapsed, for a test that
 * reads what a person would read in it. The app's PDFs (react-pdf) draw text
 * in embedded fonts by glyph, and give each font a ToUnicode map back to the
 * text: that map is all this reads, so it fits those PDFs, not every PDF.
 */
export function pdfText(pdf: Buffer): string {
  const raw = pdf.toString("latin1");
  // Every stream, inflated when it is compressed, by its object number.
  const streams = new Map<string, string>();
  const object = /(\d+) 0 obj([\s\S]*?)endobj/g;
  for (const [, id, body] of raw.matchAll(object)) {
    const at = body?.indexOf("stream") ?? -1;
    if (!id || !body || at < 0) continue;
    const start = body.indexOf("\n", at) + 1;
    const end = body.lastIndexOf("endstream");
    const bytes = Buffer.from(body.slice(start, end), "latin1");
    const data = /\/FlateDecode/.test(body.slice(0, at))
      ? inflateSync(bytes, { finishFlush: 2 })
      : bytes;
    streams.set(id, data.toString("latin1"));
  }
  // Each font's glyph codes to text, from its ToUnicode map.
  const fonts = new Map<string, Map<string, string>>();
  for (const [, id, body] of raw.matchAll(object)) {
    const map = body?.match(/\/ToUnicode (\d+) 0 R/)?.[1];
    if (!id || !map) continue;
    fonts.set(id, toUnicode(streams.get(map) ?? ""));
  }
  // Each page's font names to the fonts.
  const named = new Map<string, Map<string, string>>();
  for (const [, , body] of raw.matchAll(object)) {
    for (const [, name, font] of body?.matchAll(/\/(F\d+) (\d+) 0 R/g) ?? []) {
      const map = font ? fonts.get(font) : undefined;
      if (name && map) named.set(name, map);
    }
  }
  const words: string[] = [];
  for (const content of streams.values()) {
    if (!/\bBT\b/.test(content)) continue;
    let font = new Map<string, string>();
    const op = /\/(F\d+) [\d.]+ Tf|(\[[^\]]*\]) TJ|<([0-9a-fA-F]*)> Tj|\bET\b/g;
    for (const [match, name, array, single] of content.matchAll(op)) {
      if (name) font = named.get(name) ?? new Map();
      else if (match === "ET") words.push(" ");
      else {
        for (const [, hex] of (array ?? `<${single}>`).matchAll(
          /<([0-9a-fA-F]*)>/g
        )) {
          words.push(decode(hex ?? "", font));
        }
      }
    }
  }
  return words.join("").replace(/\s+/g, " ").trim();
}

/** Glyph codes (hex, as a font writes them) to text. */
function toUnicode(cmap: string) {
  const map = new Map<string, string>();
  const text = (hex: string) =>
    String.fromCodePoint(
      ...(hex.match(/.{4}/g) ?? []).map((unit) => Number.parseInt(unit, 16))
    );
  for (const [, block] of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [, code, value] of block?.matchAll(/<(\w+)>\s*<(\w+)>/g) ?? [])
      if (code && value) map.set(code.toLowerCase(), text(value));
  }
  for (const [, block] of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const range = /<(\w+)>\s*<(\w+)>\s*(<\w+>|\[[^\]]*\])/g;
    for (const [, from, to, value] of block?.matchAll(range) ?? []) {
      if (!from || !to || !value) continue;
      const first = Number.parseInt(from, 16);
      const values = value.startsWith("[")
        ? [...value.matchAll(/<(\w+)>/g)].map(([, hex]) => text(hex ?? ""))
        : undefined;
      const base = values ? 0 : Number.parseInt(value.slice(1, -1), 16);
      for (let code = first; code <= Number.parseInt(to, 16); code++) {
        const key = code.toString(16).padStart(from.length, "0");
        map.set(
          key,
          values?.[code - first] ?? String.fromCodePoint(base + code - first)
        );
      }
    }
  }
  return map;
}

/** A string of glyph codes in `font`, as text. */
function decode(hex: string, font: Map<string, string>) {
  const width = [...font.keys()][0]?.length ?? 4;
  return (hex.toLowerCase().match(new RegExp(`.{${width}}`, "g")) ?? [])
    .map((code) => font.get(code) ?? "")
    .join("");
}
