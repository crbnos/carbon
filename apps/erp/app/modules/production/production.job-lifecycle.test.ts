// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expectRefusal } from "@carbon/testing/result";
import { employee, testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import { syncAssemblyToOperation } from "~/modules/production/production.server";

describe("syncAssemblyToOperation", () => {
  const sync = (jobs: ("view" | "create" | "update")[]) =>
    syncAssemblyToOperation(
      testContext({
        actor: employee({
          "production.assemblies": ["view", "create", "update"],
          "production.jobs": jobs
        })
      }),
      { id: "ai1", operationId: "op1" }
    );

  // The sync rewrites the job operation's steps as the system.
  it("refuses a role with Assemblies but not Jobs Edit, before reading anything", async () => {
    const result = await sync(["view", "create"]);
    expect(expectRefusal(result)).toMatchObject({ category: "forbidden" });
  });

  it("admits a role with Edit on both", async () => {
    const result = await sync(["view", "create", "update"]);
    // Past the gate, the read of the operation is the first thing to fail.
    expect(expectRefusal(result)).toMatchObject({ category: "internal" });
  });
});
