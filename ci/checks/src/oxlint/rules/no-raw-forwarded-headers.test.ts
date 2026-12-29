// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { findings, snippets } from "../findings";
import { noRawForwardedHeaders } from "./no-raw-forwarded-headers";

describe("no-raw-forwarded-headers", () => {
  it("flags a raw read of any forwarding header", () => {
    expect(
      findings(
        noRawForwardedHeaders,
        `const ip = request.headers.get("x-forwarded-for") ?? "127.0.0.1";
const host = headers.get('X-Forwarded-Host');
const proto = req.headers["x-forwarded-proto"];
const real = request.headers.has(\`x-real-ip\`);`
      ).map(({ line }) => line)
    ).toEqual([1, 2, 3, 4]);
  });

  it("accepts another header, and a header that is set", () => {
    expect(
      snippets(
        noRawForwardedHeaders,
        `const agent = request.headers.get("user-agent");
headers.set("x-forwarded-for", ip);`
      )
    ).toEqual([]);
  });
});
