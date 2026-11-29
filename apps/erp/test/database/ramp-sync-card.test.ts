// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Ramp card transactions into charges: staging, resuming and the post behind
// it. Ramp's API is the one fake; the post is the app's own.

import type { RampTransaction } from "@carbon/ee/ramp.server";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";
import {
  createAndPostTransaction,
  syncRampCharges
} from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-card";
import { stageOrResumeRampCharge } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-card-stage";
import { CARD_BILL_PAYMENT_ENTITY } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-payment";
import { payInvoice, postServiceInvoice, USER } from "./fixtures/always-post";
import { postgrestTest } from "./fixtures/local-supabase";
import {
  loseNextOutcome,
  rampApi,
  type RampFixture,
  rampFixture
} from "./fixtures/ramp";

let api: ReturnType<typeof rampApi>;
beforeEach(() => {
  api = rampApi();
  vi.spyOn(globalThis, "fetch").mockImplementation(api.fetch);
});
afterEach(() => vi.restoreAllMocks());

const cardTest = (name: string, fn: (f: RampFixture) => Promise<void>) =>
  postgrestTest(name, async (client) => {
    const f = await rampFixture(client);
    try {
      await fn(f);
    } finally {
      await f.cleanup();
    }
  });

const newRampId = () => `ramp-card-${crypto.randomUUID()}`;

