// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What
// the published resources operations write, and refuse, read back from the rows.

import { errorIn, expectOk, expectRefusal } from "@carbon/testing/result";
import { clientRefusingWritesTo, keyCaller } from "@tests/helpers/callers";
import {
  type Company,
  seed,
  USER,
  createWorkCenter
} from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { stockPart } from "@tests/helpers/documents";
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import * as resources from "~/modules/resources/resources.server";

type DispatchStatus = "Open" | "In Progress" | "Completed" | "Cancelled";

async function dispatch(
  company: Company,
  row: {
    status?: DispatchStatus;
    key?: string;
    workCenterId?: string;
    offline?: boolean;
  } = {}
) {
  const id = `${company.prefix}-dispatch-${row.key ?? "1"}`;
  await seed(company, (trx) =>
    trx
      .insertInto("maintenanceDispatch")
      .values({
        id,
        maintenanceDispatchId: id,
        status: row.status ?? "Open",
        source: "Reactive",
        severity: "Support Required",
        workCenterId: row.workCenterId,
        takesWorkCenterOffline: row.offline ?? false,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

/** USER as an active employee of the company. */
const employ = (company: Company) =>
  seed(company, async (trx) => {
    // No triggers: the employee type would want the groups a seed makes.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    const employeeTypeId = `${company.prefix}-type`;
    await trx
      .insertInto("employeeType")
      .values({
        id: employeeTypeId,
        name: "Test",
        companyId: company.companyId
      })
      .execute();
    await trx
      .insertInto("employee")
      .values({
        id: USER,
        employeeTypeId,
        companyId: company.companyId,
        active: true
      })
      .execute();
  });

const dispatchOf = (company: Company, id: string) =>
  company.db
    .selectFrom("maintenanceDispatch")
    .select(["status", "priority", "actualEndTime"])
    .where("id", "=", id)
    .executeTakeFirst();

const rowsOf = (
  company: Company,
  table:
    | "maintenanceDispatchEvent"
    | "maintenanceDispatchComment"
    | "maintenanceDispatchItem"
) =>
  company.db
    .selectFrom(table)
    .select("id")
    .where("companyId", "=", company.companyId)
    .execute();

/** The resources the scheduler was told about. */
const scheduleNotices = async (company: Company) =>
  receivedEvents({ companyId: company.companyId })
    .filter(({ name }) => name === "carbon/schedule.inputs.changed")
    .map(({ data }) => data.entityId);

const DISPATCHES = { "resources.dispatches": "all" } as const;

describe("a maintenance timecard", () => {
  const timecard = (
    company: Company,
    maintenanceDispatchId: string,
    workCenterId: string
  ) => ({
    maintenanceDispatchId,
    employeeId: USER,
    workCenterId,
    startTime: `${company.today}T08:00:00.000Z`,
    endTime: `${company.today}T09:00:00.000Z`
  });

  test("is refused on a Completed dispatch", async ({ as, company }) => {
    await employ(company);
    const id = await dispatch(company, { status: "Completed" });

    const result = await resources.createMaintenanceEvent(
      as.employee(DISPATCHES),
      timecard(company, id, await createWorkCenter(company))
    );

    expect(expectRefusal(result).category).toBe("rule");
    expect(await rowsOf(company, "maintenanceDispatchEvent")).toEqual([]);
  });

  test("takes only an active employee and a work center of the company", async ({
    as,
    company,
    otherCompany
  }) => {
    await employ(otherCompany);
    const id = await dispatch(company);
    const ourCenter = await createWorkCenter(company);
    const add = (workCenterId: string) =>
      resources.createMaintenanceEvent(
        as.employee(DISPATCHES),
        timecard(company, id, workCenterId)
      );

    expect(expectRefusal(await add(ourCenter)).category).toBe("rule");
    await employ(company);
    expect(
      errorIn(await add(await createWorkCenter(otherCompany)))?.category
    ).toBe("notFound");
    expect(await rowsOf(company, "maintenanceDispatchEvent")).toEqual([]);
  });

  test("is added when its labor does not post, and says so", async ({
    as,
    company
  }) => {
    await employ(company);
    const id = await dispatch(company, { status: "In Progress" });
    const input = timecard(company, id, await createWorkCenter(company));

    const result = await withRefusedWrites(
      company.db,
      "journal",
      sql`true`,
      () => resources.createMaintenanceEvent(as.employee(DISPATCHES), input)
    );

    expect(expectOk(result)).toEqual({
      id: expect.any(String),
      warning: expect.any(String)
    });
    expect(await rowsOf(company, "maintenanceDispatchEvent")).toEqual([
      { id: result.unwrap()!.id }
    ]);
  });
});

describe("a spare part for a dispatch", () => {
  const part = (
    company: Company,
    maintenanceDispatchId: string,
    itemId = company.partId
  ) => ({
    maintenanceDispatchId,
    itemId,
    quantity: 2,
    unitOfMeasureCode: "EA"
  });

  test("is issued by quantity, and answers the new part's id", async ({
    as,
    company
  }) => {
    await stockPart(company, 10);
    const id = await dispatch(company);

    const result = await resources.createMaintenanceDispatchItem(
      as.employee(DISPATCHES),
      part(company, id)
    );

    expectOk(result);
    expect(
      await company.db
        .selectFrom("maintenanceDispatchItem")
        .select(["id", "itemId", "quantity"])
        .where("maintenanceDispatchId", "=", id)
        .execute()
    ).toEqual([
      { id: result.unwrap()!.id, itemId: company.partId, quantity: 2 }
    ]);
  });

  test("is refused for another company's item or dispatch", async ({
    as,
    company,
    otherCompany
  }) => {
    const ctx = as.employee(DISPATCHES);
    const foreignItem = await resources.createMaintenanceDispatchItem(
      ctx,
      part(company, await dispatch(company), otherCompany.partId)
    );
    const foreignDispatch = await resources.createMaintenanceDispatchItem(
      ctx,
      part(company, await dispatch(otherCompany))
    );

    expect(expectRefusal(foreignItem).category).toBe("notFound");
    expect(expectRefusal(foreignDispatch).category).toBe("notFound");
    expect(await rowsOf(company, "maintenanceDispatchItem")).toEqual([]);
    expect(await rowsOf(otherCompany, "maintenanceDispatchItem")).toEqual([]);
  });
});

describe("deleting a maintenance dispatch", () => {
  test("removes an open one, never a locked one or another company's", async ({
    as,
    company,
    otherCompany
  }) => {
    const ctx = as.employee(DISPATCHES);
    const remove = (dispatchId: string) =>
      resources.deleteMaintenanceDispatch(ctx, { dispatchId });
    const open = await dispatch(company, { key: "open" });
    const completed = await dispatch(company, {
      key: "done",
      status: "Completed"
    });
    const cancelled = await dispatch(company, {
      key: "off",
      status: "Cancelled"
    });
    const foreign = await dispatch(otherCompany);

    expect(expectOk(await remove(open))).toEqual([{ id: open }]);
    expect(expectRefusal(await remove(completed)).category).toBe("rule");
    expect(expectRefusal(await remove(cancelled)).category).toBe("rule");
    expect(expectRefusal(await remove(foreign)).category).toBe("notFound");

    expect(await dispatchOf(company, open)).toBeUndefined();
    expect(await dispatchOf(company, completed)).toMatchObject({
      status: "Completed"
    });
    expect(await dispatchOf(company, cancelled)).toMatchObject({
      status: "Cancelled"
    });
    expect(await dispatchOf(otherCompany, foreign)).toMatchObject({
      status: "Open"
    });
  });
});

describe("commenting on a maintenance dispatch", () => {
  test("is for open dispatches and callers with Edit", async ({
    as,
    company
  }) => {
    const add = (
      maintenanceDispatchId: string,
      actions: ("view" | "create" | "update")[] = ["view", "create", "update"]
    ) =>
      resources.createMaintenanceDispatchComment(
        as.employee({ "resources.dispatches": actions }),
        { maintenanceDispatchId, comment: "Belt replaced" }
      );
    const open = await dispatch(company, { key: "open" });
    const completed = await dispatch(company, {
      key: "done",
      status: "Completed"
    });
    const cancelled = await dispatch(company, {
      key: "off",
      status: "Cancelled"
    });

    expect(expectRefusal(await add(completed)).category).toBe("rule");
    expect(expectRefusal(await add(cancelled)).category).toBe("rule");
    expect(expectRefusal(await add(open, ["view", "create"])).category).toBe(
      "forbidden"
    );
    expect(await rowsOf(company, "maintenanceDispatchComment")).toEqual([]);

    const added = await add(open);
    expect(
      await company.db
        .selectFrom("maintenanceDispatchComment")
        .select(["id", "maintenanceDispatchId", "comment", "createdBy"])
        .where("companyId", "=", company.companyId)
        .execute()
    ).toEqual([
      {
        id: added.unwrap()!.id,
        maintenanceDispatchId: open,
        comment: "Belt replaced",
        createdBy: USER
      }
    ]);
  });
});

describe("setting a field on maintenance dispatches", () => {
  test("is refused when any of them is locked, and changes none", async ({
    as,
    company
  }) => {
    const open = await dispatch(company, { key: "open" });
    const cancelled = await dispatch(company, {
      key: "off",
      status: "Cancelled"
    });

    const result = await resources.updateMaintenanceDispatchField(
      as.employee(DISPATCHES),
      { ids: [open, cancelled], field: "priority", value: "High" }
    );

    expect(expectRefusal(result).category).toBe("rule");
    expect(await dispatchOf(company, open)).toMatchObject({
      priority: "Medium"
    });
  });

  test("leaves another company's dispatch alone", async ({
    as,
    otherCompany
  }) => {
    const foreign = await dispatch(otherCompany);

    await resources.updateMaintenanceDispatchField(as.employee(DISPATCHES), {
      ids: [foreign],
      field: "priority",
      value: "High"
    });

    expect(await dispatchOf(otherCompany, foreign)).toMatchObject({
      priority: "Medium"
    });
  });

  test("completing stamps the end, reports freed work centers and posts the labor", async ({
    as,
    company
  }) => {
    await employ(company);
    const offlineCenter = await createWorkCenter(company);
    const onlineCenter = await company.db
      .insertInto("workCenter")
      .values({
        name: `${company.prefix} lathe`,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const offline = await dispatch(company, {
      key: "offline",
      status: "In Progress",
      workCenterId: offlineCenter,
      offline: true
    });
    const online = await dispatch(company, {
      key: "online",
      status: "In Progress",
      workCenterId: onlineCenter.id
    });
    await company.db
      .insertInto("maintenanceDispatchEvent")
      .values({
        maintenanceDispatchId: offline,
        employeeId: USER,
        workCenterId: offlineCenter,
        startTime: `${company.today}T08:00:00.000Z`,
        endTime: `${company.today}T09:00:00.000Z`,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();

    const result = await resources.updateMaintenanceDispatchField(
      as.employee(DISPATCHES),
      { ids: [offline, online], field: "status", value: "Completed" }
    );

    expect(result.unwrap()).toEqual({ ids: [offline, online], warning: null });
    for (const id of [offline, online]) {
      expect(await dispatchOf(company, id)).toMatchObject({
        status: "Completed",
        actualEndTime: expect.anything()
      });
    }
    expect(await scheduleNotices(company)).toEqual([offlineCenter]);
    // One hour at the bench's 60 an hour.
    expect(
      await company.db
        .selectFrom("journalLine")
        .innerJoin("journal", "journal.id", "journalLine.journalId")
        .select("journalLine.amount")
        .where("journal.companyId", "=", company.companyId)
        .orderBy("journalLine.amount")
        .execute()
    ).toEqual([{ amount: -60 }, { amount: 60 }]);
  });
});

// Abilities, processes and work centers are separate pages: an operation
// writes its sibling page's rows as the system, after its own permission. The
// callers here hold one page, and RLS holds them to it.
describe("a process and its ability", () => {
  const welding = {
    name: "Welding",
    processType: "Process",
    defaultStandardFactor: "Minutes/Piece"
  } as const;
  const processesOf = (company: Company) =>
    company.db
      .selectFrom("process")
      .select(["id", "name", "requiresAbility"])
      .where("companyId", "=", company.companyId)
      .execute();
  const abilitiesOf = (company: Company) =>
    company.db
      .selectFrom("ability")
      .select(["id", "processId"])
      .where("companyId", "=", company.companyId)
      .execute();
  const seedProcess = async (company: Company) => {
    const id = `${company.prefix}-process`;
    await seed(company, (trx) =>
      trx
        .insertInto("process")
        .values({
          id,
          name: "Welding",
          defaultStandardFactor: "Minutes/Piece",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
    return id;
  };
  const abilitiesKey = async (company: Company) => ({
    caller: await keyCaller(company, { "resources.abilities": "Create" })
  });
  const processesKey = async (company: Company) => ({
    caller: await keyCaller(company, { "resources.processes": "Create" })
  });

  test("creating an ability turns its process's gate on", async ({
    as,
    company
  }) => {
    const processId = await seedProcess(company);

    const result = await resources.createAbility(
      as.employee(
        { "resources.abilities": ["view", "create"] },
        await abilitiesKey(company)
      ),
      { processId }
    );

    expectOk(result);
    expect(await abilitiesOf(company)).toEqual([
      { id: result.unwrap()!.id, processId }
    ]);
    expect(await processesOf(company)).toEqual([
      { id: processId, name: "Welding", requiresAbility: true }
    ]);
  });

  test("no ability is created for another company's process", async ({
    as,
    company,
    otherCompany
  }) => {
    const processId = await seedProcess(otherCompany);

    const result = await resources.createAbility(
      as.employee(
        { "resources.abilities": ["view", "create"] },
        await abilitiesKey(company)
      ),
      { processId }
    );

    expect(expectRefusal(result).category).toBe("notFound");
    expect(await processesOf(otherCompany)).toMatchObject([
      { requiresAbility: false }
    ]);
    expect(await abilitiesOf(company)).toEqual([]);
  });

  test("creating a process links its work centers and makes its ability", async ({
    as,
    company
  }) => {
    const workCenterId = await createWorkCenter(company);

    const result = await resources.createProcess(
      as.employee(
        { "resources.processes": ["view", "create"] },
        await processesKey(company)
      ),
      { ...welding, requiresAbility: true, workCenters: [workCenterId] }
    );

    expectOk(result);
    const processId = result.unwrap()!.id;
    expect(await processesOf(company)).toEqual([
      { id: processId, name: "Welding", requiresAbility: true }
    ]);
    expect(await abilitiesOf(company)).toMatchObject([{ processId }]);
    expect(
      await company.db
        .selectFrom("workCenterProcess")
        .select(["workCenterId", "processId"])
        .where("companyId", "=", company.companyId)
        .execute()
    ).toEqual([{ workCenterId, processId }]);
  });

  test("a process is not linked to another company's work center", async ({
    as,
    company,
    otherCompany
  }) => {
    const workCenterId = await createWorkCenter(otherCompany);

    const result = await resources.createProcess(as.system(), {
      ...welding,
      requiresAbility: false,
      workCenters: [workCenterId]
    });

    expect(expectRefusal(result).category).toBe("internal");
    expect(
      await otherCompany.db
        .selectFrom("workCenterProcess")
        .select("processId")
        .where("workCenterId", "=", workCenterId)
        .execute()
    ).toEqual([]);
  });

  test("a process whose ability cannot be created requires none", async ({
    as,
    company
  }) => {
    const result = await resources.createProcess(
      as.employee(
        { "resources.processes": "all" },
        { system: clientRefusingWritesTo("ability") }
      ),
      { ...welding, processType: "Outside Processing", requiresAbility: true }
    );

    expect(expectRefusal(result).category).toBe("internal");
    expect(await processesOf(company)).toMatchObject([
      { name: "Welding", requiresAbility: false }
    ]);
  });

  test("a taken process name is a conflict, in this company only", async ({
    as,
    company,
    otherCompany
  }) => {
    await seedProcess(otherCompany);
    const create = () =>
      resources.createProcess(as.employee({ "resources.processes": "all" }), {
        ...welding,
        requiresAbility: false
      });

    const first = await create();
    const second = await create();
    expectOk(first);
    expect(expectRefusal(second).category).toBe("conflict");
    expect(await processesOf(company)).toHaveLength(1);
  });

  test("two creates of one process name at once keep one", async ({
    as,
    company
  }) => {
    const create = () =>
      resources.createProcess(as.employee({ "resources.processes": "all" }), {
        ...welding,
        requiresAbility: false
      });

    const results = await Promise.all([create(), create(), create()]);

    expect(
      results
        .map((r) => (r.isErr() ? r.error.category : undefined) ?? "created")
        .sort()
    ).toEqual(["conflict", "conflict", "created"]);
    expect(await processesOf(company)).toHaveLength(1);
  });
});

describe("a training", () => {
  const TRAINING = {
    "resources.training": "all",
    "resources.assignments": "all",
    "people.employees": "all"
  } as const;

  const seedTraining = async (
    company: Company,
    status: "Draft" | "Active" = "Draft"
  ) => {
    const id = `${company.prefix}-training`;
    await seed(company, (trx) =>
      trx
        .insertInto("training")
        .values({
          id,
          name: "Forklift",
          status,
          guidePath: `${company.companyId}/training/${id}/upload/old.pdf`,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
    return id;
  };
  /** A group of the company whose one member is USER. */
  const groupOfUser = async (company: Company) => {
    const id = `${company.prefix}-trainees`;
    await seed(company, async (trx) => {
      await trx
        .insertInto("group")
        .values({ id, name: "Trainees", companyId: company.companyId })
        .execute();
      await trx
        .insertInto("membership")
        .values({ groupId: id, memberUserId: USER })
        .execute();
    });
    return id;
  };
  const contentOf = (company: Company) =>
    company.db
      .selectFrom("training")
      .select(["guidePath", "videoUrl"])
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
  const VIDEO = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

  test("has one PDF or one video: setting either clears the other", async ({
    as,
    company
  }) => {
    const id = await seedTraining(company);
    const ctx = as.employee(TRAINING);
    const guide = `${company.companyId}/training/${id}/upload/guide.pdf`;

    const video = await resources.updateTrainingField(ctx, {
      ids: [id],
      field: "videoUrl",
      value: "https://youtu.be/dQw4w9WgXcQ?si=share"
    });
    expectOk(video);
    expect(await contentOf(company)).toEqual({
      guidePath: null,
      videoUrl: VIDEO
    });

    const pdf = await resources.updateTrainingField(ctx, {
      ids: [id],
      field: "guidePath",
      value: guide
    });
    expectOk(pdf);
    expect(await contentOf(company)).toEqual({
      guidePath: guide,
      videoUrl: null
    });
  });

  test("changes its guide and video only while Draft, and only in its own company", async ({
    as,
    company,
    otherCompany
  }) => {
    const active = await seedTraining(company, "Active");
    const foreign = await seedTraining(otherCompany);
    const ctx = as.employee(TRAINING);
    const before = [await contentOf(company), await contentOf(otherCompany)];

    for (const id of [active, foreign]) {
      const guide = await resources.updateTrainingField(ctx, {
        ids: [id],
        field: "guidePath",
        value: `${company.companyId}/training/${id}/upload/guide.pdf`
      });
      const video = await resources.updateTrainingField(ctx, {
        ids: [id],
        field: "videoUrl",
        value: VIDEO
      });
      expect(expectRefusal(guide).category).toBe("rule");
      expect(expectRefusal(video).category).toBe("rule");
    }
    expect([await contentOf(company), await contentOf(otherCompany)]).toEqual(
      before
    );
  });

  test("is assigned once, and only a training of the company", async ({
    as,
    company,
    otherCompany
  }) => {
    const ctx = as.employee(TRAINING);
    const assign = (trainingId: string) =>
      resources.createTrainingAssignment(ctx, {
        isExternal: false,
        trainingId,
        groupIds: [USER]
      });
    const trainingId = await seedTraining(company);

    const first = await assign(trainingId);
    expectOk(first);
    expect(expectRefusal(await assign(trainingId)).category).toBe("rule");
    expect(
      errorIn(await assign(await seedTraining(otherCompany)))?.category
    ).toBe("notFound");
    expect(
      await company.db
        .selectFrom("trainingAssignment")
        .select("id")
        .where("companyId", "=", company.companyId)
        .execute()
    ).toEqual([{ id: first.unwrap()!.id }]);
    const notified = receivedEvents({ companyId: company.companyId }).filter(
      ({ data }) => data.documentId === first.unwrap()!.id
    );
    expect(notified).toHaveLength(1);
  });

  test("is completed only by an employee the assignment targets", async ({
    as,
    company
  }) => {
    const ctx = as.employee(TRAINING);
    const assignment = await resources.createTrainingAssignment(ctx, {
      isExternal: false,
      trainingId: await seedTraining(company, "Active"),
      groupIds: [await groupOfUser(company)]
    });

    const result = await resources.completeTrainingAssignment(ctx, {
      trainingAssignmentId: assignment.unwrap()!.id,
      employeeId: `${company.prefix}-someone-else`
    });

    expect(expectRefusal(result).category).toBe("rule");
    expect(
      await company.db
        .selectFrom("trainingCompletion")
        .select("id")
        .where("companyId", "=", company.companyId)
        .execute()
    ).toEqual([]);

    // USER is one of the assignment's recipients.
    const done = await resources.completeTrainingAssignment(ctx, {
      trainingAssignmentId: assignment.unwrap()!.id,
      employeeId: USER
    });
    expectOk(done);
  });
});

describe("a location", () => {
  const LOCATIONS = { "resources.locations": "all" } as const;
  const details = (id: string, timezone = "America/New_York") => ({
    id,
    name: "Plant",
    addressLine1: "1 Main St",
    city: "Chicago",
    postalCode: "60601",
    countryCode: "US",
    timezone
  });
  const locationOf = (company: Company) =>
    company.db
      .selectFrom("location")
      .select(["name", "timezone"])
      .where("id", "=", company.locationId)
      .executeTakeFirstOrThrow();

  // Shifts are local times, so the whole plan moves with the timezone.
  test("re-plans when its timezone changes, and only then", async ({
    as,
    company
  }) => {
    const ctx = as.employee(LOCATIONS);

    await resources.updateLocation(ctx, details(company.locationId));
    expect(await scheduleNotices(company)).toEqual([]);

    const moved = await resources.updateLocation(
      ctx,
      details(company.locationId, "America/Chicago")
    );
    expect(expectOk(moved)).toEqual({ id: company.locationId });
    expect(await locationOf(company)).toEqual({
      name: "Plant",
      timezone: "America/Chicago"
    });
    expect(await scheduleNotices(company)).toEqual([company.locationId]);
  });

  // An API or MCP caller that never heard of the fence must not wipe it.
  test("keeps the planning time fence an update leaves out, and takes a sent 0", async ({
    as,
    company
  }) => {
    await seed(company, (trx) =>
      trx
        .updateTable("location")
        .set({ planningTimeFenceDays: 7 })
        .where("id", "=", company.locationId)
        .execute()
    );
    const fenceAfter = async (sent: { planningTimeFenceDays?: number }) => {
      const result = await resources.updateLocation(as.employee(LOCATIONS), {
        ...details(company.locationId),
        ...sent
      });
      expectOk(result);
      return company.db
        .selectFrom("location")
        .select("planningTimeFenceDays")
        .where("id", "=", company.locationId)
        .executeTakeFirstOrThrow();
    };

    expect(await fenceAfter({})).toEqual({ planningTimeFenceDays: 7 });
    expect(await fenceAfter({ planningTimeFenceDays: 0 })).toEqual({
      planningTimeFenceDays: 0
    });
  });

  test("of another company is not found, and tells no scheduler", async ({
    as,
    company,
    otherCompany
  }) => {
    const before = await locationOf(otherCompany);

    const result = await resources.updateLocation(
      as.employee(LOCATIONS),
      details(otherCompany.locationId, "America/Chicago")
    );

    expect(expectRefusal(result).category).toBe("notFound");
    expect(await locationOf(otherCompany)).toEqual(before);
    expect(await scheduleNotices(company)).toEqual([]);
  });
});
