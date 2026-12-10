// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Writers of one method: the revision check makes exactly one of two win,
// a retry with the same key returns the first commit, a locked parent or
// recorded floor work refuses the change, and a job status waits
// behind a commit to its job (.ai/specs/2026-12-09-methods-editor-redesign.md).

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { type Company, createJob, seed, USER } from "@tests/helpers/company";
import { createMethodImport } from "@tests/helpers/method-import";
import { race, raceRounds, raceTimeout } from "@tests/helpers/race";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import type { MethodChange, MethodRoot } from "~/modules/items/items.models";
import { commitMethodChange } from "~/modules/items/items.service";

type Db = Kysely<KyselyDatabase>;

/** A Draft make method with one operation, and that operation's lineage. */
async function draftMethod(db: Db) {
  const m = await createMethodImport(db);
  const makeMethodId = await m.methodOf("ASSY");
  const operation = await db
    .insertInto("methodOperation")
    .values({
      makeMethodId,
      order: 1,
      description: "Cut",
      processId: m.processId("machining"),
      companyId: m.companyId,
      createdBy: USER
    })
    .returning("lineageId")
    .$narrowType<{ lineageId: string }>()
    .executeTakeFirstOrThrow();
  return {
    m,
    root: { type: "make", id: makeMethodId } as MethodRoot,
    rename: (description: string): MethodChange[] => [
      {
        op: "update",
        entity: "operation",
        lineageId: operation.lineageId,
        fields: { description }
      }
    ]
  };
}

const commit = (
  db: Db,
  companyId: string,
  root: MethodRoot,
  changes: MethodChange[],
  over: {
    baseRevision?: number;
    idempotencyKey?: string;
    message?: string;
  } = {}
) =>
  commitMethodChange(db, {
    root,
    baseRevision: over.baseRevision ?? 0,
    changes,
    message: over.message ?? "Rename",
    source: "API",
    idempotencyKey: over.idempotencyKey ?? `test:${crypto.randomUUID()}`,
    userId: USER,
    companyId
  });

const revisions = (db: Db, companyId: string, makeMethodId: string) =>
  db
    .selectFrom("methodRevision")
    .select(["revision", "message"])
    .where("companyId", "=", companyId)
    .where("makeMethodId", "=", makeMethodId)
    .execute();

const ROUNDS = raceRounds(4);

test(
  "two commits on the same base make one revision, and the other is a conflict",
  async ({ db }) => {
    await race({
      rounds: ROUNDS,
      setup: () => draftMethod(db),
      operations: {
        mine: (conn, s) =>
          commit(conn, s.m.companyId, s.root, s.rename("Mine")),
        theirs: (conn, s) =>
          commit(conn, s.m.companyId, s.root, s.rename("Theirs"))
      },
      invariant: async (s, outcomes) => {
        const results = [outcomes.mine, outcomes.theirs].map((o) =>
          o.ok ? (o.value as { ok: boolean; error?: string }) : o
        );
        expect(results.map((r) => (r.ok ? "ok" : r.error)).sort()).toEqual([
          "ok",
          "revision_conflict"
        ]);
        expect(await revisions(db, s.m.companyId, s.root.id)).toHaveLength(1);
      }
    });
  },
  raceTimeout(ROUNDS, 1_500)
);

test("a commit waiting on another's revision is refused with the commit that came first", async ({
  db,
  connect
}) => {
  const s = await draftMethod(db);
  const holder = await connect();
  const waiter = await connect();
  const [holderPid, waiterPid] = await Promise.all([
    backendPid(holder),
    backendPid(waiter)
  ]);

  let second: ReturnType<typeof commit> | undefined;
  await holder.transaction().execute(async (trx) => {
    const first = await commit(trx, s.m.companyId, s.root, s.rename("First"), {
      message: "First"
    });
    expect(first).toMatchObject({ ok: true, revision: 1 });
    second = commit(waiter, s.m.companyId, s.root, s.rename("Second"));
    await waitUntilBlocked(db, holderPid, waiterPid);
  });

  expect(await second).toMatchObject({
    ok: false,
    error: "revision_conflict",
    head: 1,
    commits: [{ revision: 1, message: "First" }],
    conflicts: [{ entity: "operation", field: "description" }]
  });
  expect(await revisions(db, s.m.companyId, s.root.id)).toEqual([
    { revision: 1, message: "First" }
  ]);
});

test("a retry with the same idempotency key waits for the first commit and returns it", async ({
  db,
  connect
}) => {
  const s = await draftMethod(db);
  const key = `test:${crypto.randomUUID()}`;
  const holder = await connect();
  const waiter = await connect();
  const [holderPid, waiterPid] = await Promise.all([
    backendPid(holder),
    backendPid(waiter)
  ]);

  let retry: ReturnType<typeof commit> | undefined;
  await holder.transaction().execute(async (trx) => {
    const first = await commit(trx, s.m.companyId, s.root, s.rename("Once"), {
      idempotencyKey: key
    });
    expect(first).toMatchObject({ ok: true, revision: 1, replayed: false });
    retry = commit(waiter, s.m.companyId, s.root, s.rename("Once"), {
      idempotencyKey: key
    });
    await waitUntilBlocked(db, holderPid, waiterPid);
  });

  expect(await retry).toMatchObject({ ok: true, revision: 1, replayed: true });
  expect(await revisions(db, s.m.companyId, s.root.id)).toHaveLength(1);
});

