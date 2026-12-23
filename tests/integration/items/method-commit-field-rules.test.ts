// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Rules a commit applies to a row's values: a step's inspection fields, an
// operation's work center against its process, and points of use of a kit
// line made in the same save.

import { USER } from "@tests/helpers/company";
import {
  createMethodImport,
  type MethodImport
} from "@tests/helpers/method-import";
import { expect, test } from "@tests/helpers/test";
import type { MethodChange } from "~/modules/items/items.models";
import {
  commitMethodChange,
  readMethodDocument
} from "~/modules/items/items.service";

/** ASSY's Draft method: operation "Cut" (Machining at the Mill) with an Inspection step. */
async function seedMethod(m: MethodImport) {
  const prefix = m.itemId("");
  const id = (name: string) => `${prefix}${name}`;
  const makeMethodId = await m.methodOf("ASSY");
  const base = { companyId: m.companyId, createdBy: USER };
  await m.db
    .insertInto("workCenterProcess")
    .values({
      ...base,
      workCenterId: m.workCenterId,
      processId: m.processId("machining")
    })
    .execute();
  await m.db
    .insertInto("methodOperation")
    .values({
      ...base,
      id: id("op"),
      makeMethodId,
      order: 1,
      description: "Cut",
      processId: m.processId("machining"),
      workCenterId: m.workCenterId
    })
    .execute();
  await m.db
    .insertInto("methodOperationStep")
    .values({
      ...base,
      id: id("check"),
      operationId: id("op"),
      name: "Check",
      type: "Inspection",
      sortOrder: 1,
      photoCaptures: {
        items: [
          {
            id: "front",
            label: "Front",
            required: true,
            referenceImagePath: null
          }
        ],
        keepFullResolution: false
      },
      inspectionSpec: {
        source: "device",
        metrics: [
          {
            key: "bore",
            label: "Bore",
            unit: null,
            min: 1,
            max: 2,
            display: true
          }
        ],
        files: [],
        positions: []
      }
    })
    .execute();
  const doc = (await readMethodDocument(
    m.db,
    { type: "make", id: makeMethodId },
    m.companyId
  ))!;
  const lineageOf = (entity: "operation" | "step", rowId: string) =>
    doc.rows[entity].find((row) => row.id === id(rowId))!.lineageId;
  let n = 0;
  const commit = async (changes: MethodChange[]) =>
    commitMethodChange(m.db, {
      root: { type: "make", id: makeMethodId },
      baseRevision: Number(
        (
          await m.db
            .selectFrom("makeMethod")
            .select("revision")
            .where("id", "=", makeMethodId)
            .where("companyId", "=", m.companyId)
            .executeTakeFirstOrThrow()
        ).revision
      ),
      changes,
      message: "Edit",
      source: "Editor",
      idempotencyKey: `${makeMethodId}:${n++}`,
      userId: USER,
      companyId: m.companyId
    });
  return {
    makeMethodId,
    id,
    commit,
    operation: lineageOf("operation", "op"),
    step: lineageOf("step", "check")
  };
}

test("a step that stops being an Inspection loses its photos and spec in the same commit", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const { commit, id, step } = await seedMethod(m);

  const result = await commit([
    { op: "update", entity: "step", lineageId: step, fields: { type: "Task" } }
  ]);

  expect(result).toMatchObject({ ok: true });
  expect(result.ok && result.changes).toContainEqual(
    expect.objectContaining({
      lineageId: step,
      auto: true,
      fields: {
        photoCaptures: { before: expect.anything(), after: null },
        inspectionSpec: { before: expect.anything(), after: null }
      }
    })
  );
  expect(
    await db
      .selectFrom("methodOperationStep")
      .select(["type", "photoCaptures", "inspectionSpec"])
      .where("id", "=", id("check"))
      .executeTakeFirstOrThrow()
  ).toEqual({ type: "Task", photoCaptures: null, inspectionSpec: null });
});

test("a step's key, photos and spec are stored as the MES reads them, and a bad one is refused", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const { commit, id, step } = await seedMethod(m);

  const refused = await commit([
    {
      op: "update",
      entity: "step",
      lineageId: step,
      fields: {
        inspectionSpec: {
          metrics: [{ key: "bore", label: "Bore", min: 3, max: 1 }]
        }
      }
    }
  ]);
  expect(refused).toMatchObject({
    ok: false,
    error: "change_refused",
    refusals: [
      {
        code: "invalid_value",
        key: step,
        message: "Inspection spec: Min must not be above max"
      }
    ]
  });

  const saved = await commit([
    {
      op: "update",
      entity: "step",
      lineageId: step,
      fields: {
        key: "  bore-check ",
        photoCaptures: { items: [], keepFullResolution: false }
      }
    }
  ]);
  expect(saved).toMatchObject({ ok: true });
  expect(
    await db
      .selectFrom("methodOperationStep")
      .select(["key", "photoCaptures"])
      .where("id", "=", id("check"))
      .executeTakeFirstOrThrow()
  ).toEqual({ key: "bore-check", photoCaptures: null });
});

