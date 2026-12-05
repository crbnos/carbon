// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

//
import { expectRefusal } from "@carbon/testing/result";
import { type Company, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import * as items from "~/modules/items/items.server";

/** A change notice in a company whose rule gates its implementation. */
async function gatedNotice(
  company: Company,
  status: "Engineering Complete" | "Implementation"
) {
  const id = `${company.prefix}-ECO`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("approvalRule")
      .values({
        documentType: "changeOrder",
        defaultApproverId: USER,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("changeOrder")
      .values({
        id,
        changeOrderId: id,
        name: "Notice",
        status,
        openDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return {
    id,
    state: async () => ({
      notice: await company.db
        .selectFrom("changeOrder")
        .select("status")
        .where("id", "=", id)
        .executeTakeFirstOrThrow(),
      requests: await company.db
        .selectFrom("approvalRequest")
        .select(["documentId", "status"])
        .where("companyId", "=", company.companyId)
        .execute()
    })
  };
}

describe("a change notice an approval rule gates", () => {
  test("is submitted instead of moved, once", async ({ as, company }) => {
    const { id, state } = await gatedNotice(company, "Engineering Complete");
    const advance = () =>
      items.setChangeNoticeStatus(
        as.employee({ "parts.changeNotices": "all" }),
        { id, fromStatus: "Engineering Complete", status: "Implementation" }
      );
    const waiting = {
      notice: { status: "Engineering Complete" },
      requests: [{ documentId: id, status: "Pending" }]
    };

    const submitted = await advance();
    expect(submitted.unwrap()).toMatchObject({ approvalRequested: true });
    expect(await state()).toEqual(waiting);

    const again = await advance();
    expect(expectRefusal(again).category).toBe("conflict");
    expect(await state()).toEqual(waiting);
  });

  test("opens no request once it has moved on", async ({ as, company }) => {
    const { id, state } = await gatedNotice(company, "Implementation");

    const result = await items.setChangeNoticeStatus(as.system(), {
      id,
      fromStatus: "Engineering Complete",
      status: "Implementation"
    });

    expect(expectRefusal(result).category).toBe("conflict");
    expect(await state()).toEqual({
      notice: { status: "Implementation" },
      requests: []
    });
  });
});
