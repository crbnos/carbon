// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A reimbursement is imported from a spend provider, then a reviewer recodes
// its lines on the edit page and posts it (Save and post). The page's
// operations, on a Draft of 620 coded 500 + 120.

import { createServiceContext } from "@carbon/api/service-fn.server";
import { expectOk, expectRefusal } from "@carbon/testing/result";
import { USER } from "@tests/helpers/company";
import {
  createReimbursement,
  type Reimbursement
} from "@tests/helpers/reimbursement";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import {
  saveAndPostReimbursement,
  saveReimbursement
} from "~/modules/invoicing/invoicing.server";

const client = getTestServiceRoleClient();

function contextOf(f: Reimbursement) {
  return createServiceContext({
    actor: { type: "system", onBehalfOf: USER },
    company: { id: f.companyId, groupId: f.groupId },
    caller: client,
    system: () => client,
    pg: () => f.db,
    kv: () => {
      throw new Error("No reimbursement operation reads the cache");
    }
  });
}

/** The page's form: the header as imported, and the lines as recoded. */
function edited(f: Reimbursement, amounts: [number, number]) {
  return {
    id: f.reimbursementId,
    reimbursementDate: "2026-09-11",
    currencyCode: "USD",
    exchangeRate: 1,
    amount: 620,
    lines: [
      {
        id: f.lineId,
        accountId: f.account("expense"),
        description: "Airfare",
        amount: amounts[0],
        dimensions: []
      },
      {
        id: f.secondLineId,
        accountId: f.account("expense2"),
        description: "Meals",
        amount: amounts[1],
        dimensions: []
      }
    ]
  };
}

async function state(f: Reimbursement) {
  const header = await f.db
    .selectFrom("reimbursement")
    .select(["status", "journalId"])
    .where("id", "=", f.reimbursementId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const lines = await f.db
    .selectFrom("reimbursementLine")
    .select(["accountId", "amount"])
    .where("reimbursementId", "=", f.reimbursementId)
    .where("companyId", "=", f.companyId)
    .orderBy("sequence")
    .execute();
  return {
    status: header.status,
    lines: lines.map((line) => [line.accountId, Number(line.amount)])
  };
}

test("recoded lines that sum to the amount are saved and posted as recoded", async ({
  db
}) => {
  const reimbursement = await createReimbursement(db);

  const result = await saveAndPostReimbursement(
    contextOf(reimbursement),
    edited(reimbursement, [300, 320])
  );

  expectOk(result);
  expect(await state(reimbursement)).toEqual({
    status: "Posted",
    lines: [
      [reimbursement.account("expense"), 300],
      [reimbursement.account("expense2"), 320]
    ]
  });
  const { journalId } = await db
    .selectFrom("reimbursement")
    .select("journalId")
    .where("id", "=", reimbursement.reimbursementId)
    .where("companyId", "=", reimbursement.companyId)
    .executeTakeFirstOrThrow();
  const journal = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("journalId", "=", journalId)
    .where("companyId", "=", reimbursement.companyId)
    .execute();
  // Debit each recoded line; credit the employee payable the whole 620.
  expect(
    Object.fromEntries(
      journal.map((line) => [line.accountId, Number(line.amount)])
    )
  ).toEqual({
    [reimbursement.account("expense")]: 300,
    [reimbursement.account("expense2")]: 320,
    [reimbursement.account("payable")]: 620
  });
});

test("recoded lines that do not sum to the amount are refused, and nothing is saved", async ({
  db
}) => {
  const reimbursement = await createReimbursement(db);

  const result = await saveAndPostReimbursement(
    contextOf(reimbursement),
    edited(reimbursement, [300, 150])
  );

  expect(expectRefusal(result).message).toBe(
    "The coding lines must sum to the reimbursement amount before posting"
  );
  expect(await state(reimbursement)).toEqual({
    status: "Draft",
    lines: [
      [reimbursement.account("expense"), 500],
      [reimbursement.account("expense2"), 120]
    ]
  });
});

test("a posted reimbursement's lines cannot be changed", async ({ db }) => {
  const reimbursement = await createReimbursement(db);
  await saveAndPostReimbursement(
    contextOf(reimbursement),
    edited(reimbursement, [500, 120])
  );

  const result = await saveReimbursement(
    contextOf(reimbursement),
    edited(reimbursement, [300, 320])
  );

  expect(expectRefusal(result).message).toBe(
    "A posted reimbursement cannot be edited"
  );
  expect(await state(reimbursement)).toEqual({
    status: "Posted",
    lines: [
      [reimbursement.account("expense"), 500],
      [reimbursement.account("expense2"), 120]
    ]
  });
});