function draftArgs(
  f: RampFixture,
  rampId: string,
  accountId = f.expenseAccountId
) {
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

const sync = (f: RampFixture, reserved?: string[] | null) =>
  syncRampCharges(
    f.contextOn(f.db),
    f.ramp,
    undefined,
    f.cardAccountId,
    reserved
  );

const charges = (f: RampFixture) =>
  f.db
    .selectFrom("charge")
    .select(["id", "status", "amount", "memo"])
    .where("companyId", "=", f.companyId)
    .execute();

const linesOf = (f: RampFixture, chargeId: string) =>
  f.db
    .selectFrom("chargeLine")
    .select(["accountId", "amount", "description"])
    .where("chargeId", "=", chargeId)
    .where("companyId", "=", f.companyId)
    .execute();

const mappingsOf = (f: RampFixture, rampId: string) =>
  f.db
    .selectFrom("externalIntegrationMapping")
    .select("entityId")
    .where("companyId", "=", f.companyId)
    .where("integration", "=", "ramp")
    .where("entityType", "=", "charge")
    .where("externalId", "=", rampId)
    .execute();

/** Each journal posted for a charge, as its accounts and amounts. */
async function journalLinesOf(f: RampFixture, chargeId: string) {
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
  cardTest(
    "serializes concurrent staging on the tenant-scoped Ramp source id",
    async (f) => {
      const rampId = newRampId();
      const [first, second] = await Promise.all([
        stageOrResumeRampCharge(f.pooled, draftArgs(f, rampId)),
        stageOrResumeRampCharge(f.pooled, draftArgs(f, rampId))
      ]);

      expect(second.chargeId).toBe(first.chargeId);
      expect([first.created, second.created].sort()).toEqual([false, true]);
    }
  );

  cardTest(
    "rolls back the header and mapping when a line cannot be inserted",
    async (f) => {
      const rampId = newRampId();
      await expect(
        stageOrResumeRampCharge(
          f.db,
          draftArgs(f, rampId, `acct_missing_${crypto.randomUUID()}`)
        )
      ).rejects.toMatchObject({ code: "23514" });

      expect(await charges(f)).toEqual([]);
      expect(await mappingsOf(f, rampId)).toEqual([]);
    }
  );

  cardTest(
    "atomically refreshes corrected header and coding on a mapped Draft",
    async (f) => {
      const rampId = newRampId();
      const first = await stageOrResumeRampCharge(f.db, draftArgs(f, rampId));
      const corrected = {
        ...draftArgs(f, rampId, f.correctedAccountId),
        amount: 30,
        merchantName: "Corrected merchant",
        cardHolderName: "Corrected holder",
        memo: "Corrected memo",
        postingDate: "2026-09-12",
        lines: [
          {
            accountId: f.correctedAccountId,
            amount: 30,
            description: "Recoded",
            costCenterId: null,
            projectId: null
          }
        ]
      };
      const resumed = await stageOrResumeRampCharge(f.db, corrected);
      expect(resumed).toEqual({ ...first, created: false });
      const header = await f.db
        .selectFrom("charge")
        .selectAll()
        .where("id", "=", first.chargeId)
        .where("companyId", "=", f.companyId)
        .executeTakeFirstOrThrow();
      expect(header).toMatchObject({
        amount: 30,
        merchantName: "Corrected merchant",
        cardHolderName: "Corrected holder",
        memo: "Corrected memo",
        status: "Draft"
      });
      const lines = await linesOf(f, first.chargeId);
      expect(lines).toEqual([
        { accountId: f.correctedAccountId, amount: 30, description: "Recoded" }
      ]);

      await expect(
        stageOrResumeRampCharge(f.db, {
          ...corrected,
          amount: 50,
          lines: [{ ...corrected.lines[0]!, accountId: "acct_missing" }]
        })
      ).rejects.toMatchObject({ code: "23514" });
      expect(await charges(f)).toEqual([
        expect.objectContaining({ id: first.chargeId, amount: 30 })
      ]);
      expect(await linesOf(f, first.chargeId)).toEqual(lines);
    }
  );

  cardTest(
    "retries a mapped Draft with current Ramp coding and leaves the Posted charge unchanged",
    async (f) => {
      const rampId = newRampId();
      const staged = await stageOrResumeRampCharge(f.db, draftArgs(f, rampId));
      const coded = listed(rampId, f.correctedAccountId);
      api.transactions = [{ ...coded, memo: "Corrected Ramp source" }];
      loseNextOutcome("post-charge");

      expect(await sync(f)).toMatchObject({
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
      expect(await charges(f)).toEqual([posted]);
      const journal = await journalLinesOf(f, staged.chargeId);
      expect(journal).toEqual(
        [
          [f.cardAccountId, 25],
          [f.correctedAccountId, 25]
        ].sort()
      );

      api.transactions = [
        {
          ...coded,
          memo: "Must not overwrite Posted",
          accounting_field_selections: []
        }
      ];
      expect(await sync(f)).toMatchObject({ failed: 0, reconfirmed: 1 });
      expect(await charges(f)).toEqual([posted]);
      expect(await journalLinesOf(f, staged.chargeId)).toEqual(journal);
      expect(await f.journalsOf(staged.chargeId)).toHaveLength(1);
    }
  );

  cardTest(
    "books no charge for a card transaction a bill payment claimed",
    async (f) => {
      const paymentId = await payInvoice(f, await postServiceInvoice(f));
      const paidId = newRampId();
      const pendingId = newRampId();
      await f.db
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
            companyId: f.companyId
          }))
        )
        .execute();
      api.transactions = [paidId, pendingId].map((id) =>
        listed(id, f.expenseAccountId)
      );

      expect(await sync(f)).toMatchObject({
        failed: 0,
        created: 0,
        reconfirmed: 1
      });
      expect(await charges(f)).toEqual([]);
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
    }
  );

  cardTest(
    "leaves a card-paid bill's transactions to its bill payment",
    async (f) => {
      const reservedId = newRampId();
      api.transactions = [listed(reservedId, f.expenseAccountId)];

      // Its bill payment did not stage (yet): neither booked nor confirmed.
      expect(await sync(f, [reservedId])).toMatchObject({
        failed: 0,
        created: 0,
        reconfirmed: 0
      });
      expect(await charges(f)).toEqual([]);
      expect(api.confirmations()).toEqual([]);

      // The bill payments could not be listed: the family waits a run.
      api.requests.length = 0;
      expect(await sync(f, null)).toEqual({
        created: 0,
        reconfirmed: 0,
        failed: 0
      });
      expect(api.requests).toEqual([]);
      expect(await charges(f)).toEqual([]);
    }
  );

  cardTest(
    "anchors the Ramp source id before an ambiguous post response",
    async (f) => {
      const rampId = newRampId();
      const {
        companyId: _,
        actorId: __,
        exchangeRate: ___,
        ...draft
      } = draftArgs(f, rampId);
      const args: Parameters<typeof createAndPostTransaction>[1] = {
        ...draft,
        receiptIds: [],
        getReceipt: async () => null
      };
      const ctx = f.contextOn(f.db);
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

      const mappings = await mappingsOf(f, rampId);
      expect(mappings).toHaveLength(1);
      const [charge, ...others] = await charges(f);
      expect(others).toEqual([]);
      expect(charge).toEqual({
        id: mappings[0]!.entityId,
        status: "Posted",
        amount: 25,
        memo: rampId
      });
      expect(await f.journalsOf(charge!.id)).toHaveLength(1);
    }
  );
});
