// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A make method's corrections and the step results that lead to them change
// through the commit engine, as its routing does: one revision, one history
// entry per row, under the version's one lock. A correction's own operations
// commit in the same save as the routing.

import { USER } from "@tests/helpers/company";
import { testId } from "@tests/helpers/database";
import {
  createMethodImport,
  type MethodImport
} from "@tests/helpers/method-import";
import { expect, test } from "@tests/helpers/test";
import type { MethodChange } from "~/modules/items/items.models";
import * as items from "~/modules/items/items.server";
import {
  commitMethodChange,
  insertMethodReleaseRequest,
  readMakeMethodSnapshot,
  readMethodDocument
} from "~/modules/items/items.service";
import { changeSizeBetween } from "~/modules/items/items.utils";

/**
 * A Draft method on `ASSY`: Cut (op-a, a Task step), Join (op-b, a List step
 * `fit` of Pass and Fail) and Check (op-c, a Measurement step `gauge` with
 * both limits). "Redo" goes back to Cut when `fit` reads Fail, and has one
 * operation of its own; "Rework" re-inspects.
 */
async function seedMethod(m: MethodImport) {
  const { db, companyId } = m;
  const prefix = m.itemId("");
  const makeMethodId = await m.methodOf("ASSY");
  const id = (name: string) => `${prefix}${name}`;
  const base = { companyId, createdBy: USER };
  const operation = (key: string, order: number, description: string) => ({
    ...base,
    id: id(key),
    lineageId: `lin_${id(key)}`,
    makeMethodId,
    order,
    description,
    processId: m.processId("machining")
  });

  await db
    .insertInto("methodOperation")
    .values([
      operation("op-a", 1, "Cut"),
      operation("op-b", 2, "Join"),
      operation("op-c", 3, "Check")
    ])
    .execute();
  await db
    .insertInto("methodCorrection")
    .values([
      {
        ...base,
        id: id("redo"),
        makeMethodId,
        name: "Redo",
        returnTo: "Earlier Operation",
        targetMethodOperationId: id("op-a"),
        order: 1
      },
      { ...base, id: id("rework"), makeMethodId, name: "Rework", order: 2 }
    ])
    .execute();
  await db
    .insertInto("methodOperation")
    .values({
      ...operation("op-redo", 1, "Re-cut"),
      methodCorrectionId: id("redo")
    })
    .execute();
  await db
    .insertInto("methodOperationStep")
    .values([
      {
        ...base,
        id: id("task"),
        lineageId: `lin_${id("task")}`,
        operationId: id("op-a"),
        name: "Saw",
        type: "Task",
        sortOrder: 1
      },
      {
        ...base,
        id: id("fit"),
        lineageId: `lin_${id("fit")}`,
        operationId: id("op-b"),
        name: "Fit",
        type: "List",
        listValues: ["Pass", "Fail"],
        sortOrder: 1
      },
      {
        ...base,
        id: id("gauge"),
        lineageId: `lin_${id("gauge")}`,
        operationId: id("op-c"),
        name: "Gap",
        type: "Measurement",
        minValue: 1,
        maxValue: 2,
        sortOrder: 1
      },
      {
        ...base,
        id: id("redo-step"),
        lineageId: `lin_${id("redo-step")}`,
        operationId: id("op-redo"),
        name: "Re-saw",
        type: "Task",
        sortOrder: 1
      }
    ])
    .execute();
  await db
    .insertInto("methodCorrectionTrigger")
    .values({
      ...base,
      id: id("on-fail"),
      methodCorrectionId: id("redo"),
      methodOperationStepId: id("fit"),
      listValue: "Fail"
    })
    .execute();
  return { makeMethodId, id, lin: (key: string) => `lin_${id(key)}` };
}

type Seeded = Awaited<ReturnType<typeof seedMethod>>;

async function commit(
  m: MethodImport,
  { makeMethodId }: Seeded,
  changes: MethodChange[]
) {
  const head = await m.db
    .selectFrom("makeMethod")
    .select("revision")
    .where("id", "=", makeMethodId)
    .where("companyId", "=", m.companyId)
    .executeTakeFirstOrThrow();
  return commitMethodChange(m.db, {
    root: { type: "make", id: makeMethodId },
    baseRevision: Number(head.revision),
    changes,
    message: "Corrections",
    source: "Editor",
    idempotencyKey: testId(),
    userId: USER,
    companyId: m.companyId
  });
}

