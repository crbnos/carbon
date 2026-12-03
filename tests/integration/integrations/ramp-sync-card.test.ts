// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Ramp card transactions into charges: staging, resuming and the post behind
// it. Ramp's API is the one fake; the post is the app's own.

import type { RampTransaction } from "@carbon/ee/ramp.server";
import {
  createAndPostTransaction,
  syncRampCharges
} from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-card";
import { stageOrResumeRampCharge } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-card-stage";
import { CARD_BILL_PAYMENT_ENTITY } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-payment";
import { USER } from "@tests/helpers/company";
import { payInvoice, postServiceInvoice } from "@tests/helpers/documents";
import {
  loseNextOutcome,
  rampApi,
  type Ramp,
  createRamp
} from "@tests/helpers/ramp";
import { expect, test } from "@tests/helpers/test";
import { afterEach, beforeEach, describe, vi } from "vitest";

let api: ReturnType<typeof rampApi>;
beforeEach(() => {
  api = rampApi();
  vi.spyOn(globalThis, "fetch").mockImplementation(api.fetch);
});
afterEach(() => vi.restoreAllMocks());

const newRampId = () => `ramp-card-${crypto.randomUUID()}`;

function draftArgs(f: Ramp, rampId: string, accountId = f.expenseAccountId) {
  return {
    rampId,
    companyId: f.companyId,
    actorId: USER,
    type: "Charge" as const,
    amount: 25,
    currencyCode: "USD",
    exchangeRate: 1,
    transactionDate: "2026-09-11",
    postingDate: "2026-09-11",
    cardAccountId: f.cardAccountId,
    offsetAccountId: null,
    merchantName: "Retry-safe merchant",
    supplierId: null,
    cardHolderName: null,
    memo: rampId,
    lines: [
      {
        accountId,
        costCenterId: null,
        projectId: null,
        description: "Ramp card staging",
        amount: 25
      }
    ]
  };
}

/** A card transaction of 25 USD as Ramp lists it, coded to `accountId`. */
const listed = (id: string, accountId?: string): RampTransaction => ({
  id,
  entity_amount: { value: 2500, currency: "USD" },
  accounting_date: "2026-09-11",
  ...(accountId && {
    accounting_field_selections: [
      { external_id: accountId, category_info: { type: "GL_ACCOUNT" } }
    ]
  })
});

const sync = (f: Ramp, reserved?: string[] | null) =>
  syncRampCharges(
    f.contextOn(f.db),
    f.ramp,
    undefined,
    f.cardAccountId,
    reserved
  );

const charges = (f: Ramp) =>
  f.db
    .selectFrom("charge")
    .select(["id", "status", "amount", "memo"])
    .where("companyId", "=", f.companyId)
    .execute();

const linesOf = (f: Ramp, chargeId: string) =>
  f.db
    .selectFrom("chargeLine")
    .select(["accountId", "amount", "description"])
    .where("chargeId", "=", chargeId)
    .where("companyId", "=", f.companyId)
    .execute();

const mappingsOf = (f: Ramp, rampId: string) =>
  f.db
    .selectFrom("externalIntegrationMapping")
    .select("entityId")
    .where("companyId", "=", f.companyId)
    .where("integration", "=", "ramp")
    .where("entityType", "=", "charge")
    .where("externalId", "=", rampId)
    .execute();

/** Each journal posted for a charge, as its accounts and amounts. */
async function journalLinesOf(f: Ramp, chargeId: string) {
  const rows = await f.db
    .selectFrom("charge")
    .innerJoin("journalLine", "journalLine.journalId", "charge.journalId")
    .select(["journalLine.accountId", "journalLine.amount"])
    .where("charge.id", "=", chargeId)
    .where("charge.companyId", "=", f.companyId)
    .orderBy("journalLine.accountId")
    .execute();
  return rows.map((row) => [row.accountId, Number(row.amount)]);
}

