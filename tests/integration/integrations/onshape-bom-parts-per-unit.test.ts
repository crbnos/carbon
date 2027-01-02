// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An Onshape bill-of-materials push owns a line's quantity. The quantity
// trigger sets quantity to 1 / partsPerUnit whenever parts per unit is set, so
// a line Onshape writes must drop parts per unit or the trigger undoes it.
import { createPanelPlan, type StoredAssemblyPlan } from "@carbon/ee/onshape";
import { type Company, seed, unwrap, USER } from "@tests/helpers/company";
import { setMethod } from "@tests/helpers/method";
import { expect, test } from "@tests/helpers/test";
import { pushOnshapeAssembly } from "~/modules/settings/settings.server";
import { claimManualMethodLine } from "~/modules/settings/settings.service";

const ONSHAPE = "onshape-v2";

/** The assembly's Draft method with one line of the company's part, 26 parts
 *  to a unit (quantity 1/26) unless told otherwise. */
async function lineWithPartsPerUnit(company: Company, partsPerUnit = 26) {
  const makeMethodId = await setMethod(company, company.assemblyId, {
    uses: [{ itemId: company.partId, quantity: 1 }],
    operation: "Cut",
    status: "Draft"
  });
  const { id: lineId } = await seed(company, (trx) =>
    trx
      .updateTable("methodMaterial")
      .set({ partsPerUnit })
      .where("makeMethodId", "=", makeMethodId)
      .where("companyId", "=", company.companyId)
      .returning("id")
      .executeTakeFirstOrThrow()
  );
  return { makeMethodId, lineId };
}

