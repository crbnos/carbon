// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// Method change requests: a rule on an item turns a save into a request that
// an approver of that rule merges into a Draft version
// (.ai/specs/implemented/2026-12-10-method-change-requests.md).

import { withTransaction } from "@carbon/database/client";
import type { TwoCompanies } from "@tests/helpers/callers";
import {
  type Company,
  createJob,
  seed,
  unwrap,
  USER
} from "@tests/helpers/company";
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

type As = TwoCompanies["as"];

const HELD = { parts: "all", "production.jobs": "all" } as const;

/**
 * The assembly with an Active version 1 (operation "Cut" with step "Saw") and
 * its Draft copy, version 2; an item `TWIN` with no rule; and a rule on the
 * assembly whose approvers are `approver` and `approver2`.
 */
async function base(company: Company, as: As) {
  const { db, companyId, prefix } = company;
  const user = (name: string) => `${prefix}-${name}`;
  const author = user("author");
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
        [author, approver, approver2, fallbackApprover].map((id) => ({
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
        processId,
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

  const active = await methodOf(company.assemblyId);
  const lineage = await addOperation(active);
  const copied = await createMakeMethodVersion(getTestServiceRoleClient(), db, {
    copyFromId: active,
    version: 2,
    activate: true,
    companyId,
    createdBy: USER
  });
  if (copied.error) throw copied.error;
  const draft = copied.data.id;
  // The copy is the Draft's first revision.
  const { revision: head } = await db
    .selectFrom("makeMethod")
    .select("revision")
    .where("id", "=", draft)
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();
  const twin = await methodOf(twinId);
  const twinLineage = await addOperation(twin);

  const employee = (userId: string) => as.employee(HELD, { userId });

  return {
    author,
    approver,
    approver2,
    fallbackApprover,
    processId,
    active,
    draft,
    head,
    twin,
    twinLineage,
    lineage,
    employee,
    /** A change to the operation's description, made from "Cut". */
    describe: (description: string) => ({
      changes: [
        {
          op: "update",
          entity: "operation",
          lineageId: lineage.operation,
          fields: { description }
        }
      ] as MethodChange[],
      baseValues: { [`operation:${lineage.operation}:description`]: "Cut" }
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
    /** The author's request on the Active version. */
    async submit(
      change: { changes: MethodChange[]; baseValues: Record<string, unknown> },
      message = "Change",
      by = author
    ) {
      const result = await items.submitMethodChange(employee(by), {
        root: { type: "make", id: active },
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
      items.approveMethodChanges(employee(over.by ?? approver), {
        requestIds,
        rows: over.rows,
        resolutions: over.resolutions,
        targetMakeMethodId: draft
      }),
    /** The revisions written after the version copy. */
    revisions: (column: "makeMethodId" | "jobMakeMethodId", id: string) =>
      db
        .selectFrom("methodRevision")
        .select([
          "revision",
          "source",
          "changeRequestId",
          "approvedBy",
          "createdBy"
        ])
        .where(column, "=", id)
        .where("companyId", "=", companyId)
        .where("source", "!=", "Copy")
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
    /** Operations of the same lineage on the Active version and the Draft, with no steps. */
    async addOperations(descriptions: string[]) {
      const lineages: Record<string, string> = {};
      for (const [i, description] of descriptions.entries()) {
        const lineageId = `${prefix}-${description.toLowerCase()}`;
        lineages[description.toLowerCase()] = lineageId;
        await db
          .insertInto("methodOperation")
          .values(
            [active, draft].map((makeMethodId) => ({
              makeMethodId,
              lineageId,
              order: i + 2,
              processId,
              description,
              companyId,
              createdBy: USER
            }))
          )
          .execute();
      }
      return lineages;
    },
    /** The step's place on a version: its operation's lineage and its sort order. */
    async stepPosition(makeMethodId: string) {
      const row = await db
        .selectFrom("methodOperationStep")
        .innerJoin(
          "methodOperation",
          "methodOperation.id",
          "methodOperationStep.operationId"
        )
        .select([
          "methodOperation.lineageId as operation",
          "methodOperationStep.sortOrder as order"
        ])
        .where("methodOperationStep.lineageId", "=", lineage.step)
        .where("methodOperation.makeMethodId", "=", makeMethodId)
        .where("methodOperationStep.companyId", "=", companyId)
        .executeTakeFirstOrThrow();
      return { operation: row.operation, order: Number(row.order) };
    },
    stepNames: async (makeMethodId: string) =>
      (
        await db
          .selectFrom("methodOperationStep")
          .innerJoin(
            "methodOperation",
            "methodOperation.id",
            "methodOperationStep.operationId"
          )
          .select("methodOperationStep.name")
          .where("methodOperation.makeMethodId", "=", makeMethodId)
          .where("methodOperationStep.companyId", "=", companyId)
          .execute()
      ).map((r) => r.name),
    operations: (makeMethodId: string) =>
      db
        .selectFrom("methodOperation")
        .select(["description"])
        .where("makeMethodId", "=", makeMethodId)
        .where("companyId", "=", companyId)
        .orderBy("description")
        .execute()
  };
}

test("with a rule on the item, a direct save is refused as approval required", async ({
  as,
  company
}) => {
  const f = await base(company, as);

  const result = await items.commitItemMethod(as.system(), {
    makeMethodId: f.draft,
    baseRevision: 0,
    message: "Direct",
    source: "API",
    changes: f.describe("Cut fast").changes
  });

  expect(result.isErr() && result.error).toMatchObject({
    category: "rule",
    error: "approval_required"
  });
  expect(await f.revisions("makeMethodId", f.draft)).toEqual([]);
});

// The per-row operations (the API, MCP) commit too: one skipping the rule
// would let any change past the approver.
test("with a rule on the item, a per-row change is refused as approval required", async ({
  as,
  company
}) => {
  const f = await base(company, as);
  const { id } = await company.db
    .selectFrom("methodOperation")
    .select("id")
    .where("makeMethodId", "=", f.draft)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();

  const result = await items.deleteMethodOperation(as.system(), { id });

  expect(result.isErr() && result.error).toMatchObject({
    category: "rule",
    error: "approval_required"
  });
  expect(await f.operations(f.draft)).toEqual([{ description: "Cut" }]);
});

test("an item with no rule and no fallback saves directly", async ({
  as,
  company
}) => {
  const f = await base(company, as);

  const result = await items.commitItemMethod(as.system(), {
    makeMethodId: f.twin,
    baseRevision: 0,
    message: "Direct",
    source: "API",
    changes: [
      {
        op: "update",
        entity: "operation",
        lineageId: f.twinLineage.operation,
        fields: { description: "Cut fast" }
      }
    ]
  });

  unwrap(result);
  expect(result.isOk() && result.value).toMatchObject({
    ok: true,
    revision: 1
  });
});

// The author reviews a request before sending it; the version it was made on
// is usually Active, and the request merges into a Draft later.
test("a proposal's dry run plans a change to an Active version a rule covers", async ({
  as,
  company
}) => {
  const f = await base(company, as);
  const preview = (proposal: boolean) =>
    items.previewMethodCommit(f.employee(f.author), {
      root: { type: "make", id: f.active },
      baseRevision: 0,
      proposal,
      ...f.describe("Cut fast")
    });

  const proposed = await preview(true);
  unwrap(proposed);
  expect(proposed.isOk() && proposed.value).toMatchObject({
    refusals: [],
    conflicts: []
  });
  expect(proposed.isOk() && proposed.value.diff).toHaveLength(1);
  expect(await preview(false)).toMatchObject({ error: { category: "rule" } });
});

test("a proposal's dry run is refused on a method no rule covers", async ({
  as,
  company
}) => {
  const f = await base(company, as);

  const result = await items.previewMethodCommit(f.employee(f.author), {
    root: { type: "make", id: f.twin },
    baseRevision: 0,
    proposal: true,
    changes: [
      {
        op: "update",
        entity: "operation",
        lineageId: f.twinLineage.operation,
        fields: { description: "Cut fast" }
      }
    ]
  });

  expect(result.isErr() && result.error).toMatchObject({
    category: "rule",
    message: "This method needs no approval. Save the change instead."
  });
});

test("a request approved into a Draft version writes one revision with the request and the approver", async ({
  as,
  company
}) => {
  const f = await base(company, as);
  const requestId = await f.submit(f.describe("Cut fast"));

  const result = await f.approve([requestId]);

  expect(result.isOk() && result.value).toEqual({
    approved: [{ requestId, revision: f.head + 1 }],
    targetMakeMethodId: f.draft
  });
  expect(await f.revisions("makeMethodId", f.draft)).toEqual([
    {
      revision: f.head + 1,
      source: "Approval",
      changeRequestId: requestId,
      approvedBy: f.approver,
      createdBy: f.author
    }
  ]);
  expect(await f.operations(f.draft)).toEqual([{ description: "Cut fast" }]);
  expect(await f.status(requestId)).toBe("Approved");
});

test("the history of an approved revision names its approver and its request", async ({
  as,
  company
}) => {
  const f = await base(company, as);
  const requestId = await f.submit(f.describe("Cut fast"));
  await f.approve([requestId]);

  const history = await items.getItemMethodCommits(f.employee(f.approver), {
    makeMethodId: f.draft
  });

  const request = await getTestServiceRoleClient()
    .from("methodChangeRequest")
    .select("readableId")
    .eq("id", requestId)
    .single();
  expect(history.isOk() && history.value.commits[0]).toMatchObject({
    revision: f.head + 1,
    createdBy: f.author,
    approvedBy: f.approver,
    changeRequestId: requestId,
    changeRequestReadableId: request.data?.readableId
  });
});

test("the Active version does not change when a request is approved", async ({
  as,
  company
}) => {
  const f = await base(company, as);
  const requestId = await f.submit(f.describe("Cut fast"));

  await f.approve([requestId]);

  expect(await f.operations(f.active)).toEqual([{ description: "Cut" }]);
  expect(await f.revisions("makeMethodId", f.active)).toEqual([]);
});

test("an approver's own save is approved at once and leaves no open request", async ({
  as,
  company
}) => {
  const f = await base(company, as);

  const result = await items.submitMethodChange(f.employee(f.approver), {
    root: { type: "make", id: f.active },
    baseRevision: 0,
    message: "Mine",
    ...f.describe("Cut fast"),
    approve: { targetMakeMethodId: f.draft }
  });

  expect(result.isOk() && result.value.approval).toEqual({
    outcome: "approved",
    revision: f.head + 1,
    makeMethodId: f.draft
  });
  expect(await f.revisions("makeMethodId", f.draft)).toEqual([
    {
      revision: f.head + 1,
      source: "Approval",
      changeRequestId: result.unwrap().id,
      approvedBy: f.approver,
      createdBy: f.approver
    }
  ]);
  const open = await items.getMethodChangeRequests(as.system(), {
    root: { type: "make", id: f.draft }
  });
  expect(open.isOk() && open.value).toEqual([]);
});

test("submitting a request removes the author's draft of those changes", async ({
  as,
  company
}) => {
  const f = await base(company, as);
  const root = { type: "make", id: f.active } as const;
  const change = f.describe("Cut fast");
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
  const f = await base(company, as);
  const first = await f.submit(f.describe("Cut fast"), "First");
  const second = await f.submit(f.rename("Saw slow"), "Second");

  const result = await f.approve([second, first]);

  expect(result.isOk() && result.value).toEqual({
    approved: [
      { requestId: first, revision: f.head + 1 },
      { requestId: second, revision: f.head + 2 }
    ],
    targetMakeMethodId: f.draft
  });
  expect(
    (await f.revisions("makeMethodId", f.draft)).map((r) => [
      r.revision,
      r.changeRequestId
    ])
  ).toEqual([
    [f.head + 1, first],
    [f.head + 2, second]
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
  const f = await base(company, as);
  const first = await f.submit(f.describe("Cut fast"), "First");
  const second = await f.submit(f.describe("Cut slow"), "Second");
  const third = await f.submit(f.rename("Saw slow"), "Third");

  const result = await f.approve([first, second, third]);

  const conflicts = [
    {
      entity: "operation",
      lineageId: f.lineage.operation,
      field: "description",
      base: "Cut",
      theirs: "Cut fast",
      yours: "Cut slow"
    }
  ];
  expect(result.isOk() && result.value).toEqual({
    approved: [{ requestId: first, revision: f.head + 1 }],
    targetMakeMethodId: f.draft,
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
  expect(await f.revisions("makeMethodId", f.draft)).toHaveLength(1);
});

test("an approver who keeps the current value merges the rest of the request", async ({
  as,
  company
}) => {
  const f = await base(company, as);
  const first = await f.submit(f.describe("Cut fast"), "First");
  const second = await f.submit(
    {
      changes: [
        ...f.describe("Cut slow").changes,
        ...f.rename("Band saw").changes
      ],
      baseValues: {
        ...f.describe("Cut slow").baseValues,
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
    approved: [{ requestId: second, revision: f.head + 2 }],
    targetMakeMethodId: f.draft
  });
  expect(await f.operations(f.draft)).toEqual([{ description: "Cut fast" }]);
  expect(await f.stepNames(f.draft)).toEqual(["Band saw"]);
  expect(await f.status(second)).toBe("Approved");
});

test("an approver who takes the request's value overwrites the newer save", async ({
  as,
  company
}) => {
  const f = await base(company, as);
  const first = await f.submit(f.describe("Cut fast"), "First");
  const second = await f.submit(f.describe("Cut slow"), "Second");
  (await f.approve([first])).unwrap();

  const result = await f.approve([second], {
    resolutions: { [`operation:${f.lineage.operation}:description`]: "request" }
  });

  expect(result.isOk() && result.value).toEqual({
    approved: [{ requestId: second, revision: f.head + 2 }],
    targetMakeMethodId: f.draft
  });
  expect(await f.operations(f.draft)).toEqual([{ description: "Cut slow" }]);
  expect(await f.revisions("makeMethodId", f.draft)).toEqual([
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
  const f = await base(company, as);
  const first = await f.submit(f.describe("Cut fast"), "First");
  const second = await f.submit(f.describe("Cut slow"), "Second");
  (await f.approve([first])).unwrap();

  const result = await f.approve([second], { resolutions: {} });

  expect(result.isErr() && result.error.message).toBe(
    "Choose a value for each conflict"
  );
  expect(await f.status(second)).toBe("Open");
  expect(await f.operations(f.draft)).toEqual([{ description: "Cut fast" }]);
  expect(await f.revisions("makeMethodId", f.draft)).toHaveLength(1);
});

test("a step moved since the request's move is a conflict the approver resolves", async ({
  as,
  company
}) => {
  const f = await base(company, as);
  const { weld, paint } = await f.addOperations(["Weld", "Paint"]);
  const sawAt = await f.stepPosition(f.active);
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
    { requestId: second, targetMakeMethodId: f.draft }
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

  expect((await f.stepPosition(f.draft)).operation).toBe(paint);
  expect(await f.status(second)).toBe("Approved");
});

test("approving some rows returns the rest pointing at the rows it made, so they can be resubmitted", async ({
  as,
  company
}) => {
  const f = await base(company, as);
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
    approved: [{ requestId, revision: f.head + 1 }],
    targetMakeMethodId: f.draft
  });
  const steps = () =>
    company.db
      .selectFrom("methodOperationStep as s")
      .innerJoin("methodOperation as o", "o.id", "s.operationId")
      .select(["o.description", "s.name"])
      .where("o.makeMethodId", "=", f.draft)
      .where("o.companyId", "=", company.companyId)
      .orderBy("o.description")
      .orderBy("s.name")
      .execute();
  expect(await steps()).toEqual([
    { description: "Cut", name: "Saw" },
    { description: "Weld", name: "Tack" }
  ]);
  // The step left on the request now names the operation the approval made.
  const { lineageId: weldLineage } = await company.db
    .selectFrom("methodOperation")
    .select("lineageId")
    .where("makeMethodId", "=", f.draft)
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
    baseRevision: f.head + 1,
    changes: [left],
    baseValues: {},
    message: "The rest"
  });
  unwrap(resubmitted);
  unwrap(await f.approve([requestId]));
  expect(await steps()).toEqual([
    { description: "Cut", name: "Saw" },
    { description: "Weld", name: "Seam" },
    { description: "Weld", name: "Tack" }
  ]);
});

// Revisions of one part share its readable id, and request numbers are
// unique per readable id: counting per item would hand out a taken number.
test("requests on two revisions of a part take the next number of that part", async ({
  as,
  company
}) => {
  const f = await base(company, as);
  const { db, companyId, prefix } = company;
  const { readableId } = await db
    .selectFrom("item")
    .select("readableId")
    .where("id", "=", company.assemblyId)
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();
  const revisionB = `${prefix}-rev-b`;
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
  });
  const { id: methodB } = await db
    .selectFrom("makeMethod")
    .select("id")
    .where("itemId", "=", revisionB)
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();

  const first = await f.submit(f.describe("Cut fast"));
  const second = await items.submitMethodChange(f.employee(f.author), {
    root: { type: "make", id: methodB },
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
  const f = await base(company, as);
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
  const requestId = await f.submit(f.describe("Cut fast"));

  const result = await f.approve([requestId], { by: f.fallbackApprover });

  expect(result.isErr() && result.error.category).toBe("forbidden");
  expect(await f.status(requestId)).toBe("Open");
  expect(await f.revisions("makeMethodId", f.draft)).toEqual([]);
});

test("a job method takes the rule of the job's item", async ({
  as,
  company
}) => {
  const f = await base(company, as);
  const job = await createJob(company, "mcr");
  const { jobMakeMethodId, lineageId } = await company.db
    .selectFrom("jobOperation")
    .select(["jobMakeMethodId", "lineageId"])
    .where("id", "=", job.operationId)
    .where("companyId", "=", company.companyId)
    .$narrowType<{ jobMakeMethodId: string; lineageId: string }>()
    .executeTakeFirstOrThrow();
  const change = {
    changes: [
      {
        op: "update",
        entity: "operation",
        lineageId,
        fields: { description: "Assemble fast" }
      }
    ] as MethodChange[],
    baseValues: { [`operation:${lineageId}:description`]: "Assemble" }
  };

  const direct = await production.commitJobMethod(as.system(), {
    jobMakeMethodId,
    baseRevision: 0,
    message: "Direct",
    source: "API",
    changes: change.changes
  });
  expect(direct.isErr() && direct.error).toMatchObject({
    category: "rule",
    error: "approval_required"
  });

  const submitted = await items.submitMethodChange(f.employee(f.author), {
    root: { type: "job", id: jobMakeMethodId },
    baseRevision: 0,
    message: "Faster",
    ...change
  });
  const requestId = submitted.unwrap().id;
  const approved = await items.approveMethodChanges(f.employee(f.approver), {
    requestIds: [requestId]
  });

  expect(approved.isOk() && approved.value).toEqual({
    approved: [{ requestId, revision: 1 }],
    targetMakeMethodId: null
  });
  expect(await f.revisions("jobMakeMethodId", jobMakeMethodId)).toEqual([
    {
      revision: 1,
      source: "Approval",
      changeRequestId: requestId,
      approvedBy: f.approver,
      createdBy: f.author
    }
  ]);
});

test("a retried approval commits once", async ({ as, company }) => {
  const f = await base(company, as);
  const requestId = await f.submit(f.describe("Cut fast"));

  const first = await f.approve([requestId]);
  const retry = await f.approve([requestId]);

  expect(first.isOk() && first.value).toEqual({
    approved: [{ requestId, revision: f.head + 1 }],
    targetMakeMethodId: f.draft
  });
  expect(retry.isErr() && retry.error).toMatchObject({
    category: "rule",
    message: "An Approved change request is final: it cannot move to Approved."
  });
  expect(await f.revisions("makeMethodId", f.draft)).toHaveLength(1);
});

// Two approvers on one rule: the request's row lock serializes them, and the
// second reads the first's decision under that lock.
test("two approvers approving one request at once commit once; the second is told it is decided", async ({
  as,
  company,
  connect
}) => {
  const f = await base(company, as);
  const requestId = await f.submit(f.describe("Cut fast"));
  const holder = await connect();
  const waiter = await connect();
  const [holderPid, waiterPid] = await Promise.all([
    backendPid(holder),
    backendPid(waiter)
  ]);
  const approve = (approverId: string) => ({
    requestId,
    targetMakeMethodId: f.draft,
    approverId,
    companyId: company.companyId
  });

  let second: Promise<unknown> | undefined;
  await holder.transaction().execute(async (trx) => {
    expect(
      await approveMethodChangeRequest(trx, approve(f.approver))
    ).toMatchObject({ outcome: "approved", revision: f.head + 1 });
    second = withTransaction(waiter, (tx) =>
      approveMethodChangeRequest(tx, approve(f.approver2))
    ).catch((error: unknown) => error);
    await waitUntilBlocked(company.db, holderPid, waiterPid);
  });

  expect(await second).toMatchObject({
    category: "rule",
    message: "An Approved change request is final: it cannot move to Approved."
  });
  expect(await f.revisions("makeMethodId", f.draft)).toHaveLength(1);
});

test("a caller idempotency key cannot replay a server key", async ({
  as,
  company
}) => {
  const f = await base(company, as);
  const requestId = await f.submit(f.describe("Cut fast"));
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

  const result = await items.commitItemMethod(f.employee(f.author), {
    makeMethodId: f.draft,
    baseRevision: f.head + 1,
    message: "Again",
    source: "API",
    idempotencyKey,
    changes: f.rename("Saw slow").changes
  });

  expect(result.isOk() && result.value).toMatchObject({
    ok: true,
    revision: f.head + 2,
    replayed: false
  });
  expect(await f.revisions("makeMethodId", f.draft)).toHaveLength(2);
});

test("only the author withdraws or resubmits a request", async ({
  as,
  company
}) => {
  const f = await base(company, as);
  const first = await f.submit(f.describe("Cut fast"), "First");
  const returned = await f.submit(f.describe("Cut slow"), "Second");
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

/** The item's versions, oldest first, as `[version, status]`. */
const versionsOf = async (company: Company) =>
  (
    await company.db
      .selectFrom("makeMethod")
      .select(["version", "status"])
      .where("itemId", "=", company.assemblyId)
      .where("companyId", "=", company.companyId)
      .orderBy("version")
      .execute()
  ).map((m) => [Number(m.version), m.status]);

// "New version" in the review makes the version first, as a copy of the
// Active one, then approves into it: two calls, each safe to retry.
test("a request approved into a new version lands in a Draft copy of the Active version", async ({
  as,
  company
}) => {
  const f = await base(company, as);
  const requestId = await f.submit(f.describe("Cut fast"));

  // The server makes the version in the approval's transaction, numbered
  // past the item's highest.
  const result = await items.approveMethodChanges(f.employee(f.approver), {
    requestIds: [requestId],
    newVersion: true
  });

  unwrap(result);
  const target = result.unwrap().targetMakeMethodId!;
  expect(await versionsOf(company)).toEqual([
    [1, "Active"],
    [2, "Draft"],
    [3, "Draft"]
  ]);
  expect(await f.operations(target)).toEqual([{ description: "Cut fast" }]);
  expect(await f.operations(f.active)).toEqual([{ description: "Cut" }]);
  expect(await f.operations(f.draft)).toEqual([{ description: "Cut" }]);
  expect(
    (await f.revisions("makeMethodId", target)).map(
      ({ source, changeRequestId, approvedBy, createdBy }) => ({
        source,
        changeRequestId,
        approvedBy,
        createdBy
      })
    )
  ).toEqual([
    {
      source: "Approval",
      changeRequestId: requestId,
      approvedBy: f.approver,
      createdBy: f.author
    }
  ]);
  expect(await f.status(requestId)).toBe("Approved");
});

// A request names no target until it is approved, so releasing the version
// it was made on must not decide it.
test("activating a version leaves open requests open, and they still merge", async ({
  as,
  company
}) => {
  const f = await base(company, as);
  const requestId = await f.submit(f.describe("Cut fast"));

  const activated = await items.activateMethodVersion(f.employee(f.approver), {
    id: f.draft
  });
  unwrap(activated);
  expect(await versionsOf(company)).toEqual([
    [1, "Archived"],
    [2, "Active"]
  ]);
  expect(await f.status(requestId)).toBe("Open");

  const made = await items.createMethodVersion(f.employee(f.approver), {
    copyFromId: f.draft,
    version: 3
  });
  unwrap(made);
  const result = await items.approveMethodChanges(f.employee(f.approver), {
    requestIds: [requestId],
    targetMakeMethodId: made.unwrap().id
  });

  unwrap(result);
  expect(await f.operations(made.unwrap().id)).toEqual([
    { description: "Cut fast" }
  ]);
  expect(await f.status(requestId)).toBe("Approved");
});
