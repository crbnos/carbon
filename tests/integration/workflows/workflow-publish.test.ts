// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// A published workflow runs as its owner, so only its owner publishes it.
import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { refillSteps } from "@tests/helpers/refill";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import {
  checkWorkflowTestAccess,
  OWNER_ONLY_PUBLISH_MESSAGE,
  publishWorkflowVersion
} from "~/modules/workflows/workflows.service";

/** A workflow of `USER`'s with one draft version. */
async function workflow(company: Company, key: string) {
  const workflowId = `${company.prefix}-wf-${key}`;
  const versionId = `${company.prefix}-wfv-${key}`;
  const row = { companyId: company.companyId, createdBy: USER };
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("workflow")
      .values({ ...row, id: workflowId, name: key, ownerId: USER })
      .execute();
    await trx
      .insertInto("workflowVersion")
      .values({
        ...row,
        id: versionId,
        workflowId,
        versionNumber: 1,
        nodes: JSON.stringify([
          {
            id: "trigger",
            name: "trigger",
            type: "trigger",
            position: { x: 0, y: 0 },
            data: { events: ["purchaseOrder.status.changed"] }
          },
          {
            id: "issue",
            name: "issue",
            type: "action",
            position: { x: 0, y: 0 },
            data: { action: "createIssue", inputs: {} }
          }
        ]),
        edges: JSON.stringify([])
      })
      .execute();
  });
  return { workflowId, versionId };
}

// A picker reads as the editor. A run would act with the owner's permissions.
test("a workflow editor can look up records but cannot run another owner's draft", async ({
  company,
  otherCompany
}) => {
  const draft = await workflow(company, "draft");
  const foreign = await workflow(otherCompany, "foreign");
  const { client, userId } = await employeeSession(company, [
    { module: "Workflows", page: "workflows.workflows", level: "Edit" }
  ]);
  const access = (intent: "lookup" | "run", workflowId = draft.workflowId) =>
    checkWorkflowTestAccess(client, {
      companyId: company.companyId,
      userId,
      workflowId,
      intent
    });
  expect(await access("lookup")).toEqual({ ok: true });
  expect(await access("run")).toEqual({
    ok: false,
    status: 403,
    message: "Only the owner of this workflow can test it"
  });
  expect(await access("lookup", foreign.workflowId)).toEqual({
    ok: false,
    status: 404,
    message: "Workflow not found"
  });
});

test("publishing a rate condition requires the company's active job field", async ({
  company,
  client,
  db
}) => {
  const draft = await workflow(company, "rate");
  const { companyId } = company;
  const rateField = company.prefix + "-rate";
  const { definition } = refillSteps(
    company,
    { jobId: "job", itemId: "item", stockTransferId: "transfer", rateField },
    USER,
    "combined"
  );
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("customField")
      .values({
        id: rateField,
        name: "Daily usage",
        table: "job",
        dataTypeId: 4,
        active: false,
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("workflowVersion")
      .set({
        formatVersion: definition.formatVersion,
        nodes: JSON.stringify(definition.nodes),
        edges: JSON.stringify(definition.edges)
      })
      .where("companyId", "=", companyId)
      .where("id", "=", draft.versionId)
      .execute();
  });
  const publish = () =>
    publishWorkflowVersion(client, db, { ...draft, companyId, userId: USER });
  expect(await publish()).toMatchObject({
    ok: false,
    issues: [{ code: "UNKNOWN_VARIABLE", nodeId: "rate" }]
  });
  await db
    .updateTable("customField")
    .set({ active: true })
    .where("companyId", "=", companyId)
    .where("id", "=", rateField)
    .execute();
  expect(await publish()).toEqual({ ok: true, issues: [], scheduled: false });
});

test("only the owner publishes a workflow, and only its own version in its own company", async ({
  client,
  company,
  otherCompany,
  db
}) => {
  const own = await workflow(company, "own");
  const second = await workflow(company, "second");
  const theirs = await workflow(otherCompany, "theirs");
  const publish = (
    args: Partial<Parameters<typeof publishWorkflowVersion>[2]>
  ) =>
    publishWorkflowVersion(client, db, {
      ...own,
      companyId: company.companyId,
      userId: USER,
      ...args
    });
  const refusal = (message: string) => ({ ok: false, issues: [], message });

  expect(await publish({ userId: "someone else" })).toEqual(
    refusal(OWNER_ONLY_PUBLISH_MESSAGE)
  );
  expect(await publish({ companyId: otherCompany.companyId })).toEqual(
    refusal("Workflow not found")
  );
  for (const versionId of [second.versionId, theirs.versionId])
    expect(await publish({ versionId })).toEqual(refusal("Version not found"));
  const published = () =>
    db
      .selectFrom("workflow")
      .select(["id", "publishedVersionId"])
      .where("companyId", "in", [company.companyId, otherCompany.companyId])
      .where("publishedVersionId", "is not", null)
      .execute();
  const triggers = () =>
    db
      .selectFrom("workflowTriggerEvent")
      .select(["workflowId", "workflowVersionId"])
      .where("companyId", "in", [company.companyId, otherCompany.companyId])
      .execute();
  expect(await published()).toEqual([]);
  expect(await triggers()).toEqual([]);

  expect(await publish({})).toEqual({
    ok: true,
    issues: [],
    scheduled: false
  });
  expect(await published()).toEqual([
    { id: own.workflowId, publishedVersionId: own.versionId }
  ]);
  expect(await triggers()).toEqual([
    { workflowId: own.workflowId, workflowVersionId: own.versionId }
  ]);

  await seedBatch(company, (trx) =>
    trx
      .updateTable("workflowVersion")
      .set({ nodes: JSON.stringify([]) })
      .where("id", "=", second.versionId)
      .execute()
  );
  const invalid = await publish(second);
  expect(invalid).toMatchObject({ ok: false });
  expect(invalid.issues.length).toBeGreaterThan(0);
  expect(await published()).toHaveLength(1);
});
