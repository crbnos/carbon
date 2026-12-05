// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Releasing a change notice: what it drafted takes effect, all of it, once.

import { expectOk, expectRefusal } from "@carbon/testing/result";
import { clientRefusingWritesTo } from "@tests/helpers/callers";
import { type Company, seed, unwrap, USER } from "@tests/helpers/company";
import { addPart, setMethod } from "@tests/helpers/method";
import { expect, test } from "@tests/helpers/test";
import {
  addChangeNoticeAffectedItem,
  setChangeNoticeStatus,
  updateChangeNoticeAffectedItemCutover
} from "~/modules/items/items.server";

type Caller = Parameters<typeof setChangeNoticeStatus>[0];
type Change = Pick<
  Parameters<typeof addChangeNoticeAffectedItem>[1],
  "itemId" | "changeType" | "newPart"
>;

const NEW_PIN = {
  changeType: "New Part",
  newPart: {
    readableId: "PIN",
    name: "Pin",
    itemType: "Part",
    replenishmentSystem: "Make"
  }
} as const satisfies Change;

/** A made frame, the active method of which takes two of the part. */
async function frame(company: Company) {
  const frameId = await addPart(company, "frame", { make: true });
  await setMethod(company, frameId, {
    operation: "Bolt",
    uses: [{ itemId: company.partId, quantity: 2 }]
  });
  return frameId;
}

