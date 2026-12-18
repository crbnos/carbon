// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { seedBatch } from "@tests/helpers/company";
import { journalHeader } from "@tests/helpers/database";
import { createProjectCompany } from "@tests/helpers/project";
import {
  createReimbursement,
  type Reimbursement
} from "@tests/helpers/reimbursement";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { postReimbursementTransaction } from "~/modules/accounting/accounting.service";

type Fixture = Reimbursement;

// The one assertion that matters most: the entry the GL actually stored
// balances. `journalEntries` derives totalDebits/totalCredits from account
// class AND amount sign, so this proves the natural-balance signs
// are right — not merely that the numbers add up.
async function assertBalancedJournal(f: Fixture, journalId: string | null) {
  const entry = await f.db
    .selectFrom("journalEntries")
    .select(["totalDebits", "totalCredits", "sourceType"])
    .where("id", "=", journalId!)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  expect(entry.sourceType).toEqual("Reimbursement");
  expect(Number(entry.totalDebits)).toEqual(Number(entry.totalCredits));
  return entry;
}

function lineByAccount(
  lines: { accountId: string | null; amount: number | string }[],
  accountId: string | null
) {
  const found = lines.find((line) => line.accountId === accountId);
  if (!found) throw new Error(`No journal line for ${accountId}`);
  return Number(found.amount);
}

async function journalLines(f: Fixture, journalId: string | null) {
  return await f.db
    .selectFrom("journalLine")
    .select([
      "id",
      "accountId",
      "amount",
      "description",
      "documentType",
      "documentId"
    ])
    .where("journalId", "=", journalId)
    .where("companyId", "=", f.companyId)
    .orderBy("id")
    .execute();
}

// ---------------------------------------------------------------------------
// AC1 — coding lines debited, employee payable credited, header flipped.
// ---------------------------------------------------------------------------

test("posting debits each coding line and credits the employee payable", async ({
  db
}) => {
  const reimbursement = await createReimbursement(db);
  const result = await postReimbursementTransaction(db, reimbursement.args);
  expect(
    await journalHeader(db, reimbursement.companyId, result.journalId)
  ).toEqual({ sourceType: "Reimbursement", status: "Posted" });

  const journals = await db
    .selectFrom("journal")
    .select(["id"])
    .where("companyId", "=", reimbursement.companyId)
    .where("sourceType", "=", "Reimbursement")
    .execute();
  expect(journals.length).toEqual(1);

  const lines = await journalLines(reimbursement, result.journalId);
  expect(lines.length).toEqual(3);
  expect(lineByAccount(lines, reimbursement.account("expense"))).toEqual(500);
  expect(lineByAccount(lines, reimbursement.account("expense2"))).toEqual(120);
  // A POSITIVE amount on a Liability account is a CREDIT.
  expect(lineByAccount(lines, reimbursement.account("payable"))).toEqual(620);
  expect(
    lines.every(
      (line) =>
        line.documentType === "Reimbursement" &&
        line.documentId === reimbursement.reimbursementId
    )
  ).toEqual(true);
  await assertBalancedJournal(reimbursement, result.journalId);

  const header = await db
    .selectFrom("reimbursement")
    .select(["status", "journalId", "payableAccountId", "postedBy", "postedAt"])
    .where("id", "=", reimbursement.reimbursementId)
    .where("companyId", "=", reimbursement.companyId)
    .executeTakeFirstOrThrow();
  expect(header.status).toEqual("Posted");
  expect(header.journalId).toEqual(result.journalId);
  expect(header.payableAccountId).toEqual(reimbursement.account("payable"));
  expect(header.postedBy).toEqual("system");
  expect(header.postedAt !== null).toEqual(true);

  // Re-posting returns the stored journal id and writes nothing new.
  const second = await postReimbursementTransaction(db, reimbursement.args);
  expect(second).toEqual(result);
  expect(
    (
      await db
        .selectFrom("journal")
        .select("id")
        .where("companyId", "=", reimbursement.companyId)
        .where("sourceType", "=", "Reimbursement")
        .execute()
    ).length
  ).toEqual(1);
});

// ---------------------------------------------------------------------------
// AC2 — the AP trade fallback, and the refusal when neither default is set.
// ---------------------------------------------------------------------------

