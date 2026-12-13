// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { getRequiredScanShortfall } from "./required-scans-read";
import { fakeClient } from "./work-unit-test-fixture";

const tables = (required: boolean) => ({
  companySettings: [{ id: "co", requireTrackedMaterialsIssued: required }],
  jobOperation: [
    {
      id: "op_2",
      companyId: "co",
      jobMakeMethodId: "jmm_1",
      quantityComplete: 1,
      order: 2
    }
  ],
  jobMaterial: [
    {
      id: "jm_1",
      companyId: "co",
      itemId: "item_1",
      jobMakeMethodId: "jmm_1",
      jobOperationId: "op_2",
      requiresSerialTracking: true,
      requiresBatchTracking: false,
      quantity: 1,
      quantityIssued: 1
    },
    // Another company's row on the same make method id: never counted.
    {
      id: "jm_x",
      companyId: "other",
      itemId: "item_x",
      jobMakeMethodId: "jmm_1",
      jobOperationId: "op_2",
      requiresSerialTracking: true,
      requiresBatchTracking: false,
      quantity: 5,
      quantityIssued: 0
    }
  ],
  item: [
    { id: "item_1", companyId: "co", readableId: "CHAMBER" },
    { id: "item_x", companyId: "other", readableId: "FOREIGN" }
  ]
});

const check = { companyId: "co", jobOperationId: "op_2", quantity: 1 };

describe("getRequiredScanShortfall", () => {
  it("lets the completion through when the company does not require scans", async () => {
    const { client, calls } = fakeClient(tables(false));
    const result = await getRequiredScanShortfall(client, {
      ...check,
      parentIsSerial: false
    });
    expect(result).toEqual({ message: null, error: null });
    expect(calls.map((call) => call.table)).toEqual(["companySettings"]);
  });

  it("refuses with the parts short over the operation's units, reading only the company's rows", async () => {
    const { client, calls } = fakeClient(tables(true));
    const result = await getRequiredScanShortfall(client, {
      ...check,
      parentIsSerial: false
    });
    expect(result).toEqual({
      message: "Scan in these parts first: CHAMBER (1 of 2)",
      error: null
    });
    for (const call of calls.filter((c) => c.table !== "companySettings")) {
      expect(call.filters).toContainEqual(["companyId", "co"]);
    }
  });

  it("counts only what was scanned into each serial unit", async () => {
    const { client } = fakeClient(tables(true), {
      get_direct_descendants_of_tracked_entities_strict: [
        {
          sourceEntityId: "sn_1",
          id: "lot_1",
          status: "Consumed",
          quantity: 1,
          activityAttributes: { "Job Material": "jm_1" }
        }
      ]
    });
    const result = await getRequiredScanShortfall(client, {
      ...check,
      trackedEntityIds: ["sn_1", "sn_2"],
      parentIsSerial: true
    });
    expect(result.message).toBe("Scan in these parts first: CHAMBER (1 of 2)");
  });

  it("refuses when a read fails", async () => {
    const { client } = fakeClient(tables(true), {}, ["jobMaterial"]);
    const result = await getRequiredScanShortfall(client, {
      ...check,
      parentIsSerial: false
    });
    expect(result.message).toBe("Could not check the scanned parts");
    expect(result.error).toEqual({ message: "jobMaterial failed" });
  });
});
