// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { sql } from "kysely";
import { type Company, seedBatch, USER } from "./company";
import { draftReceiptFromPurchaseOrder } from "./documents";

/**
 * A Frozen and an Ambient storage type, the company's part stored Frozen, an
 * Ambient bin, a storage rule "the bin's storage types include the item's"
 * of `severity` on receipts, and a Draft receipt of the part into the bin.
 */
export async function frozenPartIntoAmbientBin(
  f: Company,
  severity: "error" | "warn"
) {
  const frozen = `${f.prefix}-st-frozen`;
  const ambient = `${f.prefix}-st-ambient`;
  const bin = `${f.prefix}-bin-ambient`;
  const ruleId = `${f.prefix}-rule-storage-type`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("storageType")
      .values([
        { id: frozen, name: "Frozen", companyId: f.companyId, createdBy: USER },
        {
          id: ambient,
          name: "Ambient",
          companyId: f.companyId,
          createdBy: USER
        }
      ])
      .execute();
    await trx
      .insertInto("storageUnit")
      .values({
        id: bin,
        name: "Ambient shelf",
        locationId: f.locationId,
        storageTypeIds: [ambient],
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("itemStorage")
      .values({
        itemId: f.partId,
        storageTypeId: frozen,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("enforcementRule")
      .values({
        id: ruleId,
        companyId: f.companyId,
        family: "storage",
        name: "Store at the item's storage type",
        message: "{item.id} needs a {condition[0].name} storage unit.",
        severity,
        conditionAst: JSON.stringify({
          kind: "all",
          conditions: [
            {
              field: "storageUnit.storageTypeId",
              op: "eq",
              valueField: "item.storageTypeId"
            }
          ]
        }),
        surfaces: sql`ARRAY['receipt']::"enforcementRuleSurface"[]`,
        targetType: "item",
        appliesToAll: true,
        active: true,
        createdBy: USER
      } as never)
      .execute();
  });

  const receiptId = await draftReceiptFromPurchaseOrder(f, "storage-type");
  await f.db
    .updateTable("receiptLine")
    .set({ storageUnitId: bin })
    .where("receiptId", "=", receiptId)
    .where("companyId", "=", f.companyId)
    .execute();

  return {
    receiptId,
    ruleId,
    message: `${f.prefix}-PART needs a Frozen storage unit.`
  };
}

/** The receipt's status. */
export async function receiptStatus(f: Company, receiptId: string) {
  const { status } = await f.db
    .selectFrom("receipt")
    .select("status")
    .where("id", "=", receiptId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return status;
}
