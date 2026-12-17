// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { JournalEntrySyncError } from "./posting";
import {
  BaseEntitySyncer,
  dependencyFailure,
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

/** The base sync path with a provider that throws at the step `throws` names. */
class TestSyncer extends BaseEntitySyncer<Local, Remote, never> {
  /** Thrown by the step it names, standing in for a provider call there. */
  throws: { at: "map" | "batch" | "pull"; error: unknown } | null = null;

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
    return `remote-${localId}`;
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

// No database: a stop in these steps comes before any read or write. What a
// push writes is tested in
// tests/integration/integrations/accounting-sync/base-syncer.ee.test.ts.
function syncer(context: Partial<SyncContext> = {}) {
  return new TestSyncer({
    database: undefined as never,
    companyId: "company-1",
    provider: { id: "xero" } as never,
    config: { enabled: true, direction: "push-to-accounting", owner: "carbon" },
    entityType: "bill",
    ...context
  });
}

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
      const push = syncer();
      const thrown = error();
      push.throws = { at, error: thrown };

      const result = await push.pushBatchToAccounting(["a", "b"]);

      expect(result.stoppedBy).toBe(thrown);
      expect(result.results).toEqual([]);
    }
  );

  it("met in the batch pull stops the batch with no entity closed", async () => {
    const pull = syncer();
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

describe("dependencyFailure", () => {
  // Live: "Dependency failed: Could not sync customer cust_…. Error:
  // [object Object]", Failed, with the customer's own reason lost.
  it("parks a document with the reason the record it needs did not sync", () => {
    expect(
      dependencyFailure({
        type: "customer",
        localId: "cust_1",
        skipped: false,
        cause: {
          errorCode: "NAME_EXISTS",
          message:
            'QuickBooks Online already has an entity named "Books by Bessie"',
          warning: true
        }
      })
    ).toEqual({
      errorCode: "DEPENDENCY_FAILED",
      warning: true,
      message:
        'Cannot sync until customer cust_1 syncs: QuickBooks Online already has an entity named "Books by Bessie"',
      metadata: {
        dependencyType: "customer",
        dependencyId: "cust_1",
        causeErrorCode: "NAME_EXISTS"
      }
    });
  });

  it("fails, rather than parks, on a dependency's transient failure", () => {
    expect(
      dependencyFailure({
        type: "customer",
        localId: "cust_1",
        skipped: false,
        cause: "[quickbooks] create customer failed: 503"
      })
    ).toMatchObject({ errorCode: "DEPENDENCY_FAILED", warning: false });
  });

  it("passes a refused connection through as the document's own failure", () => {
    const refused = {
      errorCode: "AUTH_REVOKED" as const,
      message: "The connection was revoked",
      warning: true
    };
    expect(
      dependencyFailure({
        type: "customer",
        localId: "cust_1",
        skipped: false,
        cause: refused
      })
    ).toBe(refused);
  });

  it("says when the record's sync is turned off", () => {
    expect(
      dependencyFailure({
        type: "invoice",
        localId: "inv_1",
        skipped: true,
        cause: undefined
      }).message
    ).toBe("Cannot sync until invoice inv_1 syncs: its sync is turned off");
  });
});
