// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { handlesOf } from "@tests/helpers/handles";
import { createProjectCompany } from "@tests/helpers/project";
import { expect, test } from "@tests/helpers/test";
import { postStockMovementCorrection } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

type Ctx = Parameters<typeof handlesOf>[0];

const correctStockMovement = (
  ctx: Ctx,
  input: Parameters<typeof postStockMovementCorrection>[1]
) =>
  invokePosting(
    handlesOf(ctx),
    "correct-stock-movement",
    input,
    postStockMovementCorrection
  );

// Project stock (Projects Phase 2a): a correction copies the stripe of the
// movement it corrects, so its ledger row and its cost relief stay in the
// project's stock.
test("a correction of a project stock movement stays in the project's stripe", async ({
  db
}) => {
  const company = await createProjectCompany(db);
  await company.enableProjectStock();
  // 10 in common stock at 10.00, then 4 in the project's stock at 12.00.
  const { itemId, locationId } = await company.addStockedItem("striped", {
    quantity: 10,
    unitCost: 10
  });
  const striped = await company.addStripeStock({
    itemId,
    locationId,
    projectId: company.projectId,
    quantity: 4,
    unitCost: 12,
    postingDate: "2026-02-01"
  });

  // The movement should have been 3, not 4.
  const result = await correctStockMovement(company.ctx, {
    itemLedgerId: striped.itemLedgerId,
    correctedQuantity: 3
  });
  expect(result.error).toBeNull();

  const correction = await db
    .selectFrom("itemLedger")
    .select(["quantity", "projectId"])
    .where("correctionOfItemLedgerId", "=", striped.itemLedgerId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(Number(correction.quantity)).toEqual(-1);
  expect(correction.projectId).toEqual(company.projectId);

  // The relief comes from the project's layer at 12.00, not the older
  // common layer at 10.00, and the relief row carries the stripe.
  const relief = await db
    .selectFrom("costLedger")
    .select(["cost", "projectId"])
    .where("companyId", "=", company.companyId)
    .where("itemId", "=", itemId)
    .where("quantity", "<", 0)
    .executeTakeFirstOrThrow();
  expect(Number(relief.cost)).toEqual(-12);
  expect(relief.projectId).toEqual(company.projectId);
  const projectLayer = await db
    .selectFrom("costLedger")
    .select("remainingQuantity")
    .where("id", "=", striped.costLedgerId)
    .executeTakeFirstOrThrow();
  expect(Number(projectLayer.remainingQuantity)).toEqual(3);

  const stock = await db
    .selectFrom("itemStockQuantities")
    .select(["projectId", "quantityOnHand"])
    .where("itemId", "=", itemId)
    .where("companyId", "=", company.companyId)
    .orderBy("projectId")
    .execute();
  expect(
    stock.map((row) => [row.projectId, Number(row.quantityOnHand)])
  ).toEqual([
    ["", 10],
    [company.projectId, 3]
  ]);
});
