// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A write that replaces an item method's rows from elsewhere (a job's or a
// quote's Save Method, a CAD sync, an item's sourcing) takes the version only
// where a commit could change it: a Draft, not waiting on its release.

import { type Company, createJob, seed, USER } from "@tests/helpers/company";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import * as items from "~/modules/items/items.server";
import { insertMethodReleaseRequest } from "~/modules/items/items.service";
import * as production from "~/modules/production/production.server";
import { getMethod } from "~/modules/production/production.service";
import * as sales from "~/modules/sales/sales.server";
import { loadMethodWriteRefusals } from "~/modules/settings/settings.service";

const ALL_PARTS = {
  billOfMaterial: true,
  billOfProcess: true,
  parameters: true,
  tools: true,
  steps: true,
  workInstructions: true
};

const RELEASE_PENDING = {
  category: "rule",
  message:
    "This version is waiting for release approval. Withdraw the request to change it."
};

const ACTIVE = {
  category: "rule",
  message: "An Active or Archived version does not change: make a new version"
};

/** The make method the item's insert made: its first version. */
const methodOf = async (company: Company, itemId: string) =>
  (
    await company.db
      .selectFrom("makeMethod")
      .select("id")
      .where("itemId", "=", itemId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).id;

/** Ask for the version's release, as `requestMethodRelease` does. */
const requestRelease = (company: Company, makeMethodId: string) =>
  company.db.transaction().execute((tx) =>
    insertMethodReleaseRequest(tx, {
      makeMethodId,
      note: "Ready",
      userId: USER,
      companyId: company.companyId
    })
  );

/** A made item of its own, with its first make method. */
async function madeItem(company: Company, key: string) {
  const id = `${company.prefix}-${key}`;
  await seed(company, (trx) =>
    trx
      .insertInto("item")
      .values({
        id,
        readableId: `${company.prefix}-${key.toUpperCase()}`,
        name: key,
        type: "Part",
        itemTrackingType: "Inventory",
        replenishmentSystem: "Make",
        unitOfMeasureCode: "EA",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return { id, makeMethodId: await methodOf(company, id) };
}

const activate = (company: Company, makeMethodId: string) =>
  company.db
    .updateTable("makeMethod")
    .set({ status: "Active" })
    .where("id", "=", makeMethodId)
    .where("companyId", "=", company.companyId)
    .execute();

const operationsOf = async (company: Company, makeMethodId: string) =>
  (
    await company.db
      .selectFrom("methodOperation")
      .select("description")
      .where("makeMethodId", "=", makeMethodId)
      .where("companyId", "=", company.companyId)
      .orderBy("description")
      .execute()
  ).map((operation) => operation.description);

test("a job's method saves into no Draft waiting on its release", async ({
  as,
  company
}) => {
  const target = await methodOf(company, company.assemblyId);
  const { jobId } = await createJob(company, "held");
  await requestRelease(company, target);
  const before = await operationsOf(company, target);

  const job = await production.upsertMakeMethodFromJob(as.system(), {
    sourceId: jobId,
    targetId: target
  });
  const subAssembly = await production.upsertMakeMethodFromJobMethod(
    as.system(),
    { sourceId: jobId, targetId: target }
  );
  // Past the operation's check, the save reads the request again under the
  // version's row lock.
  const direct = getMethod(as.system(), {
    type: "jobToItem",
    sourceId: jobId,
    targetId: target,
    parts: ALL_PARTS
  });

  expect(job).toBeRefused(RELEASE_PENDING);
  expect(subAssembly).toBeRefused(RELEASE_PENDING);
  await expect(direct).rejects.toMatchObject({
    message: RELEASE_PENDING.message,
    error: "release_pending"
  });
  expect(await operationsOf(company, target)).toEqual(before);
});

test("a job's method saves into no Active version", async ({ as, company }) => {
  const { makeMethodId } = await madeItem(company, "released");
  await activate(company, makeMethodId);
  const { jobId } = await createJob(company, "active");

  const job = await production.upsertMakeMethodFromJob(as.system(), {
    sourceId: jobId,
    targetId: makeMethodId
  });

  expect(job).toBeRefused(ACTIVE);
  expect(await operationsOf(company, makeMethodId)).toEqual([]);
});

test("a quote's method saves into no Active version and no Draft waiting on its release", async ({
  as,
  company
}) => {
  const active = await madeItem(company, "quoted-active");
  await activate(company, active.makeMethodId);
  const pending = await madeItem(company, "quoted-pending");
  await requestRelease(company, pending.makeMethodId);
  // No quote is read: the target is refused first.
  const source = { quoteId: "no-quote", quoteLineId: "no-line" };

  const lineIntoActive = await sales.upsertMakeMethodFromQuoteLine(
    as.system(),
    { ...source, itemId: active.makeMethodId }
  );
  // An item target writes into its Active version.
  const lineIntoItem = await sales.upsertMakeMethodFromQuoteLine(as.system(), {
    ...source,
    itemId: active.id
  });
  const lineIntoPending = await sales.upsertMakeMethodFromQuoteLine(
    as.system(),
    { ...source, itemId: pending.makeMethodId }
  );
  const methodIntoActive = await sales.upsertMakeMethodFromQuoteMethod(
    as.system(),
    { sourceId: "no-method", targetId: active.makeMethodId }
  );
  const methodIntoPending = await sales.upsertMakeMethodFromQuoteMethod(
    as.system(),
    { sourceId: "no-method", targetId: pending.makeMethodId }
  );

  expect(lineIntoActive).toBeRefused(ACTIVE);
  expect(lineIntoItem).toBeRefused(ACTIVE);
  expect(lineIntoPending).toBeRefused(RELEASE_PENDING);
  expect(methodIntoActive).toBeRefused(ACTIVE);
  expect(methodIntoPending).toBeRefused(RELEASE_PENDING);
});

test("a CAD sync writes no Draft waiting on its release", async ({
  company
}) => {
  const pending = await madeItem(company, "cad-pending");
  const open = await madeItem(company, "cad-open");
  await requestRelease(company, pending.makeMethodId);

  const refusals = await loadMethodWriteRefusals(
    getTestServiceRoleClient(),
    company.db,
    company.companyId,
    [pending, open].map(({ id, makeMethodId }) => ({
      itemId: id,
      method: { id: makeMethodId, status: "Draft", changeOrderId: null },
      revisionStatus: "Design" as const
    }))
  );

  expect(Object.fromEntries(refusals)).toEqual({
    [pending.id]:
      "its make method is waiting for release approval. Withdraw the request to change it."
  });
});

test("an item's sourcing reaches its lines on a Draft, and none on an Active version or a Draft waiting on its release", async ({
  as,
  company
}) => {
  const open = await madeItem(company, "uses-open");
  const pending = await madeItem(company, "uses-pending");
  const active = await madeItem(company, "uses-active");
  const methods = [open, pending, active].map((item) => item.makeMethodId);
  await seed(company, (trx) =>
    trx
      .insertInto("methodMaterial")
      .values(
        methods.map((makeMethodId) => ({
          makeMethodId,
          itemId: company.partId,
          itemType: "Part" as const,
          methodType: "Pull from Inventory" as const,
          quantity: 1,
          unitOfMeasureCode: "EA",
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute()
  );
  await requestRelease(company, pending.makeMethodId);
  await activate(company, active.makeMethodId);

  const result = await items.setItemSourcing(as.system(), {
    ids: [company.partId],
    defaultMethodType: "Purchase to Order"
  });

  expect(result).toBeOk();
  const lines = await company.db
    .selectFrom("methodMaterial")
    .select(["makeMethodId", "methodType"])
    .where("makeMethodId", "in", methods)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(
    Object.fromEntries(
      lines.map((line) => [line.makeMethodId, line.methodType])
    )
  ).toEqual({
    [open.makeMethodId]: "Purchase to Order",
    [pending.makeMethodId]: "Pull from Inventory",
    [active.makeMethodId]: "Pull from Inventory"
  });
});
