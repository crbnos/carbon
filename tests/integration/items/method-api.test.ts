// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The method editor's HTTP API: a commit needs an Idempotency-Key, a retry
// with the same key is the same revision, and a stale base is a 409 that says
// what came first.

import { type Company, seed, USER } from "@tests/helpers/company";
import "~/modules/carbon.server";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import {
  action as commits,
  loader as commitList
} from "~/routes/api+/methods+/$rootType.$rootId.commits";
import {
  action as draftAction,
  loader as draftLoader
} from "~/routes/api+/methods+/$rootType.$rootId.draft";

type RouteArgs = Parameters<typeof commits>[0];

async function editableMethod(company: Company) {
  const method = await company.db
    .selectFrom("makeMethod")
    .select("id")
    .where("itemId", "=", company.assemblyId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const processId = `${company.prefix}-process`;
  const lineageId = await seed(company, async (trx) => {
    await trx
      .updateTable("makeMethod")
      .set({ status: "Draft" })
      .where("id", "=", method.id)
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .insertInto("process")
      .values({
        id: processId,
        name: "Assemble",
        defaultStandardFactor: "Hours/Piece",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    const operation = await trx
      .insertInto("methodOperation")
      .values({
        makeMethodId: method.id,
        processId,
        description: "Assemble",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("lineageId")
      .$narrowType<{ lineageId: string }>()
      .executeTakeFirstOrThrow();
    return operation.lineageId;
  });
  const { headers } = await employeeSession(company, [
    { module: "Parts", page: "parts.parts", level: "Edit" }
  ]);
  const call = (
    route: (args: RouteArgs) => Promise<Response>,
    path: string,
    init: RequestInit = {}
  ) =>
    route({
      request: new Request(
        `http://localhost/api/methods/make/${method.id}/${path}`,
        {
          ...init,
          headers: { ...headers, ...init.headers }
        }
      ),
      params: { rootType: "make", rootId: method.id },
      context: {}
    } as unknown as RouteArgs);
  const rename = (description: string, baseRevision: number, key?: string) =>
    call(commits, "commits", {
      method: "POST",
      headers: key ? { "Idempotency-Key": key } : {},
      body: JSON.stringify({
        baseRevision,
        message: `Rename to ${description}`,
        changes: [
          {
            op: "update",
            entity: "operation",
            lineageId,
            fields: { description }
          }
        ]
      })
    });
  return { call, rename, key: (name: string) => `${company.prefix}-${name}` };
}

test("a commit without an Idempotency-Key is refused", async ({ company }) => {
  const { rename } = await editableMethod(company);
  const response = await rename("Weld", 0);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({
    error: { type: "validation" }
  });
});

test("a retried commit is the same revision, and a stale base is a conflict", async ({
  company
}) => {
  const { call, rename, key } = await editableMethod(company);

  const first = await rename("Weld", 0, key("a"));
  const again = await rename("Weld", 0, key("a"));
  expect([first.status, again.status]).toEqual([201, 201]);
  expect((await first.json()).revision).toBe(1);
  expect((await again.json()).revision).toBe(1);

  const stale = await rename("Braze", 0, key("b"));
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({
    error: { type: "conflict", details: expect.anything() }
  });

  const list = await call(commitList, "commits");
  expect(
    (await list.json()).commits.map((c: { revision: number }) => c.revision)
  ).toEqual([1]);
});

test("a saved draft reads back for its user", async ({ company }) => {
  const { call } = await editableMethod(company);
  const draft = { baseRevision: 0, changes: [], baseValues: {} };

  const saved = await call(draftAction, "draft", {
    method: "PUT",
    body: JSON.stringify(draft)
  });
  expect(saved.status).toBe(200);
  const read = await call(draftLoader, "draft");
  expect(await read.json()).toMatchObject({ draft, editors: [] });

  const discarded = await call(draftAction, "draft", { method: "DELETE" });
  expect(await discarded.json()).toEqual({ discarded: true });
});
