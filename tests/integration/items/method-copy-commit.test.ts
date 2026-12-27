// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Copy from another item (`replaceMethod`) saves through the commit engine:
// the changeset the editor builds commits, corrections and all.

import { USER } from "@tests/helpers/company";
import { createMethodImport } from "@tests/helpers/method-import";
import { expect, test } from "@tests/helpers/test";
import {
  commitMethodChange,
  readCorrectionDocuments,
  readMethodDocument
} from "~/modules/items/items.service";
import {
  buildModel,
  replaceMethod,
  toChangeset
} from "~/modules/items/ui/MethodEditor/state/model";

test("a copy of a method whose correction has its own operations, steps and a trigger saves", async ({
  db
}) => {
  const m = await createMethodImport(db);
  const id = (name: string) => m.itemId(name);
  const base = { companyId: m.companyId, createdBy: USER };
  const sourceId = await m.methodOf("TWIN");
  const targetId = await m.methodOf("ASSY");

  // TWIN: "Cut", then "Inspect" with a Pass/Fail step. Fail starts "Rework",
  // which goes back to Cut and has its own "Grind" operation with a step.
  await db
    .insertInto("methodOperation")
    .values([
      {
        ...base,
        id: id("cut"),
        makeMethodId: sourceId,
        order: 1,
        description: "Cut",
        processId: m.processId("machining")
      },
      {
        ...base,
        id: id("inspect"),
        makeMethodId: sourceId,
        order: 2,
        description: "Inspect",
        processId: m.processId("final-check")
      }
    ])
    .execute();
  await db
    .insertInto("methodCorrection")
    .values({
      ...base,
      id: id("rework"),
      makeMethodId: sourceId,
      name: "Rework",
      returnTo: "Earlier Operation",
      targetMethodOperationId: id("cut"),
      maxAttempts: 2
    })
    .execute();
  await db
    .insertInto("methodOperation")
    .values({
      ...base,
      id: id("grind"),
      makeMethodId: sourceId,
      methodCorrectionId: id("rework"),
      order: 1,
      description: "Grind",
      processId: m.processId("machining")
    })
    .execute();
  await db
    .insertInto("methodOperationStep")
    .values([
      {
        ...base,
        id: id("fit"),
        operationId: id("inspect"),
        name: "Check the fit",
        type: "List",
        listValues: ["Pass", "Fail"],
        sortOrder: 1
      },
      {
        ...base,
        id: id("deburr"),
        operationId: id("grind"),
        name: "Deburr",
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
      methodCorrectionId: id("rework"),
      methodOperationStepId: id("fit"),
      listValue: "Fail"
    })
    .execute();

  const read = async (makeMethodId: string) => {
    const doc = (await readMethodDocument(
      db,
      { type: "make", id: makeMethodId },
      m.companyId
    ))!;
    const levels = await readCorrectionDocuments(
      db,
      makeMethodId,
      (doc.correctionRows?.correction ?? []).map((c) => c.id),
      m.companyId
    );
    return { doc, levels, model: buildModel(doc, levels) };
  };
  const target = await read(targetId);
  const source = await read(sourceId);
  let n = 0;
  replaceMethod(
    target.model,
    source.model,
    () => `lin_copy${++n}_${m.companyId}`,
    { billOfMaterial: true, billOfProcess: true }
  );
  const { changes } = toChangeset(target.model);

  const result = await commitMethodChange(db, {
    root: { type: "make", id: targetId },
    baseRevision: target.doc.root.revision,
    changes,
    message: "Copy from TWIN",
    source: "Editor",
    idempotencyKey: `${targetId}:copy`,
    userId: USER,
    companyId: m.companyId
  });
  expect(result).toMatchObject({ ok: true });

  const copied = await read(targetId);
  expect(
    copied.doc.rows.operation.map((row) => row.description).toSorted()
  ).toEqual(["Cut", "Inspect"]);
  const [correction] = copied.doc.correctionRows!.correction;
  const cut = copied.doc.rows.operation.find((r) => r.description === "Cut")!;
  const fit = copied.doc.rows.step.find((r) => r.name === "Check the fit")!;
  expect(correction).toMatchObject({
    name: "Rework",
    returnTo: "Earlier Operation",
    targetMethodOperationId: cut.id,
    maxAttempts: 2
  });
  expect(copied.doc.correctionRows!.correctionTrigger).toEqual([
    expect.objectContaining({
      methodCorrectionId: correction!.id,
      methodOperationStepId: fit.id,
      listValue: "Fail"
    })
  ]);
  const level = copied.levels.get(correction!.id)!;
  expect(level.rows.operation.map((row) => row.description)).toEqual(["Grind"]);
  expect(level.rows.step.map((row) => row.name)).toEqual(["Deburr"]);
  // A copy is new rows with new lineages: the source keeps its own.
  expect(level.rows.operation[0]!.lineageId).not.toEqual(
    source.levels.get(id("rework"))!.rows.operation[0]!.lineageId
  );
});
