// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The item search a change notice's Draft uses: the notice's new part is
// inactive until the notice releases it, and only that notice may use it.

import { callersOf } from "@tests/helpers/callers";
import { type Company, unwrap, USER, seedBatch } from "@tests/helpers/company";
import { addPart } from "@tests/helpers/method";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import {
  addChangeNoticeAffectedItem,
  searchItems
} from "~/modules/items/items.server";

type Caller = Parameters<typeof searchItems>[0];

/** A Draft change notice that versions a made frame and adds a new part. */
async function noticeWithNewPart(
  company: Company,
  caller: Caller,
  suffix: string
) {
  const frameId = await addPart(company, `frame-${suffix}`, { make: true });
  const { id } = await seedBatch(company, (trx) =>
    trx
      .insertInto("changeOrder")
      .values({
        changeOrderId: `${company.prefix}-CN-${suffix}`,
        name: `Notice ${suffix}`,
        openDate: "2026-12-21",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow()
  );
  unwrap(
    await addChangeNoticeAffectedItem(caller, {
      changeNoticeId: id,
      itemId: frameId,
      changeType: "Version"
    })
  );
  const added = unwrap(
    await addChangeNoticeAffectedItem(caller, {
      changeNoticeId: id,
      changeType: "New Part",
      newPart: {
        readableId: `PIN${suffix}`,
        name: `Pin ${suffix}`,
        itemType: "Part",
        replenishmentSystem: "Make"
      }
    })
  );
  const row = await company.db
    .selectFrom("changeOrderAffectedItem")
    .innerJoin("item", "item.id", "changeOrderAffectedItem.newItemId")
    .select(["item.id", "item.readableIdWithRevision", "item.active"])
    .where("changeOrderAffectedItem.id", "=", added!.id)
    .executeTakeFirstOrThrow();
  return { id, part: row };
}

const found = async (
  caller: Caller,
  q: string,
  changeNoticeId?: string
): Promise<string[]> =>
  unwrap(await searchItems(caller, { q, changeNoticeId })).data.map(
    (item) => item.id
  );

test("a change notice's new part is found for its own Drafts only, while it is inactive", async ({
  as,
  company
}) => {
  const caller = as.system();
  const a = await noticeWithNewPart(company, caller, "A");
  const b = await noticeWithNewPart(company, caller, "B");
  const q = a.part.readableIdWithRevision!;

  expect({
    active: a.part.active,
    ownNotice: await found(caller, q, a.id),
    noNotice: await found(caller, q),
    otherNotice: await found(caller, q, b.id)
  }).toEqual({
    active: false,
    ownNotice: [a.part.id],
    noNotice: [],
    otherNotice: []
  });
});

test("another company's change notice lists none of its items", async ({
  as,
  company,
  otherCompany
}) => {
  const other = await noticeWithNewPart(
    otherCompany,
    callersOf(otherCompany, getTestServiceRoleClient()).system(),
    "X"
  );

  expect(
    await found(as.system(), other.part.readableIdWithRevision!, other.id)
  ).toEqual([]);
});