test("an unset employee payable default falls back to the AP trade account", async ({
  db
}) => {
  const reimbursement = await createReimbursement(db);
  await db
    .updateTable("accountDefault")
    .set({
      employeeReimbursementsPayableAccount: null
    })
    .where("companyId", "=", reimbursement.companyId)
    .execute();

  const result = await postReimbursementTransaction(db, reimbursement.args);
  expect(
    await journalHeader(db, reimbursement.companyId, result.journalId)
  ).toEqual({ sourceType: "Reimbursement", status: "Posted" });
  const lines = await journalLines(reimbursement, result.journalId);
  expect(lines.length).toEqual(3);
  expect(lineByAccount(lines, reimbursement.account("ap"))).toEqual(620);
  await assertBalancedJournal(reimbursement, result.journalId);

  const header = await db
    .selectFrom("reimbursement")
    .select("payableAccountId")
    .where("id", "=", reimbursement.reimbursementId)
    .where("companyId", "=", reimbursement.companyId)
    .executeTakeFirstOrThrow();
  expect(header.payableAccountId).toEqual(reimbursement.account("ap"));
});

test("posting refuses when neither payable default is configured", async ({
  db
}) => {
  const reimbursement = await createReimbursement(db);
  await db
    .deleteFrom("accountDefault")
    .where("companyId", "=", reimbursement.companyId)
    .execute();
  await expect(
    postReimbursementTransaction(db, reimbursement.args)
  ).rejects.toThrow("No employee reimbursements payable account");
  expect(
    (
      await db
        .selectFrom("reimbursement")
        .select("status")
        .where("id", "=", reimbursement.reimbursementId)
        .where("companyId", "=", reimbursement.companyId)
        .executeTakeFirstOrThrow()
    ).status
  ).toEqual("Draft");
});

test("posting refuses a payable account that is not a Liability", async ({
  db
}) => {
  const reimbursement = await createReimbursement(db);
  await db
    .updateTable("account")
    .set({ class: "Asset" })
    .where("id", "=", reimbursement.account("payable"))
    .execute();
  await expect(
    postReimbursementTransaction(db, reimbursement.args)
  ).rejects.toThrow("must be a Liability account");
  expect(
    (
      await db
        .selectFrom("reimbursement")
        .select("status")
        .where("id", "=", reimbursement.reimbursementId)
        .where("companyId", "=", reimbursement.companyId)
        .executeTakeFirstOrThrow()
    ).status
  ).toEqual("Draft");
});

// ---------------------------------------------------------------------------
// AC3 — legacy cost-center coding becomes a journalLineDimension row.
// ---------------------------------------------------------------------------

test("a legacy costCenterId writes one dimension row on its own line", async ({
  db
}) => {
  const reimbursement = await createReimbursement(db);
  const result = await postReimbursementTransaction(db, reimbursement.args);
  expect(
    await journalHeader(db, reimbursement.companyId, result.journalId)
  ).toEqual({ sourceType: "Reimbursement", status: "Posted" });
  const lines = await journalLines(reimbursement, result.journalId);
  const expenseLine = lines.find(
    (line) => line.accountId === reimbursement.account("expense")
  );
  expect(expenseLine).toMatchObject({
    documentType: "Reimbursement",
    documentId: reimbursement.reimbursementId
  });

  const dimensions = await db
    .selectFrom("journalLineDimension")
    .select(["journalLineId", "dimensionId", "valueId"])
    .where("companyId", "=", reimbursement.companyId)
    .execute();
  expect(dimensions).toEqual([
    {
      journalLineId: expenseLine!.id,
      dimensionId: reimbursement.costCenterDimensionId,
      valueId: reimbursement.costCenterId
    }
  ]);
});

test("posting refuses cost-center coding with no active Cost Center dimension", async ({
  db
}) => {
  const reimbursement = await createReimbursement(db);
  await db
    .updateTable("dimension")
    .set({ active: false })
    .where("id", "=", reimbursement.costCenterDimensionId)
    .execute();
  await expect(
    postReimbursementTransaction(db, reimbursement.args)
  ).rejects.toThrow("Company group has no active Cost Center dimension");
  expect(
    (
      await db
        .selectFrom("reimbursement")
        .select("status")
        .where("id", "=", reimbursement.reimbursementId)
        .where("companyId", "=", reimbursement.companyId)
        .executeTakeFirstOrThrow()
    ).status
  ).toEqual("Draft");
});

