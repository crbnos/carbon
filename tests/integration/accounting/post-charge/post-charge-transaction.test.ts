// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createCharge } from "@tests/helpers/charge";
import { seedBatch } from "@tests/helpers/company";
import { journalHeader, withRefusedWrites } from "@tests/helpers/database";
import { createProjectCompany } from "@tests/helpers/project";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { postChargeTransaction } from "~/modules/accounting/accounting.service";

test("posting creates a missing month from the stored transaction date", async ({
  db
}) => {
  const charge = await createCharge(db);
  await db
    .deleteFrom("accountingPeriod")
    .where("companyId", "=", charge.companyId)
    .execute();
  const result = await postChargeTransaction(db, charge.args);
  expect(await journalHeader(db, charge.companyId, result.journalId)).toEqual({
    sourceType: "Charge",
    status: "Posted"
  });
  const period = await db
    .selectFrom("accountingPeriod")
    .select([
      sql<string>`"startDate"::text`.as("startDate"),
      sql<string>`"endDate"::text`.as("endDate")
    ])
    .where("companyId", "=", charge.companyId)
    .executeTakeFirstOrThrow();
  expect(period).toEqual({
    startDate: "2026-09-01",
    endDate: "2026-09-30"
  });
});

test("posting shifts a locked month to the next open period", async ({
  db
}) => {
  const charge = await createCharge(db);
  await db
    .updateTable("accountingPeriod")
    .set({
      startDate: "2026-09-01",
      endDate: "2026-09-30",
      closeStatus: "Locked"
    })
    .where("companyId", "=", charge.companyId)
    .execute();
  const nextPeriod = await db
    .insertInto("accountingPeriod")
    .values({
      companyId: charge.companyId,
      startDate: "2026-10-01",
      endDate: "2026-10-31",
      fiscalYear: 2026,
      periodNumber: 10,
      closeStatus: "Open",
      status: "Inactive",
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const result = await postChargeTransaction(db, charge.args);
  expect(await journalHeader(db, charge.companyId, result.journalId)).toEqual({
    sourceType: "Charge",
    status: "Posted"
  });
  const journal = await db
    .selectFrom("journal")
    .select([
      "accountingPeriodId",
      sql<string>`"postingDate"::text`.as("postingDate")
    ])
    .where("id", "=", result.journalId)
    .executeTakeFirstOrThrow();
  expect(journal).toEqual({
    accountingPeriodId: nextPeriod.id,
    postingDate: "2026-10-01"
  });
  const header = await db
    .selectFrom("charge")
    .select(sql<string>`"postingDate"::text`.as("postingDate"))
    .where("companyId", "=", charge.companyId)
    .executeTakeFirstOrThrow();
  expect(header.postingDate).toEqual(journal.postingDate);
});

test("posting is atomic, dimension-complete, and idempotent", async ({
  db
}) => {
  const charge = await createCharge(db);
  const first = await postChargeTransaction(db, charge.args);
  const second = await postChargeTransaction(db, charge.args);
  expect(second).toEqual(first);
  expect(await journalHeader(db, charge.companyId, first.journalId)).toEqual({
    sourceType: "Charge",
    status: "Posted"
  });
  const header = await db
    .selectFrom("charge")
    .select(["status", "journalId", "postedAt", "postedBy"])
    .where("id", "=", charge.chargeId)
    .where("companyId", "=", charge.companyId)
    .executeTakeFirstOrThrow();
  expect(header.status).toEqual("Posted");
  expect(header.journalId).toEqual(first.journalId);
  expect(header.postedAt !== null).toEqual(true);
  expect(header.postedBy).toEqual("system");
  const journals = await db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", charge.companyId)
    .where("sourceType", "=", "Charge")
    .execute();
  expect(journals.length).toEqual(1);
  const journalLines = await db
    .selectFrom("journalLine")
    .select("id")
    .where("journalId", "=", first.journalId)
    .where("companyId", "=", charge.companyId)
    .execute();
  expect(journalLines.length).toEqual(2);
  const dimensions = await db
    .selectFrom("journalLineDimension")
    .select(["dimensionId", "valueId"])
    .where("companyId", "=", charge.companyId)
    .execute();
  expect(dimensions).toEqual([
    {
      dimensionId: charge.dimensionId,
      valueId: charge.costCenterId
    }
  ]);
});

test("a failure after journal creation rolls the entire post back", async ({
  db
}) => {
  const charge = await createCharge(db);
  // The charge's own Posted update is refused, after its journal is written.
  await withRefusedWrites(
    db,
    "charge",
    sql`"companyId" = ${sql.lit(charge.companyId)} AND "id" = ${sql.lit(
      charge.chargeId
    )} AND "status" = 'Posted'`,
    () =>
      expect(postChargeTransaction(db, charge.args)).rejects.toMatchObject({
        code: "44000"
      })
  );
  const header = await db
    .selectFrom("charge")
    .select(["status", "journalId"])
    .where("id", "=", charge.chargeId)
    .where("companyId", "=", charge.companyId)
    .executeTakeFirstOrThrow();
  expect(header).toEqual({ status: "Draft", journalId: null });
  expect(
    await db
      .selectFrom("journal")
      .select("id")
      .where("companyId", "=", charge.companyId)
      .where("sourceType", "=", "Charge")
      .execute()
  ).toEqual([]);
  expect(
    await db
      .selectFrom("journalLine")
      .select("id")
      .where("companyId", "=", charge.companyId)
      .where("documentType", "=", "Charge")
      .execute()
  ).toEqual([]);
});

test("posting only changes the matching company when ids overlap", async ({
  db
}) => {
  const chargeId = `shared-${crypto.randomUUID()}`;
  const left = await createCharge(db, { chargeId });
  const right = await createCharge(db, { chargeId });
  await postChargeTransaction(right.db, right.args);
  const leftHeader = await left.db
    .selectFrom("charge")
    .select(["status", "journalId"])
    .where("id", "=", chargeId)
    .where("companyId", "=", left.companyId)
    .executeTakeFirstOrThrow();
  const rightHeader = await right.db
    .selectFrom("charge")
    .select(["status", "journalId"])
    .where("id", "=", chargeId)
    .where("companyId", "=", right.companyId)
    .executeTakeFirstOrThrow();
  expect(leftHeader).toEqual({ status: "Draft", journalId: null });
  expect(rightHeader.status).toEqual("Posted");
  expect(
    await journalHeader(right.db, right.companyId, rightHeader.journalId)
  ).toEqual({
    sourceType: "Charge",
    status: "Posted"
  });
});

test("posting fails closed when company settings are missing", async ({
  db
}) => {
  const charge = await createCharge(db);
  await db
    .deleteFrom("companySettings")
    .where("id", "=", charge.companyId)
    .execute();
  await expect(postChargeTransaction(db, charge.args)).rejects.toThrow(
    "settings"
  );
  expect(
    (
      await db
        .selectFrom("charge")
        .select("status")
        .where("id", "=", charge.chargeId)
        .where("companyId", "=", charge.companyId)
        .executeTakeFirstOrThrow()
    ).status
  ).toEqual("Draft");
});

test("posting rejects an account whose class contradicts its role", async ({
  db
}) => {
  const charge = await createCharge(db);
  await db
    .updateTable("account")
    .set({ class: "Asset" })
    .where("id", "=", charge.account("card"))
    .execute();
  await expect(postChargeTransaction(db, charge.args)).rejects.toThrow(
    "account"
  );
  expect(
    (
      await db
        .selectFrom("charge")
        .select("status")
        .where("id", "=", charge.chargeId)
        .where("companyId", "=", charge.companyId)
        .executeTakeFirstOrThrow()
    ).status
  ).toEqual("Draft");
});

test("posting rejects a locked period without an open successor", async ({
  db
}) => {
  const charge = await createCharge(db);
  await db
    .updateTable("accountingPeriod")
    .set({ closeStatus: "Locked" })
    .where("companyId", "=", charge.companyId)
    .execute();
  await expect(postChargeTransaction(db, charge.args)).rejects.toThrow(
    "locked"
  );
  expect(
    (
      await db
        .selectFrom("charge")
        .select("status")
        .where("id", "=", charge.chargeId)
        .where("companyId", "=", charge.companyId)
        .executeTakeFirstOrThrow()
    ).status
  ).toEqual("Draft");
});

test("void validates provenance, reverses once, and is idempotent", async ({
  db
}) => {
  const charge = await createCharge(db);
  const posted = await postChargeTransaction(db, charge.args);
  const voidArgs = { ...charge.args, type: "void" as const };
  // PostgreSQL does not promise INSERT ... RETURNING order. Simulate a
  // driver returning the two inserted ids in reverse; explicit preallocated
  // ids must keep the CostCenter bound to the expense line regardless.
  const returningId = db
    .insertInto("journalLine")
    .returning("id")
    .toOperationNode().returning!;
  const targeted = new WeakSet<object>();
  let reversedReturning = 0;
  const reverseBulkIdResults = db.withPlugin({
    transformQuery: ({ node, queryId }) => {
      if (
        node.kind === "InsertQueryNode" &&
        node.into?.table.identifier.name === "journalLine"
      ) {
        targeted.add(queryId);
        return { ...node, returning: returningId };
      }
      return node;
    },
    async transformResult({ queryId, result }) {
      if (targeted.has(queryId) && result.rows.length > 1) {
        reversedReturning++;
        return { ...result, rows: [...result.rows].reverse() };
      }
      return result;
    }
  });
  const first = await postChargeTransaction(reverseBulkIdResults, voidArgs);
  const second = await postChargeTransaction(reverseBulkIdResults, voidArgs);
  expect(reversedReturning).toEqual(1);
  expect(first).toEqual(posted);
  expect(second).toEqual(posted);
  expect(
    (
      await db
        .selectFrom("charge")
        .select("status")
        .where("id", "=", charge.chargeId)
        .where("companyId", "=", charge.companyId)
        .executeTakeFirstOrThrow()
    ).status
  ).toEqual("Voided");
  const journals = await db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", charge.companyId)
    .where("sourceType", "=", "Charge")
    .execute();
  expect(journals.length).toEqual(2);
  const lines = await db
    .selectFrom("journalLine")
    .select("amount")
    .where("companyId", "=", charge.companyId)
    .where("documentType", "=", "Charge")
    .execute();
  expect(lines.reduce((total, line) => total + line.amount, 0)).toEqual(0);
  const dimensions = await db
    .selectFrom("journalLineDimension as dimension")
    .innerJoin("journalLine as line", (join) =>
      join
        .onRef("line.id", "=", "dimension.journalLineId")
        .onRef("line.companyId", "=", "dimension.companyId")
    )
    .innerJoin("journal", "journal.id", "line.journalId")
    .select([
      "journal.description as journalDescription",
      "line.accountId",
      "dimension.dimensionId",
      "dimension.valueId"
    ])
    .where("dimension.companyId", "=", charge.companyId)
    .orderBy("journal.description")
    .execute();
  expect(dimensions).toEqual([
    {
      journalDescription: `Charge ${charge.prefix}-readable`,
      accountId: charge.account("expense"),
      dimensionId: charge.dimensionId,
      valueId: charge.costCenterId
    },
    {
      journalDescription: `VOID Charge ${charge.prefix}-readable`,
      accountId: charge.account("expense"),
      dimensionId: charge.dimensionId,
      valueId: charge.costCenterId
    }
  ]);
});

test("void refuses a forged original journal", async ({ db }) => {
  const charge = await createCharge(db);
  const posted = await postChargeTransaction(db, charge.args);
  expect(await journalHeader(db, charge.companyId, posted.journalId)).toEqual({
    sourceType: "Charge",
    status: "Posted"
  });
  await db.transaction().execute(async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .updateTable("journal")
      .set({ sourceType: "Payment" })
      .where("id", "=", posted.journalId)
      .execute();
  });
  await expect(
    postChargeTransaction(db, {
      ...charge.args,
      type: "void"
    })
  ).rejects.toThrow("Original charge journal");
  expect(
    (
      await db
        .selectFrom("charge")
        .select("status")
        .where("id", "=", charge.chargeId)
        .where("companyId", "=", charge.companyId)
        .executeTakeFirstOrThrow()
    ).status
  ).toEqual("Posted");
});

test("a line on an Expense project debits the project account and writes a ledger row", async ({
  db
}) => {
  const f = await createProjectCompany(db, { costTreatment: "Expense" });
  const chargeId = `${f.prefix}-charge`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("charge")
      .values({
        id: chargeId,
        chargeId: `${f.prefix}-readable`,
        type: "Charge",
        status: "Draft",
        cardAccountId: f.account("payables"),
        transactionDate: "2026-09-11",
        currencyCode: "USD",
        exchangeRate: 1,
        amount: 100,
        companyId: f.companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("chargeLine")
      .values([
        {
          id: `${f.prefix}-charge-line-1`,
          chargeId,
          accountId: f.account("indirect"),
          projectId: f.projectId,
          projectElementId: f.elementId,
          description: "Test rig parts",
          amount: 60,
          sequence: 0,
          companyId: f.companyId,
          createdBy: "system"
        },
        {
          id: `${f.prefix}-charge-line-2`,
          chargeId,
          accountId: f.account("indirect"),
          description: "Office supplies",
          amount: 40,
          sequence: 1,
          companyId: f.companyId,
          createdBy: "system"
        }
      ])
      .execute();
  });

  const result = await postChargeTransaction(f.db, {
    type: "post",
    chargeId,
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
  expect(Number(projectLine?.amount)).toEqual(60);
  expect(
    lines
      .filter((line) => line.accountId === f.account("indirect"))
      .map((line) => Number(line.amount))
  ).toEqual([40]);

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
      Number(row.amount),
      row.journalLineId
    ])
  ).toEqual([["Other Direct", "Charge", chargeId, 60, projectLine!.id]]);

  await postChargeTransaction(f.db, {
    type: "void",
    chargeId,
    companyId: f.companyId,
    userId: "system"
  });
  const net = await f.db
    .selectFrom("projectLedger")
    .select((eb) => eb.fn.sum<number>("amount").as("amount"))
    .where("companyId", "=", f.companyId)
    .executeTakeFirst();
  expect(Number(net?.amount ?? 0)).toEqual(0);
});

test("before the cutover a charge posts and voids Provisional journals with no period", async ({
  db
}) => {
  const charge = await createCharge(db);
  await db
    .updateTable("companySettings")
    .set({ accountingCutoverDate: null })
    .where("id", "=", charge.companyId)
    .execute();
  await db
    .deleteFrom("accountingPeriod")
    .where("companyId", "=", charge.companyId)
    .execute();

  const posted = await postChargeTransaction(db, charge.args);
  const voided = await postChargeTransaction(db, {
    ...charge.args,
    type: "void"
  });
  expect(voided.journalId).toEqual(posted.journalId);

  const journals = await db
    .selectFrom("journal")
    .select(["status", "accountingPeriodId", "description"])
    .where("companyId", "=", charge.companyId)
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
    .where("companyId", "=", charge.companyId)
    .execute();
  expect(periods.length).toEqual(0);

  const header = await db
    .selectFrom("charge")
    .select(["status", "journalId"])
    .where("id", "=", charge.chargeId)
    .where("companyId", "=", charge.companyId)
    .executeTakeFirstOrThrow();
  expect(header).toEqual({ status: "Voided", journalId: posted.journalId });
});
