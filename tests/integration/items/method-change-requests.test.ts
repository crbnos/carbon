// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// Under an approval rule on an item, a Draft version of its method saves
// directly and its release waits on an approver (a `methodRelease` approval
// request); a job's method still turns each change into a change request an
// approver merges (.ai/specs/implemented/2026-12-10-method-change-requests.md).

import { withTransaction } from "@carbon/database/client";
import { approveRequest } from "@carbon/ee/approvals.server";
import type { TwoCompanies } from "@tests/helpers/callers";
import {
  type Company,
  createJob,
  seed,
  unwrap,
  USER
} from "@tests/helpers/company";
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import type { MethodChange } from "~/modules/items/items.models";
import * as items from "~/modules/items/items.server";
import {
  approveMethodChangeRequest,
  createMakeMethodVersion,
  getMethodDraft,
  saveMethodDraft
} from "~/modules/items/items.service";
import * as production from "~/modules/production/production.server";
import { getMethod } from "~/modules/production/production.service";

type As = TwoCompanies["as"];

const HELD = { parts: "all", "production.jobs": "all" } as const;

/**
 * People, a process, an item `TWIN` with no rule, and a rule on the assembly
 * whose approvers are `approver` and `approver2`.
 */
async function people(company: Company, as: As) {
  const { companyId, prefix } = company;
  const user = (name: string) => `${prefix}-${name}`;
  const author = user("author");
  const other = user("other");
  const approver = user("approver");
  const approver2 = user("approver2");
  const fallbackApprover = user("fallback");
  const processId = `${prefix}-mcr-process`;
  const twinId = `${prefix}-twin`;

  await seed(company, async (trx) => {
    // No triggers: a user row would want the groups onboarding makes.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("user")
      .values(
        [author, other, approver, approver2, fallbackApprover].map((id) => ({
          id,
          email: `${id}@carbon.ms`,
          firstName: id,
          lastName: "Test"
        }))
      )
      .execute();
  });
  await seed(company, async (trx) => {
    await trx
      .insertInto("process")
      .values({
        id: processId,
        name: "Machining",
        defaultStandardFactor: "Minutes/Piece",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("item")
      .values({
        id: twinId,
        readableId: `${prefix}-TWIN`,
        name: "Twin",
        type: "Part",
        itemTrackingType: "Inventory",
        replenishmentSystem: "Make",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("approvalRule")
      .values({
        documentType: "methodChangeRequest",
        itemId: company.assemblyId,
        defaultApproverId: approver,
        approverGroupIds: [approver, approver2],
        companyId,
        createdBy: USER
      })
      .execute();
  });

  return {
    author,
    other,
    approver,
    approver2,
    fallbackApprover,
    processId,
    twinId,
    employee: (userId: string) => as.employee(HELD, { userId })
  };
}

// ---------------------------------------------------------------------------
// An item's method: Draft saves are direct, the release is approved.

/**
 * The assembly's version 1 (operation "Cut" with step "Saw"), made Active by
 * an approver, and its Draft copy, version 2.
 */
async function itemMethod(company: Company, as: As) {
  const p = await people(company, as);
  const { db, companyId } = company;
  const methodOf = async (itemId: string) =>
    (
      await db
        .selectFrom("makeMethod")
        .select("id")
        .where("itemId", "=", itemId)
        .where("companyId", "=", companyId)
        .executeTakeFirstOrThrow()
    ).id;
  const addOperation = async (makeMethodId: string) => {
    const operation = await db
      .insertInto("methodOperation")
      .values({
        makeMethodId,
        order: 1,
        processId: p.processId,
        description: "Cut",
        companyId,
        createdBy: USER
      })
      .returning(["id", "lineageId"])
      .$narrowType<{ lineageId: string }>()
      .executeTakeFirstOrThrow();
    const step = await db
      .insertInto("methodOperationStep")
      .values({
        operationId: operation.id,
        name: "Saw",
        type: "Task",
        companyId,
        createdBy: USER
      })
      .returning("lineageId")
      .$narrowType<{ lineageId: string }>()
      .executeTakeFirstOrThrow();
    return { operation: operation.lineageId, step: step.lineageId };
  };

  const v1 = await methodOf(company.assemblyId);
  const lineage = await addOperation(v1);
  unwrap(await items.activateMethodVersion(p.employee(p.approver), { id: v1 }));
  const copied = await createMakeMethodVersion(getTestServiceRoleClient(), db, {
    copyFromId: v1,
    version: 2,
    companyId,
    createdBy: USER
  });
  if (copied.error) throw copied.error;
  const v2 = copied.data.id;
  const twin = await methodOf(p.twinId);
  const twinLineage = await addOperation(twin);

  const head = async (makeMethodId: string) =>
    (
      await db
        .selectFrom("makeMethod")
        .select("revision")
        .where("id", "=", makeMethodId)
        .where("companyId", "=", companyId)
        .executeTakeFirstOrThrow()
    ).revision;

  return {
    ...p,
    v1,
    v2,
    twin,
    twinLineage,
    lineage,
    head,
    /** A direct save of the step's name, on the version's head. */
    async rename(makeMethodId: string, name: string, by = p.author) {
      return items.commitItemMethod(p.employee(by), {
        makeMethodId,
        baseRevision: await head(makeMethodId),
        message: "Rename",
        source: "API",
        changes: [
          {
            op: "update",
            entity: "step",
            lineageId: lineage.step,
            fields: { name }
          }
        ]
      });
    },
    request: (by = p.author, note = "Saw the long way") =>
      items.requestMethodRelease(p.employee(by), {
        makeMethodId: v2,
        note
      }),
    decide: (decision: "Approved" | "Rejected", by = p.approver) =>
      items.decideMethodRelease(p.employee(by), {
        makeMethodId: v2,
        decision,
        notes: decision === "Rejected" ? "Not yet" : undefined
      }),
    /** The version's release requests, newest first. */
    releases: () =>
      db
        .selectFrom("approvalRequest")
        .select(["status", "requestedBy", "decisionBy", "decisionNotes"])
        .where("documentType", "=", "methodRelease")
        .where("documentId", "=", v2)
        .where("companyId", "=", companyId)
        .orderBy("requestedAt", "desc")
        .execute(),
    /** The item's versions, oldest first, as `[version, status, label]`. */
    versions: async () =>
      (
        await db
          .selectFrom("makeMethod")
          .select(["version", "status", "versionLabel"])
          .where("itemId", "=", company.assemblyId)
          .where("companyId", "=", companyId)
          .orderBy("version")
          .execute()
      ).map((m) => [Number(m.version), m.status, m.versionLabel])
  };
}

test("with a rule on the item, a Draft save commits directly", async ({
  as,
  company
}) => {
  const f = await itemMethod(company, as);
  const head = await f.head(f.v2);

  const result = await f.rename(f.v2, "Saw slowly");

  unwrap(result);
  expect(result.isOk() && result.value).toMatchObject({
    ok: true,
    revision: head + 1
  });
  const open = await company.db
    .selectFrom("methodChangeRequest")
    .select("id")
    .where("companyId", "=", company.companyId)
    .execute();
  expect(open).toEqual([]);
});

// The per-row operations (the API, MCP) commit too.
test("with a rule on the item, a per-row change to a Draft commits directly", async ({
  as,
  company
}) => {
  const f = await itemMethod(company, as);
  const { id } = await company.db
    .selectFrom("methodOperation")
    .select("id")
    .where("makeMethodId", "=", f.v2)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();

  unwrap(await items.deleteMethodOperation(f.employee(f.author), { id }));

  expect(
    await company.db
      .selectFrom("methodOperation")
      .select("id")
      .where("makeMethodId", "=", f.v2)
      .where("companyId", "=", company.companyId)
      .execute()
  ).toEqual([]);
});

test("an Active version refuses edits, even under a rule", async ({
  as,
  company
}) => {
  const f = await itemMethod(company, as);

  const result = await f.rename(f.v1, "Saw slowly", f.approver);

  expect(result.isErr() && result.error).toMatchObject({
    category: "rule",
    message: "An Active or Archived version does not change: make a new version"
  });
});

test("an item's method takes no change requests and needs no approval to save", async ({
  as,
  company
}) => {
  const f = await itemMethod(company, as);

  const submitted = await items.submitMethodChange(f.employee(f.author), {
    root: { type: "make", id: f.v2 },
    baseRevision: await f.head(f.v2),
    message: "Change",
    changes: [
      {
        op: "update",
        entity: "step",
        lineageId: f.lineage.step,
        fields: { name: "Saw slowly" }
      }
    ],
    baseValues: { [`step:${f.lineage.step}:name`]: "Saw" }
  });
  const state = await items.getMethodApprovalState(f.employee(f.author), {
    root: { type: "make", id: f.v2 }
  });

  expect(submitted.isErr() && submitted.error).toMatchObject({
    category: "rule",
    message: "This method needs no approval. Save the change instead."
  });
  expect(state.isOk() && state.value).toEqual({
    required: false,
    canApprove: false,
    openCount: 0
  });
});

// The approver decides on the Draft as it was requested: it cannot vanish first.
test("a Draft waiting on its release is not discarded until the request is withdrawn", async ({
  as,
  company
}) => {
  const f = await itemMethod(company, as);
  unwrap(await f.request());
  const discard = () =>
    items.discardMethodVersion(f.employee(f.author), { id: f.v2 });

  expect(await discard()).toBeRefused({
    category: "rule",
    message:
      "A release request is waiting on this draft. Withdraw it before discarding the draft."
  });

  unwrap(
    await items.withdrawMethodRelease(f.employee(f.author), {
      makeMethodId: f.v2
    })
  );
  expect(unwrap(await discard())).toEqual({ id: f.v2, fallbackId: f.v1 });
});

test("requesting a release locks the Draft: every commit is refused as release pending", async ({
  as,
  company
}) => {
  const f = await itemMethod(company, as);
  unwrap(await f.rename(f.v2, "Saw slowly"));

  const requested = await f.request();
  unwrap(requested);
  const saved = await f.rename(f.v2, "Saw again");
  const { id } = await company.db
    .selectFrom("methodOperation")
    .select("id")
    .where("makeMethodId", "=", f.v2)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const perRow = await items.deleteMethodOperation(f.employee(f.author), {
    id
  });

  const pending = {
    category: "rule",
    error: "release_pending",
    message:
      "This version is waiting for release approval. Withdraw the request to change it."
  };
  expect(saved.isErr() && saved.error).toMatchObject(pending);
  expect(perRow.isErr() && perRow.error).toMatchObject(pending);
  expect(await f.releases()).toEqual([
    {
      status: "Pending",
      requestedBy: f.author,
      decisionBy: null,
      decisionNotes: null
    }
  ]);
});

test("a release shows its label, size, note and the changes from the Active version", async ({
  as,
  company
}) => {
  const f = await itemMethod(company, as);
  unwrap(await f.rename(f.v2, "Saw slowly"));
  unwrap(await f.request());

  const release = await items.getMethodRelease(f.employee(f.approver), {
    makeMethodId: f.v2
  });

  unwrap(release);
  expect(release.isOk() && release.value).toMatchObject({
    request: {
      status: "Pending",
      requestedBy: f.author,
      note: "Saw the long way",
      decisionBy: null
    },
    approval: { required: true, canApprove: true },
    versionLabel: "1.0.1",
    changeSize: "Patch",
    diff: [
      {
        entity: "step",
        lineageId: f.lineage.step,
        op: "update",
        fields: { name: { before: "Saw", after: "Saw slowly" } }
      }
    ]
  });
});

test("approving a release makes the version Active with the bumped label and runs the Patch rollout", async ({
  as,
  company
}) => {
  const f = await itemMethod(company, as);
  const { jobId } = await createJob(company, "rollout");
  await getMethod(as.system(), {
    type: "itemToJob",
    sourceId: company.assemblyId,
    targetId: jobId,
    parts: {
      billOfMaterial: true,
      billOfProcess: true,
      parameters: true,
      tools: true,
      steps: true,
      workInstructions: true
    }
  });
  unwrap(await f.rename(f.v2, "Saw slowly"));
  unwrap(await f.request());

  const approved = await f.decide("Approved");

  unwrap(approved);
  expect(approved.isOk() && approved.value).toMatchObject({
    release: { versionLabel: "1.0.1", changeSize: "Patch" },
    rollout: { upgraded: 1, needsReview: 0 }
  });
  expect(await f.versions()).toEqual([
    [1, "Archived", "1.0.0"],
    [2, "Active", "1.0.1"]
  ]);
  expect(await f.releases()).toEqual([
    {
      status: "Approved",
      requestedBy: f.author,
      decisionBy: f.approver,
      decisionNotes: null
    }
  ]);
  expect(
    receivedEvents({ companyId: company.companyId, jobId }).map(
      ({ name, data }) => [name, data.makeMethodId]
    )
  ).toEqual([["carbon/method-upgrade", f.v2]]);
});

test("rejecting a release keeps the version a Draft that takes changes again", async ({
  as,
  company
}) => {
  const f = await itemMethod(company, as);
  unwrap(await f.request());

  unwrap(await f.decide("Rejected"));

  expect(await f.releases()).toEqual([
    {
      status: "Rejected",
      requestedBy: f.author,
      decisionBy: f.approver,
      decisionNotes: "Not yet"
    }
  ]);
  expect(await f.versions()).toEqual([
    [1, "Active", "1.0.0"],
    [2, "Draft", null]
  ]);
  unwrap(await f.rename(f.v2, "Saw slowly"));
});

test("the one who asked or an approver withdraws a release, which unlocks the Draft", async ({
  as,
  company
}) => {
  const f = await itemMethod(company, as);
  unwrap(await f.request());
  const withdraw = (by: string) =>
    items.withdrawMethodRelease(f.employee(by), { makeMethodId: f.v2 });

  expect(await withdraw(f.other)).toMatchObject({
    error: { category: "forbidden" }
  });
  unwrap(await withdraw(f.author));

  expect((await f.releases()).map((r) => r.status)).toEqual(["Cancelled"]);
  unwrap(await f.rename(f.v2, "Saw slowly"));

  unwrap(await f.request());
  unwrap(await withdraw(f.approver2));
  expect((await f.releases()).map((r) => r.status)).toEqual([
    "Cancelled",
    "Cancelled"
  ]);
});

test("with no rule left on the item, an editor of the method withdraws a release", async ({
  as,
  company
}) => {
  const f = await itemMethod(company, as);
  unwrap(await f.request());
  await company.db
    .deleteFrom("approvalRule")
    .where("itemId", "=", company.assemblyId)
    .where("companyId", "=", company.companyId)
    .execute();

  unwrap(
    await items.withdrawMethodRelease(f.employee(f.other), {
      makeMethodId: f.v2
    })
  );

  expect((await f.releases()).map((r) => r.status)).toEqual(["Cancelled"]);
  unwrap(await f.rename(f.v2, "Saw slowly"));
});

test("a Draft's release counts the open jobs on the Active version; a released version names who released and approved it", async ({
  as,
  company
}) => {
  const f = await itemMethod(company, as);
  const { jobId } = await createJob(company, "impact");
  await getMethod(as.system(), {
    type: "itemToJob",
    sourceId: company.assemblyId,
    targetId: jobId,
    parts: {
      billOfMaterial: true,
      billOfProcess: true,
      parameters: true,
      tools: true,
      steps: true,
      workInstructions: true
    }
  });
  const release = async (makeMethodId: string) => {
    const read = await items.getMethodRelease(f.employee(f.other), {
      makeMethodId
    });
    unwrap(read);
    return read.isOk() ? read.value : null;
  };

  expect(await release(f.v2)).toMatchObject({
    request: null,
    requests: [],
    released: null,
    jobImpact: { openJobs: 1, fromVersionLabel: "1.0.0" }
  });
  expect(await release(f.v1)).toMatchObject({
    released: {
      by: f.approver,
      at: expect.any(String),
      versionLabel: "1.0.0",
      note: null,
      approvedBy: null,
      approvedByName: null
    },
    jobImpact: null
  });

  unwrap(await f.rename(f.v2, "Saw slowly"));
  unwrap(await f.request());
  unwrap(await f.decide("Approved"));

  const released = await release(f.v2);
  expect(released).toMatchObject({
    released: {
      by: f.approver,
      versionLabel: "1.0.1",
      note: "Saw the long way",
      approvedBy: f.approver,
      approvedByName: expect.stringContaining(f.approver)
    },
    jobImpact: null,
    requests: [
      {
        status: "Approved",
        requestedBy: f.author,
        decisionBy: f.approver,
        decisionByName: expect.stringContaining(f.approver)
      }
    ]
  });
  expect(released?.request).toEqual(released?.requests[0]);
});

test("only an approver makes a version Active or decides its release", async ({
  as,
  company
}) => {
  const f = await itemMethod(company, as);
  unwrap(await f.request());

  const activated = await items.activateMethodVersion(f.employee(f.author), {
    id: f.v2
  });
  const decided = await f.decide("Approved", f.author);
  const viaApprovals = await approveRequest(
    company.db,
    (
      await company.db
        .selectFrom("approvalRequest")
        .select("id")
        .where("documentType", "=", "methodRelease")
        .where("documentId", "=", f.v2)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).id,
    f.approver
  );

  expect(activated.isErr() && activated.error.category).toBe("forbidden");
  expect(decided.isErr() && decided.error.category).toBe("forbidden");
  // The generic approve cannot activate the version: it refuses a release.
  expect(viaApprovals.error).toEqual({
    message:
      "Approve this release on the method's Requests, which makes the version Active"
  });
  expect((await f.releases()).map((r) => r.status)).toEqual(["Pending"]);
  expect(await f.versions()).toEqual([
    [1, "Active", "1.0.0"],
    [2, "Draft", null]
  ]);
});

test("an approver who makes the version Active approves its waiting release, with the note they write", async ({
  as,
  company
}) => {
  const f = await itemMethod(company, as);
  unwrap(await f.request());

  unwrap(
    await items.activateMethodVersion(f.employee(f.approver2), {
      id: f.v2,
      releaseNote: "Released as asked"
    })
  );

  expect(await f.releases()).toEqual([
    expect.objectContaining({ status: "Approved", decisionBy: f.approver2 })
  ]);
  expect(
    await company.db
      .selectFrom("makeMethod")
      .select(["status", "releaseNote"])
      .where("id", "=", f.v2)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Active", releaseNote: "Released as asked" });
});

test("a release request is refused for an item no rule covers, an Active version, and a version already waiting", async ({
  as,
  company
}) => {
  const f = await itemMethod(company, as);
  const ask = (makeMethodId: string) =>
    items.requestMethodRelease(f.employee(f.author), {
      makeMethodId,
      note: "Release"
    });

  const twin = await ask(f.twin);
  const active = await ask(f.v1);
  unwrap(await ask(f.v2));
  const again = await ask(f.v2);

  expect(twin.isErr() && twin.error).toMatchObject({
    category: "rule",
    message: "This method needs no approval. Make it Active instead."
  });
  expect(active.isErr() && active.error).toMatchObject({
    category: "rule",
    message: "Only a Draft version is released"
  });
  expect(again.isErr() && again.error).toMatchObject({
    category: "conflict",
    message: "This version is already waiting for release approval"
  });
});

test("an item's release requests list newest first, a waiting one with the label it would take", async ({
  as,
  company
}) => {
  const f = await itemMethod(company, as);
  unwrap(await f.request(f.author, "First"));
  unwrap(await f.decide("Rejected"));
  unwrap(await f.rename(f.v2, "Saw slowly"));
  unwrap(await f.request(f.author, "Second"));

  const listed = await items.getMethodReleaseRequests(f.employee(f.other), {
    itemId: company.assemblyId
  });

  unwrap(listed);
  expect(
    listed.isOk() &&
      listed.value.map(({ status, versionLabel, changeSize, note }) => ({
        status,
        versionLabel,
        changeSize,
        note
      }))
  ).toEqual([
    {
      status: "Pending",
      versionLabel: "1.0.1",
      changeSize: "Patch",
      note: "Second"
    },
    { status: "Rejected", versionLabel: null, changeSize: null, note: "Second" }
  ]);
  const listedRow = await company.db
    .selectFrom("approvalRequests")
    .select(["documentReadableId", "documentDescription"])
    .where("documentType", "=", "methodRelease")
    .where("status", "=", "Pending")
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(listedRow.documentDescription).toBe("Second");
  expect(listedRow.documentReadableId).toMatch(/ version 2(\.00)?$/);
});

// ---------------------------------------------------------------------------
// A job's method: each change is a request an approver merges.

/**
 * A job of the assembly with operation "Assemble" and its step "Saw", under
 * the assembly's rule.
 */
async function jobMethod(company: Company, as: As) {
  const p = await people(company, as);
  const { db, companyId, prefix } = company;
  const job = await createJob(company, "mcr");
  const operation = await db
    .selectFrom("jobOperation")
    .select(["jobMakeMethodId", "lineageId"])
    .where("id", "=", job.operationId)
    .where("companyId", "=", companyId)
    .$narrowType<{ jobMakeMethodId: string; lineageId: string }>()
    .executeTakeFirstOrThrow();
  const step = await db
    .insertInto("jobOperationStep")
    .values({
      operationId: job.operationId,
      name: "Saw",
      type: "Task",
      companyId,
      createdBy: USER
    })
    .returning("lineageId")
    .$narrowType<{ lineageId: string }>()
    .executeTakeFirstOrThrow();
  const method = operation.jobMakeMethodId;
  const lineage = { operation: operation.lineageId, step: step.lineageId };

  return {
    ...p,
    job,
    method,
    lineage,
    /** A change to the operation's description, made from "Assemble". */
    describe: (description: string) => ({
      changes: [
        {
          op: "update",
          entity: "operation",
          lineageId: lineage.operation,
          fields: { description }
        }
      ] as MethodChange[],
      baseValues: {
        [`operation:${lineage.operation}:description`]: "Assemble"
      }
    }),
    /** A change to the step's name, made from "Saw". */
    rename: (name: string) => ({
      changes: [
        {
          op: "update",
          entity: "step",
          lineageId: lineage.step,
          fields: { name }
        }
      ] as MethodChange[],
      baseValues: { [`step:${lineage.step}:name`]: "Saw" }
    }),
    /** The author's request on the job's method. */
    async submit(
      change: { changes: MethodChange[]; baseValues: Record<string, unknown> },
      message = "Change",
      by = p.author
    ) {
      const result = await items.submitMethodChange(p.employee(by), {
        root: { type: "job", id: method },
        baseRevision: 0,
        message,
        ...change
      });
      return result.unwrap().id;
    },
    approve: (
      requestIds: string[],
      over: {
        by?: string;
        rows?: string[];
        resolutions?: Record<string, "current" | "request">;
      } = {}
    ) =>
      items.approveMethodChanges(p.employee(over.by ?? p.approver), {
        requestIds,
        rows: over.rows,
        resolutions: over.resolutions
      }),
    /** The revisions of the job's method. */
    revisions: () =>
      db
        .selectFrom("methodRevision")
        .select([
          "revision",
          "source",
          "changeRequestId",
          "approvedBy",
          "createdBy"
        ])
        .where("jobMakeMethodId", "=", method)
        .where("companyId", "=", companyId)
        .orderBy("revision")
        .execute(),
    status: async (requestId: string) =>
      (
        await db
          .selectFrom("methodChangeRequest")
          .select("status")
          .where("id", "=", requestId)
          .where("companyId", "=", companyId)
          .executeTakeFirstOrThrow()
      ).status,
    /** More operations on the job's method, with no steps. */
    async addOperations(descriptions: string[]) {
      const lineages: Record<string, string> = {};
      for (const [i, description] of descriptions.entries()) {
        const lineageId = `${prefix}-${description.toLowerCase()}`;
        lineages[description.toLowerCase()] = lineageId;
        await db
          .insertInto("jobOperation")
          .values({
            jobId: job.jobId,
            jobMakeMethodId: method,
            lineageId,
            order: i + 2,
            processId: p.processId,
            description,
            companyId,
            createdBy: USER
          })
          .execute();
      }
      return lineages;
    },
    /** The step's place: its operation's lineage and its sort order. */
    async stepPosition() {
      const row = await db
        .selectFrom("jobOperationStep")
        .innerJoin(
          "jobOperation",
          "jobOperation.id",
          "jobOperationStep.operationId"
        )
        .select([
          "jobOperation.lineageId as operation",
          "jobOperationStep.sortOrder as order"
        ])
        .where("jobOperationStep.lineageId", "=", lineage.step)
        .where("jobOperation.jobMakeMethodId", "=", method)
        .where("jobOperationStep.companyId", "=", companyId)
        .executeTakeFirstOrThrow();
      return { operation: row.operation, order: Number(row.order) };
    },
    stepNames: async () =>
      (
        await db
          .selectFrom("jobOperationStep")
          .innerJoin(
            "jobOperation",
            "jobOperation.id",
            "jobOperationStep.operationId"
          )
          .select("jobOperationStep.name")
          .where("jobOperation.jobMakeMethodId", "=", method)
          .where("jobOperationStep.companyId", "=", companyId)
          .orderBy("jobOperationStep.name")
          .execute()
      ).map((r) => r.name),
    operations: () =>
      db
        .selectFrom("jobOperation")
        .select(["description"])
        .where("jobMakeMethodId", "=", method)
        .where("companyId", "=", companyId)
        .orderBy("description")
        .execute()
  };
}

test("with a rule on the job's item, a direct save to the job's method is refused as approval required", async ({
  as,
  company
}) => {
  const f = await jobMethod(company, as);

  const result = await production.commitJobMethod(as.system(), {
    jobMakeMethodId: f.method,
    baseRevision: 0,
    message: "Direct",
    source: "API",
    changes: f.describe("Assemble fast").changes
  });
  const state = await items.getMethodApprovalState(f.employee(f.author), {
    root: { type: "job", id: f.method }
  });

  expect(result.isErr() && result.error).toMatchObject({
    category: "rule",
    error: "approval_required"
  });
  expect(await f.revisions()).toEqual([]);
  expect(state.isOk() && state.value).toEqual({
    required: true,
    canApprove: false,
    openCount: 0
  });
});

test("a proposal's dry run plans a change to a job's method a rule covers", async ({
  as,
  company
}) => {
  const f = await jobMethod(company, as);

  const proposed = await items.previewMethodCommit(f.employee(f.author), {
    root: { type: "job", id: f.method },
    baseRevision: 0,
    proposal: true,
    ...f.describe("Assemble fast")
  });

  unwrap(proposed);
  expect(proposed.isOk() && proposed.value).toMatchObject({
    refusals: [],
    conflicts: []
  });
  expect(proposed.isOk() && proposed.value.diff).toHaveLength(1);
});

test("an approved request writes one revision with the request and the approver", async ({
  as,
  company
}) => {
  const f = await jobMethod(company, as);
  const requestId = await f.submit(f.describe("Assemble fast"));

  const result = await f.approve([requestId]);

  expect(result.isOk() && result.value).toEqual({
    approved: [{ requestId, revision: 1 }]
  });
  expect(await f.revisions()).toEqual([
    {
      revision: 1,
      source: "Approval",
      changeRequestId: requestId,
      approvedBy: f.approver,
      createdBy: f.author
    }
  ]);
  expect(await f.operations()).toEqual([{ description: "Assemble fast" }]);
  expect(await f.status(requestId)).toBe("Approved");
});

test("the history of an approved revision names its approver and its request", async ({
  as,
  company
}) => {
  const f = await jobMethod(company, as);
  const requestId = await f.submit(f.describe("Assemble fast"));
  await f.approve([requestId]);

  const history = await production.getJobMethodCommits(f.employee(f.approver), {
    jobMakeMethodId: f.method
  });

  const request = await getTestServiceRoleClient()
    .from("methodChangeRequest")
    .select("readableId")
    .eq("id", requestId)
    .single();
  expect(history.isOk() && history.value.commits[0]).toMatchObject({
    revision: 1,
    createdBy: f.author,
    approvedBy: f.approver,
    changeRequestId: requestId,
    changeRequestReadableId: request.data?.readableId
  });
});

test("an approver's own save is approved at once and leaves no open request", async ({
  as,
  company
}) => {
  const f = await jobMethod(company, as);

  const result = await items.submitMethodChange(f.employee(f.approver), {
    root: { type: "job", id: f.method },
    baseRevision: 0,
    message: "Mine",
    ...f.describe("Assemble fast"),
    approve: {}
  });

  expect(result.isOk() && result.value.approval).toEqual({
    outcome: "approved",
    revision: 1,
    makeMethodId: f.method
  });
  expect(await f.revisions()).toEqual([
    {
      revision: 1,
      source: "Approval",
      changeRequestId: result.unwrap().id,
      approvedBy: f.approver,
      createdBy: f.approver
    }
  ]);
  const open = await items.getMethodChangeRequests(as.system(), {
    root: { type: "job", id: f.method }
  });
  expect(open.isOk() && open.value).toEqual([]);
});

test("submitting a request removes the author's draft of those changes", async ({
  as,
  company
}) => {
  const f = await jobMethod(company, as);
  const root = { type: "job", id: f.method } as const;
  const change = f.describe("Assemble fast");
  await saveMethodDraft(
    company.db,
    { root, baseRevision: 0, ...change },
    f.author,
    company.companyId
  );

  await f.submit(change);

  const left = await getMethodDraft(
    company.db,
    root,
    f.author,
    company.companyId
  );
  expect(left.draft).toBeNull();
});

test("approve all writes one revision per request, oldest first", async ({
  as,
  company
}) => {
  const f = await jobMethod(company, as);
  const first = await f.submit(f.describe("Assemble fast"), "First");
  const second = await f.submit(f.rename("Saw slow"), "Second");

  const result = await f.approve([second, first]);

  expect(result.isOk() && result.value).toEqual({
    approved: [
      { requestId: first, revision: 1 },
      { requestId: second, revision: 2 }
    ]
  });
  expect(
    (await f.revisions()).map((r) => [r.revision, r.changeRequestId])
  ).toEqual([
    [1, first],
    [2, second]
  ]);
  expect([await f.status(first), await f.status(second)]).toEqual([
    "Approved",
    "Approved"
  ]);
});

test("approve all stops at a conflict and returns that request with base, theirs and yours", async ({
  as,
  company
}) => {
  const f = await jobMethod(company, as);
  const first = await f.submit(f.describe("Assemble fast"), "First");
  const second = await f.submit(f.describe("Assemble slow"), "Second");
  const third = await f.submit(f.rename("Saw slow"), "Third");

  const result = await f.approve([first, second, third]);

  const conflicts = [
    {
      entity: "operation",
      lineageId: f.lineage.operation,
      field: "description",
      base: "Assemble",
      theirs: "Assemble fast",
      yours: "Assemble slow"
    }
  ];
  expect(result.isOk() && result.value).toEqual({
    approved: [{ requestId: first, revision: 1 }],
    returned: { requestId: second, conflicts }
  });
  expect([
    await f.status(first),
    await f.status(second),
    await f.status(third)
  ]).toEqual(["Approved", "Returned", "Open"]);
  expect(
    await company.db
      .selectFrom("methodChangeRequest")
      .select("conflicts")
      .where("id", "=", second)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ conflicts });
  expect(await f.revisions()).toHaveLength(1);
});

test("an approver who keeps the current value merges the rest of the request", async ({
  as,
  company
}) => {
  const f = await jobMethod(company, as);
  const first = await f.submit(f.describe("Assemble fast"), "First");
  const second = await f.submit(
    {
      changes: [
        ...f.describe("Assemble slow").changes,
        ...f.rename("Band saw").changes
      ],
      baseValues: {
        ...f.describe("Assemble slow").baseValues,
        ...f.rename("Band saw").baseValues
      }
    },
    "Second"
  );
  (await f.approve([first])).unwrap();

  const result = await f.approve([second], {
    resolutions: { [`operation:${f.lineage.operation}:description`]: "current" }
  });

  expect(result.isOk() && result.value).toEqual({
    approved: [{ requestId: second, revision: 2 }]
  });
  expect(await f.operations()).toEqual([{ description: "Assemble fast" }]);
  expect(await f.stepNames()).toEqual(["Band saw"]);
  expect(await f.status(second)).toBe("Approved");
});

test("an approver who takes the request's value overwrites the newer save", async ({
  as,
  company
}) => {
  const f = await jobMethod(company, as);
  const first = await f.submit(f.describe("Assemble fast"), "First");
  const second = await f.submit(f.describe("Assemble slow"), "Second");
  (await f.approve([first])).unwrap();

  const result = await f.approve([second], {
    resolutions: { [`operation:${f.lineage.operation}:description`]: "request" }
  });

  expect(result.isOk() && result.value).toEqual({
    approved: [{ requestId: second, revision: 2 }]
  });
  expect(await f.operations()).toEqual([{ description: "Assemble slow" }]);
  expect(await f.revisions()).toEqual([
    expect.objectContaining({ changeRequestId: first }),
    expect.objectContaining({
      changeRequestId: second,
      approvedBy: f.approver,
      createdBy: f.author
    })
  ]);
});

test("a conflict the approver picked no value for is refused and the request stays open", async ({
  as,
  company
}) => {
  const f = await jobMethod(company, as);
  const first = await f.submit(f.describe("Assemble fast"), "First");
  const second = await f.submit(f.describe("Assemble slow"), "Second");
  (await f.approve([first])).unwrap();

  const result = await f.approve([second], { resolutions: {} });

  expect(result.isErr() && result.error.message).toBe(
    "Choose a value for each conflict"
  );
  expect(await f.status(second)).toBe("Open");
  expect(await f.operations()).toEqual([{ description: "Assemble fast" }]);
  expect(await f.revisions()).toHaveLength(1);
});

test("a step moved since the request's move is a conflict the approver resolves", async ({
  as,
  company
}) => {
  const f = await jobMethod(company, as);
  const { weld, paint } = await f.addOperations(["Weld", "Paint"]);
  const sawAt = await f.stepPosition();
  const moveTo = (operation: string) => ({
    changes: [
      {
        op: "move",
        entity: "step",
        lineageId: f.lineage.step,
        to: { operation: { lineageId: operation } }
      }
    ] as MethodChange[],
    baseValues: { [`step:${f.lineage.step}:position`]: sawAt }
  });
  const first = await f.submit(moveTo(weld), "First");
  const second = await f.submit(moveTo(paint), "Second");
  (await f.approve([first])).unwrap();
  const key = `step:${f.lineage.step}:position`;

  const preview = await items.previewMethodChangeRequest(
    f.employee(f.approver),
    { requestId: second }
  );
  expect(preview.isOk() && preview.value.requestConflicts).toEqual([
    {
      entity: "step",
      lineageId: f.lineage.step,
      field: "position",
      base: sawAt,
      theirs: expect.objectContaining({ operation: weld })
    }
  ]);
  const kept = await f.approve([second], { resolutions: { [key]: "current" } });
  expect(kept.isErr() && kept.error.message).toBe(
    "Every change keeps the current value: reject the request instead"
  );

  (await f.approve([second], { resolutions: { [key]: "request" } })).unwrap();

  expect((await f.stepPosition()).operation).toBe(paint);
  expect(await f.status(second)).toBe("Approved");
});

test("approving some rows returns the rest pointing at the rows it made, so they can be resubmitted", async ({
  as,
  company
}) => {
  const f = await jobMethod(company, as);
  const weld: MethodChange = {
    op: "create",
    entity: "operation",
    ref: "op",
    fields: { description: "Weld", processId: f.processId }
  };
  const tack: MethodChange = {
    op: "create",
    entity: "step",
    ref: "tack",
    parent: { ref: "op" },
    fields: { name: "Tack", type: "Task" }
  };
  const seam: MethodChange = {
    op: "create",
    entity: "step",
    ref: "seam",
    parent: { ref: "op" },
    fields: { name: "Seam", type: "Task" }
  };
  const requestId = await f.submit({
    changes: [weld, tack, seam],
    baseValues: {}
  });

  const result = await f.approve([requestId], { rows: ["step:tack"] });

  expect(result.isOk() && result.value).toEqual({
    approved: [{ requestId, revision: 1 }]
  });
  const steps = () =>
    company.db
      .selectFrom("jobOperationStep as s")
      .innerJoin("jobOperation as o", "o.id", "s.operationId")
      .select(["o.description", "s.name"])
      .where("o.jobMakeMethodId", "=", f.method)
      .where("o.companyId", "=", company.companyId)
      .orderBy("o.description")
      .orderBy("s.name")
      .execute();
  expect(await steps()).toEqual([
    { description: "Assemble", name: "Saw" },
    { description: "Weld", name: "Tack" }
  ]);
  // The step left on the request now names the operation the approval made.
  const { lineageId: weldLineage } = await company.db
    .selectFrom("jobOperation")
    .select("lineageId")
    .where("jobMakeMethodId", "=", f.method)
    .where("description", "=", "Weld")
    .where("companyId", "=", company.companyId)
    .$narrowType<{ lineageId: string }>()
    .executeTakeFirstOrThrow();
  const left = { ...seam, parent: { lineageId: weldLineage } };
  expect(
    await company.db
      .selectFrom("methodChangeRequest")
      .select(["status", "changes"])
      .where("id", "=", requestId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({
    status: "Returned",
    changes: { changes: [left], baseValues: {} }
  });

  // Sent back as it is, the rest is approved under that operation.
  const resubmitted = await items.resubmitMethodChange(f.employee(f.author), {
    requestId,
    baseRevision: 1,
    changes: [left],
    baseValues: {},
    message: "The rest"
  });
  unwrap(resubmitted);
  unwrap(await f.approve([requestId]));
  expect(await steps()).toEqual([
    { description: "Assemble", name: "Saw" },
    { description: "Weld", name: "Seam" },
    { description: "Weld", name: "Tack" }
  ]);
});

// Revisions of one part share its readable id, and request numbers are
// unique per readable id: counting per item would hand out a taken number.
test("requests on jobs of two revisions of a part take the next number of that part", async ({
  as,
  company
}) => {
  const f = await jobMethod(company, as);
  const { db, companyId, prefix } = company;
  const { readableId } = await db
    .selectFrom("item")
    .select("readableId")
    .where("id", "=", company.assemblyId)
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();
  const revisionB = `${prefix}-rev-b`;
  const jobB = `${prefix}-job-rev-b`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        id: revisionB,
        readableId,
        revision: "B",
        name: "Assembly B",
        type: "Part",
        itemTrackingType: "Inventory",
        replenishmentSystem: "Make",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("approvalRule")
      .values({
        documentType: "methodChangeRequest",
        itemId: revisionB,
        defaultApproverId: f.approver,
        approverGroupIds: [f.approver],
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("job")
      .values({
        id: jobB,
        jobId: "J-rev-b",
        itemId: revisionB,
        quantity: 1,
        unitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId,
        createdBy: USER
      })
      .execute();
  });
  const { id: methodB } = await db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", jobB)
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();

  const first = await f.submit(f.describe("Assemble fast"));
  const second = await items.submitMethodChange(f.employee(f.author), {
    root: { type: "job", id: methodB },
    baseRevision: 0,
    message: "Revision B",
    changes: [
      {
        op: "create",
        entity: "operation",
        ref: "op",
        fields: { description: "Weld", processId: f.processId }
      }
    ],
    baseValues: {}
  });

  unwrap(second);
  expect(
    await db
      .selectFrom("methodChangeRequest")
      .select("readableId")
      .where("id", "in", [first, second.unwrap().id])
      .where("companyId", "=", companyId)
      .orderBy("readableId")
      .execute()
  ).toEqual([
    { readableId: `${readableId}-CR-1` },
    { readableId: `${readableId}-CR-2` }
  ]);
});

test("an approver of the fallback rule cannot approve a request on an item with its own rule", async ({
  as,
  company
}) => {
  const f = await jobMethod(company, as);
  await seed(company, (trx) =>
    trx
      .insertInto("approvalRule")
      .values({
        documentType: "methodChangeRequest",
        defaultApproverId: f.fallbackApprover,
        approverGroupIds: [f.fallbackApprover],
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  const requestId = await f.submit(f.describe("Assemble fast"));

  const result = await f.approve([requestId], { by: f.fallbackApprover });

  expect(result.isErr() && result.error.category).toBe("forbidden");
  expect(await f.status(requestId)).toBe("Open");
  expect(await f.revisions()).toEqual([]);
});

test("a retried approval commits once", async ({ as, company }) => {
  const f = await jobMethod(company, as);
  const requestId = await f.submit(f.describe("Assemble fast"));

  const first = await f.approve([requestId]);
  const retry = await f.approve([requestId]);

  expect(first.isOk() && first.value).toEqual({
    approved: [{ requestId, revision: 1 }]
  });
  expect(retry.isErr() && retry.error).toMatchObject({
    category: "rule",
    message: "An Approved change request is final: it cannot move to Approved."
  });
  expect(await f.revisions()).toHaveLength(1);
});

// Two approvers on one rule: the request's row lock serializes them, and the
// second reads the first's decision under that lock.
test("two approvers approving one request at once commit once; the second is told it is decided", async ({
  as,
  company,
  connect
}) => {
  const f = await jobMethod(company, as);
  const requestId = await f.submit(f.describe("Assemble fast"));
  const holder = await connect();
  const waiter = await connect();
  const [holderPid, waiterPid] = await Promise.all([
    backendPid(holder),
    backendPid(waiter)
  ]);
  const approve = (approverId: string) => ({
    requestId,
    approverId,
    companyId: company.companyId
  });

  let second: Promise<unknown> | undefined;
  await holder.transaction().execute(async (trx) => {
    expect(
      await approveMethodChangeRequest(trx, approve(f.approver))
    ).toMatchObject({ outcome: "approved", revision: 1 });
    second = withTransaction(waiter, (tx) =>
      approveMethodChangeRequest(tx, approve(f.approver2))
    ).catch((error: unknown) => error);
    await waitUntilBlocked(company.db, holderPid, waiterPid);
  });

  expect(await second).toMatchObject({
    category: "rule",
    message: "An Approved change request is final: it cannot move to Approved."
  });
  expect(await f.revisions()).toHaveLength(1);
});

test("a caller idempotency key cannot replay a server key", async ({
  as,
  company
}) => {
  const f = await jobMethod(company, as);
  const requestId = await f.submit(f.describe("Assemble fast"));
  await f.approve([requestId]);
  const { idempotencyKey } = await company.db
    .selectFrom("methodRevision")
    .select("idempotencyKey")
    .where("changeRequestId", "=", requestId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  // Without a rule the author commits directly, with the approval's key.
  await company.db
    .updateTable("approvalRule")
    .set({ enabled: false })
    .where("companyId", "=", company.companyId)
    .where("documentType", "=", "methodChangeRequest")
    .execute();

  const result = await production.commitJobMethod(f.employee(f.author), {
    jobMakeMethodId: f.method,
    baseRevision: 1,
    message: "Again",
    source: "API",
    idempotencyKey,
    changes: f.rename("Saw slow").changes
  });

  expect(result.isOk() && result.value).toMatchObject({
    ok: true,
    revision: 2,
    replayed: false
  });
  expect(await f.revisions()).toHaveLength(2);
});

test("only the author withdraws or resubmits a request", async ({
  as,
  company
}) => {
  const f = await jobMethod(company, as);
  const first = await f.submit(f.describe("Assemble fast"), "First");
  const returned = await f.submit(f.describe("Assemble slow"), "Second");
  await f.approve([first, returned]);
  const resubmit = (by: string) =>
    items.resubmitMethodChange(f.employee(by), {
      requestId: returned,
      baseRevision: 1,
      message: "Second, again",
      changes: f.rename("Saw slow").changes,
      baseValues: f.rename("Saw slow").baseValues
    });
  const withdraw = (by: string) =>
    items.withdrawMethodChange(f.employee(by), { requestId: returned });

  expect(await resubmit(f.approver)).toMatchObject({
    error: { category: "forbidden" }
  });
  expect(await f.status(returned)).toBe("Returned");
  expect(unwrap(await resubmit(f.author))).toEqual({ requestId: returned });
  expect(await f.status(returned)).toBe("Open");

  expect(await withdraw(f.approver)).toMatchObject({
    error: { category: "forbidden" }
  });
  expect(await f.status(returned)).toBe("Open");
  expect(unwrap(await withdraw(f.author))).toEqual({ requestId: returned });
  expect(await f.status(returned)).toBe("Withdrawn");
});