const corrections = (m: MethodImport, { makeMethodId }: Seeded) =>
  m.db
    .selectFrom("methodCorrection")
    .select([
      "id",
      "name",
      "description",
      "returnTo",
      "targetMethodOperationId",
      "maxAttempts"
    ])
    .where("makeMethodId", "=", makeMethodId)
    .where("companyId", "=", m.companyId)
    .orderBy("name")
    .execute();

const triggers = (m: MethodImport, { id }: Seeded) =>
  m.db
    .selectFrom("methodCorrectionTrigger")
    .select([
      "methodCorrectionId",
      "methodOperationStepId",
      "listValue",
      "measurementCondition"
    ])
    .where("methodOperationStepId", "in", [id("fit"), id("gauge")])
    .where("companyId", "=", m.companyId)
    .orderBy("methodOperationStepId")
    .execute();

const history = async (m: MethodImport, { makeMethodId }: Seeded) =>
  (
    await m.db
      .selectFrom("methodRevision")
      .select(["revision", "changes", "changeSize"])
      .where("makeMethodId", "=", makeMethodId)
      .where("companyId", "=", m.companyId)
      .orderBy("revision")
      .execute()
  ).map((r) => ({
    revision: r.revision,
    changeSize: r.changeSize,
    changes: r.changes as Record<string, unknown>[]
  }));

test("a correction is created, changed and deleted as commits of its method's history", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const s = await seedMethod(m);

  const created = await commit(m, s, [
    {
      op: "create",
      entity: "correction",
      ref: "grind",
      fields: {
        name: "Grind",
        returnTo: "Earlier Operation",
        targetOperation: { lineageId: s.lin("op-a") },
        maxAttempts: 2
      }
    }
  ]);
  const grindId = created.ok ? created.created.grind!.id : "";
  const changed = await commit(m, s, [
    {
      op: "update",
      entity: "correction",
      lineageId: grindId,
      fields: { description: "Grind it flat", returnTo: "Continue" }
    }
  ]);
  const afterChange = await corrections(m, s);
  const deleted = await commit(m, s, [
    { op: "delete", entity: "correction", lineageId: grindId }
  ]);

  expect([created.ok, changed.ok, deleted.ok]).toEqual([true, true, true]);
  expect(afterChange.find((c) => c.id === grindId)).toEqual({
    id: grindId,
    name: "Grind",
    description: "Grind it flat",
    returnTo: "Continue",
    targetMethodOperationId: null,
    maxAttempts: 2
  });
  expect((await corrections(m, s)).map((c) => c.name)).toEqual([
    "Redo",
    "Rework"
  ]);
  expect(await history(m, s)).toEqual([
    {
      revision: 1,
      changeSize: "Minor",
      changes: [
        {
          entity: "correction",
          lineageId: grindId,
          op: "create",
          fields: {
            name: { before: null, after: "Grind" },
            description: { before: null, after: null },
            returnTo: { before: null, after: "Earlier Operation" },
            targetOperation: { before: null, after: s.lin("op-a") },
            targetStep: { before: null, after: null },
            maxAttempts: { before: null, after: 2 },
            order: { before: null, after: 3 }
          }
        }
      ]
    },
    {
      revision: 2,
      changeSize: "Minor",
      changes: [
        {
          entity: "correction",
          lineageId: grindId,
          op: "update",
          fields: {
            description: { before: null, after: "Grind it flat" },
            returnTo: { before: "Earlier Operation", after: "Continue" },
            targetOperation: { before: s.lin("op-a"), after: null }
          }
        }
      ]
    },
    {
      revision: 3,
      changeSize: "Minor",
      changes: [{ entity: "correction", lineageId: grindId, op: "delete" }]
    }
  ]);
});

