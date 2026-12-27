// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The method editor shows the lock a commit enforces: it reads the commit's
// own rule (`getMethodEditability`), so a Draft its change notice owns is
// editable while the notice is in engineering and read only once the notice
// waits on its approval or is being implemented.

import { type Company, seedBatch, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import * as items from "~/modules/items/items.server";

/** The assembly's Draft, owned by a change notice in `status`; with `pending`, the notice waits on its approval. */
async function ownedDraft(
  company: Company,
  status: "Start" | "Engineering Complete" | "Implementation",
  { pending = false } = {}
) {
  const noticeId = `${company.prefix}-ECO`;
  const makeMethodId = (
    await company.db
      .selectFrom("makeMethod")
      .select("id")
      .where("itemId", "=", company.assemblyId)
      .executeTakeFirstOrThrow()
  ).id;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("changeOrder")
      .values({
        id: noticeId,
        changeOrderId: `${company.prefix}-CN`,
        name: "Notice",
        status,
        openDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("makeMethod")
      .set({ changeOrderId: noticeId })
      .where("id", "=", makeMethodId)
      .execute();
    if (pending) {
      await trx
        .insertInto("approvalRequest")
        .values({
          documentType: "changeOrder",
          documentId: noticeId,
          status: "Pending",
          requestedBy: USER,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    }
  });
  return {
    makeMethodId,
    changeNotice: {
      id: noticeId,
      readableId: `${company.prefix}-CN`,
      status
    }
  };
}

test("a Draft its change notice owns takes changes while the notice is in engineering", async ({
  as,
  company
}) => {
  const { makeMethodId, changeNotice } = await ownedDraft(company, "Start");

  const result = await items.getMethodEditability(as.system(), {
    makeMethodId
  });

  expect(result.unwrap()).toEqual({
    editable: true,
    reason: null,
    message: null,
    warning: null,
    changeNotice
  });
});

test("a Draft is read only while its change notice waits for approval at Engineering Complete", async ({
  as,
  company
}) => {
  const { makeMethodId, changeNotice } = await ownedDraft(
    company,
    "Engineering Complete",
    { pending: true }
  );

  const result = await items.getMethodEditability(as.system(), {
    makeMethodId
  });

  expect(result.unwrap()).toMatchObject({
    editable: false,
    reason: "changeNoticeApproval",
    message: expect.stringContaining("waiting for approval"),
    changeNotice
  });
});

test("a Draft takes changes at Engineering Complete while no approval is pending", async ({
  as,
  company
}) => {
  const { makeMethodId } = await ownedDraft(company, "Engineering Complete");

  const result = await items.getMethodEditability(as.system(), {
    makeMethodId
  });

  expect(result.unwrap()).toMatchObject({ editable: true, reason: null });
});

test("a Draft is read only once its change notice is in Implementation", async ({
  as,
  company
}) => {
  const { makeMethodId, changeNotice } = await ownedDraft(
    company,
    "Implementation"
  );

  const result = await items.getMethodEditability(as.system(), {
    makeMethodId
  });

  expect(result.unwrap()).toMatchObject({
    editable: false,
    reason: "changeNoticeLocked",
    changeNotice
  });
});

test("an Active version is read only and names no change notice", async ({
  as,
  company
}) => {
  const makeMethodId = (
    await company.db
      .selectFrom("makeMethod")
      .select("id")
      .where("itemId", "=", company.assemblyId)
      .executeTakeFirstOrThrow()
  ).id;
  await seedBatch(company, (trx) =>
    trx
      .updateTable("makeMethod")
      .set({ status: "Active" })
      .where("id", "=", makeMethodId)
      .execute()
  );

  const result = await items.getMethodEditability(as.system(), {
    makeMethodId
  });

  expect(result.unwrap()).toEqual({
    editable: false,
    reason: "status",
    message:
      "An Active or Archived version does not change: make a new version",
    warning: null,
    changeNotice: null
  });
});

test("a method of another company is not read", async ({
  as,
  otherCompany
}) => {
  const makeMethodId = (
    await otherCompany.db
      .selectFrom("makeMethod")
      .select("id")
      .where("itemId", "=", otherCompany.assemblyId)
      .executeTakeFirstOrThrow()
  ).id;

  const result = await items.getMethodEditability(as.system(), {
    makeMethodId
  });

  expect(result.isErr()).toBe(true);
});
