// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { expect, it } from "vitest";
import { EntitlementError } from "../entitlements.server";
import { serveMcpRequest } from "./server";

// This file runs in the Community edition, where no company has the feature.
// There are no operations to serve, so a request that gets that far fails
// with something else.
it("a company without MCP is refused before anything is served", async () => {
  const request = new Request("https://carbon.test/api/mcp", {
    method: "POST",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
  });
  const refused = await serveMcpRequest(
    request,
    {
      client: {},
      companyId: "co1",
      companyGroupId: "g1",
      userId: "u1"
    } as never,
    "2026-10-01",
    {} as never
  ).catch((error) => error);

  expect(refused).toBeInstanceOf(EntitlementError);
  expect(refused.feature).toBe("MCP");
});
