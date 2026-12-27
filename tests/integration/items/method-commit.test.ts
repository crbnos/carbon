// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The method commit engine: one write path for every method row
// (.ai/specs/2026-12-09-methods-editor-redesign.md).

import { USER } from "@tests/helpers/company";
import { systemServiceOf } from "@tests/helpers/handles";
import {
  createMethodImport,
  type MethodImport
} from "@tests/helpers/method-import";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import {
  commitMethodChange,
  commitMethodRows,
  createMakeMethodVersion,
  diffMethodVersions,
  getMethodCommit,
  getMethodCommits,
  getMethodDraft,
  previewMethodCommit,
  readMethodDocument,
  saveMethodDraft,
  snapshotMakeMethod
} from "~/modules/items/items.service";

/**
 * A Draft method on `ASSY`: operation A (steps A1 and A2, a tool linked to
 * A1, `COMP-1` linked to A1), operation B (step B1), and one method
 * correction operation that the editor never shows.
 */
async function seedMethod(m: MethodImport) {
  const { db, companyId, prefix } = { ...m, prefix: m.itemId("") };
  const makeMethodId = await m.methodOf("ASSY");
  const id = (name: string) => `${prefix}${name}`;
  const base = { companyId, createdBy: USER };

  await db
    .insertInto("methodOperation")
    .values([
      {
        ...base,
        id: id("op-a"),
        makeMethodId,
        order: 1,
        description: "Cut",
        processId: m.processId("machining")
      },
      {
        ...base,
        id: id("op-b"),
        makeMethodId,
        order: 2,
        description: "Join",
        processId: m.processId("bench-assembly")
      }
    ])
    .execute();
  await db
    .insertInto("methodCorrection")
    .values({ ...base, id: id("corr"), makeMethodId, name: "Rework" })
    .execute();
  await db
    .insertInto("methodOperation")
    .values({
      ...base,
      id: id("op-corr"),
      makeMethodId,
      order: 3,
      description: "Rework",
      processId: m.processId("machining"),
      methodCorrectionId: id("corr")
    })
    .execute();
  await db
    .insertInto("methodOperationStep")
    .values([
      {
        ...base,
        id: id("a1"),
        operationId: id("op-a"),
        name: "Saw",
        type: "Task",
        sortOrder: 1
      },
      {
        ...base,
        id: id("a2"),
        operationId: id("op-a"),
        name: "Deburr",
        type: "Task",
        sortOrder: 2
      },
      {
        ...base,
        id: id("b1"),
        operationId: id("op-b"),
        name: "Weld",
        type: "Task",
        sortOrder: 1
      }
    ])
    .execute();
  await db
    .insertInto("methodOperationTool")
    .values({
      ...base,
      id: id("tool"),
      operationId: id("op-a"),
      toolId: m.itemId("TOOL-1"),
      quantity: 1
    })
    .execute();
  await db
    .insertInto("methodOperationToolStep")
    .values({
      methodOperationToolId: id("tool"),
      methodOperationStepId: id("a1")
    })
    .execute();
  await db
    .insertInto("methodMaterial")
    .values({
      ...base,
      id: id("comp"),
      makeMethodId,
      methodOperationId: id("op-a"),
      itemId: m.itemId("COMP-1"),
      itemType: "Part",
      methodType: "Pull from Inventory",
      quantity: 2,
      unitOfMeasureCode: "EA"
    })
    .execute();
  await db
    .insertInto("methodMaterialStep")
    .values({
      methodMaterialId: id("comp"),
      methodOperationStepId: id("a1"),
      quantity: 2
    })
    .execute();

  return { makeMethodId, id };
}

test("a method document holds the level's rows and links, without its correction rows", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const { makeMethodId, id } = await seedMethod(m);

  const doc = await readMethodDocument(
    db,
    { type: "make", id: makeMethodId },
    m.companyId
  );

  expect(doc?.root).toEqual({
    type: "make",
    id: makeMethodId,
    revisionRootId: makeMethodId,
    revision: 0,
    status: "Draft",
    itemId: m.itemId("ASSY"),
    itemType: "Part",
    readableId: "ASSY",
    itemName: "ASSY",
    version: 1,
    scope: {}
  });
  expect(doc?.rows.operation.map((row) => row.id)).toEqual([
    id("op-a"),
    id("op-b")
  ]);
  expect(doc?.rows.step.map((row) => row.id)).toEqual([
    id("a1"),
    id("b1"),
    id("a2")
  ]);
  expect(doc?.toolSteps).toEqual([{ toolId: id("tool"), stepId: id("a1") }]);
  expect(doc?.materialSteps).toEqual([
    { materialId: id("comp"), stepId: id("a1"), quantity: 2 }
  ]);
});

