// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"community"}

// Approval rules are a commercial feature: without it, a method change rule
// in the database matches nothing, so saves stay direct
// (.ai/specs/implemented/2026-12-10-method-change-requests.md).

import { seed, unwrap, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import * as items from "~/modules/items/items.server";

test("without the approval rules feature, a rule on the item matches nothing and a save is direct", async ({
  as,
  company
}) => {
  const { db, companyId, prefix, assemblyId } = company;
  const processId = `${prefix}-mcr-process`;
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
      .insertInto("approvalRule")
      .values({
        documentType: "methodChangeRequest",
        itemId: assemblyId,
        defaultApproverId: USER,
        approverGroupIds: [USER],
        companyId,
        createdBy: USER
      })
      .execute();
  });
  const { id: makeMethodId } = await db
    .selectFrom("makeMethod")
    .select("id")
    .where("itemId", "=", assemblyId)
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();
  const { lineageId } = await db
    .insertInto("methodOperation")
    .values({
      makeMethodId,
      order: 1,
      processId,
      description: "Cut",
      companyId,
      createdBy: USER
    })
    .returning("lineageId")
    .$narrowType<{ lineageId: string }>()
    .executeTakeFirstOrThrow();
  const changes = [
    {
      op: "update" as const,
      entity: "operation" as const,
      lineageId,
      fields: { description: "Cut fast" }
    }
  ];

  const submitted = await items.submitMethodChange(as.system(), {
    root: { type: "make", id: makeMethodId },
    baseRevision: 0,
    message: "Change",
    changes,
    baseValues: { [`operation:${lineageId}:description`]: "Cut" }
  });
  const saved = await items.commitItemMethod(as.system(), {
    makeMethodId,
    baseRevision: 0,
    message: "Direct",
    source: "API",
    changes
  });

  expect(submitted.isErr() && submitted.error).toMatchObject({
    category: "rule",
    message: "This method needs no approval. Save the change instead."
  });
  unwrap(saved);
  expect(saved.isOk() && saved.value).toMatchObject({ ok: true, revision: 1 });
  expect(
    await db
      .selectFrom("methodOperation")
      .select("description")
      .where("makeMethodId", "=", makeMethodId)
      .where("companyId", "=", companyId)
      .execute()
  ).toEqual([{ description: "Cut fast" }]);
});
