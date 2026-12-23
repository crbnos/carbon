// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A change notice's drafts go with it. A new part another draft's bill of
// material uses goes only when that draft does.

import type { callersOf } from "@tests/helpers/callers";
import { type Company, unwrap, USER, seedBatch } from "@tests/helpers/company";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import * as items from "~/modules/items/items.server";
import { createChangeNoticeDraftMethod } from "~/modules/items/items.service";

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
  await seedBatch(company, (trx) =>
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
    )!;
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

    expect(result).toBeOk();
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

    expect(result).toBeRefused({ category: "conflict" });
    expect(await left()).toEqual(before);
  }
);

test.for(["Version", "Replacement Part"] as const)(
  "a Revision is not switched to a %s while another method uses its draft",
  async (changeType, { as, company }) => {
    const { assembly, left } = await noticeWithNewPart(company, as, "Revision");
    const usedBy = await company.db
      .selectFrom("makeMethod")
      .select("id")
      .where("itemId", "=", company.partId)
      .executeTakeFirstOrThrow();
    const use = unwrap(
      await items.createMethodMaterial(as.system(), {
        makeMethodId: usedBy.id,
        order: 1,
        itemType: "Part",
        methodType: "Pull from Inventory",
        sourcingType: "Specified",
        itemId: assembly.newItemId!,
        quantity: 1,
        unitOfMeasureCode: "EA"
      })
    );
    const affected = () =>
      company.db
        .selectFrom("changeOrderAffectedItem")
        .select(["changeType", "newItemId", "draftMakeMethodId"])
        .where("id", "=", assembly.id)
        .executeTakeFirstOrThrow();
    const before = { left: await left(), affected: await affected() };

    const change = () =>
      items.updateChangeNoticeAffectedItemChangeType(as.system(), {
        id: assembly.id,
        changeType
      });

    expect(await change()).toBeRefused({ category: "conflict" });
    expect({ left: await left(), affected: await affected() }).toEqual(before);

    // The refusal leaves nothing in the way once the draft is free.
    unwrap(await items.deleteMethodMaterial(as.system(), { id: use.id }));
    expect(await change()).toBeOk();
    expect((await affected()).changeType).toBe(changeType);
  }
);

test("switching a Revision to a Version replaces its draft", async ({
  as,
  company
}) => {
  const { assembly, left } = await noticeWithNewPart(company, as, "Revision");

  unwrap(
    await items.updateChangeNoticeAffectedItemChangeType(as.system(), {
      id: assembly.id,
      changeType: "Version"
    })
  );

  const affected = await company.db
    .selectFrom("changeOrderAffectedItem")
    .innerJoin(
      "makeMethod",
      "makeMethod.id",
      "changeOrderAffectedItem.draftMakeMethodId"
    )
    .select(["changeType", "newItemId", "makeMethod.itemId as draftOf"])
    .where("changeOrderAffectedItem.id", "=", assembly.id)
    .executeTakeFirstOrThrow();
  expect(affected).toEqual({
    changeType: "Version",
    newItemId: null,
    draftOf: company.assemblyId
  });
  // The new part and its method, and the new draft: the old one went with the
  // use of the new part on it.
  expect(await left()).toEqual({
    notice: 1,
    affected: 2,
    draftItems: 1,
    draftMethods: 2,
    usesOfNewPart: 0
  });
});

test("a new part removed from its change notice can be added again", async ({
  as,
  company
}) => {
  const { id, newPart, assembly } = await noticeWithNewPart(
    company,
    as,
    "Version"
  );
  for (const affected of [assembly, newPart]) {
    unwrap(
      await items.removeChangeNoticeAffectedItem(as.system(), {
        id: affected.id
      })
    );
  }

  const result = await items.addChangeNoticeAffectedItem(as.system(), {
    changeNoticeId: id,
    changeType: "New Part",
    newPart: {
      readableId: `${company.prefix}-NEW`,
      name: "New bracket",
      itemType: "Part",
      replenishmentSystem: "Buy"
    }
  });

  expect(result).toBeOk();
});

test("a switch is refused when the item has another draft of the type it read", async ({
  as,
  client,
  company,
  connect
}) => {
  const { id, assembly, left } = await noticeWithNewPart(
    company,
    as,
    "Revision"
  );
  // What switches away and back would leave: a Revision with another draft.
  const created = await createChangeNoticeDraftMethod(client, company.db, {
    changeNoticeId: id,
    itemId: company.assemblyId,
    changeType: "Revision",
    inPerson: true,
    companyId: company.companyId,
    userId: USER
  });
  expect(created.error).toBeNull();
  const current = created.data!;
  const [holder, switcher] = await Promise.all([connect(), connect()]);
  const [holderPid, switcherPid] = await Promise.all(
    [holder, switcher].map(backendPid)
  );
  const before = await left();

  let finished = false;
  const stale = await holder.transaction().execute(async (trx) => {
    await trx
      .updateTable("changeOrderAffectedItem")
      .set({
        newItemId: current.newItemId,
        draftMakeMethodId: current.draftMakeMethodId
      })
      .where("id", "=", assembly.id)
      .execute();
    const switching = items
      .updateChangeNoticeAffectedItemChangeType(as.system({ pg: switcher }), {
        id: assembly.id,
        changeType: "Version"
      })
      .finally(() => {
        finished = true;
      });
    await waitUntilBlocked(
      company.db,
      holderPid!,
      switcherPid!,
      () => finished
    );
    return { switching };
  });
  const result = await stale.switching;

  expect(result).toBeRefused({ category: "conflict" });
  expect(
    await company.db
      .selectFrom("changeOrderAffectedItem")
      .select(["changeType", "newItemId", "draftMakeMethodId"])
      .where("id", "=", assembly.id)
      .executeTakeFirstOrThrow()
  ).toEqual({
    changeType: "Revision",
    newItemId: current.newItemId,
    draftMakeMethodId: current.draftMakeMethodId
  });
  // Neither the draft it read nor the current one, and not its own.
  expect(await left()).toEqual(before);
});

// The notice made the draft and releases it: only removing the item from the
// notice discards it.
test("a draft its change notice owns is not discarded from the method", async ({
  company,
  as
}) => {
  const notice = await noticeWithNewPart(company, as, "Version");

  expect(
    await items.discardMethodVersion(as.system(), {
      id: notice.assembly.draftMakeMethodId!
    })
  ).toBeRefused({
    category: "rule",
    message:
      "A change notice owns this draft. Remove it from the notice to discard it."
  });
});