// A kit line picked from stock has no method of its own (P-0000055's K-300-ENG).
test("a kit line picked from stock holds its loose kit item's Active parts", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const { makeMethodId, id } = await seedMethod(m);
  const kitMethodId = await m.methodOf("SUB");
  const base = { companyId: m.companyId, createdBy: USER };
  await db
    .updateTable("item")
    .set({ looseKit: true })
    .where("id", "=", m.itemId("SUB"))
    .where("companyId", "=", m.companyId)
    .execute();
  await db
    .updateTable("makeMethod")
    .set({ status: "Active" })
    .where("id", "=", kitMethodId)
    .where("companyId", "=", m.companyId)
    .execute();
  await db
    .insertInto("methodMaterial")
    .values([
      {
        ...base,
        id: id("kit-part"),
        makeMethodId: kitMethodId,
        itemId: m.itemId("COMP-2"),
        itemType: "Part",
        methodType: "Pull from Inventory",
        quantity: 3,
        unitOfMeasureCode: "EA"
      },
      {
        ...base,
        id: id("kit"),
        makeMethodId,
        methodOperationId: id("op-a"),
        itemId: m.itemId("SUB"),
        itemType: "Part",
        methodType: "Pull from Inventory",
        kit: true,
        quantity: 1,
        unitOfMeasureCode: "EA"
      }
    ])
    .execute();

  const doc = await readMethodDocument(
    db,
    { type: "make", id: makeMethodId },
    m.companyId
  );

  expect(doc?.kitContents.get(id("kit"))).toEqual(
    new Map([[m.itemId("COMP-2"), 3]])
  );
});

// The editor labels its rows from the document alone, so it never loads every item.
test("a method document labels each record its rows name, and carries no audit column", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const { makeMethodId } = await seedMethod(m);

  const doc = await readMethodDocument(
    db,
    { type: "make", id: makeMethodId },
    m.companyId
  );

  const item = async (readableId: string) => ({
    readableIdWithRevision: readableId,
    name: readableId,
    unitOfMeasureCode: "EA",
    itemTrackingType: "Inventory",
    looseKit: false,
    makeMethodId: await m.methodOf(readableId)
  });
  expect(doc?.labels).toEqual({
    items: {
      [m.itemId("TOOL-1")]: await item("TOOL-1"),
      [m.itemId("COMP-1")]: await item("COMP-1")
    },
    processes: {
      [m.processId("machining")]: "Machining",
      [m.processId("bench-assembly")]: "Bench Assembly"
    },
    workCenters: {},
    procedures: {},
    supplierProcesses: {},
    storageUnits: {}
  });
  const columns = new Set(
    Object.values(doc?.rows ?? {}).flatMap((rows) =>
      rows.flatMap((row) => Object.keys(row))
    )
  );
  for (const column of [
    "companyId",
    "createdAt",
    "createdBy",
    "updatedAt",
    "updatedBy"
  ]) {
    expect(columns.has(column), column).toBe(false);
  }
  expect(columns.has("lineageId")).toBe(true);
});

// The review shows the server's own plan, so the browser decides no refusal.
test("a preview returns the plan and what a commit would refuse, and writes nothing", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const other = await createMethodImport(db);
  const { makeMethodId, id } = await seedMethod(m);
  const root = { type: "make", id: makeMethodId } as const;
  const before = await readMethodDocument(db, root, m.companyId);
  const cut = before!.rows.operation.find((row) => row.id === id("op-a"))!;

  const preview = await previewMethodCommit(
    db,
    {
      root,
      baseRevision: 0,
      changes: [
        {
          op: "update",
          entity: "operation",
          lineageId: cut.lineageId,
          fields: { description: "Mill" }
        },
        {
          op: "create",
          entity: "operation",
          ref: "op",
          fields: {
            description: "Weld",
            processId: other.processId("machining")
          }
        }
      ]
    },
    m.companyId
  );

  expect(preview).toMatchObject({
    head: 0,
    refusals: [{ code: "foreign_reference", entity: "operation", key: "op" }],
    conflicts: []
  });
  expect("diff" in preview && preview.diff[0]).toEqual({
    entity: "operation",
    lineageId: cut.lineageId,
    op: "update",
    fields: { description: { before: "Cut", after: "Mill" } }
  });
  expect(await readMethodDocument(db, root, m.companyId)).toEqual(before);
  expect(await getMethodCommits(db, root, m.companyId, { limit: 10 })).toEqual({
    commits: [],
    nextBefore: null
  });
});

