// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A void of an invoice whose line changed account, against the live
// database: the void reverses the change with the posting, and a void that
// starts while a change is writing waits for it, rather than reversing only
// the lines it read before the change committed.

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { round } from "@carbon/database/precision";
import { sql } from "kysely";
import {
  changeInvoiceLineAccount,
  postPurchaseInvoice,
  postSalesInvoice
} from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";
import { type Company, seed, USER } from "../../helpers/company";
import {
  postServiceInvoice,
  postSuppliesInvoice
} from "../../helpers/documents";
import { handlesOf, systemServiceOf } from "../../helpers/handles";
import { deadlocked, race, raceRounds, raceTimeout } from "../../helpers/race";
import { expect, test } from "../../helpers/test";

// The service invoice posts 100 to Sales, the supplies invoice 60 to Supplies.
const SIDES = [
  { side: "sales", from: "sales", control: "receivables", amount: 100 },
  { side: "purchase", from: "supplies", control: "payables", amount: 60 }
] as const;

type Side = (typeof SIDES)[number]["side"];

/** A posted invoice of `side`, its line, and a second account of the line's
 *  class to move it to. */
async function postedInvoice(company: Company, side: Side, key = "") {
  const invoiceId =
    side === "sales"
      ? await postServiceInvoice(company, key)
      : await postSuppliesInvoice(company, key);
  const line =
    side === "sales"
      ? await company.db
          .selectFrom("salesInvoiceLine")
          .select("id")
          .where("invoiceId", "=", invoiceId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      : await company.db
          .selectFrom("purchaseInvoiceLine")
          .select("id")
          .where("invoiceId", "=", invoiceId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow();
  const to = `${company.prefix}-moved-to${key}`;
  await seed(company, (trx) =>
    trx
      .insertInto("account")
      .values({
        id: to,
        name: `moved-to${key}`,
        class: side === "sales" ? "Revenue" : "Expense",
        incomeBalance: "Income Statement",
        companyGroupId: company.groupId,
        createdBy: USER
      })
      .execute()
  );
  return { invoiceId, lineId: line.id, to };
}

function voidInvoice(
  company: Company,
  side: Side,
  invoiceId: string,
  db: Kysely<KyselyDatabase> = company.db
) {
  return side === "sales"
    ? invokePosting(
        handlesOf({ ...company.ctx, db }),
        "post-sales-invoice",
        { type: "void", invoiceId },
        postSalesInvoice
      )
    : invokePosting(
        handlesOf({ ...company.ctx, db }),
        "post-purchase-invoice",
        { type: "void", invoiceId },
        postPurchaseInvoice
      );
}

/** The invoice's journal lines summed per account, as stored. */
async function netByAccount(company: Company, invoiceId: string) {
  const lines = await company.db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("companyId", "=", company.companyId)
    .where("documentType", "=", "Invoice")
    .where("documentId", "=", invoiceId)
    .execute();
  const net: Record<string, number> = {};
  for (const line of lines) {
    const key = line.accountId ?? "none";
    // + 0 turns a -0 into 0.
    net[key] = round((net[key] ?? 0) + Number(line.amount)) + 0;
  }
  return net;
}

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function backendPid(db: Kysely<KyselyDatabase>) {
  const { rows } = await sql<{
    pid: number;
  }>`SELECT pg_backend_pid() AS pid`.execute(db);
  return rows[0]!.pid;
}

async function waitForBlockedConnection(
  db: Kysely<KyselyDatabase>,
  blockerPid: number,
  waitingPid: number
) {
  const deadline = performance.now() + 15_000;
  while (performance.now() < deadline) {
    const { rows } = await sql<{ blocked: boolean }>`
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity
        WHERE ${blockerPid} = ANY(pg_blocking_pids(pid))
          AND pid = ${waitingPid}
      ) AS blocked
    `.execute(db);
    if (rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Expected database connection to wait for the held lock");
}

for (const { side, from, control, amount } of SIDES) {
  test(`a ${side} invoice void reverses a line account change with the posting`, async ({
    company
  }) => {
    const { invoiceId, lineId, to } = await postedInvoice(company, side);
    await changeInvoiceLineAccount(company.service, {
      side,
      invoiceId,
      lineId,
      accountId: to
    });
    expect(await netByAccount(company, invoiceId)).toEqual({
      [company.account(from)]: 0,
      [to]: amount,
      [company.account(control)]: amount
    });

    expect((await voidInvoice(company, side, invoiceId)).error).toBeNull();
    expect(await netByAccount(company, invoiceId)).toEqual({
      [company.account(from)]: 0,
      [to]: 0,
      [company.account(control)]: 0
    });
  });

  test(`a ${side} invoice void that starts while a line account change writes waits for it and reverses it`, async ({
    company,
    connect,
    db
  }) => {
    const changer = await connect();
    const holder = await connect();
    const monitor = await connect();
    const held = signal();
    const release = signal();
    let holding: Promise<void> | undefined;
    let changing: ReturnType<typeof changeInvoiceLineAccount> | undefined;
    let voiding: ReturnType<typeof voidInvoice> | undefined;
    try {
      const { invoiceId, lineId, to } = await postedInvoice(company, side);
      const holderPid = await backendPid(holder);
      const changerPid = await backendPid(changer);
      const voidPid = await backendPid(db);

      // The journal entry sequence, held: the change stops there, after it
      // has locked the invoice.
      holding = holder.transaction().execute(async (trx) => {
        await trx
          .selectFrom("sequence")
          .select("table")
          .where("table", "=", "journalEntry")
          .where("companyId", "=", company.companyId)
          .forUpdate()
          .execute();
        held.resolve();
        await release.promise;
      });
      void holding.catch(() => {});
      await Promise.race([held.promise, holding]);

      changing = changeInvoiceLineAccount(
        systemServiceOf(
          { db: changer, companyId: company.companyId, userId: USER },
          company.groupId
        ),
        { side, invoiceId, lineId, accountId: to }
      );
      void changing.catch(() => {});
      await waitForBlockedConnection(monitor, holderPid, changerPid);

      voiding = voidInvoice(company, side, invoiceId);
      void voiding.catch(() => {});
      // The void waits on the invoice the change holds.
      await waitForBlockedConnection(monitor, changerPid, voidPid);

      release.resolve();
      await holding;
      expect(await changing).toMatchObject({ toAccountId: to });
      expect((await voiding).error).toBeNull();
      expect(await netByAccount(company, invoiceId)).toEqual({
        [company.account(from)]: 0,
        [to]: 0,
        [company.account(control)]: 0
      });
    } finally {
      release.resolve();
      await holding?.catch(() => {});
      await changing?.catch(() => {});
      await voiding?.catch(() => {});
    }
  });
}

async function journalCount(company: Company, invoiceId: string) {
  const { count } = await company.db
    .selectFrom("journalLine")
    .select((eb) => eb.fn.count<string>("journalId").distinct().as("count"))
    .where("companyId", "=", company.companyId)
    .where("documentType", "=", "Invoice")
    .where("documentId", "=", invoiceId)
    .executeTakeFirstOrThrow();
  return Number(count);
}

for (const { side, from, control } of SIDES) {
  test(`a second void of a ${side} invoice is refused`, async ({ company }) => {
    const { invoiceId } = await postedInvoice(company, side);
    expect((await voidInvoice(company, side, invoiceId)).error).toBeNull();

    expect((await voidInvoice(company, side, invoiceId)).error).not.toBeNull();
    expect(await journalCount(company, invoiceId)).toBe(2);
    expect(await netByAccount(company, invoiceId)).toEqual({
      [company.account(from)]: 0,
      [company.account(control)]: 0
    });
  });
}

const VOID_ROUNDS = raceRounds(6);

for (const { side, from, control } of SIDES) {
  test(
    `two voids of a ${side} invoice and a line account change at once reverse it once, to zero on every account`,
    async ({ company }) => {
      await race({
        rounds: VOID_ROUNDS,
        // A void reads the invoice before it locks it; the spread lets the
        // change run first in some rounds and last in others.
        maxDelayMs: 40,
        setup: (round) => postedInvoice(company, side, `-${round}`),
        operations: {
          firstVoid: (db, { invoiceId }) =>
            voidInvoice(company, side, invoiceId, db),
          secondVoid: (db, { invoiceId }) =>
            voidInvoice(company, side, invoiceId, db),
          change: (db, { invoiceId, lineId, to }) =>
            changeInvoiceLineAccount(
              systemServiceOf(
                { db, companyId: company.companyId, userId: USER },
                company.groupId
              ),
              { side, invoiceId, lineId, accountId: to }
            )
        },
        invariant: async ({ invoiceId, to }, outcomes) => {
          expect({
            deadlocked: deadlocked(outcomes),
            voided: [outcomes.firstVoid, outcomes.secondVoid].filter(
              (outcome) => outcome.ok
            ).length,
            net: await netByAccount(company, invoiceId)
          }).toEqual({
            deadlocked: [],
            voided: 1,
            net: {
              [company.account(from)]: 0,
              [company.account(control)]: 0,
              // A change that ran before the void moved the line; the void
              // reversed it with the posting.
              ...(outcomes.change.ok ? { [to]: 0 } : {})
            }
          });
        }
      });
    },
    raceTimeout(VOID_ROUNDS, 2_000)
  );
}