test("an idempotency key already used on another method is refused, and that method does not change", async ({
  db
}) => {
  const s = await draftMethod(db);
  const key = `test:${crypto.randomUUID()}`;
  const twin: MethodRoot = { type: "make", id: await s.m.methodOf("TWIN") };
  await commit(db, s.m.companyId, s.root, s.rename("Once"), {
    idempotencyKey: key
  });

  const reused = await commit(
    db,
    s.m.companyId,
    twin,
    [
      {
        op: "create",
        entity: "operation",
        ref: "op",
        fields: { description: "Weld", processId: s.m.processId("machining") }
      }
    ],
    { idempotencyKey: key }
  );

  expect(reused).toEqual({ ok: false, error: "idempotency_key_reused" });
  expect(await revisions(db, s.m.companyId, twin.id)).toEqual([]);
});

test("a change naming another company's row is refused", async ({ db }) => {
  const s = await draftMethod(db);
  const other = await createMethodImport(db);

  const result = await commit(db, s.m.companyId, s.root, [
    {
      op: "create",
      entity: "operation",
      ref: "op",
      fields: { description: "Weld", processId: other.processId("machining") }
    }
  ]);

  expect(result).toMatchObject({
    ok: false,
    error: "change_refused",
    refusals: [{ code: "foreign_reference", entity: "operation", key: "op" }]
  });
  expect(await revisions(db, s.m.companyId, s.root.id)).toEqual([]);
});

test("a commit waits behind a method import of its item instead of deadlocking with it", async ({
  db,
  connect
}) => {
  const s = await draftMethod(db);
  const holder = await connect();
  const waiter = await connect();
  const [holderPid, waiterPid] = await Promise.all([
    backendPid(holder),
    backendPid(waiter)
  ]);

  let pending: ReturnType<typeof commit> | undefined;
  await holder.transaction().execute(async (trx) => {
    // The import's order: the item, then its make methods.
    await trx
      .selectFrom("item")
      .select("id")
      .where("id", "=", s.m.itemId("ASSY"))
      .forNoKeyUpdate()
      .execute();
    pending = commit(waiter, s.m.companyId, s.root, s.rename("After import"));
    await waitUntilBlocked(db, holderPid, waiterPid);
    await trx
      .selectFrom("makeMethod")
      .select("id")
      .where("id", "=", s.root.id)
      .forNoKeyUpdate()
      .execute();
  });

  expect(await pending).toMatchObject({ ok: true, revision: 1 });
});

test("a commit to an Active version is refused and moves no revision", async ({
  db
}) => {
  const s = await draftMethod(db);
  await db
    .updateTable("makeMethod")
    .set({ status: "Active" })
    .where("id", "=", s.root.id)
    .where("companyId", "=", s.m.companyId)
    .execute();

  expect(
    await commit(db, s.m.companyId, s.root, s.rename("Late"))
  ).toMatchObject({ ok: false, error: "method_not_editable" });
  expect(
    await db
      .selectFrom("makeMethod")
      .select("revision")
      .where("id", "=", s.root.id)
      .executeTakeFirstOrThrow()
  ).toEqual({ revision: 0 });
});

/** A job operation with one step the floor recorded a result on. */
async function recordedJobStep(f: Company) {
  const job = await createJob(f, "commit");
  const step = await f.db
    .insertInto("jobOperationStep")
    .values({
      operationId: job.operationId,
      name: "Torque",
      type: "Task",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning(["id", "lineageId"])
    .$narrowType<{ lineageId: string }>()
    .executeTakeFirstOrThrow();
  await seed(f, (trx) =>
    trx
      .insertInto("jobOperationStepRecord")
      .values({
        jobOperationStepId: step.id,
        booleanValue: true,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  const makeMethod = await f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", job.jobId)
    .where("parentMaterialId", "is", null)
    .executeTakeFirstOrThrow();
  return {
    ...job,
    step,
    root: { type: "job", id: makeMethod.id } as MethodRoot
  };
}

test("a job step with a recorded result cannot be deleted, but its text can change", async ({
  company
}) => {
  const job = await recordedJobStep(company);

  expect(
    await commit(company.db, company.companyId, job.root, [
      { op: "delete", entity: "step", lineageId: job.step.lineageId }
    ])
  ).toMatchObject({
    ok: false,
    error: "change_refused",
    refusals: [{ code: "step_has_records" }]
  });
  expect(
    await commit(company.db, company.companyId, job.root, [
      {
        op: "update",
        entity: "step",
        lineageId: job.step.lineageId,
        fields: { name: "Torque to 12 Nm" }
      }
    ])
  ).toMatchObject({ ok: true, revision: 1 });
});

test("a job's status waits for a commit to its method to finish", async ({
  company,
  connect
}) => {
  const job = await recordedJobStep(company);
  const holder = await connect();
  const closer = await connect();
  const [holderPid, closerPid] = await Promise.all([
    backendPid(holder),
    backendPid(closer)
  ]);

  let closing: Promise<unknown> | undefined;
  await holder.transaction().execute(async (trx) => {
    expect(
      await commit(trx, company.companyId, job.root, [
        {
          op: "update",
          entity: "step",
          lineageId: job.step.lineageId,
          fields: { name: "Torque to 12 Nm" }
        }
      ])
    ).toMatchObject({ ok: true });
    closing = closer
      .updateTable("job")
      .set({ status: "Completed" })
      .where("id", "=", job.jobId)
      .where("companyId", "=", company.companyId)
      .execute();
    await waitUntilBlocked(company.db, holderPid, closerPid);
  });

  await closing;
});