test("a preview after a later commit names each field both changed, with its three values", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const { makeMethodId, id } = await seedMethod(m);
  const root = { type: "make", id: makeMethodId } as const;
  const doc = await readMethodDocument(db, root, m.companyId);
  const lineageId = doc!.rows.operation.find(
    (row) => row.id === id("op-a")
  )!.lineageId;
  const rename = (description: string) => [
    {
      op: "update" as const,
      entity: "operation" as const,
      lineageId,
      fields: { description }
    }
  ];
  await commitMethodChange(db, {
    root,
    baseRevision: 0,
    changes: rename("Saw"),
    message: "Theirs",
    source: "Editor",
    idempotencyKey: `${makeMethodId}:theirs`,
    userId: USER,
    companyId: m.companyId
  });

  const preview = await previewMethodCommit(
    db,
    { root, baseRevision: 0, changes: rename("Mill") },
    m.companyId
  );

  expect(preview).toMatchObject({
    head: 1,
    refusals: [],
    conflicts: [
      {
        entity: "operation",
        lineageId,
        field: "description",
        revision: 1,
        commit: { revision: 1, createdBy: USER, message: "Theirs" },
        base: "Cut",
        theirs: "Saw",
        yours: "Mill"
      }
    ]
  });
});

test("a method of another company is not found", async ({ db }) => {
  const m = await createMethodImport(db);
  const other = await createMethodImport(db);

  expect(
    await readMethodDocument(
      db,
      { type: "make", id: await m.methodOf("ASSY") },
      other.companyId
    )
  ).toBeNull();
});

// The per-row operations name rows by id and hold no revision.
test("a change by row id commits at the head revision, and an unknown row is not found", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const { makeMethodId, id } = await seedMethod(m);
  const ctx = systemServiceOf(
    { db, companyId: m.companyId, userId: USER },
    m.companyId
  );

  const first = await commitMethodRows(ctx, {
    type: "make",
    on: { entity: "step", id: id("a2") },
    changes: [
      {
        op: "update",
        entity: "step",
        id: id("a2"),
        fields: { name: "Deburr edges" }
      }
    ],
    message: "Rename"
  });
  const second = await commitMethodRows(ctx, {
    type: "make",
    on: { method: makeMethodId },
    changes: [
      {
        op: "create",
        entity: "step",
        ref: "s",
        parent: { id: id("op-b") },
        fields: { name: "Grind", type: "Task" }
      },
      { op: "delete", entity: "toolStep", id: `${id("tool")}:${id("a1")}` }
    ],
    message: "Add a step"
  });
  const missing = await commitMethodRows(ctx, {
    type: "make",
    on: { method: makeMethodId },
    changes: [{ op: "delete", entity: "step", id: id("gone") }],
    message: "Delete"
  });

  expect([first, second]).toMatchObject([
    { ok: true, revision: 1 },
    { ok: true, revision: 2 }
  ]);
  expect(missing).toMatchObject({ category: "notFound" });
  const doc = await readMethodDocument(
    db,
    { type: "make", id: makeMethodId },
    m.companyId
  );
  expect(
    doc?.rows.step.map((row) => [row.operationId, row.name]).sort()
  ).toEqual([
    [id("op-a"), "Deburr edges"],
    [id("op-a"), "Saw"],
    [id("op-b"), "Grind"],
    [id("op-b"), "Weld"]
  ]);
  expect(doc?.toolSteps).toEqual([]);
});

