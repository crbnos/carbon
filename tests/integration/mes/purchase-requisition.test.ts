// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { requestPurchaseForMaterialRequest } from "@mes/services/purchase-requisition.server";
import { type Company, USER, unwrap } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";

/** A material request at the company's location; open and naming its part unless told otherwise. */
async function materialRequest(
  company: Company,
  over: {
    itemId?: string | null;
    status?: "Open" | "Cancelled";
  } = {}
) {
  const { id } = await company.db
    .insertInto("materialRequest")
    .values({
      companyId: company.companyId,
      locationId: company.locationId,
      itemId: over.itemId === undefined ? company.partId : over.itemId,
      status: over.status ?? "Open",
      quantity: 2,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return id;
}

const ask = (company: Company, materialRequestId: string) =>
  requestPurchaseForMaterialRequest(company.db, {
    companyId: company.companyId,
    userId: USER,
    materialRequestId
  });

// The line feeder asks purchasing for a part it has none of: once per request,
// and never for a request that is closed or names nothing to buy.
describe("asking purchasing for a material request's part", () => {
  test("makes one requisition, and asking again answers with it", async ({
    company
  }) => {
    const requestId = await materialRequest(company);

    const first = unwrap(await ask(company, requestId));
    const again = unwrap(await ask(company, requestId));

    expect({ first: first.created, again }).toEqual({
      first: true,
      again: { id: first.id, created: false }
    });
    const requisitions = await company.db
      .selectFrom("purchaseRequisition")
      .select(["id", "itemId", "quantity", "status"])
      .where("materialRequestId", "=", requestId)
      .where("companyId", "=", company.companyId)
      .execute();
    expect(
      requisitions.map((r) => ({ ...r, quantity: Number(r.quantity) }))
    ).toEqual([
      { id: first.id, itemId: company.partId, quantity: 2, status: "Open" }
    ]);
  });

  test.for([
    {
      title: "a request that is not there is not found",
      request: () => "no-such-request",
      refusal: { _tag: "NotFound", message: "Material request not found" }
    },
    {
      title: "a cancelled request is refused as closed",
      request: (company: Company) =>
        materialRequest(company, { status: "Cancelled" }),
      refusal: { _tag: "Rule", message: "This request is already closed" }
    },
    {
      title: "a request that names no part is refused",
      request: (company: Company) => materialRequest(company, { itemId: null }),
      refusal: { _tag: "Rule", message: "This request names no part to buy" }
    }
  ])("$title", async ({ request, refusal }, { company }) => {
    const asked = await ask(company, await request(company));

    expect(asked.isErr() && asked.error).toMatchObject(refusal);
  });
});
