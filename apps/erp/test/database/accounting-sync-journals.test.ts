// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What an accounting sync reads to decide how a posted journal goes out, and
// which waiting operations a drain takes, through PostgREST as the service
// role. The decisions are tested by value beside the code.
import type { KyselyDatabase } from "@carbon/database/client";
import {
  resolvePostingSyncSettings,
  resolveSyncConfig
} from "@carbon/ee/accounting";
import { asCarbonOwnedSettings } from "@carbon/ee/sync";
import { type Insertable, sql } from "kysely";
import { expect } from "vitest";
import {
  drainSyncOperations,
  loadChargePolicyInputs,
  planJournalPostingOperation,
  resolveMemoJournalParty,
  resolvePaymentJournalFamily
} from "@packages/jobs/src/inngest/functions/integrations/accounting-sync-operations";
import { type Fixture, seed, USER } from "./fixtures/always-post";
import { type TwoCompanies, twoCompanyTest } from "./two-companies";

const put = <T extends keyof KyselyDatabase & string>(
  f: Fixture,
  table: T,
  rows: Partial<Insertable<KyselyDatabase[T]>>[]
) =>
  seed(f, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto(table)
      .values(
        rows.map((row) => ({ companyId: f.companyId, ...row })) as never
      )
      .execute();
  });

let references = 0;
/** A line of the journal `journalId`, in `f`'s company. */
const line = (
  f: Fixture,
  journalId: string,
  row: Partial<Insertable<KyselyDatabase["journalLine"]>>
) =>
  put(f, "journalLine", [
    {
      journalId,
      amount: 1,
      journalLineReference: `${f.prefix}-${++references}`,
      ...row
    }
  ]);

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------

const controlAccounts = (f: Fixture) =>
  f.db
    .updateTable("accountDefault")
    .set({
      receivablesAccount: f.account("receivables"),
      payablesAccount: f.account("payables")
    })
    .where("companyId", "=", f.companyId)
    .execute();

/** A payment journal touching each of `accounts`. */
async function payment(f: Fixture, id: string, accounts: string[]) {
  for (const accountId of accounts) await line(f, id, { accountId });
  return id;
}

twoCompanyTest(
  "a payment journal's side is the one control account it touches, in its own company",
  async (t) => {
    const f = t.ours;
    await controlAccounts(f);
    const side = (journalId: string) =>
      resolvePaymentJournalFamily(t.client, {
        companyId: f.companyId,
        journalId
      });
    const [ar, ap, bank] = [
      f.account("receivables"),
      f.account("payables"),
      f.account("bank")
    ];
    const id = (name: string) => `${f.prefix}-${name}`;

    expect(await side(await payment(f, id("ar"), [bank, ar]))).toBe("ar");
    expect(await side(await payment(f, id("ap"), [bank, ap]))).toBe("ap");
    expect(await side(await payment(f, id("none"), [bank]))).toBeNull();
    expect(await side(await payment(f, id("both"), [ar, ap]))).toBeNull();

    // Lines of another company on the same journal id count for nothing.
    await payment(t.theirs, id("theirs"), [ar]);
    expect(await side(id("theirs"))).toBeNull();
  }
);

twoCompanyTest(
  "a payment whose side cannot be told is parked when the two sides post differently",
  async (t) => {
    const f = t.ours;
    await controlAccounts(f);
    const metadata = {
      syncConfig: {
        entities: {
          journalEntry: { enabled: true, direction: "push-to-accounting" },
          invoice: { enabled: false }
        }
      },
      settings: {
        postingSync: {
          enabled: true,
          families: { ar: "journals", ap: "documents" }
        }
      }
    };
    const plan = (journalId: string) =>
      planJournalPostingOperation({
        effective: {
          settings: asCarbonOwnedSettings(resolvePostingSyncSettings(metadata)),
          syncConfig: resolveSyncConfig(metadata)
        },
        client: t.client,
        companyId: f.companyId,
        event: {
          operation: "INSERT",
          recordId: journalId,
          new: {
            id: journalId,
            status: "Posted",
            reversalOfId: null,
            sourceType: "Payment"
          },
          old: null
        },
        integrationMetadata: metadata
      });
    const bank = f.account("bank");

    const customer = await payment(f, `${f.prefix}-ar`, [
      bank,
      f.account("receivables")
    ]);
    expect(await plan(customer)).toMatchObject({ action: "push" });

    const unknown = await payment(f, `${f.prefix}-none`, [bank]);
    expect(await plan(unknown)).toMatchObject({
      action: "terminal",
      request: { errorCode: "PAYMENT_FAMILY_UNRESOLVED" }
    });
  }
);