/** A Draft change notice of the changes given, with the row of each. */
async function changeNotice(
  company: Company,
  caller: Caller,
  changes: Change[]
) {
  const { id } = await seed(company, (trx) =>
    trx
      .insertInto("changeOrder")
      .values({
        changeOrderId: `${company.prefix}-CN`,
        name: "Pin the frame",
        openDate: "2026-10-22",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow()
  );
  const affectedIds: string[] = [];
  for (const change of changes) {
    const added = unwrap(
      await addChangeNoticeAffectedItem(caller, {
        changeNoticeId: id,
        ...change
      })
    );
    affectedIds.push(added!.id);
  }
  const affected = await company.db
    .selectFrom("changeOrderAffectedItem")
    .select(["id", "newItemId", "draftMakeMethodId"])
    .where("changeOrderId", "=", id)
    .execute();
  return {
    id,
    affected: affectedIds.map((rowId) =>
      affected.find((row) => row.id === rowId)!
    )
  };
}

const STAGES = [
  "Draft",
  "Start",
  "Engineering Complete",
  "Implementation"
] as const;

/** Moves a Draft notice on to Implementation, stage by stage. */
async function implement(caller: Caller, id: string) {
  for (const [index, fromStatus] of STAGES.slice(0, -1).entries()) {
    unwrap(
      await setChangeNoticeStatus(caller, {
        id,
        fromStatus,
        status: STAGES[index + 1]!
      })
    );
  }
}

const release = (caller: Caller, id: string) =>
  setChangeNoticeStatus(caller, {
    id,
    fromStatus: "Implementation",
    status: "Done"
  });

/** The versions of an item's method, and what each uses. */
async function methodsOf(company: Company, itemId: string) {
  const methods = await company.db
    .selectFrom("makeMethod")
    .select(["id", "version", "status", "changeOrderId"])
    .where("itemId", "=", itemId)
    .orderBy("version")
    .execute();
  const materials = await company.db
    .selectFrom("methodMaterial")
    .select(["makeMethodId", "itemId", "quantity"])
    .where("companyId", "=", company.companyId)
    .orderBy("quantity")
    .execute();
  return methods.map(({ id, changeOrderId, ...method }) => ({
    ...method,
    held: changeOrderId !== null,
    uses: materials
      .filter((material) => material.makeMethodId === id)
      .map(({ itemId, quantity }) => ({ itemId, quantity }))
  }));
}

const isActive = async (company: Company, itemId: string) =>
  (
    await company.db
      .selectFrom("item")
      .select("active")
      .where("id", "=", itemId)
      .executeTakeFirstOrThrow()
  ).active;

const statusOf = async (company: Company, id: string) =>
  (
    await company.db
      .selectFrom("changeOrder")
      .select("status")
      .where("id", "=", id)
      .executeTakeFirstOrThrow()
  ).status;

const supersessions = (company: Company) =>
  company.db
    .selectFrom("itemSupersession")
    .select([
      "itemId",
      "successorItemId",
      "supersessionMode",
      "discontinuationDate",
      "successorEffectivityDate",
      "conversionFactor"
    ])
    .where("companyId", "=", company.companyId)
    .execute();

const atOnce = (itemId: string, successorItemId: string | null) => ({
  itemId,
  successorItemId,
  supersessionMode: "Consume First",
  discontinuationDate: null,
  successorEffectivityDate: null,
  conversionFactor: 1
});

const twoParts = (company: Company) => [
  { itemId: company.partId, quantity: 2 }
];

test("a released Version becomes the item's method, and the one before it is archived", async ({
  as,
  company
}) => {
  const frameId = await frame(company);
  const { id } = await changeNotice(company, as.system(), [
    { itemId: frameId, changeType: "Version" }
  ]);
  await implement(as.system(), id);
  expect(await methodsOf(company, frameId)).toEqual([
    { version: 1, status: "Active", held: false, uses: twoParts(company) },
    { version: 2, status: "Draft", held: true, uses: twoParts(company) }
  ]);

  const released = await release(as.system(), id);

  expectOk(released);
  expect(await statusOf(company, id)).toBe("Done");
  expect(await methodsOf(company, frameId)).toEqual([
    { version: 1, status: "Archived", held: false, uses: twoParts(company) },
    { version: 2, status: "Active", held: false, uses: twoParts(company) }
  ]);
  expect(await supersessions(company)).toEqual([]);
});

test("a New Part is put into use with the method that takes it, and supersedes nothing", async ({
  as,
  company,
  db
}) => {
  const frameId = await frame(company);
  const { id, affected } = await changeNotice(company, as.system(), [
    { itemId: frameId, changeType: "Version" },
    NEW_PIN
  ]);
  const draftId = affected[0]!.draftMakeMethodId!;
  const pinId = affected[1]!.newItemId!;
  await db
    .insertInto("methodMaterial")
    .values({
      makeMethodId: draftId,
      itemId: pinId,
      itemType: "Part",
      quantity: 6,
      unitOfMeasureCode: "EA",
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
  await implement(as.system(), id);
  expect(await isActive(company, pinId)).toBe(false);

  const released = await release(as.system(), id);

  expectOk(released);
  expect(await isActive(company, pinId)).toBe(true);
  expect(await methodsOf(company, pinId)).toEqual([
    { version: 1, status: "Active", held: false, uses: [] }
  ]);
  expect((await methodsOf(company, frameId))[1]).toEqual({
    version: 2,
    status: "Active",
    held: false,
    uses: [...twoParts(company), { itemId: pinId, quantity: 6 }]
  });
  expect(await supersessions(company)).toEqual([]);
});

test.for(["Revision", "Replacement Part"] as const)(
  "a released %s is put into use with its method, and supersedes the item it came from",
  async (changeType, { as, company }) => {
    const frameId = await frame(company);
    const { id, affected } = await changeNotice(company, as.system(), [
      { itemId: frameId, changeType }
    ]);
    const newId = affected[0]!.newItemId!;
    await implement(as.system(), id);
    expect(await isActive(company, newId)).toBe(false);
    expect(await supersessions(company)).toEqual([]);

    const released = await release(as.system(), id);

    expectOk(released);
    expect(await isActive(company, newId)).toBe(true);
    expect(await methodsOf(company, newId)).toEqual([
      { version: 1, status: "Active", held: false, uses: twoParts(company) }
    ]);
    // The item it came from is used until its stock is gone.
    expect(await isActive(company, frameId)).toBe(true);
    expect((await methodsOf(company, frameId))[0]!.status).toBe("Active");
    expect(await supersessions(company)).toEqual([atOnce(frameId, newId)]);
  }
);

test("a bought part's Revision is released too", async ({ as, company }) => {
  const { id, affected } = await changeNotice(company, as.system(), [
    { itemId: company.partId, changeType: "Revision" }
  ]);
  const newId = affected[0]!.newItemId!;
  await implement(as.system(), id);

  const released = await release(as.system(), id);

  expectOk(released);
  expect(await isActive(company, newId)).toBe(true);
  expect(await supersessions(company)).toEqual([atOnce(company.partId, newId)]);
});

test("a Revision takes over as its cutover says", async ({ as, company }) => {
  const frameId = await frame(company);
  const { id, affected } = await changeNotice(company, as.system(), [
    { itemId: frameId, changeType: "Revision" }
  ]);
  unwrap(
    await updateChangeNoticeAffectedItemCutover(as.system(), {
      id: affected[0]!.id,
      supersessionMode: "Prefer New",
      discontinuationDate: "2027-03-01",
      successorEffectivityDate: "2027-04-01"
    })
  );
  await implement(as.system(), id);

  await release(as.system(), id);

  expect(await supersessions(company)).toEqual([
    {
      itemId: frameId,
      successorItemId: affected[0]!.newItemId,
      supersessionMode: "Prefer New",
      discontinuationDate: "2027-03-01",
      successorEffectivityDate: "2027-04-01",
      conversionFactor: 1
    }
  ]);
});

test("a released notice is not released again", async ({ as, company }) => {
  const frameId = await frame(company);
  const { id, affected } = await changeNotice(company, as.system(), [
    { itemId: frameId, changeType: "Revision" }
  ]);
  const newId = affected[0]!.newItemId!;
  await implement(as.system(), id);
  await release(as.system(), id);
  const before = {
    old: await methodsOf(company, frameId),
    revision: await methodsOf(company, newId),
    supersessions: await supersessions(company)
  };

  const again = await release(as.system(), id);

  expect(expectRefusal(again).category).toBe("conflict");
  expect({
    old: await methodsOf(company, frameId),
    revision: await methodsOf(company, newId),
    supersessions: await supersessions(company)
  }).toEqual(before);
});

test("a release that fails part-way leaves the notice open, and releasing it again finishes it", async ({
  as,
  company
}) => {
  const frameId = await frame(company);
  const { id, affected } = await changeNotice(company, as.system(), [
    { itemId: frameId, changeType: "Revision" },
    NEW_PIN
  ]);
  const revisionId = affected[0]!.newItemId!;
  const pinId = affected[1]!.newItemId!;
  await implement(as.system(), id);

  const failed = await release(
    as.system({ caller: clientRefusingWritesTo("itemSupersession") }),
    id
  );

  expect(expectRefusal(failed)).toMatchObject({
    category: "internal",
    message: "Failed to apply change notice"
  });
  expect(await statusOf(company, id)).toBe("Implementation");
  expect(await supersessions(company)).toEqual([]);
  // The New Part went first and is done; the Revision is not.
  expect((await methodsOf(company, pinId))[0]!.held).toBe(false);
  expect((await methodsOf(company, revisionId))[0]!.held).toBe(true);

  const retried = await release(as.system(), id);

  expectOk(retried);
  expect(await statusOf(company, id)).toBe("Done");
  expect(await methodsOf(company, revisionId)).toEqual([
    { version: 1, status: "Active", held: false, uses: twoParts(company) }
  ]);
  expect(await methodsOf(company, pinId)).toEqual([
    { version: 1, status: "Active", held: false, uses: [] }
  ]);
  expect(await supersessions(company)).toEqual([atOnce(frameId, revisionId)]);
});

test("a notice that is not yet being implemented is not released", async ({
  as,
  company
}) => {
  const frameId = await frame(company);
  const { id } = await changeNotice(company, as.system(), [
    { itemId: frameId, changeType: "Version" }
  ]);
  const before = await methodsOf(company, frameId);

  const result = await setChangeNoticeStatus(as.system(), {
    id,
    fromStatus: "Draft",
    status: "Done"
  });

  expect(expectRefusal(result).category).toBe("conflict");
  expect(await statusOf(company, id)).toBe("Draft");
  expect(await methodsOf(company, frameId)).toEqual(before);
});

test("another company's notice is not released", async ({
  as,
  otherCompany
}) => {
  const { id } = await seed(otherCompany, (trx) =>
    trx
      .insertInto("changeOrder")
      .values({
        changeOrderId: `${otherCompany.prefix}-CN`,
        name: "Theirs",
        status: "Implementation",
        openDate: "2026-10-22",
        companyId: otherCompany.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow()
  );

  const result = await release(as.system(), id);

  expect(expectRefusal(result)).toMatchObject({
    category: "rule",
    message: "Change notice not found"
  });
  expect(await statusOf(otherCompany, id)).toBe("Implementation");
});