// A correction's rows are edited through the same operations as the method's.
test("a correction is a level of its own, and a create that names an existing row updates it", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const { makeMethodId, id } = await seedMethod(m);
  const ctx = systemServiceOf(
    { db, companyId: m.companyId, userId: USER },
    m.companyId
  );

  const added = await commitMethodRows(ctx, {
    type: "make",
    on: { method: makeMethodId, correctionId: id("corr") },
    changes: [
      {
        op: "create",
        entity: "step",
        ref: "s",
        id: id("corr-step"),
        parent: { id: id("op-corr") },
        fields: { name: "Re-drill", type: "Task" }
      }
    ],
    message: "Add a rework step"
  });
  const upserted = await commitMethodRows(ctx, {
    type: "make",
    on: { entity: "step", id: id("corr-step") },
    changes: [
      {
        op: "create",
        entity: "step",
        ref: "s",
        id: id("corr-step"),
        fields: { name: "Re-drill and ream" }
      }
    ],
    message: "Rename"
  });

  expect([added, upserted]).toMatchObject([
    { ok: true, revision: 1, created: { s: { id: id("corr-step") } } },
    { ok: true, revision: 2 }
  ]);
  const correction = await readMethodDocument(
    db,
    { type: "make", id: makeMethodId, correctionId: id("corr") },
    m.companyId
  );
  expect(correction?.rows.operation.map((row) => row.id)).toEqual([
    id("op-corr")
  ]);
  expect(correction?.rows.step.map((row) => [row.id, row.name])).toEqual([
    [id("corr-step"), "Re-drill and ream"]
  ]);
  const revisions = await db
    .selectFrom("methodRevision")
    .select("changes")
    .where("makeMethodId", "=", makeMethodId)
    .where("companyId", "=", m.companyId)
    .orderBy("revision")
    .execute();
  expect(
    revisions.map(
      (r) => (r.changes as { correctionId?: string }[])[0]?.correctionId
    )
  ).toEqual([id("corr"), id("corr")]);
});

test("the history lists commits newest first a page at a time, and one commit holds its changes", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const { makeMethodId, id } = await seedMethod(m);
  const ctx = systemServiceOf(
    { db, companyId: m.companyId, userId: USER },
    m.companyId
  );
  for (const name of ["Grind", "Polish", "Lap"]) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop
    await commitMethodRows(ctx, {
      type: "make",
      on: { method: makeMethodId },
      changes: [
        { op: "update", entity: "step", id: id("a2"), fields: { name } }
      ],
      message: name
    });
  }
  const root = { type: "make", id: makeMethodId } as const;
  const page = (before?: number) =>
    getMethodCommits(db, root, m.companyId, { before, limit: 2 });

  const first = await page();
  expect(first?.commits.map((c) => [c.revision, c.message])).toEqual([
    [3, "Lap"],
    [2, "Polish"]
  ]);
  expect(first?.nextBefore).toBe(2);
  const last = await page(2);
  expect(last?.commits.map((c) => [c.revision, c.message])).toEqual([
    [1, "Grind"]
  ]);
  expect(last?.nextBefore).toBeNull();

  const commit = await getMethodCommit(db, root, m.companyId, 1);
  expect(commit).toMatchObject({
    revision: 1,
    baseRevision: 0,
    source: "API",
    message: "Grind",
    changes: [
      {
        op: "update",
        entity: "step",
        fields: { name: { before: "Deburr", after: "Grind" } }
      }
    ]
  });
  // A method of another company has no history to read.
  expect(
    await getMethodCommits(db, root, "another-company", { limit: 2 })
  ).toBeNull();
});

test("two released versions diff by lineage: a renamed step is changed", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const { makeMethodId, id } = await seedMethod(m);
  await snapshotMakeMethod(db, {
    makeMethodId,
    companyId: m.companyId,
    userId: USER
  });
  const next = await createMakeMethodVersion(getTestServiceRoleClient(), db, {
    copyFromId: makeMethodId,
    version: 2,
    companyId: m.companyId,
    createdBy: USER
  });
  const nextId = next.data!.id;
  const ctx = systemServiceOf(
    { db, companyId: m.companyId, userId: USER },
    m.companyId
  );
  const doc = await readMethodDocument(
    db,
    { type: "make", id: nextId },
    m.companyId
  );
  const saw = doc!.rows.step.find((row) => row.name === "Saw")!;
  await commitMethodRows(ctx, {
    type: "make",
    on: { method: nextId },
    changes: [
      {
        op: "update",
        entity: "step",
        id: saw.id,
        fields: { name: "Cut to length" }
      }
    ],
    message: "Rename"
  });
  await snapshotMakeMethod(db, {
    makeMethodId: nextId,
    companyId: m.companyId,
    userId: USER
  });

  const diff = await diffMethodVersions(db, m.companyId, {
    fromMakeMethodId: makeMethodId,
    toMakeMethodId: nextId
  });
  const steps = diff!.operations.flatMap((op) => op.children?.steps ?? []);
  expect(
    steps
      .filter((entry) => entry.status !== "unchanged")
      .map((entry) => [entry.status, entry.changedFields])
  ).toEqual([
    ["modified", { name: { before: "Saw", after: "Cut to length" } }]
  ]);
  // The versions share no row id: the pairing came from lineage alone.
  expect(saw.id).not.toBe(id("a1"));
});

