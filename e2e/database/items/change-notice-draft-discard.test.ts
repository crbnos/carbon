// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A change notice's drafts go with it. A new part another draft's bill of
// material uses goes only when that draft does.

import type { callersOf } from "@e2e/helpers/callers";
import { type Company, seed, unwrap, USER } from "@e2e/helpers/company";
import { expect, test } from "@e2e/helpers/test";
import * as items from "~/modules/items/items.server";

type Callers = ReturnType<typeof callersOf>;

/** A change notice with a new bought part on the draft bill of material of
 *  the assembly it also changes. */
async function noticeWithNewPart(
  company: Company,
  as: Callers,
  changeType: "Version" | "Revision"
) {
  const { db, companyId, prefix, today } = company;
  const id = `${prefix}-ECO`;
  await seed(company, (trx) =>
    trx
      .insertInto("changeOrder")
      .values({
        id,
        changeOrderId: id,
        name: "Notice",
        status: "Draft",
        openDate: today,
        companyId,
        createdBy: USER
      })
      .execute()
  );
  const add = async (
    input: Parameters<typeof items.addChangeNoticeAffectedItem>[1]
  ) => {
    const { id: affectedId } = unwrap(
      await items.addChangeNoticeAffectedItem(as.system(), input)
    );
    return db
      .selectFrom("changeOrderAffectedItem")
      .select(["id", "newItemId", "draftMakeMethodId"])
      .where("id", "=", affectedId)
      .executeTakeFirstOrThrow();
  };
  const newPart = await add({
    changeNoticeId: id,
    changeType: "New Part",
    newPart: {
      readableId: `${prefix}-NEW`,
      name: "New bracket",
      itemType: "Part",
      replenishmentSystem: "Buy"
    }
  });
  const assembly = await add({
    changeNoticeId: id,
    itemId: company.assemblyId,
    changeType
  });
  unwrap(
    await items.createMethodMaterial(as.system(), {
      makeMethodId: assembly.draftMakeMethodId!,
      order: 1,
      itemType: "Part",
      methodType: "Pull from Inventory",
      sourcingType: "Specified",
      itemId: newPart.newItemId!,
      quantity: 1,
      unitOfMeasureCode: "EA"
    })
  );
  return {
    id,
    newPart,
    assembly,
    /** What is left of the notice and of what it made. */
    left: async () => ({
      notice: (
        await db
          .selectFrom("changeOrder")
          .select("id")
          .where("id", "=", id)
          .execute()
      ).length,
      affected: (
        await db
          .selectFrom("changeOrderAffectedItem")
          .select("id")
          .where("changeOrderId", "=", id)
          .execute()
      ).length,
      draftItems: (
        await db
          .selectFrom("item")
          .select("id")
          .where("changeOrderId", "=", id)
          .where("companyId", "=", companyId)
          .execute()
      ).length,
      draftMethods: (
        await db
          .selectFrom("makeMethod")
          .select("id")
          .where("changeOrderId", "=", id)
          .where("companyId", "=", companyId)
          .execute()
      ).length,
      usesOfNewPart: (
        await db
          .selectFrom("methodMaterial")
          .select("id")
          .where("itemId", "=", newPart.newItemId!)
          .where("companyId", "=", companyId)
          .execute()
      ).length
    })
  };
}

test.for(["Version", "Revision"] as const)(
  "a change notice is deleted when its new part is on the draft of a %s",
  async (changeType, { as, company }) => {
    const { id, left } = await noticeWithNewPart(company, as, changeType);

    const result = await items.deleteChangeNotice(as.system(), {
      changeNoticeId: id
    });

    expect(result.error).toBeNull();
    expect(await left()).toEqual({
      notice: 0,
      affected: 0,
      draftItems: 0,
      draftMethods: 0,
      usesOfNewPart: 0
    });
  }
);

test.for(["Version", "Revision"] as const)(
  "a new part is not removed from its change notice while the draft of a %s uses it",
  async (changeType, { as, company }) => {
    const { newPart, left } = await noticeWithNewPart(company, as, changeType);
    const before = await left();

    const result = await items.removeChangeNoticeAffectedItem(as.system(), {
      id: newPart.id
    });

    expect(result.error).not.toBeNull();
    expect(await left()).toEqual(before);
  }
);
