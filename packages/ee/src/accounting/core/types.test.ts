// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { type FakeDatabase, fakeDatabase } from "./fake-database-test-fixture";
import { JournalEntrySyncError } from "./posting";
import {
  BaseEntitySyncer,
  getPushedVersion,
  type RemoteUpsertOutcome,
  type SyncContext,
  toSyncResultError
} from "./types";
import { AccountingAuthError, RatelimitError } from "./utils";

describe("getPushedVersion", () => {
  // The forms an `updatedAt` reaches a syncer in: PostgREST's ISO text, a
  // Postgres text cast, and the JS Date the pg driver decodes a timestamptz to.
  it.each([
    ["2026-11-25T10:00:00.123456+00:00", "2026-11-25T10:00:00.123Z"],
    ["2026-11-25 10:00:00.123456+00", "2026-11-25T10:00:00.123Z"],
    ["2026-11-25 15:30:00+05:30", "2026-11-25T10:00:00.000Z"],
    ["2026-11-25T10:00:00Z", "2026-11-25T10:00:00.000Z"]
  ])("reads the instant of the timestamp %s", (updatedAt, version) => {
    expect(getPushedVersion({ updatedAt })).toBe(version);
  });

  it("reads the instant of a decoded Date", () => {
    expect(
      getPushedVersion({ updatedAt: new Date(Date.UTC(2026, 10, 25, 10)) })
    ).toBe("2026-11-25T10:00:00.000Z");
  });
});

type Local = { id: string; updatedAt: string };
type Remote = { id: string };

/**
 * The base push path with a provider that answers from `answer`: a remote
 * id, or a thrown error, per document. Writes land in the fake database.
 */
class TestSyncer extends BaseEntitySyncer<Local, Remote, never> {
  answer: (localId: string) => string = (localId) => `remote-${localId}`;
  /** Thrown by the step it names, standing in for a provider call there. */
  throws: { at: "map" | "batch" | "pull"; error: unknown } | null = null;
  /** What `mayExistRemotely` said for each create. */
  lookedUp = new Map<string, boolean>();

  protected async fetchLocal(id: string) {
    return { id, updatedAt: "2026-11-25T10:00:00.000Z" };
  }
  protected async fetchLocalBatch(ids: string[]) {
    return new Map(
      ids.map((id) => [id, { id, updatedAt: "2026-11-25T10:00:00.000Z" }])
    );
  }
  protected async mapToRemote(local: Local) {
    if (this.throws?.at === "map") throw this.throws.error;
    return { id: local.id };
  }
  protected async upsertRemote(_: Remote, localId: string) {
    this.lookedUp.set(localId, this.mayExistRemotely(localId));
    return this.answer(localId);
  }
  protected async upsertRemoteBatch(
    data: Array<{ localId: string; payload: Remote }>
  ): Promise<Map<string, RemoteUpsertOutcome>> {
    if (this.throws?.at === "batch") throw this.throws.error;
    return this.upsertRemoteEach(data);
  }
  protected async fetchRemote() {
    return null;
  }
  protected async fetchRemoteBatch() {
    if (this.throws?.at === "pull") throw this.throws.error;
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

function syncer(db: FakeDatabase, context: Partial<SyncContext> = {}) {
  return new TestSyncer({
    database: db.database,
    companyId: "company-1",
    provider: { id: "xero" } as never,
    config: { enabled: true, direction: "push-to-accounting", owner: "carbon" },
    entityType: "bill",
    ...context
  });
}

const mappedIds = (db: FakeDatabase) =>
  db.rows("externalIntegrationMapping").map((row) => row.entityId);

describe("BaseEntitySyncer.pushBatchToAccounting", () => {
  // A success closes its operation Completed: without its mapping, the next
  // attempt finds no link and creates the document again.
  it("reports no success for a document whose mapping was not saved", async () => {
    const db = fakeDatabase();
    db.failNextWrite(
      "externalIntegrationMapping",
      new Error("connection reset")
    );

    const result = await syncer(db).pushBatchToAccounting(["a", "b"]);

    expect(result.results).toEqual([
      {
        status: "error",
        action: "none",
        localId: "a",
        error: "connection reset"
      },
      {
        status: "error",
        action: "none",
        localId: "b",
        error: "connection reset"
      }
    ]);
    expect(mappedIds(db)).toEqual([]);
  });
});

// A rate limit or a dead grant is not the entity's fault: closed Failed, the
// entity would wait for a person to retry it. The drain retries or counts it.
describe.each([
  [
    "a rate limit",
    () => new RatelimitError("Rate limit exceeded", { retryAfterSeconds: 60 })
  ],
  ["a dead grant", () => new AccountingAuthError("xero", 401, "invalid_grant")]
])("%s", (_, error) => {
  it.each(["map", "batch"] as const)(
    "met in the batch push's %s step stops the batch with no entity closed",
    async (at) => {
      const db = fakeDatabase();
      const push = syncer(db);
      const thrown = error();
      push.throws = { at, error: thrown };

      const result = await push.pushBatchToAccounting(["a", "b"]);

      expect(result.stoppedBy).toBe(thrown);
      expect(result.results).toEqual([]);
      expect(mappedIds(db)).toEqual([]);
    }
  );

  it("met in one push reaches the caller", async () => {
    const push = syncer(fakeDatabase());
    const thrown = error();
    push.throws = { at: "map", error: thrown };

    await expect(push.pushToAccounting("a")).rejects.toBe(thrown);
  });

  it("met in the batch pull stops the batch with no entity closed", async () => {
    const pull = syncer(fakeDatabase());
    const thrown = error();
    pull.throws = { at: "pull", error: thrown };

    const result = await pull.pullBatchFromAccounting(["r1"]);

    expect(result.stoppedBy).toBe(thrown);
    expect(result.results).toEqual([]);
  });
});

// The ledger reads a structured failure's code to decide Warning or Failed.
it("keeps a structured failure whole and flattens anything else to its message", () => {
  const failure = {
    errorCode: "NAME_TOO_LONG" as const,
    message: "too long",
    warning: true
  };
  expect(toSyncResultError(new JournalEntrySyncError(failure))).toEqual(
    failure
  );
  expect(toSyncResultError(new Error("boom"))).toBe("boom");
  expect(toSyncResultError("boom")).toBe("boom");
});