test("a draft is private to its user, who shows as editing to the others", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const { makeMethodId, id } = await seedMethod(m);
  const other = `${id("user")}`;
  await db
    .insertInto("user")
    .values({ id: other, email: `${other}@example.com` })
    .execute();
  const root = { type: "make", id: makeMethodId } as const;
  const changes = [
    {
      op: "update" as const,
      entity: "step" as const,
      lineageId: "L-a2",
      fields: { name: "Grind" }
    }
  ];

  await saveMethodDraft(
    db,
    {
      root,
      baseRevision: 0,
      changes,
      baseValues: { "step:a2:name": "Deburr" }
    },
    other,
    m.companyId
  );
  // A second save replaces the first.
  await saveMethodDraft(
    db,
    { root, baseRevision: 0, changes, baseValues: {} },
    other,
    m.companyId
  );

  const mine = await getMethodDraft(db, root, USER, m.companyId);
  expect(mine.draft).toBeNull();
  expect(mine.editors.map((editor) => editor.userId)).toEqual([other]);
  const theirs = await getMethodDraft(db, root, other, m.companyId);
  expect(theirs.draft).toMatchObject({
    baseRevision: 0,
    changes,
    baseValues: {}
  });
  expect(theirs.editors).toEqual([]);
  expect(
    await saveMethodDraft(
      db,
      { root, baseRevision: 0, changes, baseValues: {} },
      other,
      "another-company"
    )
  ).toBeNull();
});

// The head names only saved rows: a reopened draft would show a line it added
// as an empty pick, and a made part's method as missing.
test("a draft names the items its changes add, with the method each opens", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const { makeMethodId } = await seedMethod(m);
  const root = { type: "make", id: makeMethodId } as const;
  const changes = [
    {
      op: "create" as const,
      entity: "material" as const,
      ref: "new-sub",
      fields: {
        itemId: m.itemId("SUB"),
        methodType: "Make to Order",
        quantity: 1
      }
    }
  ];
  await saveMethodDraft(
    db,
    { root, baseRevision: 0, changes, baseValues: {} },
    USER,
    m.companyId
  );

  const { draft } = await getMethodDraft(db, root, USER, m.companyId);

  expect(draft?.labels?.items[m.itemId("SUB")]).toMatchObject({
    readableIdWithRevision: "SUB",
    makeMethodId: await m.methodOf("SUB")
  });
});

test("a commit from the editor removes the user's draft", async ({ db }) => {
  const m = await createMethodImport(db);
  const { makeMethodId, id } = await seedMethod(m);
  const root = { type: "make", id: makeMethodId } as const;
  const doc = await readMethodDocument(db, root, m.companyId);
  const step = doc!.rows.step.find((row) => row.id === id("a2"))!;
  const changes = [
    {
      op: "update" as const,
      entity: "step" as const,
      lineageId: step.lineageId,
      fields: { name: "Grind" }
    }
  ];
  await saveMethodDraft(
    db,
    { root, baseRevision: 0, changes, baseValues: {} },
    USER,
    m.companyId
  );

  const result = await commitMethodChange(db, {
    root,
    baseRevision: 0,
    changes,
    message: "Rename",
    source: "Editor",
    idempotencyKey: `${id("key")}`,
    userId: USER,
    companyId: m.companyId
  });

  expect(result).toMatchObject({ ok: true, revision: 1 });
  expect((await getMethodDraft(db, root, USER, m.companyId)).draft).toBeNull();
});