test("an operation's work center goes when its process changes to one the work center does not run", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const { commit, id, operation } = await seedMethod(m);

  const result = await commit([
    {
      op: "update",
      entity: "operation",
      lineageId: operation,
      fields: { processId: m.processId("bench-assembly") }
    }
  ]);

  expect(result).toMatchObject({ ok: true });
  expect(result.ok && result.changes).toContainEqual({
    entity: "operation",
    lineageId: operation,
    op: "update",
    auto: true,
    fields: { workCenterId: { before: m.workCenterId, after: null } }
  });
  expect(
    await db
      .selectFrom("methodOperation")
      .select(["processId", "workCenterId"])
      .where("id", "=", id("op"))
      .executeTakeFirstOrThrow()
  ).toEqual({ processId: m.processId("bench-assembly"), workCenterId: null });
});

test("a work center that does not run the operation's process is refused", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const { commit } = await seedMethod(m);

  const result = await commit([
    {
      op: "create",
      entity: "operation",
      ref: "weld",
      fields: {
        processId: m.processId("bench-assembly"),
        workCenterId: m.workCenterId
      }
    }
  ]);

  expect(result).toMatchObject({
    ok: false,
    error: "change_refused",
    refusals: [
      {
        code: "work_center_process",
        message: "Work center Mill does not run this operation's process"
      }
    ]
  });
});

test("points of use of a kit line made in the same save are checked against its item's kit contents", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const { commit, makeMethodId, id, operation, step } = await seedMethod(m);
  // SUB's Active version holds 3 COMP-2.
  const subMethodId = await m.methodOf("SUB");
  await db
    .updateTable("makeMethod")
    .set({ status: "Active" })
    .where("id", "=", subMethodId)
    .where("companyId", "=", m.companyId)
    .execute();
  await db
    .insertInto("methodMaterial")
    .values({
      companyId: m.companyId,
      createdBy: USER,
      id: id("sub-part"),
      makeMethodId: subMethodId,
      itemId: m.itemId("COMP-2"),
      itemType: "Part",
      methodType: "Pull from Inventory",
      quantity: 3,
      unitOfMeasureCode: "EA"
    })
    .execute();
  const kitLine: MethodChange = {
    op: "create",
    entity: "material",
    ref: "kit",
    parent: { lineageId: operation },
    fields: {
      itemId: m.itemId("SUB"),
      itemType: "Part",
      methodType: "Make to Order",
      materialMakeMethodId: subMethodId,
      kit: true,
      quantity: 1,
      unitOfMeasureCode: "EA"
    }
  };
  const use = (item: string, quantity: number): MethodChange => ({
    op: "create",
    entity: "materialUse",
    ref: `use-${item}`,
    parent: { lineageId: step },
    fields: { kitMaterial: { ref: "kit" }, itemId: m.itemId(item), quantity }
  });

  const refused = await commit([kitLine, use("COMP-1", 1)]);
  expect(refused).toMatchObject({
    ok: false,
    error: "change_refused",
    refusals: [{ code: "use_not_in_kit" }]
  });

  const saved = await commit([kitLine, use("COMP-2", 2)]);
  expect(saved).toMatchObject({ ok: true });
  const doc = await readMethodDocument(
    db,
    { type: "make", id: makeMethodId },
    m.companyId
  );
  const kit = doc!.rows.material.find((row) => row.kit === true)!;
  expect(doc!.materialUses).toEqual([
    expect.objectContaining({
      kitMaterialId: kit.id,
      itemId: m.itemId("COMP-2"),
      quantity: 2
    })
  ]);
  expect(doc!.kitContents.get(kit.id)).toEqual(
    new Map([[m.itemId("COMP-2"), 3]])
  );
});

// The editor names no version: without the link the line shows no method of
// its own, and a kit line shows no parts to place at a step.
test("a made line the editor adds links its item's method, and unlinks when its Source changes", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const { commit, makeMethodId, operation } = await seedMethod(m);
  const subMethodId = await m.methodOf("SUB");

  const saved = await commit([
    {
      op: "create",
      entity: "material",
      ref: "sub",
      parent: { lineageId: operation },
      fields: {
        itemId: m.itemId("SUB"),
        itemType: "Part",
        methodType: "Make to Order",
        quantity: 1,
        unitOfMeasureCode: "EA"
      }
    }
  ]);
  expect(saved).toMatchObject({ ok: true });
  const read = () =>
    readMethodDocument(db, { type: "make", id: makeMethodId }, m.companyId);
  const line = (await read())!.rows.material.find(
    (row) => row.itemId === m.itemId("SUB")
  )!;
  expect(line.materialMakeMethodId).toBe(subMethodId);

  const pulled = await commit([
    {
      op: "update",
      entity: "material",
      lineageId: line.lineageId,
      fields: { methodType: "Pull from Inventory" }
    }
  ]);
  expect(pulled).toMatchObject({ ok: true });
  const after = (await read())!.rows.material.find(
    (row) => row.lineageId === line.lineageId
  )!;
  expect(after.materialMakeMethodId).toBeNull();
});