// ---------------------------------------------------------------------------
// Memos
// ---------------------------------------------------------------------------

twoCompanyTest(
  "a memo journal and its void name the same party, and no other company's memo",
  async (t) => {
    const f = t.ours;
    const memo = (
      of: Fixture,
      name: string,
      row: Partial<Insertable<KyselyDatabase["memo"]>>
    ) =>
      put(of, "memo", [
        {
          id: `${of.prefix}-${name}`,
          memoId: name,
          direction: "Credit",
          memoDate: "2026-01-01",
          currencyCode: "USD",
          amount: 1,
          createdBy: USER,
          ...row
        }
      ]);
    const id = (name: string) => `${f.prefix}-${name}`;
    const memoLine = (of: Fixture, journalId: string, documentId: string) =>
      line(of, journalId, { documentType: "Memo", documentId } as never);
    const party = (journalId: string) =>
      resolveMemoJournalParty(t.client, {
        companyId: f.companyId,
        journalId
      });

    await memo(f, "linked", {
      supplierId: f.supplierId,
      journalId: id("posted")
    });
    await memoLine(f, id("posted"), id("linked"));
    // A void is a journal of its own; the memo still names the first.
    await memoLine(f, id("void"), id("linked"));
    expect(await party(id("posted"))).toBe("supplier");
    expect(await party(id("void"))).toBe("supplier");

    await memo(f, "unlinked", {
      customerId: f.customerId,
      journalId: id("no-link")
    });
    expect(await party(id("no-link"))).toBe("customer");
    expect(await party(id("no-memo"))).toBeNull();

    await memo(t.theirs, "theirs", {
      customerId: t.theirs.customerId,
      journalId: id("their-journal")
    });
    await memoLine(t.theirs, id("their-line"), id("linked"));
    await memoLine(f, id("their-memo"), `${t.theirs.prefix}-theirs`);
    expect(await party(id("their-journal"))).toBeNull();
    expect(await party(id("their-line"))).toBeNull();
    expect(await party(id("their-memo"))).toBeNull();
  }
);

// ---------------------------------------------------------------------------
// Charges
// ---------------------------------------------------------------------------

/** A posted card charge, with the same id in whichever company. */
const charge = (
  f: Fixture,
  id: string,
  row: Partial<Insertable<KyselyDatabase["charge"]>>
) =>
  put(f, "charge", [
    {
      id,
      chargeId: id,
      cardAccountId: f.account("bank"),
      transactionDate: "2026-01-01",
      postingDate: "2026-01-01",
      postedAt: "2026-01-01T00:00:00Z",
      postedBy: USER,
      status: "Posted",
      type: "Charge",
      currencyCode: "USD",
      amount: 1,
      createdBy: USER,
      ...row
    }
  ]);

const chargeLine = (f: Fixture, journalId: string, documentId: string) =>
  line(f, journalId, { documentType: "Charge", documentId } as never);

twoCompanyTest(
  "a charge's journal and its void carry the charge, our own though another has its id",
  async (t) => {
    const f = t.ours;
    const id = (name: string) => `${f.prefix}-${name}`;
    await charge(f, "ch_linked", {
      supplierId: f.supplierId,
      journalId: id("post")
    });
    await charge(t.theirs, "ch_linked", { supplierId: null, type: "Credit" });
    for (const journal of ["post", "void"]) {
      await chargeLine(f, id(journal), "ch_linked");
    }
    // No line names it: the charge's own journal does.
    await charge(f, "ch_unlinked", { supplierId: null, journalId: id("own") });
    await charge(t.theirs, "ch_theirs", { journalId: id("their-own") });
    await chargeLine(t.theirs, id("their-line"), "ch_linked");

    const inputs = await loadChargePolicyInputs(t.client, {
      companyId: f.companyId,
      journalIds: [
        "post",
        "void",
        "own",
        "their-own",
        "their-line",
        "other"
      ].map(id)
    });

    expect(Object.fromEntries(inputs)).toEqual({
      [id("post")]: { type: "Charge", hasSupplier: true },
      [id("void")]: { type: "Charge", hasSupplier: true },
      [id("own")]: { type: "Charge", hasSupplier: false }
    });
  }
);

