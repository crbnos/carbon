// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them. What
// the published quality operations write, and refuse, read back from the rows.

import { sql } from "kysely";
import { describe, expect } from "vitest";
import * as quality from "~/modules/quality/quality.server";
import { receivedEvents } from "../inngest-receiver";
import {
  type Fixture,
  jobFixture,
  seed,
  USER,
  workCenterFixture
} from "./fixtures/always-post";
import { clientRefusing, twoCompanyTest } from "./two-companies";

const ISSUES = { "quality.issues": "all" } as const;

async function issueType(f: Fixture) {
  const id = `${f.prefix}-type`;
  await seed(f, (trx) =>
    trx
      .insertInto("nonConformanceType")
      .values({ id, name: "Defect", companyId: f.companyId, createdBy: USER })
      .onConflict((oc) => oc.doNothing())
      .execute()
  );
  return id;
}

async function issue(
  f: Fixture,
  key: string,
  status: "Registered" | "In Progress" | "Closed"
) {
  const id = `${f.prefix}-nc-${key}`;
  const nonConformanceTypeId = await issueType(f);
  await seed(f, (trx) =>
    trx
      .insertInto("nonConformance")
      .values({
        id,
        nonConformanceId: id,
        name: "Cracked housing",
        source: "Internal",
        priority: "Low",
        status,
        openDate: f.today,
        locationId: f.locationId,
        nonConformanceTypeId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

const issuesOf = (f: Fixture) =>
  f.db
    .selectFrom("nonConformance")
    .select(["id", "status", "priority"])
    .where("companyId", "=", f.companyId)
    .orderBy("id")
    .execute();

/** A user who is an active employee of the company. */
async function person(f: Fixture, key: string, active = true) {
  const id = `${f.prefix}-${key}`;
  await seed(f, async (trx) => {
    // No triggers: the employee type would want the groups a seed makes.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    const employeeTypeId = `${f.prefix}-employee-type`;
    await trx
      .insertInto("employeeType")
      .values({ id: employeeTypeId, name: "Test", companyId: f.companyId })
      .onConflict((oc) => oc.doNothing())
      .execute();
    await trx
      .insertInto("user")
      .values({
        id,
        email: `${id}@carbon.ms`,
        firstName: "Sam",
        lastName: "Test"
      })
      .execute();
    await trx
      .insertInto("employee")
      .values({ id, employeeTypeId, companyId: f.companyId, active })
      .execute();
  });
  return id;
}

describe("opening an issue", () => {
  twoCompanyTest("is refused for a record of another company, and creates nothing", async ({ ours, theirs, as }) => {
    const input = {
      name: "Cracked housing",
      priority: "Medium",
      source: "Internal",
      locationId: ours.locationId,
      nonConformanceTypeId: await issueType(ours),
      openDate: "2026-10-16"
    } as const;
    const foreignType = await issueType(theirs);

    for (const foreign of [
      { locationId: theirs.locationId },
      { nonConformanceTypeId: foreignType },
      { items: [theirs.partId] },
      { customerId: theirs.customerId },
      { supplierId: theirs.supplierId }
    ]) {
      const result = await quality.createIssue(as.employee(ISSUES), {
        ...input,
        ...foreign
      });
      expect(result.error, JSON.stringify(foreign)).toMatchObject({
        category: "notFound"
      });
    }
    expect(await issuesOf(ours)).toEqual([]);
  });
});

describe("a closed issue", () => {
  twoCompanyTest("is not reopened once its dispositions posted inventory", async ({ ours, as }) => {
    const id = await issue(ours, "1", "Closed");
    const reopen = () =>
      quality.setIssueStatus(as.employee(ISSUES), { id, status: "Registered" });
    await seed(ours, (trx) =>
      trx
        .insertInto("itemLedger")
        .values({
          entryType: "Negative Adjmt.",
          documentType: "Non-Conformance",
          documentId: id,
          itemId: ours.partId,
          quantity: -1,
          companyId: ours.companyId,
          createdBy: USER
        })
        .execute()
    );

    expect((await reopen()).error?.category).toBe("rule");
    expect(await issuesOf(ours)).toMatchObject([{ status: "Closed" }]);

    await seed(ours, (trx) =>
      trx.deleteFrom("itemLedger").where("documentId", "=", id).execute()
    );
    expect((await reopen()).error).toBeNull();
    expect(await issuesOf(ours)).toMatchObject([{ status: "Registered" }]);
  });

  twoCompanyTest("refuses a field change sent for it and an open one together", async ({ ours, as }) => {
    const open = await issue(ours, "1", "In Progress");
    const closed = await issue(ours, "2", "Closed");

    const result = await quality.updateIssueField(as.employee(ISSUES), {
      ids: [open, closed],
      field: "priority",
      value: "High"
    });

    expect(result.error?.category).toBe("rule");
    expect((await issuesOf(ours)).map((row) => row.priority)).toEqual([
      "Low",
      "Low"
    ]);
  });

  twoCompanyTest("refuses a disposition change; another company's row is not found", async ({ ours, theirs, as }) => {
    const item = async (f: Fixture, status: "In Progress" | "Closed") => {
      const id = `${f.prefix}-nci`;
      const nonConformanceId = await issue(f, "1", status);
      await seed(f, (trx) =>
        trx
          .insertInto("nonConformanceItem")
          .values({
            id,
            nonConformanceId,
            itemId: f.partId,
            disposition: "Pending",
            companyId: f.companyId,
            createdBy: USER
          })
          .execute()
      );
      return id;
    };
    const closed = await item(ours, "Closed");
    const foreign = await item(theirs, "In Progress");
    const scrap = (id: string) =>
      quality.updateIssueItemField(as.employee(ISSUES), {
        id,
        field: "disposition",
        value: "Scrap"
      });

    expect((await scrap(closed)).error?.category).toBe("rule");
    expect((await scrap(foreign)).error?.category).toBe("notFound");
    expect((await scrap("no-such-row")).error?.category).toBe("notFound");
    for (const f of [ours, theirs]) {
      expect(
        await f.db
          .selectFrom("nonConformanceItem")
          .select("disposition")
          .where("companyId", "=", f.companyId)
          .execute()
      ).toEqual([{ disposition: "Pending" }]);
    }
  });
});

describe("a quality document's tags", () => {
  twoCompanyTest("take a single tag as the whole list, in this company only", async ({ ours, theirs, as }) => {
    const document = async (f: Fixture) => {
      const id = `${f.prefix}-qd`;
      await seed(f, (trx) =>
        trx
          .insertInto("qualityDocument")
          .values({
            id,
            name: "Torque",
            version: 1,
            tags: ["old"],
            companyId: f.companyId,
            createdBy: USER
          })
          .execute()
      );
      return id;
    };
    const tagsOf = async (f: Fixture) =>
      (
        await f.db
          .selectFrom("qualityDocument")
          .select("tags")
          .where("companyId", "=", f.companyId)
          .executeTakeFirstOrThrow()
      ).tags;

    const result = await quality.updateQualityDocumentField(
      as.employee({ "quality.qualityDocuments": "all" }),
      {
        ids: [await document(ours), await document(theirs)],
        field: "tags",
        value: "ISO 9001"
      }
    );

    expect(result.error).toBeNull();
    expect(await tagsOf(ours)).toEqual(["ISO 9001"]);
    expect(await tagsOf(theirs)).toEqual(["old"]);
  });
});

describe("a gauge's calibration status", () => {
  const GAUGES = { "quality.gauges": "all" } as const;
  const gaugeType = async (f: Fixture) => {
    const id = `${f.prefix}-gauge-type`;
    await seed(f, (trx) =>
      trx
        .insertInto("gaugeType")
        .values({ id, name: "Caliper", companyId: f.companyId, createdBy: USER })
        .execute()
    );
    return id;
  };
  const gaugeOf = (f: Fixture, id: string) =>
    f.db
      .selectFrom("gauge")
      .select(["gaugeCalibrationStatus", "manufacturer"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();

  twoCompanyTest("comes from its dates, and is kept by a save that sends none", async ({ ours, as }) => {
    const ctx = as.employee(GAUGES);
    const created = await quality.insertGauge(ctx, {
      gaugeId: "G-1",
      gaugeTypeId: await gaugeType(ours),
      gaugeRole: "Standard",
      lastCalibrationDate: "2026-01-01",
      nextCalibrationDate: "2999-01-01"
    });
    expect(created.error).toBeNull();
    const id = (created.data as { id: string }).id;
    expect(await gaugeOf(ours, id)).toMatchObject({
      gaugeCalibrationStatus: "In-Calibration"
    });

    // One date sent: judged with the stored other.
    await quality.updateGauge(ctx, { id, nextCalibrationDate: "2000-01-01" });
    expect(await gaugeOf(ours, id)).toMatchObject({
      gaugeCalibrationStatus: "Out-of-Calibration"
    });

    // A failed calibration leaves the gauge Out-of-Calibration while its next
    // date is still ahead; a rename must not put it back In-Calibration.
    await seed(ours, (trx) =>
      trx
        .updateTable("gauge")
        .set({ nextCalibrationDate: "2999-01-01" })
        .where("id", "=", id)
        .execute()
    );
    const renamed = await quality.updateGauge(ctx, {
      id,
      manufacturer: "Mitutoyo",
      gaugeCalibrationStatus: "In-Calibration"
    } as never);
    expect(renamed.error).toBeNull();
    expect(await gaugeOf(ours, id)).toEqual({
      gaugeCalibrationStatus: "Out-of-Calibration",
      manufacturer: "Mitutoyo"
    });
  });

  twoCompanyTest("of another company's gauge is not changed", async ({ theirs, as }) => {
    const id = `${theirs.prefix}-gauge`;
    const gaugeTypeId = await gaugeType(theirs);
    await seed(theirs, (trx) =>
      trx
        .insertInto("gauge")
        .values({
          id,
          gaugeId: "G-1",
          gaugeTypeId,
          companyId: theirs.companyId,
          createdBy: USER
        })
        .execute()
    );

    const result = await quality.updateGauge(as.employee(GAUGES), {
      id,
      manufacturer: "Mitutoyo"
    });

    expect(result.error?.category).toBe("notFound");
    expect((await gaugeOf(theirs, id)).manufacturer).toBeNull();
  });
});

describe("an issue workflow", () => {
  const WORKFLOWS = { "quality.issueWorkflows": "all" } as const;
  const workflow = {
    name: "Supplier defect",
    content: "Contain, then correct.",
    priority: "Medium",
    source: "External"
  } as const;
  const workflowsOf = (f: Fixture) =>
    f.db
      .selectFrom("nonConformanceWorkflow")
      .select(["id", "name"])
      .where("companyId", "=", f.companyId)
      .execute();

  twoCompanyTest("is created with an id of its own, and answers it on an update too", async ({ ours, as }) => {
    const ctx = as.employee(WORKFLOWS);
    const created = await quality.createIssueWorkflow(ctx, {
      ...workflow,
      id: "ncw-chosen"
    } as never);
    expect(created.error).toBeNull();
    const id = (created.data as { id: string }).id;
    expect(id).not.toBe("ncw-chosen");

    const updated = await quality.updateIssueWorkflow(ctx, {
      ...workflow,
      id,
      name: "Renamed"
    });
    expect(updated).toEqual({ data: { id }, error: null });
    expect(await workflowsOf(ours)).toEqual([{ id, name: "Renamed" }]);
  });

  twoCompanyTest("of another company is not updated, nor any given another company's required action", async ({ ours, theirs, as }) => {
    const ctx = as.employee(WORKFLOWS);
    const foreign = `${theirs.prefix}-ncw`;
    const foreignAction = `${theirs.prefix}-nca`;
    await seed(theirs, async (trx) => {
      await trx
        .insertInto("nonConformanceWorkflow")
        .values({
          id: foreign,
          name: "Theirs",
          companyId: theirs.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("nonConformanceRequiredAction")
        .values({
          id: foreignAction,
          name: "Contain",
          companyId: theirs.companyId,
          createdBy: USER
        })
        .execute();
    });
    const own = await quality.createIssueWorkflow(ctx, workflow);
    const id = (own.data as { id: string }).id;

    const results = [
      await quality.updateIssueWorkflow(ctx, { ...workflow, id: foreign }),
      await quality.createIssueWorkflow(ctx, {
        ...workflow,
        requiredActionIds: [foreignAction]
      }),
      await quality.updateIssueWorkflow(ctx, {
        ...workflow,
        id,
        name: "Renamed",
        requiredActionIds: [foreignAction]
      })
    ];

    for (const result of results) {
      expect(result.error?.category).toBe("notFound");
    }
    expect(await workflowsOf(theirs)).toEqual([{ id: foreign, name: "Theirs" }]);
    expect(await workflowsOf(ours)).toEqual([{ id, name: workflow.name }]);
  });
});

describe("a risk", () => {
  const RISKS = { "quality.risks": "all" } as const;
  const risk = {
    title: "Single-source bearing",
    source: "General",
    status: "Open",
    type: "Risk",
    severity: 3,
    likelihood: 2
  } as const;
  const risksOf = (f: Fixture) =>
    f.db
      .selectFrom("riskRegister")
      .select(["id", "title", "assignee", "itemId", "sourceId", "notes"])
      .where("companyId", "=", f.companyId)
      .execute();
  const quoteLine = async (f: Fixture) => {
    const id = `${f.prefix}-quote-line`;
    await seed(f, async (trx) => {
      await trx
        .insertInto("quote")
        .values({
          id: `${f.prefix}-quote`,
          quoteId: "Q-1",
          customerId: f.customerId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("quoteLine")
        .values({
          id,
          quoteId: `${f.prefix}-quote`,
          itemId: f.partId,
          description: "Bracket",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });
    return id;
  };

  twoCompanyTest("is recorded by a key with Create on quality.risks only", async ({ ours, as }) => {
    const viewer = await quality.createRisk(
      as.apiKey({ "quality.risks": ["view"] }),
      risk
    );
    expect(viewer.error?.category).toBe("forbidden");
    expect(await risksOf(ours)).toEqual([]);

    const creator = await quality.createRisk(
      as.apiKey({ "quality.risks": ["create"] }),
      risk
    );
    expect(await risksOf(ours)).toMatchObject([
      { id: creator.data!.id, title: risk.title, assignee: USER }
    ]);
  });

  // The register's itemId foreign key is single-column, and sourceId has none.
  twoCompanyTest("names only records of the company", async ({ ours, theirs, as }) => {
    const ctx = as.employee(RISKS);
    const references = async (f: Fixture) => [
      { source: "Item" as const, itemId: f.partId },
      { source: "Item" as const, sourceId: f.partId },
      { source: "Job" as const, sourceId: (await jobFixture(f)).jobId },
      { source: "Customer" as const, sourceId: f.customerId },
      { source: "Supplier" as const, sourceId: f.supplierId },
      { source: "Work Center" as const, sourceId: await workCenterFixture(f) },
      { source: "Quote Line" as const, sourceId: await quoteLine(f) }
    ];

    for (const reference of await references(theirs)) {
      const result = await quality.createRisk(ctx, { ...risk, ...reference });
      expect(result.error?.category, JSON.stringify(reference)).toBe("notFound");
    }
    expect(await risksOf(ours)).toEqual([]);

    for (const reference of await references(ours)) {
      const result = await quality.createRisk(ctx, { ...risk, ...reference });
      expect(result.error, JSON.stringify(reference)).toBeNull();
    }
  });

  twoCompanyTest("is given to an active employee of the company only, who is told", async ({ ours, theirs, as }) => {
    const ctx = as.employee(RISKS);
    const assign = (assignee: string) =>
      quality.createRisk(ctx, { ...risk, assignee });

    expect((await assign(await person(theirs, "theirs"))).error?.category).toBe("rule");
    expect((await assign(await person(ours, "gone", false))).error?.category).toBe("rule");
    expect(await risksOf(ours)).toEqual([]);

    const ada = await person(ours, "ada");
    const recorded = await assign(ada);
    expect(recorded.error).toBeNull();
    expect(
      (await receivedEvents({ companyId: ours.companyId })).filter(
        ({ data }) => data.documentId === recorded.data!.id
      )
    ).toHaveLength(1);
  });

  // Only a change is checked and written: the form posts the saved assignee
  // and references on every edit, and a write of what was read before the
  // save would undo another save made since.
  twoCompanyTest("saves with an assignee who has left and an item since moved, unchanged", async ({ ours, theirs, as }) => {
    const ctx = as.employee(RISKS);
    const gone = await person(ours, "gone");
    const created = await quality.createRisk(ctx, {
      ...risk,
      source: "Item",
      itemId: ours.partId,
      sourceId: ours.partId,
      assignee: gone,
      notes: { type: "doc", content: [] } as never
    });
    const id = created.data!.id;
    await seed(ours, async (trx) => {
      await trx
        .updateTable("employee")
        .set({ active: false })
        .where("id", "=", gone)
        .execute();
      // A reference the ownership check would refuse today.
      await trx
        .updateTable("riskRegister")
        .set({ itemId: theirs.partId, sourceId: theirs.partId })
        .where("id", "=", id)
        .execute();
    });
    const [stored] = await risksOf(ours);
    const save = (sent: object) =>
      quality.updateRisk(ctx, {
        ...risk,
        id,
        source: "Item",
        itemId: theirs.partId,
        sourceId: theirs.partId,
        assignee: gone,
        title: "Renamed",
        ...sent
      });

    expect(await save({})).toEqual({ data: { id }, error: null });
    expect(await risksOf(ours)).toEqual([{ ...stored, title: "Renamed" }]);

    const changed = [
      [{ assignee: await person(theirs, "theirs") }, "rule"],
      [{ itemId: theirs.assemblyId }, "notFound"],
      [{ sourceId: theirs.assemblyId }, "notFound"]
    ] as const;
    for (const [sent, category] of changed) {
      expect((await save(sent)).error?.category).toBe(category);
    }
    expect(await risksOf(ours)).toEqual([{ ...stored, title: "Renamed" }]);

    expect((await save({ assignee: undefined })).error).toBeNull();
    expect(await risksOf(ours)).toMatchObject([{ assignee: null }]);
  });

  twoCompanyTest("is not saved when it cannot be read first", async ({ ours, as }) => {
    const created = await quality.createRisk(as.employee(RISKS), risk);
    const unreadable = as.employee(RISKS, {
      caller: clientRefusing(
        ({ method, path }) => method === "GET" && path === "riskRegister"
      )
    });

    const result = await quality.updateRisk(unreadable, {
      ...risk,
      id: created.data!.id,
      title: "Renamed"
    });

    expect(result.error).not.toBeNull();
    expect(await risksOf(ours)).toMatchObject([{ title: risk.title }]);
  });
});