test("a step result is mapped to a correction and cleared, each a commit", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const s = await seedMethod(m);

  const mapped = await commit(m, s, [
    {
      op: "create",
      entity: "correctionTrigger",
      ref: "high",
      parent: { lineageId: s.lin("gauge") },
      fields: {
        correction: { lineageId: s.id("rework") },
        measurementCondition: "Above Maximum"
      }
    }
  ]);
  const afterMap = await triggers(m, s);
  const cleared = await commit(m, s, [
    {
      op: "delete",
      entity: "correctionTrigger",
      lineageId: mapped.ok ? mapped.created.high!.id : ""
    }
  ]);

  expect([mapped.ok, cleared.ok]).toEqual([true, true]);
  expect(afterMap).toEqual([
    {
      methodCorrectionId: s.id("redo"),
      methodOperationStepId: s.id("fit"),
      listValue: "Fail",
      measurementCondition: null
    },
    {
      methodCorrectionId: s.id("rework"),
      methodOperationStepId: s.id("gauge"),
      listValue: null,
      measurementCondition: "Above Maximum"
    }
  ]);
  expect(await triggers(m, s)).toEqual([afterMap[0]]);
  expect(
    (await history(m, s)).map((r) =>
      r.changes.map((c) => [c.entity, c.op, c.fields ?? null])
    )
  ).toEqual([
    [
      [
        "correctionTrigger",
        "create",
        {
          step: { before: null, after: s.lin("gauge") },
          correction: { before: null, after: s.id("rework") },
          listValue: { before: null, after: null },
          measurementCondition: { before: null, after: "Above Maximum" }
        }
      ]
    ],
    [["correctionTrigger", "delete", null]]
  ]);
});

test("a save the planner refuses writes nothing: a taken name, a target after the step that leads to it, a value the step lacks", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const s = await seedMethod(m);

  const refused = await commit(m, s, [
    {
      op: "update",
      entity: "correction",
      lineageId: s.id("rework"),
      fields: { name: "Redo" }
    },
    {
      op: "update",
      entity: "correction",
      lineageId: s.id("redo"),
      fields: { targetOperation: { lineageId: s.lin("op-c") } }
    },
    {
      op: "create",
      entity: "correctionTrigger",
      ref: "t",
      parent: { lineageId: s.lin("fit") },
      fields: { correction: { lineageId: s.id("rework") }, listValue: "Loose" }
    }
  ]);

  expect(refused).toEqual({
    ok: false,
    error: "change_refused",
    refusals: [
      {
        code: "trigger_value",
        entity: "correctionTrigger",
        key: expect.stringMatching(/^mctr_/),
        message: '"Loose" is not a value of this step'
      },
      {
        code: "name_taken",
        entity: "correction",
        key: s.id("rework"),
        message: 'Another correction of this method is named "Redo"'
      },
      {
        code: "correction_target",
        entity: "correction",
        key: s.id("redo"),
        message:
          "Op 3 (Check) must come before Op 2 (Join), whose result leads to this correction"
      }
    ]
  });
  expect(await history(m, s)).toEqual([]);
  expect((await corrections(m, s)).map((c) => c.name)).toEqual([
    "Redo",
    "Rework"
  ]);
});

test("removing the List option or clearing the Measurement limit a trigger reads removes the trigger in the same commit", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const s = await seedMethod(m);
  await m.db
    .insertInto("methodCorrectionTrigger")
    .values({
      companyId: m.companyId,
      createdBy: USER,
      methodCorrectionId: s.id("rework"),
      methodOperationStepId: s.id("gauge"),
      measurementCondition: "Below Minimum"
    })
    .execute();

  const result = await commit(m, s, [
    {
      op: "update",
      entity: "step",
      lineageId: s.lin("fit"),
      fields: { listValues: ["Pass", "Loose"] }
    },
    {
      op: "update",
      entity: "step",
      lineageId: s.lin("gauge"),
      fields: { minValue: null }
    }
  ]);

  expect(result.ok).toBe(true);
  expect(await triggers(m, s)).toEqual([]);
  expect(
    (await history(m, s))[0]?.changes.filter(
      (c) => c.entity === "correctionTrigger"
    )
  ).toEqual([
    {
      entity: "correctionTrigger",
      lineageId: s.id("on-fail"),
      op: "delete",
      auto: true
    },
    {
      entity: "correctionTrigger",
      lineageId: expect.stringMatching(/^mctr_/),
      op: "delete",
      auto: true
    }
  ]);
});

test("deleting a routing step removes the triggers on its results, in history", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const s = await seedMethod(m);

  const result = await commit(m, s, [
    { op: "delete", entity: "step", lineageId: s.lin("fit") }
  ]);

  expect(result.ok && result.changes.map((c) => [c.entity, c.op])).toEqual([
    ["correctionTrigger", "delete"],
    ["step", "delete"]
  ]);
  expect(await triggers(m, s)).toEqual([]);
});

