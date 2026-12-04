// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { parseGatewayOrigin, parseGatewayOrigins } from "./gateway-origin";

describe("parseGatewayOrigins", () => {
  it("reads a space-separated list, each origin once, and names the rest", () => {
    expect(
      parseGatewayOrigins(
        " https://integrations.carbon.ms  http://localhost:4000\thttps://integrations.carbon.ms/ https://x.example/panel ftp://y.example "
      )
    ).toEqual({
      origins: ["https://integrations.carbon.ms", "http://localhost:4000"],
      invalid: ["https://x.example/panel", "ftp://y.example"]
    });
  });

  it.each([undefined, null, "", "   "])("reads nothing from %s", (value) => {
    expect(parseGatewayOrigins(value)).toEqual({ origins: [], invalid: [] });
  });
});

describe("parseGatewayOrigin", () => {
  it.each([
    ["https://integrations.carbon.ms", "https://integrations.carbon.ms"],
    ["https://integrations.carbon.ms/", "https://integrations.carbon.ms"],
    ["http://localhost:4000", "http://localhost:4000"],
    ["HTTPS://Integrations.Carbon.MS", "https://integrations.carbon.ms"],
    ["https://integrations.carbon.ms:443", "https://integrations.carbon.ms"]
  ])("reads %s as the origin %s", (value, origin) => {
    expect(parseGatewayOrigin(value)).toBe(origin);
  });

  it.each([
    "https://integrations.carbon.ms/panel",
    "https://integrations.carbon.ms?x=1",
    "https://integrations.carbon.ms#top",
    "https://user:pw@integrations.carbon.ms",
    "ftp://integrations.carbon.ms",
    "integrations.carbon.ms",
    "https://",
    "not a url"
  ])("ignores %s", (value) => {
    expect(parseGatewayOrigin(value)).toBeNull();
  });

  it.each([undefined, null, ""])("ignores an unset value %s", (value) => {
    expect(parseGatewayOrigin(value)).toBeNull();
  });
});
