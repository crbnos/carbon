// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @edition enterprise
// A published workflow runs as its owner, so only its owner publishes it.
import { expect } from "vitest";
import {
  OWNER_ONLY_PUBLISH_MESSAGE,
  publishWorkflowVersion
} from "~/modules/workflows/workflows.service";
import {
  alwaysPostFixture,
  type Fixture,
  seed,
  USER
} from "./fixtures/always-post";
import { postgrestTest } from "./fixtures/local-supabase";

/** A workflow of `USER`'s with one version holding only a trigger. */
async function workflow(f: Fixture, key: string) {
  const workflowId = `${f.prefix}-wf-${key}`;
  const versionId = `${f.prefix}-wfv-${key}`;
  const row = { companyId: f.companyId, createdBy: USER };
  await seed(f, async (trx) => {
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

postgrestTest(
  "only the owner publishes a workflow, and only its own version in its own company",
  async (client) => {
    const f = await alwaysPostFixture();
    const other = await alwaysPostFixture();
    try {
      const own = await workflow(f, "own");
      const second = await workflow(f, "second");
      const theirs = await workflow(other, "theirs");
      const publish = (
        args: Partial<Parameters<typeof publishWorkflowVersion>[2]>
      ) =>
        publishWorkflowVersion(client, f.db, {
          ...own,
          companyId: f.companyId,
          userId: USER,
          ...args
        });
      const refusal = (message: string) => ({ ok: false, issues: [], message });

      expect(await publish({ userId: "someone else" })).toEqual(
        refusal(OWNER_ONLY_PUBLISH_MESSAGE)
      );
      expect(await publish({ companyId: other.companyId })).toEqual(
        refusal("Workflow not found")
      );
      for (const versionId of [second.versionId, theirs.versionId])
        expect(await publish({ versionId })).toEqual(
          refusal("Version not found")
        );
      const published = () =>
        f.db
          .selectFrom("workflow")
          .select(["id", "publishedVersionId"])
          .where("companyId", "in", [f.companyId, other.companyId])
          .where("publishedVersionId", "is not", null)
          .execute();
      const triggers = () =>
        f.db
          .selectFrom("workflowTriggerEvent")
          .select(["workflowId", "workflowVersionId"])
          .where("companyId", "in", [f.companyId, other.companyId])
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

      await seed(f, (trx) =>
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
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);
