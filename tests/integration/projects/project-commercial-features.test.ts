// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Government Contracting (stop-work orders, budget control, earned value) and
// planning groups are commercial features: the community edition refuses
// their writes with entitlement, and changes nothing.

import {
  type ProjectCompany,
  PROJECT_TEST_USER as USER,
  createProjectCompany
} from "@tests/helpers/project";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  createManualPeg,
  stopProjectWork,
  updateProjectControlSettings,
  updateProjectElementEarnedValue
} from "~/modules/projects/projects.server";

const GOVERNMENT_CONTRACTING = {
  category: "entitlement",
  message: "GOVERNMENT_CONTRACTING requires an upgraded plan"
} as const;

const projectOf = (f: ProjectCompany) =>
  f.db
    .selectFrom("project")
    .select([
      "status",
      "stopWorkDate",
      "budgetControl",
      "materialMeasurementPoint"
    ])
    .where("id", "=", f.projectId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();

describe("in the community edition", () => {
  test("a stop-work order is refused and the project stays Released", async ({
    db,
    client
  }) => {
    const f = await createProjectCompany(db);

    const result = await stopProjectWork(operationContext(f, client, USER), {
      projectId: f.projectId,
      orderDate: "2026-10-01"
    });

    expect(result).toBeRefused(GOVERNMENT_CONTRACTING);
    expect(await projectOf(f)).toMatchObject({
      status: "Released",
      stopWorkDate: null
    });
  });

  test("the project control settings are refused and stay as they were", async ({
    db,
    client
  }) => {
    const f = await createProjectCompany(db);

    const result = await updateProjectControlSettings(
      operationContext(f, client, USER),
      {
        projectId: f.projectId,
        budgetControl: "Block",
        materialMeasurementPoint: "Issue"
      }
    );

    expect(result).toBeRefused(GOVERNMENT_CONTRACTING);
    expect(await projectOf(f)).toMatchObject({
      budgetControl: "None",
      materialMeasurementPoint: "Receipt"
    });
  });

  test("an element's earned value fields are refused and stay as they were", async ({
    db,
    client
  }) => {
    const f = await createProjectCompany(db);

    const result = await updateProjectElementEarnedValue(
      operationContext(f, client, USER),
      {
        projectId: f.projectId,
        elementId: f.elementId,
        isControlAccount: true
      }
    );

    expect(result).toBeRefused(GOVERNMENT_CONTRACTING);
    expect(
      await f.db
        .selectFrom("projectElement")
        .select(["isControlAccount", "earnedValueTechnique"])
        .where("id", "=", f.elementId)
        .where("companyId", "=", f.companyId)
        .executeTakeFirstOrThrow()
    ).toEqual({ isControlAccount: false, earnedValueTechnique: null });
  });

  test("a manual peg is refused and the Soft peg stays current", async ({
    db,
    client
  }) => {
    const f = await createProjectCompany(db);
    const { locationId, itemId } = await f.addStockedItem("part", {
      quantity: 1,
      unitCost: 1
    });
    const { planningGroupId, projectIds } = await f.addPlanningGroup({
      locationId,
      members: [{ key: "member", identifier: "MEM" }]
    });
    const { lineIds } = await f.addPurchaseOrder("group", {
      locationId,
      lines: [{ itemId, quantity: 5, unitPrice: 2, planningGroupId }]
    });
    const peg = await f.addPeg({
      planningGroupId,
      itemId,
      locationId,
      supplyType: "Purchase Order Line",
      supplyId: lineIds[0]!,
      projectId: projectIds.member!,
      quantity: 2,
      needDate: "2026-12-01"
    });

    const result = await createManualPeg(operationContext(f, client, USER), {
      projectId: projectIds.member!,
      pegId: peg.id,
      supplyType: "Purchase Order Line",
      supplyId: lineIds[0]!,
      quantity: 2,
      manualReason: "Customer priority"
    });

    expect(result).toBeRefused({
      category: "entitlement",
      message: "Upgrade to use planning groups"
    });
    expect(
      await f.db
        .selectFrom("projectPeg")
        .select(["id", "state", "supersededAt"])
        .where("companyId", "=", f.companyId)
        .execute()
    ).toEqual([{ id: peg.id, state: "Soft", supersededAt: null }]);
  });
});