test("deleting a correction deletes its triggers and its own operations, each in history", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const s = await seedMethod(m);

  const result = await commit(m, s, [
    { op: "delete", entity: "correction", lineageId: s.id("redo") }
  ]);

  expect(result.ok).toBe(true);
  expect(await triggers(m, s)).toEqual([]);
  const left = await m.db
    .selectFrom("methodOperation")
    .select("id")
    .where("methodCorrectionId", "=", s.id("redo"))
    .where("companyId", "=", m.companyId)
    .execute();
  expect(left).toEqual([]);
  expect(
    (await history(m, s))[0]?.changes.map((c) => [
      c.entity,
      c.lineageId,
      c.op,
      c.auto ?? false,
      c.correctionId ?? null
    ])
  ).toEqual([
    ["correctionTrigger", s.id("on-fail"), "delete", true, null],
    ["correction", s.id("redo"), "delete", false, null],
    ["step", s.lin("redo-step"), "delete", true, s.id("redo")],
    ["operation", s.lin("op-redo"), "delete", true, s.id("redo")]
  ]);
});

test("one save creates a correction, its first operation and step, and the result that leads to it, as one revision", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const s = await seedMethod(m);

  const result = await commit(m, s, [
    {
      op: "create",
      entity: "correction",
      ref: "shim",
      fields: { name: "Shim", returnTo: "Re-inspect" }
    },
    {
      op: "create",
      level: { ref: "shim" },
      entity: "operation",
      ref: "shim-op",
      fields: {
        processId: m.processId("bench-assembly"),
        description: "Add a shim"
      }
    },
    {
      op: "create",
      level: { ref: "shim" },
      entity: "step",
      ref: "shim-step",
      parent: { ref: "shim-op" },
      fields: { name: "Fit the shim", type: "Task" }
    },
    {
      op: "create",
      entity: "correctionTrigger",
      ref: "low",
      parent: { lineageId: s.lin("gauge") },
      fields: {
        correction: { ref: "shim" },
        measurementCondition: "Below Minimum"
      }
    }
  ]);

  expect(result.ok).toBe(true);
  const shimId = result.ok ? result.created.shim!.id : "";
  const own = await readMethodDocument(
    m.db,
    { type: "make", id: s.makeMethodId, correctionId: shimId },
    m.companyId
  );
  expect(own?.rows.operation.map((r) => r.description)).toEqual(["Add a shim"]);
  expect(own?.rows.step.map((r) => r.name)).toEqual(["Fit the shim"]);
  expect((await triggers(m, s)).at(-1)).toEqual({
    methodCorrectionId: shimId,
    methodOperationStepId: s.id("gauge"),
    listValue: null,
    measurementCondition: "Below Minimum"
  });
  const [revision, ...more] = await history(m, s);
  expect(more).toEqual([]);
  expect(revision?.changeSize).toBe("Minor");
  expect(
    revision?.changes.map((c) => [c.entity, c.op, c.correctionId ?? null])
  ).toEqual([
    ["correction", "create", null],
    ["correctionTrigger", "create", null],
    ["operation", "create", shimId],
    ["step", "create", shimId]
  ]);
});

test("a routing document carries its corrections and triggers as rows a commit plans on", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const s = await seedMethod(m);

  const doc = await readMethodDocument(
    m.db,
    { type: "make", id: s.makeMethodId },
    m.companyId
  );
  const own = await readMethodDocument(
    m.db,
    { type: "make", id: s.makeMethodId, correctionId: s.id("redo") },
    m.companyId
  );

  expect(doc?.correctionRows).toEqual({
    correction: [
      {
        id: s.id("redo"),
        name: "Redo",
        description: null,
        returnTo: "Earlier Operation",
        targetMethodOperationId: s.id("op-a"),
        targetMethodOperationStepId: null,
        maxAttempts: null,
        order: 1
      },
      {
        id: s.id("rework"),
        name: "Rework",
        description: null,
        returnTo: "Re-inspect",
        targetMethodOperationId: null,
        targetMethodOperationStepId: null,
        maxAttempts: null,
        order: 2
      }
    ],
    correctionTrigger: [
      {
        id: s.id("on-fail"),
        methodCorrectionId: s.id("redo"),
        methodOperationStepId: s.id("fit"),
        listValue: "Fail",
        measurementCondition: null
      }
    ]
  });
  // A correction's own document is another level: it takes no correction change.
  expect(own?.correctionRows).toBeUndefined();
  expect(own?.rows.operation.map((r) => r.id)).toEqual([s.id("op-redo")]);
});