twoCompanyTest("a charge past PostgREST's row cap is still found", async (t) => {
  const f = t.ours;
  const id = (name: string) => `${f.prefix}-${name}`;
  await put(
    f,
    "journalLine",
    Array.from({ length: 1001 }, (_, i) => ({
      id: `${f.prefix}-line-${String(i).padStart(4, "0")}`,
      journalId: id("padding"),
      amount: 1,
      journalLineReference: `${f.prefix}-cap-${i}`,
      documentType: "Charge" as never,
      documentId: "ch_padding"
    }))
  );
  await charge(f, "ch_padding", {});
  await charge(f, "ch_tail", {});
  await put(f, "journalLine", [
    {
      id: `${f.prefix}-line-9999`,
      journalId: id("tail"),
      amount: 1,
      journalLineReference: `${f.prefix}-cap-tail`,
      documentType: "Charge" as never,
      documentId: "ch_tail"
    }
  ]);
  const inputs = await loadChargePolicyInputs(t.client, {
    companyId: f.companyId,
    journalIds: [id("padding"), id("tail")]
  });
  expect([...inputs.keys()]).toEqual([id("padding"), id("tail")]);
});

// ---------------------------------------------------------------------------
// The drain
// ---------------------------------------------------------------------------

/** Waiting operations in both companies, and the state of each after `only`
 *  was drained with sync turned off. */
async function drainedWhileOff(
  t: TwoCompanies,
  only?: Parameters<typeof drainSyncOperations>[0]["only"]
) {
  for (const f of [t.ours, t.theirs]) {
    await put(
      f,
      "accountingSyncOperation",
      (
        [
          ["pull-customer", "customer", "pull-from-accounting"],
          ["pull-vendor", "vendor", "pull-from-accounting"],
          ["push-customer", "customer", "push-to-accounting"]
        ] as const
      ).map(([id, entityType, direction]) => ({
        id,
        integration: "xero",
        entityType,
        entityId: id,
        direction,
        trigger: "manual",
        idempotencyKey: id,
        createdBy: USER
      }))
    );
  }
  const summary = await drainSyncOperations({
    client: t.client,
    database: t.ours.db as never,
    companyId: t.ours.companyId,
    integration: "xero",
    // Nothing is sent: what is claimed fails at its first provider call.
    provider: {} as never,
    integrationMetadata: { settings: { syncEnabled: false } },
    only
  });
  const touched = async (f: Fixture) =>
    (
      await f.db
        .selectFrom("accountingSyncOperation")
        .select("id")
        .where("companyId", "=", f.companyId)
        .where("status", "!=", "Pending")
        .orderBy("id")
        .execute()
    ).map((row) => row.id);
  return {
    claimed: summary.claimed,
    ours: await touched(t.ours),
    theirs: await touched(t.theirs)
  };
}

const NOTHING = { claimed: 0, ours: [], theirs: [] };

twoCompanyTest("a drain takes nothing while sync is off", async (t) => {
  expect(await drainedWhileOff(t)).toEqual(NOTHING);
});

twoCompanyTest(
  "a customer import takes only its own pulls while sync is off",
  async (t) => {
    expect(
      await drainedWhileOff(t, {
        entityTypes: ["customer"],
        direction: "pull-from-accounting"
      })
    ).toMatchObject({ ours: ["pull-customer"], theirs: [] });
  }
);

twoCompanyTest("a push waits while sync is off, scoped or not", async (t) => {
  expect(
    await drainedWhileOff(t, {
      entityTypes: ["customer"],
      direction: "push-to-accounting"
    })
  ).toEqual(NOTHING);
});
