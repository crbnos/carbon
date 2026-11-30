// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { sql } from "kysely";
import { postPaymentTransaction } from "~/modules/invoicing/invoicing.service";
import { createInvoicedCompany } from "../../../helpers/payment";
import { expect, test } from "../../../helpers/test";

test("independent concurrent invoice consumers cannot overspend one posted credit source", async ({
  connect,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const left = await connect();
  const right = await connect();
  const secondInvoiceId = await company.invoice();
  const sourceId = await company.payment({
    amount: 110,
    rate: 1,
    noApplication: true
  });
  await postPaymentTransaction(db, { ...company.args, paymentId: sourceId });
  const firstId = await company.payment({ amount: 0, rate: 1.5 });
  const secondId = await company.payment({
    amount: 0,
    rate: 1.5,
    invoiceId: secondInvoiceId
  });
  const attempts = await Promise.allSettled([
    postPaymentTransaction(left, { ...company.args, paymentId: firstId }),
    postPaymentTransaction(right, { ...company.args, paymentId: secondId })
  ]);
  expect(
    attempts.filter((attempt) => attempt.status === "fulfilled").length
  ).toEqual(1);
  const rejected = attempts.find((attempt) => attempt.status === "rejected");
  if (rejected?.status !== "rejected") {
    throw new Error("Expected exhausted source rejection");
  }
  expect(/fund|exceed|insufficient/i.test(String(rejected.reason))).toEqual(
    true
  );
  const posted = await db
    .selectFrom("payment")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("id", "in", [firstId, secondId])
    .where("status", "=", "Posted")
    .execute();
  expect(posted.length).toEqual(1);
  const consumption = await db
    .selectFrom("invoiceSettlement as s")
    .innerJoin("payment as p", "p.id", "s.paymentId")
    .select(["s.sourceAmount", "s.appliedAmount", "s.fxGainLossAmount"])
    .where("s.companyId", "=", company.companyId)
    .where("s.sourcePaymentId", "=", sourceId)
    .where("p.status", "=", "Posted")
    .execute();
  expect(
    consumption.reduce((sum, row) => sum + Number(row.sourceAmount), 0)
  ).toEqual(110);
  expect(
    consumption.reduce(
      (sum, row) =>
        sum + Number(row.appliedAmount) + Number(row.fxGainLossAmount),
      0
    )
  ).toEqual(110);
  const paymentJournals = await db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("sourceType", "=", "Payment")
    .execute();
  expect(paymentJournals.length).toEqual(2);
});

test("concurrent retries of one payment create exactly one journal and funding allocation", async ({
  connect,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const left = await connect();
  const right = await connect();
  const paymentId = await company.payment();
  const results = await Promise.all([
    postPaymentTransaction(left, { ...company.args, paymentId }),
    postPaymentTransaction(right, { ...company.args, paymentId })
  ]);
  expect(results[0].journalId).toEqual(results[1].journalId);
  expect(
    (
      await db
        .selectFrom("invoiceSettlement")
        .select("id")
        .where("companyId", "=", company.companyId)
        .where("paymentId", "=", paymentId)
        .execute()
    ).length
  ).toEqual(1);
  expect(
    (
      await db
        .selectFrom("journal")
        .select("id")
        .where("companyId", "=", company.companyId)
        .where("sourceType", "=", "Payment")
        .execute()
    ).length
  ).toEqual(1);
});

for (const type of ["post", "void"] as const) {
  test(`payment ${type} takes the activation lock before locking its document`, async ({
    connect,
    db
  }) => {
    const company = await createInvoicedCompany(db);
    const activation = await connect();
    const worker = await connect();
    const monitor = await connect();
    let running: Promise<unknown> | undefined;
    let holding: Promise<void> | undefined;
    let release!: () => void;
    let locked!: () => void;
    const lockedPromise = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const releasePromise = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const paymentId = await company.payment();
      if (type === "void")
        await postPaymentTransaction(db, { ...company.args, paymentId });
      const {
        rows: [workerPid]
      } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(
        worker
      );
      holding = activation.transaction().execute(async (trx) => {
        await trx
          .selectFrom("companySettings")
          .select("id")
          .where("id", "=", company.companyId)
          .forUpdate()
          .executeTakeFirstOrThrow();
        locked();
        await releasePromise;
        await sql`SELECT id FROM payment WHERE id=${paymentId} AND "companyId"=${company.companyId} FOR UPDATE NOWAIT`.execute(
          trx
        );
      });
      void holding.catch(() => {});
      await lockedPromise;
      running = postPaymentTransaction(worker, {
        ...company.args,
        paymentId,
        type
      });
      // Prevent an early rejection from becoming unhandled while monitoring locks.
      void running.catch(() => {});
      const deadline = performance.now() + 10000;
      let blocked = false;
      while (performance.now() < deadline) {
        const {
          rows: [state]
        } = await sql<{
          blocked: boolean;
        }>`SELECT cardinality(pg_blocking_pids(${workerPid!.pid})) > 0 AS blocked`.execute(
          monitor
        );
        if (state?.blocked) {
          blocked = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(blocked).toBe(true);
      release();
      await holding;
      await running;
      expect(
        await db
          .selectFrom("payment")
          .select("status")
          .where("id", "=", paymentId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ).toEqual({ status: type === "post" ? "Posted" : "Voided" });
      expect(
        await db
          .selectFrom("journal")
          .select("id")
          .where("companyId", "=", company.companyId)
          .where("sourceType", "=", "Payment")
          .execute()
      ).toHaveLength(type === "post" ? 1 : 2);
    } finally {
      release?.();
      await running?.catch(() => {});
    }
  });
}
