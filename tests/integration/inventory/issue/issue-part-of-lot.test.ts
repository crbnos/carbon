// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Issuing part of a lot splits it: the lot stays in its bin with what is left,
// and the part used is a new lot, split from it, that is Consumed. Both the
// genealogy and the stock name the new lot, so neither counts the part twice.

import { type Company, USER } from "@tests/helpers/company";
import { lotsOf, seedLot, trackedActivities } from "@tests/helpers/lot-stock";
import {
  createBin,
  createTrackedMaterialJob,
  issueLot
} from "@tests/helpers/picking";
import { expect, test } from "@tests/helpers/test";

/** A job that needs 6 of a batch part, and a lot of 6 of it at lineside. */
async function linesideLot(company: Company) {
  const job = await createTrackedMaterialJob(company, "Batch", { material: 6 });
  const lineside = await createBin(company, "lineside");
  const lotId = `${company.prefix}-lot`;
  await seedLot(company.db, {
    id: lotId,
    readableId: "LOT-1",
    itemId: company.partId,
    companyId: company.companyId,
    createdBy: USER,
    stock: [
      { locationId: company.locationId, storageUnitId: lineside, quantity: 6 }
    ]
  });
  return { ...job, lineside, lotId };
}

const lots = (company: Company) =>
  lotsOf(company.db, company.companyId, company.partId);

async function quantityIssued(company: Company, materialId: string) {
  const material = await company.db
    .selectFrom("jobMaterial")
    .select("quantityIssued")
    .where("id", "=", materialId)
    .executeTakeFirstOrThrow();
  return Number(material.quantityIssued);
}

test("issuing part of a lot consumes a new lot split from it, in the bin of the lot", async ({
  company
}) => {
  const job = await linesideLot(company);

  const unitId = await issueLot(company, job, job.lotId, 2);

  const [, consumed] = await lots(company);
  expect(await lots(company)).toEqual([
    {
      id: job.lotId,
      quantity: 4,
      status: "Available",
      splitFrom: null,
      stock: { [job.lineside]: 4 }
    },
    {
      id: consumed!.id,
      quantity: 2,
      status: "Consumed",
      splitFrom: job.lotId,
      stock: {}
    }
  ]);
  expect(
    await trackedActivities(company.db, company.companyId, ["Split"])
  ).toEqual([
    {
      type: "Split",
      inputs: { [job.lotId]: 2 },
      outputs: { [consumed!.id]: 2 }
    }
  ]);
  expect(
    await trackedActivities(company.db, company.companyId, ["Consume"])
  ).toEqual([
    {
      type: "Consume",
      inputs: { [consumed!.id]: 2 },
      outputs: { [unitId]: 1 }
    }
  ]);
  const consumption = await company.db
    .selectFrom("itemLedger")
    .select(["trackedEntityId", "storageUnitId", "quantity"])
    .where("entryType", "=", "Consumption")
    .where("companyId", "=", company.companyId)
    .execute();
  expect(
    consumption.map((row) => ({ ...row, quantity: Number(row.quantity) }))
  ).toEqual([
    {
      trackedEntityId: consumed!.id,
      storageUnitId: job.lineside,
      quantity: -2
    }
  ]);
  expect(await quantityIssued(company, job.materialId)).toBe(2);
});

test("issuing the rest of a lot consumes the lot itself", async ({
  company
}) => {
  const job = await linesideLot(company);
  await issueLot(company, job, job.lotId, 2);

  const unitId = await issueLot(company, job, job.lotId, 4);

  const [rest, ...others] = await lots(company);
  expect(rest).toEqual({
    id: job.lotId,
    quantity: 4,
    status: "Consumed",
    splitFrom: null,
    stock: {}
  });
  expect(others).toHaveLength(1);
  expect(
    (await trackedActivities(company.db, company.companyId, ["Consume"])).at(-1)
  ).toEqual({
    type: "Consume",
    inputs: { [job.lotId]: 4 },
    outputs: { [unitId]: 1 }
  });
  expect(await quantityIssued(company, job.materialId)).toBe(6);
});
