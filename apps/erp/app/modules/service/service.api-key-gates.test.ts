// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expectRefusal } from "@carbon/testing/result";
import { apiKey, testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import {
  createTimesheetCorrection,
  logTimesheetEntry,
  saveTimesheetEntry
} from "~/modules/projects/projects.server";
import {
  deleteContractFunding,
  upsertContractFunding
} from "~/modules/sales/sales.server";
import { setServiceJobDayHours } from "~/modules/service/service.server";

// No handle is reachable: a refusal at the gate never reaches one, and a call
// past the gate fails on the first in another category.

type Held = Parameters<typeof apiKey>[0];

const as = (held: Held) => testContext({ actor: apiKey(held) });

const logTime = {
  projectId: "p",
  projectElementId: "e",
  laborCategoryId: "l",
  entryDate: "2026-11-02",
  hours: 1
};
const saveTime = {
  ...logTime,
  workLocationId: "w",
  rdActivityRole: ""
};
const correction = {
  timesheetEntryId: "t",
  hours: 1,
  correctionReason: "Wrong hours"
};
const dayHours = { serviceJobId: "j", entryDate: "2026-11-02", hours: 1 };

describe("time operations gated on company membership", () => {
  it.each([
    ["logTimesheetEntry", () => logTimesheetEntry, logTime],
    ["saveTimesheetEntry", () => saveTimesheetEntry, saveTime],
    ["createTimesheetCorrection", () => createTimesheetCorrection, correction],
    ["setServiceJobDayHours", () => setServiceJobDayHours, dayHours]
  ] as const)("%s refuses a read-only API key", async (_name, op, input) => {
    const result = await (
      op() as never as (
        ctx: unknown,
        input: unknown
      ) => Promise<{ isOk(): boolean; error: { category: string } }>
    )(as({ sales: ["view"] }), input);
    expect(expectRefusal(result).category).toBe("forbidden");
  });

  it("lets a key with the module's update scope past the refusal", async () => {
    const result = await setServiceJobDayHours(
      as({ service: ["update"] }),
      dayHours
    );
    expect(result.isErr() && result.error.category).not.toBe("forbidden");
  });
});

describe("contract funding actions", () => {
  it("refuses a delete to a caller with update but not delete", async () => {
    const result = await deleteContractFunding(
      as({ sales: ["view", "update"] }),
      { id: "funding-1" }
    );
    expect(expectRefusal(result).category).toBe("forbidden");
  });

  it("refuses a save to a caller with only view", async () => {
    const result = await upsertContractFunding(as({ sales: ["view"] }), {
      customerContractLineId: "line-1",
      modificationNumber: "P00001",
      fundedDate: "2026-11-02",
      acrn: "AA",
      fundedCost: 100,
      fundedFee: 0
    } as never);
    expect(expectRefusal(result).category).toBe("forbidden");
  });
});
