// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The gateway refuses a request whose `.in()` list is too long, so a read of
// every active operation at a location must go in groups.

import { describe, expect, it } from "vitest";
import { readOperationUnitFacts } from "./work-unit-resolve";
import { fakeClient, serialOperation } from "./work-unit-test-fixture";

describe("readOperationUnitFacts", () => {
  it("reads 250 operations in requests of at most 100 ids and returns every one", async () => {
    const operations = Array.from({ length: 250 }, (_, i) =>
      serialOperation({
        id: `op_${i}`,
        jobMakeMethodId: `jmm_${i}`,
        later: i % 2 === 1
      })
    );
    const { client, calls } = fakeClient({ jobOperation: operations });

    const facts = await readOperationUnitFacts(client, {
      companyId: "co",
      operationIds: operations.map((o) => o.id)
    });

    const idLists = calls
      .filter((c) => c.table === "jobOperation")
      .flatMap((c) => c.filters.filter(([column]) => column === "id"))
      .map(([, ids]) => (ids as string[]).length);
    expect(idLists).toEqual([100, 100, 50]);
    expect(facts?.size).toBe(250);
    expect(facts?.get("op_0")?.isFirstOperation).toBe(true);
    expect(facts?.get("op_249")?.isFirstOperation).toBe(false);
  });
});