// ---------------------------------------------------------------------------
// The dimension union — the generic table wins a same-dimension conflict.
// ---------------------------------------------------------------------------

test("generic line dimensions win over the legacy columns and union with them", async ({
  db
}) => {
  const reimbursement = await createReimbursement(db);
  await db
    .insertInto("reimbursementLineDimension")
    .values([
      // Same dimension the legacy costCenterId names, different value: the
      // human's edit must win over what the sync wrote.
      {
        id: `${reimbursement.lineId}-generic-cc`,
        reimbursementLineId: reimbursement.lineId,
        dimensionId: reimbursement.costCenterDimensionId,
        valueId: reimbursement.otherCostCenterId,
        companyId: reimbursement.companyId
      },
      // A dimension with no legacy counterpart at all.
      {
        id: `${reimbursement.secondLineId}-generic-pj`,
        reimbursementLineId: reimbursement.secondLineId,
        dimensionId: reimbursement.projectDimensionId,
        valueId: reimbursement.projectId,
        companyId: reimbursement.companyId
      }
    ])
    .execute();

  const result = await postReimbursementTransaction(db, reimbursement.args);
  expect(
    await journalHeader(db, reimbursement.companyId, result.journalId)
  ).toEqual({ sourceType: "Reimbursement", status: "Posted" });
  const lines = await journalLines(reimbursement, result.journalId);
  const expenseLine = lines.find(
    (line) => line.accountId === reimbursement.account("expense")
  );
  const meals = lines.find(
    (line) => line.accountId === reimbursement.account("expense2")
  );
  expect(expenseLine).toMatchObject({
    documentType: "Reimbursement",
    documentId: reimbursement.reimbursementId
  });
  expect(meals).toBeDefined();

  const dimensions = await db
    .selectFrom("journalLineDimension")
    .select(["journalLineId", "dimensionId", "valueId"])
    .where("companyId", "=", reimbursement.companyId)
    .execute();

  // Exactly ONE row for the conflicted dimension, carrying the generic
  // value — not two, and not the legacy value.
  const onExpense = dimensions.filter(
    (d) => d.journalLineId === expenseLine!.id
  );
  expect(onExpense).toEqual([
    {
      journalLineId: expenseLine!.id,
      dimensionId: reimbursement.costCenterDimensionId,
      valueId: reimbursement.otherCostCenterId
    }
  ]);
  expect(dimensions.filter((d) => d.journalLineId === meals!.id)).toEqual([
    {
      journalLineId: meals!.id,
      dimensionId: reimbursement.projectDimensionId,
      valueId: reimbursement.projectId
    }
  ]);
  expect(dimensions.length).toEqual(2);
  // The payable control leg never carries line coding.
  const payable = lines.find(
    (line) => line.accountId === reimbursement.account("payable")
  );
  expect(payable).toBeDefined();
  expect(dimensions.some((d) => d.journalLineId === payable!.id)).toEqual(
    false
  );
});

test("posting refuses a generic line dimension that is not active", async ({
  db
}) => {
  const reimbursement = await createReimbursement(db);
  await db
    .insertInto("reimbursementLineDimension")
    .values({
      id: `${reimbursement.secondLineId}-generic-pj`,
      reimbursementLineId: reimbursement.secondLineId,
      dimensionId: reimbursement.projectDimensionId,
      valueId: reimbursement.projectId,
      companyId: reimbursement.companyId
    })
    .execute();
  await db
    .updateTable("dimension")
    .set({ active: false })
    .where("id", "=", reimbursement.projectDimensionId)
    .execute();

  await expect(
    postReimbursementTransaction(db, reimbursement.args)
  ).rejects.toThrow("not an active dimension in this company group");
  expect(
    (
      await db
        .selectFrom("reimbursement")
        .select("status")
        .where("id", "=", reimbursement.reimbursementId)
        .where("companyId", "=", reimbursement.companyId)
        .executeTakeFirstOrThrow()
    ).status
  ).toEqual("Draft");
});

