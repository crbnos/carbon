// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A New Part creates an item, so it needs Create on that item type's page as well as on
// Change Notices, refused before anything is written.
import { type Company, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import * as items from "~/modules/items/items.server";

/** A change notice in the company, open for affected items. */
async function openNotice(company: Company) {
  const id = `${company.prefix}-co`;
  await seed(company, (trx) =>
    trx
      .insertInto("changeOrder")
      .values({
        id,
        changeOrderId: `${company.prefix}-CN`,
        name: "New parts",
        status: "Start",
        openDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

const newPart = (
  changeNoticeId: string,
  readableId: string,
  itemType: "Part" | "Tool"
) => ({
  changeNoticeId,
  changeType: "New Part" as const,
  newPart: {
    readableId,
    name: `New ${itemType}`,
    itemType,
    replenishmentSystem: "Make" as const
  }
});

const itemsNamed = async (company: Company, readableId: string) =>
  (
    await company.db
      .selectFrom("item")
      .select(["type"])
      .where("readableId", "=", readableId)
      .where("companyId", "=", company.companyId)
      .execute()
  ).map((row) => row.type);

describe("addChangeNoticeAffectedItem with a New Part", () => {
  test("refuses a Change Notices user without the Parts page and creates nothing", async ({
    as,
    company
  }) => {
    const notice = await openNotice(company);
    const readableId = `${company.prefix}-NP-PART`;
    const result = await items.addChangeNoticeAffectedItem(
      as.employee({ "parts.changeNotices": "all" }),
      newPart(notice, readableId, "Part")
    );

    expect(result.error?.category).toBe("forbidden");
    expect(result.error?.reason).toEqual({
      code: "needsAccess",
      values: {
        pages: [{ page: "parts.parts", level: "Create" }],
        match: "all"
      }
    });
    expect(await itemsNamed(company, readableId)).toEqual([]);
  });

  test("creates the item for a user with Create on its type's page", async ({
    as,
    company
  }) => {
    const notice = await openNotice(company);
    const readableId = `${company.prefix}-NP-TOOL`;
    const result = await items.addChangeNoticeAffectedItem(
      as.employee({ "parts.changeNotices": "all", "parts.tools": "all" }),
      newPart(notice, readableId, "Tool")
    );

    expect(result.error).toBeNull();
    expect(await itemsNamed(company, readableId)).toEqual(["Tool"]);
  });
});
