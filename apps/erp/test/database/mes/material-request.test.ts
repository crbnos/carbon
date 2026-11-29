// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect } from "vitest";
import { getJobRequestItems } from "@mes/services/material-request.service";
import {
  alwaysPostFixture,
  type Fixture,
  jobFixture,
  seed,
  USER
} from "../fixtures/always-post";
import { postgrestTest } from "../fixtures/local-supabase";

/** A job whose operation calls for two lines of one part, a tool, a kit of a
 *  gasket and a made bracket, and a subassembly with a part of its own. */
async function requestJob(f: Fixture) {
  const job = await jobFixture(f, "request");
  const id = (key: string) => `${f.prefix}-${key}`;
  const makeMethod = await f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", job.jobId)
    .executeTakeFirstOrThrow();
  const line = (
    key: string,
    jobMakeMethodId: string,
    over: { kit?: boolean; made?: boolean; itemId?: string } = {}
  ) => ({
    id: id(`line-${key}`),
    jobId: job.jobId,
    jobMakeMethodId,
    itemId: over.itemId ?? id(key),
    itemType: "Part",
    methodType: over.made
      ? ("Make to Order" as const)
      : ("Pull from Inventory" as const),
    kit: over.kit ?? false,
    description: key,
    quantity: 1,
    unitOfMeasureCode: "EA",
    companyId: f.companyId,
    createdBy: USER
  });
  const method = (key: string) => ({
    id: id(`method-${key}`),
    jobId: job.jobId,
    itemId: id(key),
    parentMaterialId: id(`line-${key}`),
    companyId: f.companyId,
    createdBy: USER
  });
  await seed(f, async (trx) => {
    await trx
      .insertInto("item")
      .values(
        ["kit", "gasket", "made-part", "subassembly", "sub-part", "driver"].map(
          (key) => ({
            id: id(key),
            readableId: id(key),
            name: key,
            type: key === "driver" ? ("Tool" as const) : ("Part" as const),
            itemTrackingType: "Inventory" as const,
            replenishmentSystem: "Buy" as const,
            companyId: f.companyId,
            createdBy: USER
          })
        )
      )
      .execute();
    await trx
      .insertInto("jobMaterial")
      .values([
        line("second-bracket", makeMethod.id, { itemId: f.partId }),
        line("kit", makeMethod.id, { kit: true, made: true }),
        line("subassembly", makeMethod.id, { made: true })
      ])
      .execute();
    await trx
      .insertInto("jobMakeMethod")
      .values([method("kit"), method("subassembly")])
      .execute();
    await trx
      .insertInto("jobMaterial")
      .values([
        line("gasket", id("method-kit")),
        line("kit-bracket", id("method-kit"), { itemId: f.partId }),
        line("made-part", id("method-kit"), { made: true }),
        line("sub-part", id("method-subassembly"))
      ])
      .execute();
    await trx
      .insertInto("jobOperationTool")
      .values({
        operationId: job.operationId,
        toolId: id("driver"),
        quantity: 1,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return { ...job, kitMethodId: id("method-kit") };
}

postgrestTest(
  "an operation's requestable items are its materials, its kits' bought components and its tools, each once",
  async (client) => {
    const f = await alwaysPostFixture();
    try {
      const { operationId } = await requestJob(f);
      const items = await getJobRequestItems(client, {
        companyId: f.companyId,
        jobOperationId: operationId
      });
      expect(items.error).toBeNull();
      expect(items.data?.map((item) => item.name).sort()).toEqual([
        "Bracket",
        "driver",
        "gasket",
        "kit",
        "subassembly"
      ]);
    } finally {
      await f.cleanup();
    }
  }
);

postgrestTest(
  "a kit offers no component line of another company",
  async (client) => {
    const f = await alwaysPostFixture();
    const other = await alwaysPostFixture();
    try {
      const { jobId, operationId, kitMethodId } = await requestJob(f);
      await seed(other, async (trx) => {
        await trx
          .insertInto("jobMaterial")
          .values({
            jobId,
            jobMakeMethodId: kitMethodId,
            itemId: other.partId,
            itemType: "Part",
            methodType: "Pull from Inventory",
            description: "another company's part",
            quantity: 1,
            unitOfMeasureCode: "EA",
            companyId: other.companyId,
            createdBy: USER
          })
          .execute();
      });
      const items = await getJobRequestItems(client, {
        companyId: f.companyId,
        jobOperationId: operationId
      });
      expect(items.data?.map((item) => item.id)).not.toContain(other.partId);
      expect(items.data).toHaveLength(5);
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);

postgrestTest(
  "another company's operation offers nothing to request",
  async (client) => {
    const f = await alwaysPostFixture();
    const other = await alwaysPostFixture();
    try {
      const { operationId } = await requestJob(f);
      expect(
        await getJobRequestItems(client, {
          companyId: other.companyId,
          jobOperationId: operationId
        })
      ).toEqual({ data: [], error: null });
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);