// ---------------------------------------------------------------------------
// AC4 — void writes a mirror reversal, copies dimensions, and is idempotent.
// ---------------------------------------------------------------------------

test("void reverses the journal exactly once and copies its dimensions", async ({
  db
}) => {
  const reimbursement = await createReimbursement(db);
  const posted = await postReimbursementTransaction(db, reimbursement.args);
  expect(
    await journalHeader(db, reimbursement.companyId, posted.journalId)
  ).toEqual({ sourceType: "Reimbursement", status: "Posted" });
  const originalLines = await journalLines(reimbursement, posted.journalId);

  const voidArgs = { ...reimbursement.args, type: "void" as const };
  const voided = await postReimbursementTransaction(db, voidArgs);
  // Void leaves the header pointing at the ORIGINAL journal.
  expect(voided.journalId).toEqual(posted.journalId);

  const journals = await db
    .selectFrom("journal")
    .select(["id", "description"])
    .where("companyId", "=", reimbursement.companyId)
    .where("sourceType", "=", "Reimbursement")
    .execute();
  expect(journals.length).toEqual(2);
  const reversal = journals.find((j) => j.id !== posted.journalId);
  expect(reversal).toBeDefined();
  expect(reversal!.description!.startsWith("VOID Reimbursement")).toEqual(true);

  const reversalLines = await journalLines(reimbursement, reversal!.id);
  expect(reversalLines.length).toEqual(originalLines.length);
  for (const original of originalLines) {
    expect(lineByAccount(reversalLines, original.accountId)).toEqual(
      -Number(original.amount)
    );
  }
  await assertBalancedJournal(reimbursement, reversal!.id);

  // The cost-center dimension is carried onto the reversing line.
  const dimensions = await db
    .selectFrom("journalLineDimension")
    .select(["journalLineId", "dimensionId", "valueId"])
    .where("companyId", "=", reimbursement.companyId)
    .execute();
  expect(dimensions.length).toEqual(2);
  expect(
    dimensions.every(
      (d) =>
        d.dimensionId === reimbursement.costCenterDimensionId &&
        d.valueId === reimbursement.costCenterId
    )
  ).toEqual(true);
  const reversalLineIds = new Set(reversalLines.map((line) => line.id));
  expect(
    dimensions.filter((d) => reversalLineIds.has(d.journalLineId)).length
  ).toEqual(1);

  const header = await db
    .selectFrom("reimbursement")
    .select(["status", "journalId", "voidedBy"])
    .where("id", "=", reimbursement.reimbursementId)
    .where("companyId", "=", reimbursement.companyId)
    .executeTakeFirstOrThrow();
  expect(header.status).toEqual("Voided");
  expect(header.journalId).toEqual(posted.journalId);
  expect(header.voidedBy).toEqual("system");

  // Re-voiding returns the stored journal id without a second reversal.
  const again = await postReimbursementTransaction(db, voidArgs);
  expect(again).toEqual(voided);
  expect(
    (
      await db
        .selectFrom("journal")
        .select("id")
        .where("companyId", "=", reimbursement.companyId)
        .where("sourceType", "=", "Reimbursement")
        .execute()
    ).length
  ).toEqual(2);
});

test("a Voided reimbursement cannot be posted", async ({ db }) => {
  const reimbursement = await createReimbursement(db);
  await postReimbursementTransaction(db, reimbursement.args);
  await postReimbursementTransaction(db, {
    ...reimbursement.args,
    type: "void"
  });
  await expect(
    postReimbursementTransaction(db, reimbursement.args)
  ).rejects.toThrow("Cannot post reimbursement in status Voided");
});

// ---------------------------------------------------------------------------
// Tenancy — the record id from the URL is re-read under companyId.
// ---------------------------------------------------------------------------

