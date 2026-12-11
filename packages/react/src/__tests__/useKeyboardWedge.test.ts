// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { ScanReader, typedByScanner } from "../hooks/useKeyboardWedge";

// A kanban URL is 70 characters: 69 gaps between its first and last key.
describe("typedByScanner", () => {
  it("refuses an average of exactly 50 ms per key", () => {
    expect(typedByScanner(0, 69 * 50, 70)).toBe(false);
  });
});

const URL_TEXT = "https://erp.carbon.ms/api/kanban/complete/kbn_8f3k2m1q";

/** Types `text` into `reader` from `start` at `gap` ms per key; returns the last key's time. */
function type(reader: ScanReader, text: string, start: number, gap: number) {
  let at = start;
  for (const char of text) {
    reader.key(char, at);
    at += gap;
  }
  return at - gap;
}

describe("ScanReader", () => {
  it("joins a scan the scanner paused for 400 ms part-way through", () => {
    const reader = new ScanReader();
    const last = type(reader, URL_TEXT.slice(0, 30), 0, 8);
    type(reader, URL_TEXT.slice(30), last + 400, 8);
    expect(reader.candidates()[0]).toBe(URL_TEXT);
  });

  it("keeps every printable character, including % # + and spaces", () => {
    const reader = new ScanReader();
    const text = "https://erp.carbon.ms/x/items?search=M6%20bolt+nut#top KB 1";
    type(reader, text, 0, 8);
    expect(reader.candidates()[0]).toBe(text);
  });

  it("never treats a person typing as a scan", () => {
    const reader = new ScanReader();
    type(reader, "hello", 0, 150);
    expect(reader.isScan()).toBe(false);
    expect(reader.typedByScanner()).toBe(false);
    expect(reader.candidates()).toEqual(["o"]);
  });

  it("does not count two keys pressed together as a scan", () => {
    const reader = new ScanReader();
    type(reader, "gs", 0, 20);
    expect(reader.isScan()).toBe(false);
  });

  it("keeps a slow scanner's whole line until a long pause", () => {
    const reader = new ScanReader();
    reader.key("x", 0);
    type(reader, URL_TEXT, 600, 120);
    expect(reader.typedLine()).toBe(URL_TEXT);
    expect(reader.isScan()).toBe(false);
  });
});
