// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// A push is a success only once its mapping is saved, and a rate limit stops
// it without closing the entity. The provider is the faked boundary: a syncer
// whose remote calls answer from the test. What stops a batch is tested by
// value in packages/ee/src/accounting/core/types.test.ts.

import {
  BaseEntitySyncer,
  DEFAULT_SYNC_CONFIG,
  RatelimitError,
  type RemoteUpsertOutcome,
  type SyncContext,
  XeroProvider
} from "@carbon/ee/accounting";
import { insertCompany, newCompany, seedBatch } from "@tests/helpers/company";
import { type Db, withRefusedWrites } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";

type Local = { id: string; updatedAt: string };
type Remote = { id: string };

/** Bills that exist locally as their ids, created remotely as `remote-<id>`,
 *  unless `throws` stops the mapping step. */
class TestSyncer extends BaseEntitySyncer<Local, Remote, never> {
  throws: unknown = null;

  protected async fetchLocal(id: string) {
    return { id, updatedAt: "2026-11-25T10:00:00.000Z" };
  }
  protected async fetchLocalBatch(ids: string[]) {
    return new Map(
      ids.map((id) => [id, { id, updatedAt: "2026-11-25T10:00:00.000Z" }])
    );
  }
  protected async mapToRemote(local: Local) {
    if (this.throws) throw this.throws;
    return { id: local.id };
  }
  protected async upsertRemote(_: Remote, localId: string) {
    return `remote-${localId}`;
  }
  protected async upsertRemoteBatch(
    data: Array<{ localId: string; payload: Remote }>
  ): Promise<Map<string, RemoteUpsertOutcome>> {
    return this.upsertRemoteEach(data);
  }
  protected async fetchRemote() {
    return null;
  }
  protected async fetchRemoteBatch() {
    return new Map();
  }
  protected async mapToLocal() {
    return {};
  }
  protected getRemoteUpdatedAt() {
    return null;
  }
  protected async upsertLocal(): Promise<string> {
    throw new Error("push only");
  }
}

async function createSync(db: Db) {
  const company = newCompany();
  await seedBatch({ db }, (trx) => insertCompany(trx, company));
  const context: SyncContext = {
    database: db,
    companyId: company.companyId,
    provider: new XeroProvider({
      companyId: company.companyId,
      clientId: "client-id",
      clientSecret: "client-secret",
      accessToken: "token",
      refreshToken: "refresh",
      tenantId: company.companyId,
      syncConfig: DEFAULT_SYNC_CONFIG
    }),
    config: { enabled: true, direction: "push-to-accounting", owner: "carbon" },
    entityType: "bill"
  };
  return {
    companyId: company.companyId,
    syncer: () => new TestSyncer(context),
    mappedIds: async () =>
      (
        await db
          .selectFrom("externalIntegrationMapping")
          .select("entityId")
          .where("companyId", "=", company.companyId)
          .execute()
      ).map((row) => row.entityId)
  };
}

// A success closes its operation Completed: without its mapping, the next
// attempt finds no link and creates the document again.
test("a batch push whose mappings are not saved reports no success", async ({
  db
}) => {
  const sync = await createSync(db);

  const result = await withRefusedWrites(
    db,
    "externalIntegrationMapping",
    sql`"companyId" = ${sql.lit(sync.companyId)}`,
    () => sync.syncer().pushBatchToAccounting(["a", "b"])
  );

  expect(result.successCount).toBe(0);
  expect(result.results).toMatchObject([
    { status: "error", localId: "a" },
    { status: "error", localId: "b" }
  ]);
  expect(await sync.mappedIds()).toEqual([]);
});

// Closed Failed, the entity would wait for a person to retry it; the drain
// retries a rate limit itself.
test("a rate limit met in one push reaches the caller, and nothing is mapped", async ({
  db
}) => {
  const sync = await createSync(db);
  const push = sync.syncer();
  const thrown = new RatelimitError("Rate limit exceeded", {
    retryAfterSeconds: 60
  });
  push.throws = thrown;

  await expect(push.pushToAccounting("a")).rejects.toBe(thrown);
  expect(await sync.mappedIds()).toEqual([]);
});
