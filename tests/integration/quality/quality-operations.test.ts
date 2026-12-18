// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What
// the published quality operations write, and refuse, read back from the rows.

import { clientRefusing } from "@tests/helpers/callers";
import {
  type Company,
  createJob,
  USER,
  createWorkCenter,
  seedBatch
} from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import * as quality from "~/modules/quality/quality.server";

const ISSUES = { "quality.issues": "all" } as const;

async function issueType(company: Company) {
  const id = `${company.prefix}-type`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("nonConformanceType")
      .values({
        id,
        name: "Defect",
        companyId: company.companyId,
        createdBy: USER
      })
      .onConflict((oc) => oc.doNothing())
      .execute()
  );
  return id;
}

async function issue(
  company: Company,
  key: string,
  status: "Registered" | "In Progress" | "Closed"
) {
  const id = `${company.prefix}-nc-${key}`;
  const nonConformanceTypeId = await issueType(company);
  await seedBatch(company, (trx) =>
    trx
      .insertInto("nonConformance")
      .values({
        id,
        nonConformanceId: id,
        name: "Cracked housing",
        source: "Internal",
        priority: "Low",
        status,
        openDate: company.today,
        locationId: company.locationId,
        nonConformanceTypeId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

const issuesOf = (company: Company) =>
  company.db
    .selectFrom("nonConformance")
    .select(["id", "status", "priority"])
    .where("companyId", "=", company.companyId)
    .orderBy("id")
    .execute();

/** A user who is an active employee of the company. */
async function person(company: Company, key: string, active = true) {
  const id = `${company.prefix}-${key}`;
  await seedBatch(company, async (trx) => {
    // No triggers: the employee type would want the groups a seed makes.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    const employeeTypeId = `${company.prefix}-employee-type`;
    await trx
      .insertInto("employeeType")
      .values({
        id: employeeTypeId,
        name: "Test",
        companyId: company.companyId
      })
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
      .values({ id, employeeTypeId, companyId: company.companyId, active })
      .execute();
  });
  return id;
}

describe("opening an issue", () => {
  test("is refused for a record of another company, and creates nothing", async ({
    as,
    company,
    otherCompany
  }) => {
    const input = {
      name: "Cracked housing",
      priority: "Medium",
      source: "Internal",
      locationId: company.locationId,
      nonConformanceTypeId: await issueType(company),
      openDate: "2026-10-16"
    } as const;
    const foreignType = await issueType(otherCompany);

    for (const foreign of [
      { locationId: otherCompany.locationId },
      { nonConformanceTypeId: foreignType },
      { items: [otherCompany.partId] },
      { customerId: otherCompany.customerId },
      { supplierId: otherCompany.supplierId }
    ]) {
      const result = await quality.createIssue(as.employee(ISSUES), {
        ...input,
        ...foreign
      });
      expect(result, JSON.stringify(foreign)).toBeRefused({
        category: "notFound"
      });
    }
    expect(await issuesOf(company)).toEqual([]);
  });
});

describe("a closed issue", () => {
  test("is not reopened once its dispositions posted inventory", async ({
    as,
    company
  }) => {
    const id = await issue(company, "1", "Closed");
    const reopen = () =>
      quality.setIssueStatus(as.employee(ISSUES), { id, status: "Registered" });
    await seedBatch(company, (trx) =>
      trx
        .insertInto("itemLedger")
        .values({
          entryType: "Negative Adjmt.",
          documentType: "Non-Conformance",
          documentId: id,
          itemId: company.partId,
          quantity: -1,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );

    expect(await reopen()).toBeRefused({ category: "rule" });
    expect(await issuesOf(company)).toMatchObject([{ status: "Closed" }]);

    await seedBatch(company, (trx) =>
      trx.deleteFrom("itemLedger").where("documentId", "=", id).execute()
    );
    expect(await reopen()).toBeOk();
    expect(await issuesOf(company)).toMatchObject([{ status: "Registered" }]);
  });

  test("refuses a field change sent for it and an open one together", async ({
    as,
    company
  }) => {
    const open = await issue(company, "1", "In Progress");
    const closed = await issue(company, "2", "Closed");

    const result = await quality.updateIssueField(as.employee(ISSUES), {
      ids: [open, closed],
      field: "priority",
      value: "High"
    });

    expect(result).toBeRefused({ category: "rule" });
    expect((await issuesOf(company)).map((row) => row.priority)).toEqual([
      "Low",
      "Low"
    ]);
  });

  test("refuses a disposition change; another company's row is not found", async ({
    as,
    company: ours,
    otherCompany
  }) => {
    const item = async (company: Company, status: "In Progress" | "Closed") => {
      const id = `${company.prefix}-nci`;
      const nonConformanceId = await issue(company, "1", status);
      await seedBatch(company, (trx) =>
        trx
          .insertInto("nonConformanceItem")
          .values({
            id,
            nonConformanceId,
            itemId: company.partId,
            disposition: "Pending",
            companyId: company.companyId,
            createdBy: USER
          })
          .execute()
      );
      return id;
    };
    const closed = await item(ours, "Closed");
    const foreign = await item(otherCompany, "In Progress");
    const scrap = (id: string) =>
      quality.updateIssueItemField(as.employee(ISSUES), {
        id,
        field: "disposition",
        value: "Scrap"
      });

    expect(await scrap(closed)).toBeRefused({ category: "rule" });
    expect(await scrap(foreign)).toBeRefused({ category: "notFound" });
    expect(await scrap("no-such-row")).toBeRefused({ category: "notFound" });
    for (const f of [ours, otherCompany]) {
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
  test("take a single tag as the whole list, in this company only", async ({
    as,
    company: ours,
    otherCompany
  }) => {
    const document = async (company: Company) => {
      const id = `${company.prefix}-qd`;
      await seedBatch(company, (trx) =>
        trx
          .insertInto("qualityDocument")
          .values({
            id,
            name: "Torque",
            version: 1,
            tags: ["old"],
            companyId: company.companyId,
            createdBy: USER
          })
          .execute()
      );
      return id;
    };
    const tagsOf = async (company: Company) =>
      (
        await company.db
          .selectFrom("qualityDocument")
          .select("tags")
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ).tags;

    const result = await quality.updateQualityDocumentField(
      as.employee({ "quality.qualityDocuments": "all" }),
      {
        ids: [await document(ours), await document(otherCompany)],
        field: "tags",
        value: "ISO 9001"
      }
    );

    expect(result).toBeOk();
    expect(await tagsOf(ours)).toEqual(["ISO 9001"]);
    expect(await tagsOf(otherCompany)).toEqual(["old"]);
  });
});

describe("a gauge's calibration status", () => {
  const GAUGES = { "quality.gauges": "all" } as const;
  const gaugeType = async (company: Company) => {
    const id = `${company.prefix}-gauge-type`;
    await seedBatch(company, (trx) =>
      trx
        .insertInto("gaugeType")
        .values({
          id,
          name: "Caliper",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
    return id;
  };
  const gaugeOf = (company: Company, id: string) =>
    company.db
      .selectFrom("gauge")
      .select(["gaugeCalibrationStatus", "manufacturer"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();

  test("comes from its dates, and is kept by a save that sends none", async ({
    as,
    company
  }) => {
    const ctx = as.employee(GAUGES);
    const created = await quality.insertGauge(ctx, {
      gaugeId: "G-1",
      gaugeTypeId: await gaugeType(company),
      gaugeRole: "Standard",
      lastCalibrationDate: "2026-01-01",
      nextCalibrationDate: "2999-01-01"
    });
    expect(created).toBeOk();
    const id = (created.unwrap() as { id: string }).id;
    expect(await gaugeOf(company, id)).toMatchObject({
      gaugeCalibrationStatus: "In-Calibration"
    });

    // One date sent: judged with the stored other.
    await quality.updateGauge(ctx, { id, nextCalibrationDate: "2000-01-01" });
    expect(await gaugeOf(company, id)).toMatchObject({
      gaugeCalibrationStatus: "Out-of-Calibration"
    });

    // A failed calibration leaves the gauge Out-of-Calibration while its next
    // date is still ahead; a rename must not put it back In-Calibration.
    await seedBatch(company, (trx) =>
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
    expect(renamed).toBeOk();
    expect(await gaugeOf(company, id)).toEqual({
      gaugeCalibrationStatus: "Out-of-Calibration",
      manufacturer: "Mitutoyo"
    });
  });

  test("of another company's gauge is not changed", async ({
    as,
    otherCompany
  }) => {
    const id = `${otherCompany.prefix}-gauge`;
    const gaugeTypeId = await gaugeType(otherCompany);
    await seedBatch(otherCompany, (trx) =>
      trx
        .insertInto("gauge")
        .values({
          id,
          gaugeId: "G-1",
          gaugeTypeId,
          companyId: otherCompany.companyId,
          createdBy: USER
        })
        .execute()
    );

    const result = await quality.updateGauge(as.employee(GAUGES), {
      id,
      manufacturer: "Mitutoyo"
    });

    expect(result).toBeRefused({ category: "notFound" });
    expect((await gaugeOf(otherCompany, id)).manufacturer).toBeNull();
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
  const workflowsOf = (company: Company) =>
    company.db
      .selectFrom("nonConformanceWorkflow")
      .select(["id", "name"])
      .where("companyId", "=", company.companyId)
      .execute();

  test("is created with an id of its own, and answers it on an update too", async ({
    as,
    company
  }) => {
    const ctx = as.employee(WORKFLOWS);
    const created = await quality.createIssueWorkflow(ctx, {
      ...workflow,
      id: "ncw-chosen"
    } as never);
    expect(created).toBeOk();
    const id = (created.unwrap() as { id: string }).id;
    expect(id).not.toBe("ncw-chosen");

    const updated = await quality.updateIssueWorkflow(ctx, {
      ...workflow,
      id,
      name: "Renamed"
    });
    expect(updated).toBeOk({ id });
    expect(await workflowsOf(company)).toEqual([{ id, name: "Renamed" }]);
  });

  test("of another company is not updated, nor any given another company's required action", async ({
    as,
    company,
    otherCompany
  }) => {
    const ctx = as.employee(WORKFLOWS);
    const foreign = `${otherCompany.prefix}-ncw`;
    const foreignAction = `${otherCompany.prefix}-nca`;
    await seedBatch(otherCompany, async (trx) => {
      await trx
        .insertInto("nonConformanceWorkflow")
        .values({
          id: foreign,
          name: "Theirs",
          companyId: otherCompany.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("nonConformanceRequiredAction")
        .values({
          id: foreignAction,
          name: "Contain",
          companyId: otherCompany.companyId,
          createdBy: USER
        })
        .execute();
    });
    const own = await quality.createIssueWorkflow(ctx, workflow);
    const id = (own.unwrap() as { id: string }).id;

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
      expect(result).toBeRefused({ category: "notFound" });
    }
    expect(await workflowsOf(otherCompany)).toEqual([
      { id: foreign, name: "Theirs" }
    ]);
    expect(await workflowsOf(company)).toEqual([{ id, name: workflow.name }]);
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
  const risksOf = (company: Company) =>
    company.db
      .selectFrom("riskRegister")
      .select(["id", "title", "assignee", "itemId", "sourceId", "notes"])
      .where("companyId", "=", company.companyId)
      .execute();
  const quoteLine = async (company: Company) => {
    const id = `${company.prefix}-quote-line`;
    await seedBatch(company, async (trx) => {
      await trx
        .insertInto("quote")
        .values({
          id: `${company.prefix}-quote`,
          quoteId: "Q-1",
          customerId: company.customerId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("quoteLine")
        .values({
          id,
          quoteId: `${company.prefix}-quote`,
          itemId: company.partId,
          description: "Bracket",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });
    return id;
  };

  test("is recorded by a key with Create on quality.risks only", async ({
    as,
    company
  }) => {
    const viewer = await quality.createRisk(
      as.apiKey({ "quality.risks": ["view"] }),
      risk
    );
    expect(viewer).toBeRefused({ category: "forbidden" });
    expect(await risksOf(company)).toEqual([]);

    const creator = await quality.createRisk(
      as.apiKey({ "quality.risks": ["create"] }),
      risk
    );
    expect(await risksOf(company)).toMatchObject([
      { id: creator.unwrap()!.id, title: risk.title, assignee: USER }
    ]);
  });

  // The register's itemId foreign key is single-column, and sourceId has none.
  test("names only records of the company", async ({
    as,
    company: ours,
    otherCompany
  }) => {
    const ctx = as.employee(RISKS);
    const references = async (company: Company) => [
      { source: "Item" as const, itemId: company.partId },
      { source: "Item" as const, sourceId: company.partId },
      { source: "Job" as const, sourceId: (await createJob(company)).jobId },
      { source: "Customer" as const, sourceId: company.customerId },
      { source: "Supplier" as const, sourceId: company.supplierId },
      {
        source: "Work Center" as const,
        sourceId: await createWorkCenter(company)
      },
      { source: "Quote Line" as const, sourceId: await quoteLine(company) }
    ];

    for (const reference of await references(otherCompany)) {
      const result = await quality.createRisk(ctx, { ...risk, ...reference });
      expect(result, JSON.stringify(reference)).toBeRefused({
        category: "notFound"
      });
    }
    expect(await risksOf(ours)).toEqual([]);

    for (const reference of await references(ours)) {
      const result = await quality.createRisk(ctx, { ...risk, ...reference });
      expect(result, JSON.stringify(reference)).toBeOk();
    }
  });

  test("is given to an active employee of the company only, who is told", async ({
    as,
    company,
    otherCompany
  }) => {
    const ctx = as.employee(RISKS);
    const assign = (assignee: string) =>
      quality.createRisk(ctx, { ...risk, assignee });

    expect(await assign(await person(otherCompany, "theirs"))).toBeRefused({
      category: "rule"
    });
    expect(await assign(await person(company, "gone", false))).toBeRefused({
      category: "rule"
    });
    expect(await risksOf(company)).toEqual([]);

    const ada = await person(company, "ada");
    const recorded = await assign(ada);
    expect(recorded).toBeOk();
    expect(
      receivedEvents({ companyId: company.companyId }).filter(
        ({ data }) => data.documentId === recorded.unwrap()!.id
      )
    ).toHaveLength(1);
  });

  // Only a change is checked and written: the form posts the saved assignee
  // and references on every edit, and a write of what was read before the
  // save would undo another save made since.
  test("saves with an assignee who has left and an item since moved, unchanged", async ({
    as,
    company,
    otherCompany
  }) => {
    const ctx = as.employee(RISKS);
    const gone = await person(company, "gone");
    const created = await quality.createRisk(ctx, {
      ...risk,
      source: "Item",
      itemId: company.partId,
      sourceId: company.partId,
      assignee: gone,
      notes: { type: "doc", content: [] } as never
    });
    const id = created.unwrap()!.id;
    await seedBatch(company, async (trx) => {
      await trx
        .updateTable("employee")
        .set({ active: false })
        .where("id", "=", gone)
        .execute();
      // A reference the ownership check would refuse today.
      await trx
        .updateTable("riskRegister")
        .set({ itemId: otherCompany.partId, sourceId: otherCompany.partId })
        .where("id", "=", id)
        .execute();
    });
    const [stored] = await risksOf(company);
    const save = (sent: object) =>
      quality.updateRisk(ctx, {
        ...risk,
        id,
        source: "Item",
        itemId: otherCompany.partId,
        sourceId: otherCompany.partId,
        assignee: gone,
        title: "Renamed",
        ...sent
      });

    expect(await save({})).toBeOk({ id });
    expect(await risksOf(company)).toEqual([{ ...stored, title: "Renamed" }]);

    const changed = [
      [{ assignee: await person(otherCompany, "theirs") }, "rule"],
      [{ itemId: otherCompany.assemblyId }, "notFound"],
      [{ sourceId: otherCompany.assemblyId }, "notFound"]
    ] as const;
    for (const [sent, category] of changed) {
      expect(await save(sent)).toBeRefused({ category: category });
    }
    expect(await risksOf(company)).toEqual([{ ...stored, title: "Renamed" }]);

    expect(await save({ assignee: undefined })).toBeOk();
    expect(await risksOf(company)).toMatchObject([{ assignee: null }]);
  });

  test("is not saved when it cannot be read first", async ({ as, company }) => {
    const created = await quality.createRisk(as.employee(RISKS), risk);
    const unreadable = as.employee(RISKS, {
      caller: clientRefusing(
        ({ method, path }) => method === "GET" && path === "riskRegister"
      )
    });

    const result = await quality.updateRisk(unreadable, {
      ...risk,
      id: created.unwrap()!.id,
      title: "Renamed"
    });

    expect(result).toBeRefused({
      category: "internal",
      cause: { message: "refused" }
    });
    expect(await risksOf(company)).toMatchObject([{ title: risk.title }]);
  });
});

describe("an inspection plan's model", () => {
  const PLANS = { "quality.inspectionPlans": "all" } as const;
  const draftPlan = async (company: Company) => {
    const id = `${company.prefix}-plan`;
    await seedBatch(company, (trx) =>
      trx
        .insertInto("inspectionDocument")
        .values({
          id,
          name: "Receipt plan",
          partId: company.partId,
          status: "Draft",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
    return id;
  };
  /** A model staged at the path minted for it. */
  const staged = (company: Company, key: string) => {
    const modelId = `${company.prefix}-model-${key}`;
    return {
      modelId,
      path: `${company.companyId}/models/${modelId}.step`,
      name: "bracket.step",
      size: 2048
    };
  };
  const recorded = async (company: Company, id: string) => ({
    plan: await company.db
      .selectFrom("inspectionDocument")
      .select("modelUploadId")
      .where("id", "=", id)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow(),
    uploads: await company.db
      .selectFrom("modelUpload")
      .select(["id", "modelPath"])
      .where("companyId", "=", company.companyId)
      .execute()
  });

  test("is recorded on a Draft plan, which then refuses another", async ({
    as,
    company
  }) => {
    const id = await draftPlan(company);
    const first = staged(company, "1");
    const attach = (model: ReturnType<typeof staged>) =>
      quality.attachInspectionDocumentModel(as.employee(PLANS), {
        id,
        ...model
      });

    expect(await attach(first)).toBeOk({ id, modelUploadId: first.modelId });
    expect(await attach(staged(company, "2"))).toBeRefused({
      category: "rule",
      message: "This inspection plan already has a drawing or a model"
    });
    expect(await recorded(company, id)).toEqual({
      plan: { modelUploadId: first.modelId },
      uploads: [{ id: first.modelId, modelPath: first.path }]
    });
  });

  test("is not recorded, nor the plan pointed at it, when its upload cannot be stored", async ({
    as,
    company
  }) => {
    const id = await draftPlan(company);

    const result = await withRefusedWrites(
      company.db,
      "modelUpload",
      sql`true`,
      () =>
        quality.attachInspectionDocumentModel(as.employee(PLANS), {
          id,
          ...staged(company, "1")
        })
    );

    expect(result).toBeRefused({
      category: "internal",
      message: "Failed to attach the model"
    });
    expect(await recorded(company, id)).toEqual({
      plan: { modelUploadId: null },
      uploads: []
    });
  });
});