const lineOf = async (company: Company, lineId: string) => {
  const row = await company.db
    .selectFrom("methodMaterial")
    .select(["quantity", "partsPerUnit"])
    .where("id", "=", lineId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return { quantity: Number(row.quantity), partsPerUnit: row.partsPerUnit };
};

test("a hand-added line Onshape takes over drops parts per unit and keeps Onshape's quantity", async ({
  company
}) => {
  const { makeMethodId, lineId } = await lineWithPartsPerUnit(company);
  const metadata = { makeMethodId, documentId: "doc", partNumber: "PART" };

  const claimed = await claimManualMethodLine(company.db, {
    companyId: company.companyId,
    userId: USER,
    lineId,
    update: {
      itemId: company.partId,
      quantity: 3,
      order: 0,
      materialMakeMethodId: null
    },
    metadata
  });

  expect(claimed.error).toBeNull();
  expect(await lineOf(company, lineId)).toEqual({
    quantity: 3,
    partsPerUnit: null
  });
  expect(
    await company.db
      .selectFrom("externalIntegrationMapping")
      .select(["id", "entityType", "integration", "metadata"])
      .where("entityId", "=", lineId)
      .where("companyId", "=", company.companyId)
      .execute()
  ).toEqual([
    {
      id: claimed.mappingId,
      entityType: "methodMaterial",
      integration: ONSHAPE,
      metadata
    }
  ]);
});

/** A reviewed plan: the company's assembly, reused, with one line of its part
 *  at Onshape's quantity, 3 unless told otherwise. */
const assemblyPlan = (company: Company, quantity = 3): StoredAssemblyPlan => ({
  kind: "assembly",
  documentId: "doc",
  wv: "w",
  wvId: "ws",
  elementId: "el",
  root: {
    partNumber: `${company.prefix}-ASSY`,
    name: "Assembly",
    description: null,
    revision: null,
    action: "reuse",
    itemId: company.assemblyId,
    proposed: null
  },
  items: [
    {
      partNumber: `${company.prefix}-PART`,
      name: "Bracket",
      revision: null,
      action: "reuse",
      itemId: company.partId,
      proposed: null,
      isAssembly: false
    }
  ],
  methods: [
    {
      parentPartNumber: `${company.prefix}-ASSY`,
      parentItemId: company.assemblyId,
      status: "draft",
      writes: [
        {
          index: "1",
          partNumber: `${company.prefix}-PART`,
          name: "Bracket",
          quantity
        }
      ],
      replaces: [],
      takesOver: [],
      keeps: []
    }
  ],
  skipped: [],
  options: {
    unitsOfMeasure: [],
    defaults: {
      unitOfMeasureCode: "EA",
      replenishmentSystem: "Make",
      methodTypeForMake: "Make to Order",
      methodTypeForBuy: "Pull from Inventory",
      itemTrackingType: "Inventory"
    }
  },
  depth: "all",
  nodes: []
});

test("a push that gives an Onshape line its quantity drops parts per unit, so the next push leaves the line unchanged", async ({
  as,
  company
}) => {
  const { makeMethodId, lineId } = await lineWithPartsPerUnit(company);
  // An earlier push wrote the line, so Onshape owns it.
  await seed(company, (trx) =>
    trx
      .insertInto("externalIntegrationMapping")
      .values({
        entityType: "methodMaterial",
        entityId: lineId,
        integration: ONSHAPE,
        metadata: { makeMethodId },
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  const ctx = as.employee({ "parts.parts": "all" });
  // A push consumes its plan, so each push stores the same review again.
  const push = async () => {
    const stored = await createPanelPlan({
      companyId: company.companyId,
      userId: USER,
      plan: assemblyPlan(company)
    });
    const reply = unwrap(
      await pushOnshapeAssembly(ctx, { planId: stored!.planId })
    );
    const { summary } = reply.body as {
      summary: {
        linesWritten: number;
        linesUnchanged: number;
        errors: string[];
      };
    };
    return {
      status: reply.status,
      linesWritten: summary.linesWritten,
      linesUnchanged: summary.linesUnchanged,
      errors: summary.errors
    };
  };

  expect(await push()).toEqual({
    status: 200,
    linesWritten: 1,
    linesUnchanged: 0,
    errors: []
  });
  expect(await lineOf(company, lineId)).toEqual({
    quantity: 3,
    partsPerUnit: null
  });

  expect(await push()).toEqual({
    status: 200,
    linesWritten: 0,
    linesUnchanged: 1,
    errors: []
  });
});

// After a push, someone enters 1 part per unit in Carbon: quantity 1, the
// same as Onshape's. The count still holds the line's quantity, so the next
// push writes the line and clears it rather than calling it unchanged.
test("a push whose quantity matches a line with parts per unit still drops parts per unit", async ({
  as,
  company
}) => {
  const { makeMethodId, lineId } = await lineWithPartsPerUnit(company, 1);
  await seed(company, (trx) =>
    trx
      .insertInto("externalIntegrationMapping")
      .values({
        entityType: "methodMaterial",
        entityId: lineId,
        integration: ONSHAPE,
        metadata: { makeMethodId },
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  const ctx = as.employee({ "parts.parts": "all" });
  const push = async () => {
    const stored = await createPanelPlan({
      companyId: company.companyId,
      userId: USER,
      plan: assemblyPlan(company, 1)
    });
    const reply = unwrap(
      await pushOnshapeAssembly(ctx, { planId: stored!.planId })
    );
    const { summary } = reply.body as {
      summary: {
        linesWritten: number;
        linesUnchanged: number;
        errors: string[];
      };
    };
    return {
      status: reply.status,
      linesWritten: summary.linesWritten,
      linesUnchanged: summary.linesUnchanged,
      errors: summary.errors
    };
  };
  await push();
  await seed(company, (trx) =>
    trx
      .updateTable("methodMaterial")
      .set({ partsPerUnit: 1 })
      .where("id", "=", lineId)
      .where("companyId", "=", company.companyId)
      .execute()
  );

  expect(await push()).toEqual({
    status: 200,
    linesWritten: 1,
    linesUnchanged: 0,
    errors: []
  });
  expect(await lineOf(company, lineId)).toEqual({
    quantity: 1,
    partsPerUnit: null
  });
});