describe("Ramp card staging (Postgres)", () => {
  test("serializes concurrent staging on the tenant-scoped Ramp source id", async ({
    client,
    connect,
    db
  }) => {
    const pooled = await connect({ maxConnections: 4 });
    const ramp = await createRamp(db, client);
    const rampId = newRampId();
    const [first, second] = await Promise.all([
      stageOrResumeRampCharge(pooled, draftArgs(ramp, rampId)),
      stageOrResumeRampCharge(pooled, draftArgs(ramp, rampId))
    ]);

    expect(second.chargeId).toBe(first.chargeId);
    expect([first.created, second.created].sort()).toEqual([false, true]);
  });

  test("rolls back the header and mapping when a line cannot be inserted", async ({
    db,
    client
  }) => {
    const ramp = await createRamp(db, client);
    const rampId = newRampId();
    await expect(
      stageOrResumeRampCharge(
        ramp.db,
        draftArgs(ramp, rampId, `acct_missing_${crypto.randomUUID()}`)
      )
    ).rejects.toMatchObject({ code: "23514" });

    expect(await charges(ramp)).toEqual([]);
    expect(await mappingsOf(ramp, rampId)).toEqual([]);
  });

  test("atomically refreshes corrected header and coding on a mapped Draft", async ({
    db,
    client
  }) => {
    const ramp = await createRamp(db, client);
    const rampId = newRampId();
    const first = await stageOrResumeRampCharge(
      ramp.db,
      draftArgs(ramp, rampId)
    );
    const corrected = {
      ...draftArgs(ramp, rampId, ramp.correctedAccountId),
      amount: 30,
      merchantName: "Corrected merchant",
      cardHolderName: "Corrected holder",
      memo: "Corrected memo",
      postingDate: "2026-09-12",
      lines: [
        {
          accountId: ramp.correctedAccountId,
          amount: 30,
          description: "Recoded",
          costCenterId: null,
          projectId: null
        }
      ]
    };
    const resumed = await stageOrResumeRampCharge(ramp.db, corrected);
    expect(resumed).toEqual({ ...first, created: false });
    const header = await ramp.db
      .selectFrom("charge")
      .selectAll()
      .where("id", "=", first.chargeId)
      .where("companyId", "=", ramp.companyId)
      .executeTakeFirstOrThrow();
    expect(header).toMatchObject({
      amount: 30,
      merchantName: "Corrected merchant",
      cardHolderName: "Corrected holder",
      memo: "Corrected memo",
      status: "Draft"
    });
    const lines = await linesOf(ramp, first.chargeId);
    expect(lines).toEqual([
      { accountId: ramp.correctedAccountId, amount: 30, description: "Recoded" }
    ]);

    await expect(
      stageOrResumeRampCharge(ramp.db, {
        ...corrected,
        amount: 50,
        lines: [{ ...corrected.lines[0]!, accountId: "acct_missing" }]
      })
    ).rejects.toMatchObject({ code: "23514" });
    expect(await charges(ramp)).toEqual([
      expect.objectContaining({ id: first.chargeId, amount: 30 })
    ]);
    expect(await linesOf(ramp, first.chargeId)).toEqual(lines);
  });

  test("retries a mapped Draft with current Ramp coding and leaves the Posted charge unchanged", async ({
    db,
    client
  }) => {
    const ramp = await createRamp(db, client);
    const rampId = newRampId();
    const staged = await stageOrResumeRampCharge(
      ramp.db,
      draftArgs(ramp, rampId)
    );
    const coded = listed(rampId, ramp.correctedAccountId);
    api.transactions = [{ ...coded, memo: "Corrected Ramp source" }];
    loseNextOutcome("post-charge");

    expect(await sync(ramp)).toMatchObject({
      failed: 0,
      created: 0,
      reconfirmed: 1
    });
    const posted = {
      id: staged.chargeId,
      status: "Posted",
      amount: 25,
      memo: "Corrected Ramp source"
    };
    expect(await charges(ramp)).toEqual([posted]);
    const journal = await journalLinesOf(ramp, staged.chargeId);
    expect(journal).toEqual(
      [
        [ramp.cardAccountId, 25],
        [ramp.correctedAccountId, 25]
      ].sort()
    );

    api.transactions = [
      {
        ...coded,
        memo: "Must not overwrite Posted",
        accounting_field_selections: []
      }
    ];
    expect(await sync(ramp)).toMatchObject({ failed: 0, reconfirmed: 1 });
    expect(await charges(ramp)).toEqual([posted]);
    expect(await journalLinesOf(ramp, staged.chargeId)).toEqual(journal);
    expect(await ramp.journalsOf(staged.chargeId)).toHaveLength(1);
  });

  test("books no charge for a card transaction a bill payment claimed", async ({
    db,
    client
  }) => {
    const ramp = await createRamp(db, client);
    const paymentId = await payInvoice(ramp, await postServiceInvoice(ramp));
    const paidId = newRampId();
    const pendingId = newRampId();
    await ramp.db
      .insertInto("externalIntegrationMapping")
      .values(
        [
          [paidId, `${paymentId}:${paidId}`],
          [pendingId, `pay_not_posted:${pendingId}`]
        ].map(([externalId, entityId]) => ({
          entityType: CARD_BILL_PAYMENT_ENTITY,
          entityId: entityId!,
          integration: "ramp",
          externalId: externalId!,
          companyId: ramp.companyId
        }))
      )
      .execute();
    api.transactions = [paidId, pendingId].map((id) =>
      listed(id, ramp.expenseAccountId)
    );

    expect(await sync(ramp)).toMatchObject({
      failed: 0,
      created: 0,
      reconfirmed: 1
    });
    expect(await charges(ramp)).toEqual([]);
    // Ramp hears only of the one whose payment posted.
    expect(api.confirmations()).toEqual([
      {
        sync_type: "TRANSACTION_SYNC",
        idempotency_key: expect.any(String),
        successful_syncs: [
          expect.objectContaining({ id: paidId, reference_id: paymentId })
        ]
      }
    ]);
  });

  test("leaves a card-paid bill's transactions to its bill payment", async ({
    db,
    client
  }) => {
    const ramp = await createRamp(db, client);
    const reservedId = newRampId();
    api.transactions = [listed(reservedId, ramp.expenseAccountId)];

    // Its bill payment did not stage (yet): neither booked nor confirmed.
    expect(await sync(ramp, [reservedId])).toMatchObject({
      failed: 0,
      created: 0,
      reconfirmed: 0
    });
    expect(await charges(ramp)).toEqual([]);
    expect(api.confirmations()).toEqual([]);

    // The bill payments could not be listed: the family waits a run.
    api.requests.length = 0;
    expect(await sync(ramp, null)).toEqual({
      created: 0,
      reconfirmed: 0,
      failed: 0
    });
    expect(api.requests).toEqual([]);
    expect(await charges(ramp)).toEqual([]);
  });

  test("anchors the Ramp source id before an ambiguous post response", async ({
    db,
    client
  }) => {
    const ramp = await createRamp(db, client);
    const rampId = newRampId();
    const {
      companyId: _,
      actorId: __,
      exchangeRate: ___,
      ...draft
    } = draftArgs(ramp, rampId);
    const args: Parameters<typeof createAndPostTransaction>[1] = {
      ...draft,
      receiptIds: [],
      getReceipt: async () => null
    };
    const ctx = ramp.contextOn(ramp.db);
    loseNextOutcome("post-charge");
    const outcome = await createAndPostTransaction(ctx, args);
    if ("fail" in outcome) throw new Error(outcome.fail.message);

    const retried = await createAndPostTransaction(ctx, {
      ...args,
      memo: "Must not change a Posted document",
      amount: 100,
      lines: []
    });
    if ("fail" in retried) throw new Error(retried.fail.message);
    expect(retried.ok.referenceId).toBe(outcome.ok.referenceId);

    const mappings = await mappingsOf(ramp, rampId);
    expect(mappings).toHaveLength(1);
    const [charge, ...others] = await charges(ramp);
    expect(others).toEqual([]);
    expect(charge).toEqual({
      id: mappings[0]!.entityId,
      status: "Posted",
      amount: 25,
      memo: rampId
    });
    expect(await ramp.journalsOf(charge!.id)).toHaveLength(1);
  });
});