test("a reimbursement belonging to another company is not found", async ({
  db
}) => {
  const reimbursementId = `shared-${crypto.randomUUID()}`;
  const left = await createReimbursement(db, { reimbursementId });
  const right = await createReimbursement(db, { reimbursementId });
  // The record id comes straight off a URL, so the id alone proves nothing
  // — the read is scoped to companyId and a company that does not hold the
  // row simply does not find it.
  await expect(
    postReimbursementTransaction(left.db, {
      ...left.args,
      companyId: `${left.companyId}-does-not-exist`
    })
  ).rejects.toThrow("Reimbursement not found");
  // Two companies holding the SAME id: posting the right one leaves the
  // left one untouched.
  await postReimbursementTransaction(right.db, right.args);
  expect(
    await left.db
      .selectFrom("reimbursement")
      .select(["status", "journalId"])
      .where("id", "=", reimbursementId)
      .where("companyId", "=", left.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Draft", journalId: null });
});

// ---------------------------------------------------------------------------
// The subledger must equal the header.
// ---------------------------------------------------------------------------

test("coding lines that do not sum to the header refuse to post", async ({
  db
}) => {
  const reimbursement = await createReimbursement(db);
  await db
    .updateTable("reimbursementLine")
    .set({ amount: 100 })
    .where("id", "=", reimbursement.secondLineId)
    .where("companyId", "=", reimbursement.companyId)
    .execute();
  await expect(
    postReimbursementTransaction(db, reimbursement.args)
  ).rejects.toThrow("does not equal header amount");
  expect(
    (
      await db
        .selectFrom("reimbursement")
        .select("status")
        .where("id", "=", reimbursement.reimbursementId)
        .where("companyId", "=", reimbursement.companyId)
        .executeTakeFirstOrThrow()
    ).status
  ).toEqual("Draft");
  expect(
    await db
      .selectFrom("journal")
      .select("id")
      .where("companyId", "=", reimbursement.companyId)
      .where("sourceType", "=", "Reimbursement")
      .execute()
  ).toEqual([]);
});

// ---------------------------------------------------------------------------
// A paid-out reimbursement cannot be voided.
// ---------------------------------------------------------------------------

test("void refuses a reimbursement that a posted payment has already settled", async ({
  db
}) => {
  const reimbursement = await createReimbursement(db);
  const posted = await postReimbursementTransaction(db, reimbursement.args);
  expect(
    await journalHeader(db, reimbursement.companyId, posted.journalId)
  ).toEqual({ sourceType: "Reimbursement", status: "Posted" });

  // The payout: a Posted payment plus the settlement that consumes the
  // reimbursement. `post-memo` refuses the same shape ("Cannot void a
  // consumed memo"); without the counterpart guard this void wrote a second
  // journal crediting the employee payable again, leaving that account
  // negative with nothing to clear it and the cash already gone.
  const paymentId = `${reimbursement.reimbursementId}-payout`;
  await seedBatch({ db }, async (trx) => {
    await trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId: `PAY-${paymentId}`,
        paymentType: "Disbursement",
        paymentDate: "2026-09-28",
        currencyCode: "USD",
        totalAmount: 100,
        bankAccount: reimbursement.account("misc"),
        status: "Posted",
        employeeId: reimbursement.employeeId,
        companyId: reimbursement.companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("invoiceSettlement")
      .values({
        paymentId,
        targetReimbursementId: reimbursement.reimbursementId,
        appliedAmount: 100,
        sourceExchangeRate: 1,
        targetExchangeRate: 1,
        appliedDate: "2026-09-28",
        companyId: reimbursement.companyId,
        createdBy: "system"
      })
      .execute();
  });

  await expect(
    postReimbursementTransaction(db, {
      ...reimbursement.args,
      type: "void"
    })
  ).rejects.toThrow("Cannot void a paid reimbursement");

  // And the refusal left no reversal behind.
  const journals = await db
    .selectFrom("journal")
    .select(["id"])
    .where("companyId", "=", reimbursement.companyId)
    .where("sourceType", "=", "Reimbursement")
    .execute();
  expect(journals.length).toEqual(1);
});

test("a line on an Expense project debits the project account and writes a ledger row", async ({
  db
}) => {
  const f = await createProjectCompany(db, { costTreatment: "Expense" });
  const reimbursementId = `${f.prefix}-reimbursement`;
  const employeeTypeId = `${f.prefix}-employee-type`;
  await seedBatch(f, async (trx) => {
    // The employee is only an FK target; its sync interceptors need
    // scaffolding a journal does not, so its inserts run with triggers off.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("employeeType")
      .values({
        id: employeeTypeId,
        name: "Employee",
        companyId: f.companyId
      })
      .execute();
    await trx
      .insertInto("employee")
      .values({
        id: "system",
        companyId: f.companyId,
        employeeTypeId,
        active: true
      })
      .execute();
    await sql`SET LOCAL session_replication_role = origin`.execute(trx);
    await trx
      .insertInto("reimbursement")
      .values({
        id: reimbursementId,
        reimbursementId: `${f.prefix}-readable`,
        employeeId: "system",
        status: "Draft",
        reimbursementDate: "2026-09-11",
        currencyCode: "USD",
        exchangeRate: 1,
        amount: 75,
        payableAccountId: f.account("payables"),
        companyId: f.companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("reimbursementLine")
      .values({
        id: `${f.prefix}-reimbursement-line`,
        reimbursementId,
        accountId: f.account("indirect"),
        projectId: f.projectId,
        projectElementId: f.elementId,
        description: "Site visit mileage",
        amount: 75,
        sequence: 0,
        companyId: f.companyId,
        createdBy: "system"
      })
      .execute();
  });

  const result = await postReimbursementTransaction(f.db, {
    type: "post",
    reimbursementId,
    companyId: f.companyId,
    userId: "system"
  });

  const lines = await f.db
    .selectFrom("journalLine")
    .select(["id", "accountId", "amount"])
    .where("journalId", "=", result.journalId!)
    .where("companyId", "=", f.companyId)
    .execute();
  const projectLine = lines.find(
    (line) => line.accountId === f.account("project-expense")
  );
  expect(Number(projectLine?.amount)).toEqual(75);
  expect(lines.some((line) => line.accountId === f.account("indirect"))).toBe(
    false
  );

  const tags = await f.db
    .selectFrom("journalLineDimension")
    .select("valueId")
    .where("companyId", "=", f.companyId)
    .where("journalLineId", "=", projectLine!.id)
    .execute();
  expect(tags.map((tag) => tag.valueId).sort()).toEqual(
    [f.elementId, f.projectId].sort()
  );

  const ledger = await f.db
    .selectFrom("projectLedger")
    .select([
      "costType",
      "documentType",
      "documentId",
      "employeeId",
      "amount",
      "journalLineId"
    ])
    .where("companyId", "=", f.companyId)
    .execute();
  expect(
    ledger.map((row) => [
      row.costType,
      row.documentType,
      row.documentId,
      row.employeeId,
      Number(row.amount),
      row.journalLineId
    ])
  ).toEqual([
    [
      "Other Direct",
      "Reimbursement",
      reimbursementId,
      "system",
      75,
      projectLine!.id
    ]
  ]);
});

test("before the cutover a reimbursement posts and voids Provisional journals with no period", async ({
  db
}) => {
  const reimbursement = await createReimbursement(db);
  await db
    .updateTable("companySettings")
    .set({ accountingCutoverDate: null })
    .where("id", "=", reimbursement.companyId)
    .execute();
  await db
    .deleteFrom("accountingPeriod")
    .where("companyId", "=", reimbursement.companyId)
    .execute();

  const posted = await postReimbursementTransaction(db, reimbursement.args);
  const voided = await postReimbursementTransaction(db, {
    ...reimbursement.args,
    type: "void"
  });
  expect(voided.journalId).toEqual(posted.journalId);

  const journals = await db
    .selectFrom("journal")
    .select(["status", "accountingPeriodId", "description"])
    .where("companyId", "=", reimbursement.companyId)
    .orderBy("journalEntryId")
    .execute();
  expect(journals.length).toEqual(2);
  expect(
    journals.every(
      (journal) =>
        journal.status === "Provisional" && journal.accountingPeriodId === null
    )
  ).toEqual(true);
  expect(journals[1]?.description?.startsWith("VOID")).toEqual(true);

  const periods = await db
    .selectFrom("accountingPeriod")
    .select("id")
    .where("companyId", "=", reimbursement.companyId)
    .execute();
  expect(periods.length).toEqual(0);

  const header = await db
    .selectFrom("reimbursement")
    .select(["status", "journalId"])
    .where("id", "=", reimbursement.reimbursementId)
    .where("companyId", "=", reimbursement.companyId)
    .executeTakeFirstOrThrow();
  expect(header).toEqual({ status: "Voided", journalId: posted.journalId });
});
