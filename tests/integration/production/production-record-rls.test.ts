// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A Production Record is written only by the review and confirm service
// functions, on the system connection. Through PostgREST a signed-in employee
// may read it with View on production and change nothing, even with Full.

import {
  type Company,
  createCompany,
  createJob,
  USER,
  unwrap,
  seedBatch
} from "@tests/helpers/company";
import { systemServiceOf } from "@tests/helpers/handles";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { reviewProductionRecordVersion } from "~/modules/production/production.service";

describe("production record row-level security", () => {
  let f: Company;
  let other: Company;
  let jobId: string;
  let recordId: string;
  let snapshotHash: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    other = await createCompany(db);
    ({ jobId } = await createJob(f, "rls"));
    await seedBatch(f, (trx) =>
      trx
        .updateTable("job")
        .set({ status: "Completed" })
        .where("id", "=", jobId)
        .where("companyId", "=", f.companyId)
        .execute()
    );
    const ctx = systemServiceOf(
      { db: f.db, companyId: f.companyId, userId: USER },
      f.groupId
    );
    const reviewed = await ctx.transaction((tx) =>
      reviewProductionRecordVersion(tx, {
        jobId,
        correctionReason: null,
        timeZone: "UTC",
        now: "2026-11-02T08:00:00.000Z"
      })
    );
    expect(reviewed).toBeOk();
    recordId = unwrap(reviewed).recordId;
    snapshotHash = (
      await f.db
        .selectFrom("productionRecord")
        .select("snapshotHash")
        .where("id", "=", recordId)
        .where("companyId", "=", f.companyId)
        .executeTakeFirstOrThrow()
    ).snapshotHash;
  });

  const jobsFull = () =>
    employeeSession(f, [
      { module: "Production", page: "production.jobs", level: "Full" }
    ]);

  const stored = () =>
    f.db
      .selectFrom("productionRecord")
      .select(["id", "version", "status", "snapshotHash"])
      .where("jobId", "=", jobId)
      .where("companyId", "=", f.companyId)
      .orderBy("version")
      .execute();

  const untouched = () => [
    { id: recordId, version: 1, status: "Reviewed", snapshotHash }
  ];

  test("an employee with View on Jobs reads the job's record", async () => {
    const { client } = await employeeSession(f, [
      { module: "Production", page: "production.jobs", level: "View" }
    ]);
    const { data, error } = await client
      .from("productionRecord")
      .select("id, version, status")
      .eq("jobId", jobId);
    expect(error).toBeNull();
    expect(data).toEqual([{ id: recordId, version: 1, status: "Reviewed" }]);
  });

  test("an employee of another company with Full on Jobs reads no record of this one", async () => {
    const { client } = await employeeSession(other, [
      { module: "Production", page: "production.jobs", level: "Full" }
    ]);
    const { data, error } = await client
      .from("productionRecord")
      .select("id")
      .eq("jobId", jobId);
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  test("an employee with no production page reads no record", async () => {
    const { client } = await employeeSession(f, [
      { module: "Parts", page: "parts.parts", level: "Full" }
    ]);
    const { data, error } = await client
      .from("productionRecord")
      .select("id")
      .eq("jobId", jobId);
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  test("an employee with Full on Jobs cannot insert a record", async () => {
    const { client } = await jobsFull();
    const { error } = await client.from("productionRecord").insert({
      companyId: f.companyId,
      jobId,
      version: 2,
      status: "Confirmed",
      snapshot: { formatVersion: 1 },
      snapshotHash: "forged",
      factsHash: "forged",
      correctionReason: "forged",
      reviewedBy: USER,
      reviewedAt: "2026-11-02T09:00:00.000Z",
      createdBy: USER
    });
    expect(error?.code).toBe("42501");
    expect(await stored()).toEqual(untouched());
  });

  test("an employee with Full on Jobs cannot update a record", async () => {
    const { client } = await jobsFull();
    const { data, error } = await client
      .from("productionRecord")
      .update({ status: "Confirmed", snapshotHash: "forged" })
      .eq("id", recordId)
      .select("id");
    expect(error).toBeNull();
    expect(data).toEqual([]);
    expect(await stored()).toEqual(untouched());
  });

  test("an employee with Full on Jobs cannot delete a record", async () => {
    const { client } = await jobsFull();
    const { data, error } = await client
      .from("productionRecord")
      .delete()
      .eq("id", recordId)
      .select("id");
    expect(error).toBeNull();
    expect(data).toEqual([]);
    expect(await stored()).toEqual(untouched());
  });
});