const renameRework = (s: Seeded): MethodChange[] => [
  {
    op: "update",
    entity: "correction",
    lineageId: s.id("rework"),
    fields: { name: "Re-inspect" }
  }
];

test("an Active version refuses a correction change", async ({ db }) => {
  const m = await createMethodImport(db);
  const s = await seedMethod(m);
  await m.db
    .updateTable("makeMethod")
    .set({ status: "Active" })
    .where("id", "=", s.makeMethodId)
    .where("companyId", "=", m.companyId)
    .execute();

  expect(await commit(m, s, renameRework(s))).toMatchObject({
    ok: false,
    error: "method_not_editable"
  });
});

test("a version waiting for its release refuses a correction change", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const s = await seedMethod(m);
  await insertMethodReleaseRequest(m.db, {
    makeMethodId: s.makeMethodId,
    note: "Ready",
    userId: USER,
    companyId: m.companyId
  });

  expect(await commit(m, s, renameRework(s))).toMatchObject({
    ok: false,
    error: "release_pending"
  });
  expect((await corrections(m, s)).map((c) => c.name)).toEqual([
    "Redo",
    "Rework"
  ]);
});

// The correction form's operations write through the same engine.
test("the correction operations commit through the method's history", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const s = await seedMethod(m);
  if (!m.ctx) throw new Error("The service role client is required");

  const created = await items.upsertMethodCorrection(m.ctx, {
    makeMethodId: s.makeMethodId,
    name: "Grind",
    returnTo: "Continue"
  });
  const grindId = created.isOk() ? created.value.id : "";
  const mapped = await items.setMethodCorrectionTrigger(m.ctx, {
    methodOperationStepId: s.id("fit"),
    methodCorrectionId: grindId,
    listValue: "Fail"
  });
  const refused = await items.upsertMethodCorrection(m.ctx, {
    id: grindId,
    makeMethodId: s.makeMethodId,
    name: "Redo",
    returnTo: "Continue"
  });
  const deleted = await items.deleteMethodCorrection(m.ctx, { id: grindId });

  expect([created.isOk(), mapped.isOk(), deleted.isOk()]).toEqual([
    true,
    true,
    true
  ]);
  expect(refused.isErr() && refused.error.message).toBe(
    'Another correction of this method is named "Redo"'
  );
  expect(
    (await history(m, s)).map((r) =>
      r.changes.map((c) => [c.entity, c.op, c.auto ?? false])
    )
  ).toEqual([
    [["correction", "create", false]],
    // The result led to Redo; mapping it to Grind moves it.
    [["correctionTrigger", "update", false]],
    [
      ["correctionTrigger", "delete", true],
      ["correction", "delete", false]
    ]
  ]);
  expect(await triggers(m, s)).toEqual([]);
});

test("a release compares each correction's own rows, apart from the routing, at Minor at most", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const s = await seedMethod(m);

  const before = await readMakeMethodSnapshot(
    m.db,
    s.makeMethodId,
    m.companyId
  );
  expect(before?.rows.operation.map((r) => r.description)).toEqual([
    "Cut",
    "Join",
    "Check"
  ]);
  // Rework has no rows of its own.
  expect(Object.keys(before?.correctionRows ?? {})).toEqual(["Redo"]);
  expect(
    before?.correctionRows?.Redo?.rows.operation.map((r) => r.description)
  ).toEqual(["Re-cut"]);
  expect(
    before?.correctionRows?.Redo?.rows.step.map((r) => [r.name, r.operation])
  ).toEqual([["Re-saw", s.lin("op-redo")]]);

  const result = await commit(m, s, [
    {
      op: "create",
      level: { lineageId: s.id("redo") },
      entity: "operation",
      ref: "redo-op-2",
      fields: {
        processId: m.processId("machining"),
        description: "Deburr"
      }
    }
  ]);
  expect(result.ok).toBe(true);
  const after = await readMakeMethodSnapshot(m.db, s.makeMethodId, m.companyId);
  expect(changeSizeBetween(before!, after!)).toBe("Minor");
});
