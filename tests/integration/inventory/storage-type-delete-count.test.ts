// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The delete dialog warns how many items lose the storage type. Item storage
// is visible only to Parts viewers, so the count must not depend on what the
// person deleting may see.
import "~/modules/carbon.server";
import { USER, seedBatch } from "@tests/helpers/company";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { loader } from "~/routes/x+/inventory+/storage-types.delete.$id";

test("an inventory-only user sees how many items use the storage type", async ({
  company
}) => {
  const storageTypeId = `${company.prefix}-st-frozen`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("storageType")
      .values({
        id: storageTypeId,
        name: "Frozen",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("itemStorage")
      .values(
        [company.partId, company.assemblyId].map((itemId) => ({
          itemId,
          storageTypeId,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  const { headers } = await employeeSession(company, [
    { module: "Inventory", page: "inventory.storageTypes", level: "View" }
  ]);

  const result = await loader({
    request: new Request(
      `http://localhost/x/inventory/storage-types/delete/${storageTypeId}`,
      { headers }
    ),
    params: { id: storageTypeId },
    context: {}
  } as never);

  expect({
    name: result.storageType.name,
    itemCount: result.itemCount
  }).toEqual({ name: "Frozen", itemCount: 2 });
});
