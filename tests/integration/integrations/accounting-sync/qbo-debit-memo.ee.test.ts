// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// A memo that raises what a customer owes, on its way to QuickBooks. The memo,
// its void and the sync are the app's own; QuickBooks' HTTP API is the fake.

import { createMappingService, ProviderID } from "@carbon/ee/accounting";
import { qboProvider } from "@packages/ee/src/accounting/providers/provider-test-fixture";
import { drainSyncOperations } from "@packages/jobs/src/inngest/functions/integrations/accounting-sync-operations";
import { reconcileEntities } from "@packages/jobs/src/inngest/functions/integrations/reconcile-executor";
import { loadIntegrationTopology } from "@packages/jobs/src/inngest/functions/integrations/topology";
import {
  type Company,
  stampCutover,
  unwrap,
  USER
} from "@tests/helpers/company";
import { draftCreditMemo } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { afterEach, beforeEach, vi } from "vitest";
import { postMemo } from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";

type QboEntry = {
  Line: {
    Amount: number;
    JournalEntryLineDetail: {
      PostingType: "Debit" | "Credit";
      AccountRef: { value: string };
      Entity?: { Type: string; EntityRef: { value: string } };
    };
  }[];
};

let entries: QboEntry[];

beforeEach(() => {
  entries = [];
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.host.endsWith("quickbooks.api.intuit.com"))
      return realFetch(input, init);
    if (init?.method !== "POST") return Response.json({ QueryResponse: {} });
    expect(url.pathname).toMatch(/\/journalentry$/);
    entries.push(JSON.parse(String(init.body)) as QboEntry);
    return Response.json({ JournalEntry: { Id: `je-${entries.length}` } });
  });
});
afterEach(() => vi.restoreAllMocks());

/** Each line as [account, signed amount, customer], debits positive. A memo's
 *  two lines share a reference, so their order says nothing. */
const booked = (entry: QboEntry) =>
  entry.Line.map(({ Amount, JournalEntryLineDetail: line }) => [
    line.AccountRef.value,
    line.PostingType === "Debit" ? Amount : -Amount,
    line.Entity ?? null
  ]).sort(([a], [b]) => String(b).localeCompare(String(a)));

/** Posts and voids a customer debit memo of 20, syncing after each. */
async function raiseAndVoid(
  f: Company,
  client: Parameters<typeof loadIntegrationTopology>[0],
  postingSync: Record<string, unknown>
) {
  const { db, companyId } = f;
  const integration = ProviderID.QUICKBOOKS;
  const metadata = {
    syncConfig: { entities: { creditMemo: { enabled: true } } },
    settings: {
      syncEnabled: true,
      postingSync: {
        families: {
          ar: "documents",
          ap: "documents",
          creditMemo: "documents",
          supplierCredit: "none"
        },
        ...postingSync
      }
    }
  };
  await stampCutover(f);
  await db
    .insertInto("companyIntegration")
    .values({
      id: integration,
      companyId,
      active: true,
      metadata: metadata as never,
      updatedBy: "system"
    })
    .execute();
  const memoId = await draftCreditMemo(f);
  await db
    .updateTable("memo")
    .set({ direction: "Debit" })
    .where("id", "=", memoId)
    .where("companyId", "=", companyId)
    .execute();
  const { receivablesAccount } = await db
    .selectFrom("accountDefault")
    .select("receivablesAccount")
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();
  const mapping = createMappingService(db, companyId);
  await mapping.link("customer", f.customerId, integration, "17");
  await mapping.link("account", receivablesAccount, integration, "84");
  await mapping.link("account", f.account("sales-discount"), integration, "79");

  const sync = async (scope: string) => {
    const journals = await db
      .selectFrom("journal")
      .select("id")
      .where("companyId", "=", companyId)
      .where("sourceType", "=", "Debit Memo")
      .execute();
    const topology = await loadIntegrationTopology(client, companyId);
    await reconcileEntities({
      client,
      database: db,
      companyId,
      providerId: integration,
      integrationMetadata: metadata,
      topology,
      createdBy: USER,
      scope,
      refs: journals.map(({ id }) => ({
        entityType: "journalEntry",
        entityId: id
      }))
    });
    await drainSyncOperations({
      client,
      database: db,
      companyId,
      integration,
      provider: qboProvider({ companyId }),
      integrationMetadata: metadata,
      topology
    });
  };
  for (const type of ["post", "void"] as const) {
    unwrap(
      await invokePosting(
        handlesOf(f.ctx),
        "post-memo",
        { type, memoId },
        postMemo
      )
    );
    await sync(type);
  }
  return db
    .selectFrom("accountingSyncOperation")
    .select(["status", "errorCode"])
    .where("companyId", "=", companyId)
    .where("entityType", "=", "journalEntry")
    .execute();
}

test("with debit memos on, its journal names the customer, and so does its void", async ({
  client,
  company
}) => {
  const operations = await raiseAndVoid(company, client, { debitMemos: true });

  const customer = { Type: "Customer", EntityRef: { value: "17" } };
  expect(booked(entries[0]!)).toEqual([
    ["84", 20, customer],
    ["79", -20, null]
  ]);
  expect(entries).toHaveLength(2);
  expect(booked(entries[1]!)).toEqual([
    ["84", -20, customer],
    ["79", 20, null]
  ]);
  expect(operations.map(({ status }) => status)).toEqual([
    "Completed",
    "Completed"
  ]);
});

test("an install without the setting sends nothing, as before", async ({
  client,
  company
}) => {
  const operations = await raiseAndVoid(company, client, {});

  expect(entries).toEqual([]);
  expect(operations.map(({ errorCode }) => errorCode)).toEqual([
    "DOC_BACKED",
    "DOC_BACKED"
  ]);
});
