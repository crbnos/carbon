// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { normalizePrivateAddressEntry } from "./schema";

// The guard compares an entry with the host a URL parses to, so an entry must
// be read the same way or it never matches.
describe("normalizePrivateAddressEntry", () => {
  it.each([
    ["10.20.0.0/16", "10.20.0.0/16"],
    ["192.168.1.50", "192.168.1.50"],
    ["fd12:3456::/48", "fd12:3456::/48"],
    ["MES.Plant.Local.", "mes.plant.local"],
    ["mës.local", "xn--ms-hja.local"],
    ["1e3", "1e3"]
  ])("reads %s as %s", (entry, expected) => {
    expect(normalizePrivateAddressEntry(entry)).toBe(expected);
  });

  it.each(["0x7f.1", "10.1", "0177.0.0.1", "2130706433"])(
    "refuses %s, a number a URL reads as an IP address",
    (entry) => {
      expect(normalizePrivateAddressEntry(entry)).toBeNull();
    }
  );

  it.each([
    "*.plant.local",
    "mes.plant.local:8080",
    "mes.plant.local/hooks",
    "user@mes.plant.local",
    "http://mes.plant.local",
    "[::1]",
    "300.1.1.1",
    "10.0.0.0/33",
    "mes plant"
  ])("refuses %s, which is not one address or host name", (entry) => {
    expect(normalizePrivateAddressEntry(entry)).toBeNull();
  });
});
