// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// What a refused or unneeded customer push leaves for the sync queue.
// QuickBooks' HTTP API is the faked boundary.

import {
  isJournalEntrySyncFailure,
  ProviderID,
  SyncFactory
} from "@carbon/ee/accounting";
import {
  jsonResponse,
  qboProvider
} from "@packages/ee/src/accounting/providers/provider-test-fixture";
import type { Db } from "@tests/helpers/database";
import { createInvoicedCompany } from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeEach, vi } from "vitest";

const writes: string[] = [];
/** The customer QuickBooks holds, and the names it was sent. */
let held: { Id: string; SyncToken: string; DisplayName: string } | null = null;
const names: string[] = [];
const realFetch = globalThis.fetch;
vi.stubGlobal(
  "fetch",
  async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.host.endsWith("quickbooks.api.intuit.com"))
      return realFetch(input, init);
    if ((init.method ?? "GET") === "GET")
      return jsonResponse(
        held
          ? { Customer: held, QueryResponse: { Customer: [held] } }
          : { QueryResponse: {} }
      );
    writes.push(url.pathname);
    if (held) {
      const body = JSON.parse(String(init.body)) as { DisplayName: string };
      names.push(body.DisplayName);
      return jsonResponse({ Customer: { ...held, ...body } });
    }
    return jsonResponse(
      {
        Fault: {
          Error: [
            {
              Message: "Duplicate Name Exists Error",
              Detail: "The name supplied already exists.",
              code: "6240"
            }
          ],
          type: "ValidationFault"
        }
      },
      400
    );
  }
);
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  writes.length = 0;
  names.length = 0;
  held = null;
});

async function customerPush(db: Db) {
  const f = await createInvoicedCompany(db);
  return {
    ...f,
    syncer: SyncFactory.getSyncer({
      database: db,
      companyId: f.companyId,
      provider: qboProvider({ companyId: f.companyId }),
      config: { enabled: true, direction: "two-way", owner: "carbon" },
      entityType: "customer",
      attempted: { entityType: "customer", ids: new Map() }
    })
  };
}

test("a name QuickBooks already has stays a structured warning, alone and in a batch", async ({
  db
}) => {
  const { syncer, customerId } = await customerPush(db);

  const alone = await syncer.pushToAccounting(customerId);
  const batch = await syncer.pushBatchToAccounting([customerId]);

  for (const result of [alone, batch.results[0]!]) {
    expect(result.status).toBe("error");
    expect(isJournalEntrySyncFailure(result.error)).toBe(true);
    expect(result.error).toMatchObject({
      errorCode: "NAME_EXISTS",
      warning: true
    });
  }
  expect(batch.errorCount).toBe(1);
});

test("a linked customer that has not changed since is not sent", async ({
  db
}) => {
  const { syncer, companyId, customerId } = await customerPush(db);
  await db
    .insertInto("externalIntegrationMapping")
    .values({
      entityType: "customer",
      entityId: customerId,
      integration: ProviderID.QUICKBOOKS,
      companyId,
      externalId: "42",
      lastSyncedAt: "2100-01-01T00:00:00.000Z"
    })
    .execute();

  expect(await syncer.pushToAccounting(customerId)).toMatchObject({
    status: "skipped",
    remoteId: "42"
  });
  expect(writes).toEqual([]);
});

test.for([
  ["keeps QuickBooks' capitals when the company chose that", true, true],
  ["takes Carbon's capitals while the setting is missing", undefined, false]
] as const)(
  "a linked customer %s",
  async ([, keepPartyNames, kept], { db }) => {
    const { syncer, companyId, customerId } = await customerPush(db);
    const ours = customerId.replace(/-customer$/, "");
    const theirs = ours.toUpperCase();
    await db
      .insertInto("companyIntegration")
      .values({
        id: ProviderID.QUICKBOOKS,
        companyId,
        active: true,
        metadata: {
          settings: { postingSync: { keepPartyNames } }
        } as never,
        updatedBy: "system"
      })
      .execute();
    held = { Id: "42", SyncToken: "0", DisplayName: theirs };

    expect(await syncer.pushToAccounting(customerId)).toMatchObject({
      status: "success",
      remoteId: "42"
    });
    expect(names).toEqual([kept ? theirs : ours]);
  }
);
