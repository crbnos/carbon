// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them. What
// the published resources operations write, and refuse, read back from the rows.

import { sql } from "kysely";
import { describe, expect } from "vitest";
import * as resources from "~/modules/resources/resources.server";
import { receivedEvents } from "../inngest-receiver";
import {
  type Fixture,
  seed,
  stockPart,
  USER,
  workCenterFixture
} from "./fixtures/always-post";
import { withRefusedWrites } from "./fixtures/local-database";
import { clientRefusingWritesTo, keyCaller, twoCompanyTest } from "./two-companies";

type DispatchStatus = "Open" | "In Progress" | "Completed" | "Cancelled";

async function dispatch(
  f: Fixture,
  row: { status?: DispatchStatus; key?: string; workCenterId?: string; offline?: boolean } = {}
) {
  const id = `${f.prefix}-dispatch-${row.key ?? "1"}`;
  await seed(f, (trx) =>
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
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

/** USER as an active employee of the company. */
const employ = (f: Fixture) =>
  seed(f, async (trx) => {
    // No triggers: the employee type would want the groups a seed makes.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    const employeeTypeId = `${f.prefix}-type`;
    await trx
      .insertInto("employeeType")
      .values({ id: employeeTypeId, name: "Test", companyId: f.companyId })
      .execute();
    await trx
      .insertInto("employee")
      .values({ id: USER, employeeTypeId, companyId: f.companyId, active: true })
      .execute();
  });

const dispatchOf = (f: Fixture, id: string) =>
  f.db
    .selectFrom("maintenanceDispatch")
    .select(["status", "priority", "actualEndTime"])
    .where("id", "=", id)
    .executeTakeFirst();

const rowsOf = (
  f: Fixture,
  table:
    | "maintenanceDispatchEvent"
    | "maintenanceDispatchComment"
    | "maintenanceDispatchItem"
) =>
  f.db.selectFrom(table).select("id").where("companyId", "=", f.companyId).execute();

/** The resources the scheduler was told about. */
const scheduleNotices = async (f: Fixture) =>
  (await receivedEvents({ companyId: f.companyId }))
    .filter(({ name }) => name === "carbon/schedule.inputs.changed")
    .map(({ data }) => data.entityId);

const DISPATCHES = { "resources.dispatches": "all" } as const;

describe("a maintenance timecard", () => {
  const timecard = (f: Fixture, maintenanceDispatchId: string, workCenterId: string) => ({
    maintenanceDispatchId,
    employeeId: USER,
    workCenterId,
    startTime: `${f.today}T08:00:00.000Z`,
    endTime: `${f.today}T09:00:00.000Z`
  });

  twoCompanyTest("is refused on a Completed dispatch", async ({ ours, as }) => {
    await employ(ours);
    const id = await dispatch(ours, { status: "Completed" });

    const result = await resources.createMaintenanceEvent(
      as.employee(DISPATCHES),
      timecard(ours, id, await workCenterFixture(ours))
    );

    expect(result.error?.category).toBe("rule");
    expect(await rowsOf(ours, "maintenanceDispatchEvent")).toEqual([]);
  });

  twoCompanyTest("takes only an active employee and a work center of the company", async ({ ours, theirs, as }) => {
    await employ(theirs);
    const id = await dispatch(ours);
    const ourCenter = await workCenterFixture(ours);
    const add = (workCenterId: string) =>
      resources.createMaintenanceEvent(
        as.employee(DISPATCHES),
        timecard(ours, id, workCenterId)
      );

    expect((await add(ourCenter)).error?.category).toBe("rule");
    await employ(ours);
    expect((await add(await workCenterFixture(theirs))).error?.category).toBe(
      "notFound"
    );
    expect(await rowsOf(ours, "maintenanceDispatchEvent")).toEqual([]);
  });

  twoCompanyTest("is added when its labor does not post, and says so", async ({ ours, as }) => {
    await employ(ours);
    const id = await dispatch(ours, { status: "In Progress" });
    const input = timecard(ours, id, await workCenterFixture(ours));

    const result = await withRefusedWrites(ours.db, "journal", sql`true`, () =>
      resources.createMaintenanceEvent(as.employee(DISPATCHES), input)
    );

    expect(result).toEqual({
      data: { id: expect.any(String), warning: expect.any(String) },
      error: null
    });
    expect(await rowsOf(ours, "maintenanceDispatchEvent")).toEqual([
      { id: result.data!.id }
    ]);
  });
});

describe("a spare part for a dispatch", () => {
  const part = (f: Fixture, maintenanceDispatchId: string, itemId = f.partId) => ({
    maintenanceDispatchId,
    itemId,
    quantity: 2,
    unitOfMeasureCode: "EA"
  });

  twoCompanyTest("is issued by quantity, and answers the new part's id", async ({ ours, as }) => {
    await stockPart(ours, 10);
    const id = await dispatch(ours);

    const result = await resources.createMaintenanceDispatchItem(
      as.employee(DISPATCHES),
      part(ours, id)
    );

    expect(result.error).toBeNull();
    expect(
      await ours.db
        .selectFrom("maintenanceDispatchItem")
        .select(["id", "itemId", "quantity"])
        .where("maintenanceDispatchId", "=", id)
        .execute()
    ).toEqual([{ id: result.data!.id, itemId: ours.partId, quantity: 2 }]);
  });

  twoCompanyTest("is refused for another company's item or dispatch", async ({ ours, theirs, as }) => {
    const ctx = as.employee(DISPATCHES);
    const foreignItem = await resources.createMaintenanceDispatchItem(
      ctx,
      part(ours, await dispatch(ours), theirs.partId)
    );
    const foreignDispatch = await resources.createMaintenanceDispatchItem(
      ctx,
      part(ours, await dispatch(theirs))
    );

    expect(foreignItem.error?.category).toBe("notFound");
    expect(foreignDispatch.error?.category).toBe("notFound");
    expect(await rowsOf(ours, "maintenanceDispatchItem")).toEqual([]);
    expect(await rowsOf(theirs, "maintenanceDispatchItem")).toEqual([]);
  });
});

describe("deleting a maintenance dispatch", () => {
  twoCompanyTest("removes an open one, never a locked one or another company's", async ({ ours, theirs, as }) => {
    const ctx = as.employee(DISPATCHES);
    const remove = (dispatchId: string) =>
      resources.deleteMaintenanceDispatch(ctx, { dispatchId });
    const open = await dispatch(ours, { key: "open" });
    const completed = await dispatch(ours, { key: "done", status: "Completed" });
    const cancelled = await dispatch(ours, { key: "off", status: "Cancelled" });
    const foreign = await dispatch(theirs);

    expect(await remove(open)).toEqual({ data: [{ id: open }], error: null });
    expect((await remove(completed)).error?.category).toBe("rule");
    expect((await remove(cancelled)).error?.category).toBe("rule");
    expect((await remove(foreign)).error?.category).toBe("notFound");

    expect(await dispatchOf(ours, open)).toBeUndefined();
    expect(await dispatchOf(ours, completed)).toMatchObject({ status: "Completed" });
    expect(await dispatchOf(ours, cancelled)).toMatchObject({ status: "Cancelled" });
    expect(await dispatchOf(theirs, foreign)).toMatchObject({ status: "Open" });
  });
});

describe("commenting on a maintenance dispatch", () => {
  twoCompanyTest("is for open dispatches and callers with Edit", async ({ ours, as }) => {
    const add = (
      maintenanceDispatchId: string,
      actions: ("view" | "create" | "update")[] = ["view", "create", "update"]
    ) =>
      resources.createMaintenanceDispatchComment(
        as.employee({ "resources.dispatches": actions }),
        { maintenanceDispatchId, comment: "Belt replaced" }
      );
    const open = await dispatch(ours, { key: "open" });
    const completed = await dispatch(ours, { key: "done", status: "Completed" });
    const cancelled = await dispatch(ours, { key: "off", status: "Cancelled" });

    expect((await add(completed)).error?.category).toBe("rule");
    expect((await add(cancelled)).error?.category).toBe("rule");
    expect((await add(open, ["view", "create"])).error?.category).toBe("forbidden");
    expect(await rowsOf(ours, "maintenanceDispatchComment")).toEqual([]);

    const added = await add(open);
    expect(
      await ours.db
        .selectFrom("maintenanceDispatchComment")
        .select(["id", "maintenanceDispatchId", "comment", "createdBy"])
        .where("companyId", "=", ours.companyId)
        .execute()
    ).toEqual([
      {
        id: added.data!.id,
        maintenanceDispatchId: open,
        comment: "Belt replaced",
        createdBy: USER
      }
    ]);
  });
});

describe("setting a field on maintenance dispatches", () => {
  twoCompanyTest("is refused when any of them is locked, and changes none", async ({ ours, as }) => {
    const open = await dispatch(ours, { key: "open" });
    const cancelled = await dispatch(ours, { key: "off", status: "Cancelled" });

    const result = await resources.updateMaintenanceDispatchField(
      as.employee(DISPATCHES),
      { ids: [open, cancelled], field: "priority", value: "High" }
    );

    expect(result.error?.category).toBe("rule");
    expect(await dispatchOf(ours, open)).toMatchObject({ priority: "Medium" });
  });

  twoCompanyTest("leaves another company's dispatch alone", async ({ theirs, as }) => {
    const foreign = await dispatch(theirs);

    await resources.updateMaintenanceDispatchField(as.employee(DISPATCHES), {
      ids: [foreign],
      field: "priority",
      value: "High"
    });

    expect(await dispatchOf(theirs, foreign)).toMatchObject({ priority: "Medium" });
  });

  twoCompanyTest("completing stamps the end, reports freed work centers and posts the labor", async ({ ours, as }) => {
    await employ(ours);
    const offlineCenter = await workCenterFixture(ours);
    const onlineCenter = await ours.db
      .insertInto("workCenter")
      .values({
        name: `${ours.prefix} lathe`,
        locationId: ours.locationId,
        companyId: ours.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const offline = await dispatch(ours, {
      key: "offline",
      status: "In Progress",
      workCenterId: offlineCenter,
      offline: true
    });
    const online = await dispatch(ours, {
      key: "online",
      status: "In Progress",
      workCenterId: onlineCenter.id
    });
    await ours.db
      .insertInto("maintenanceDispatchEvent")
      .values({
        maintenanceDispatchId: offline,
        employeeId: USER,
        workCenterId: offlineCenter,
        startTime: `${ours.today}T08:00:00.000Z`,
        endTime: `${ours.today}T09:00:00.000Z`,
        companyId: ours.companyId,
        createdBy: USER
      })
      .execute();

    const result = await resources.updateMaintenanceDispatchField(
      as.employee(DISPATCHES),
      { ids: [offline, online], field: "status", value: "Completed" }
    );

    expect(result.data).toEqual({ ids: [offline, online], warning: null });
    for (const id of [offline, online]) {
      expect(await dispatchOf(ours, id)).toMatchObject({
        status: "Completed",
        actualEndTime: expect.anything()
      });
    }
    expect(await scheduleNotices(ours)).toEqual([offlineCenter]);
    // One hour at the bench's 60 an hour.
    expect(
      await ours.db
        .selectFrom("journalLine")
        .innerJoin("journal", "journal.id", "journalLine.journalId")
        .select("journalLine.amount")
        .where("journal.companyId", "=", ours.companyId)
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
  const processesOf = (f: Fixture) =>
    f.db
      .selectFrom("process")
      .select(["id", "name", "requiresAbility"])
      .where("companyId", "=", f.companyId)
      .execute();
  const abilitiesOf = (f: Fixture) =>
    f.db
      .selectFrom("ability")
      .select(["id", "processId"])
      .where("companyId", "=", f.companyId)
      .execute();
  const seedProcess = async (f: Fixture) => {
    const id = `${f.prefix}-process`;
    await seed(f, (trx) =>
      trx
        .insertInto("process")
        .values({
          id,
          name: "Welding",
          defaultStandardFactor: "Minutes/Piece",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );
    return id;
  };
  const abilitiesKey = async (f: Fixture) => ({
    caller: await keyCaller(f, { "resources.abilities": "Create" })
  });
  const processesKey = async (f: Fixture) => ({
    caller: await keyCaller(f, { "resources.processes": "Create" })
  });

  twoCompanyTest("creating an ability turns its process's gate on", async ({ ours, as }) => {
    const processId = await seedProcess(ours);

    const result = await resources.createAbility(
      as.employee(
        { "resources.abilities": ["view", "create"] },
        await abilitiesKey(ours)
      ),
      { processId }
    );

    expect(result.error).toBeNull();
    expect(await abilitiesOf(ours)).toEqual([{ id: result.data!.id, processId }]);
    expect(await processesOf(ours)).toEqual([
      { id: processId, name: "Welding", requiresAbility: true }
    ]);
  });

  twoCompanyTest("no ability is created for another company's process", async ({ ours, theirs, as }) => {
    const processId = await seedProcess(theirs);

    const result = await resources.createAbility(
      as.employee(
        { "resources.abilities": ["view", "create"] },
        await abilitiesKey(ours)
      ),
      { processId }
    );

    expect(result.error?.category).toBe("notFound");
    expect(await processesOf(theirs)).toMatchObject([{ requiresAbility: false }]);
    expect(await abilitiesOf(ours)).toEqual([]);
  });

  twoCompanyTest("creating a process links its work centers and makes its ability", async ({ ours, as }) => {
    const workCenterId = await workCenterFixture(ours);

    const result = await resources.createProcess(
      as.employee(
        { "resources.processes": ["view", "create"] },
        await processesKey(ours)
      ),
      { ...welding, requiresAbility: true, workCenters: [workCenterId] }
    );

    expect(result.error).toBeNull();
    const processId = result.data!.id;
    expect(await processesOf(ours)).toEqual([
      { id: processId, name: "Welding", requiresAbility: true }
    ]);
    expect(await abilitiesOf(ours)).toMatchObject([{ processId }]);
    expect(
      await ours.db
        .selectFrom("workCenterProcess")
        .select(["workCenterId", "processId"])
        .where("companyId", "=", ours.companyId)
        .execute()
    ).toEqual([{ workCenterId, processId }]);
  });

  twoCompanyTest("a process is not linked to another company's work center", async ({ ours, theirs, as }) => {
    const workCenterId = await workCenterFixture(theirs);

    const result = await resources.createProcess(as.system(), {
      ...welding,
      requiresAbility: false,
      workCenters: [workCenterId]
    });

    expect(result.error?.category).toBe("internal");
    expect(
      await theirs.db
        .selectFrom("workCenterProcess")
        .select("processId")
        .where("workCenterId", "=", workCenterId)
        .execute()
    ).toEqual([]);
  });

  twoCompanyTest("a process whose ability cannot be created requires none", async ({ ours, as }) => {
    const result = await resources.createProcess(
      as.employee({ "resources.processes": "all" }, { system: clientRefusingWritesTo("ability") }),
      { ...welding, processType: "Outside Processing", requiresAbility: true }
    );

    expect(result.error?.category).toBe("internal");
    expect(await processesOf(ours)).toMatchObject([
      { name: "Welding", requiresAbility: false }
    ]);
  });

  twoCompanyTest("a taken process name is a conflict, in this company only", async ({ ours, theirs, as }) => {
    await seedProcess(theirs);
    const create = () =>
      resources.createProcess(as.employee({ "resources.processes": "all" }), {
        ...welding,
        requiresAbility: false
      });

    const first = await create();
    const second = await create();
    expect(first.error).toBeNull();
    expect(second.error?.category).toBe("conflict");
    expect(await processesOf(ours)).toHaveLength(1);
  });

  twoCompanyTest("two creates of one process name at once keep one", async ({ ours, as }) => {
    const create = () =>
      resources.createProcess(as.employee({ "resources.processes": "all" }), {
        ...welding,
        requiresAbility: false
      });

    const results = await Promise.all([create(), create(), create()]);

    expect(results.map((r) => r.error?.category ?? "created").sort()).toEqual([
      "conflict",
      "conflict",
      "created"
    ]);
    expect(await processesOf(ours)).toHaveLength(1);
  });
});

describe("a training", () => {
  const TRAINING = {
    "resources.training": "all",
    "resources.assignments": "all",
    "people.employees": "all"
  } as const;

  const seedTraining = async (f: Fixture, status: "Draft" | "Active" = "Draft") => {
    const id = `${f.prefix}-training`;
    await seed(f, (trx) =>
      trx
        .insertInto("training")
        .values({
          id,
          name: "Forklift",
          status,
          guidePath: `${f.companyId}/training/${id}/upload/old.pdf`,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );
    return id;
  };
  /** A group of the company whose one member is USER. */
  const groupOfUser = async (f: Fixture) => {
    const id = `${f.prefix}-trainees`;
    await seed(f, async (trx) => {
      await trx
        .insertInto("group")
        .values({ id, name: "Trainees", companyId: f.companyId })
        .execute();
      await trx
        .insertInto("membership")
        .values({ groupId: id, memberUserId: USER })
        .execute();
    });
    return id;
  };
  const contentOf = (f: Fixture) =>
    f.db
      .selectFrom("training")
      .select(["guidePath", "videoUrl"])
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
  const VIDEO = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

  twoCompanyTest("has one PDF or one video: setting either clears the other", async ({ ours, as }) => {
    const id = await seedTraining(ours);
    const ctx = as.employee(TRAINING);
    const guide = `${ours.companyId}/training/${id}/upload/guide.pdf`;

    const video = await resources.updateTrainingField(ctx, {
      ids: [id],
      field: "videoUrl",
      value: "https://youtu.be/dQw4w9WgXcQ?si=share"
    });
    expect(video.error).toBeNull();
    expect(await contentOf(ours)).toEqual({ guidePath: null, videoUrl: VIDEO });

    const pdf = await resources.updateTrainingField(ctx, {
      ids: [id],
      field: "guidePath",
      value: guide
    });
    expect(pdf.error).toBeNull();
    expect(await contentOf(ours)).toEqual({ guidePath: guide, videoUrl: null });
  });

  twoCompanyTest("changes its guide and video only while Draft, and only in its own company", async ({ ours, theirs, as }) => {
    const active = await seedTraining(ours, "Active");
    const foreign = await seedTraining(theirs);
    const ctx = as.employee(TRAINING);
    const before = [await contentOf(ours), await contentOf(theirs)];

    for (const id of [active, foreign]) {
      const guide = await resources.updateTrainingField(ctx, {
        ids: [id],
        field: "guidePath",
        value: `${ours.companyId}/training/${id}/upload/guide.pdf`
      });
      const video = await resources.updateTrainingField(ctx, {
        ids: [id],
        field: "videoUrl",
        value: VIDEO
      });
      expect(guide.error?.category).toBe("rule");
      expect(video.error?.category).toBe("rule");
    }
    expect([await contentOf(ours), await contentOf(theirs)]).toEqual(before);
  });

  twoCompanyTest("is assigned once, and only a training of the company", async ({ ours, theirs, as }) => {
    const ctx = as.employee(TRAINING);
    const assign = (trainingId: string) =>
      resources.createTrainingAssignment(ctx, {
        isExternal: false,
        trainingId,
        groupIds: [USER]
      });
    const trainingId = await seedTraining(ours);

    const first = await assign(trainingId);
    expect(first.error).toBeNull();
    expect((await assign(trainingId)).error?.category).toBe("rule");
    expect((await assign(await seedTraining(theirs))).error?.category).toBe("notFound");
    expect(
      await ours.db
        .selectFrom("trainingAssignment")
        .select("id")
        .where("companyId", "=", ours.companyId)
        .execute()
    ).toEqual([{ id: first.data!.id }]);
    const notified = (await receivedEvents({ companyId: ours.companyId })).filter(
      ({ data }) => data.documentId === first.data!.id
    );
    expect(notified).toHaveLength(1);
  });

  twoCompanyTest("is completed only by an employee the assignment targets", async ({ ours, as }) => {
    const ctx = as.employee(TRAINING);
    const assignment = await resources.createTrainingAssignment(ctx, {
      isExternal: false,
      trainingId: await seedTraining(ours, "Active"),
      groupIds: [await groupOfUser(ours)]
    });

    const result = await resources.completeTrainingAssignment(ctx, {
      trainingAssignmentId: assignment.data!.id,
      employeeId: `${ours.prefix}-someone-else`
    });

    expect(result.error?.category).toBe("rule");
    expect(
      await ours.db
        .selectFrom("trainingCompletion")
        .select("id")
        .where("companyId", "=", ours.companyId)
        .execute()
    ).toEqual([]);

    // USER is one of the assignment's recipients.
    const done = await resources.completeTrainingAssignment(ctx, {
      trainingAssignmentId: assignment.data!.id,
      employeeId: USER
    });
    expect(done.error).toBeNull();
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
  const locationOf = (f: Fixture) =>
    f.db
      .selectFrom("location")
      .select(["name", "timezone"])
      .where("id", "=", f.locationId)
      .executeTakeFirstOrThrow();

  // Shifts are local times, so the whole plan moves with the timezone.
  twoCompanyTest("re-plans when its timezone changes, and only then", async ({ ours, as }) => {
    const ctx = as.employee(LOCATIONS);

    await resources.updateLocation(ctx, details(ours.locationId));
    expect(await scheduleNotices(ours)).toEqual([]);

    const moved = await resources.updateLocation(
      ctx,
      details(ours.locationId, "America/Chicago")
    );
    expect(moved).toEqual({ data: { id: ours.locationId }, error: null });
    expect(await locationOf(ours)).toEqual({
      name: "Plant",
      timezone: "America/Chicago"
    });
    expect(await scheduleNotices(ours)).toEqual([ours.locationId]);
  });

  // An API or MCP caller that never heard of the fence must not wipe it.
  twoCompanyTest("keeps the planning time fence an update leaves out, and takes a sent 0", async ({ ours, as }) => {
    await seed(ours, (trx) =>
      trx
        .updateTable("location")
        .set({ planningTimeFenceDays: 7 })
        .where("id", "=", ours.locationId)
        .execute()
    );
    const fenceAfter = async (sent: { planningTimeFenceDays?: number }) => {
      const result = await resources.updateLocation(as.employee(LOCATIONS), {
        ...details(ours.locationId),
        ...sent
      });
      expect(result.error).toBeNull();
      return ours.db
        .selectFrom("location")
        .select("planningTimeFenceDays")
        .where("id", "=", ours.locationId)
        .executeTakeFirstOrThrow();
    };

    expect(await fenceAfter({})).toEqual({ planningTimeFenceDays: 7 });
    expect(await fenceAfter({ planningTimeFenceDays: 0 })).toEqual({
      planningTimeFenceDays: 0
    });
  });

  twoCompanyTest("of another company is not found, and tells no scheduler", async ({ ours, theirs, as }) => {
    const before = await locationOf(theirs);

    const result = await resources.updateLocation(
      as.employee(LOCATIONS),
      details(theirs.locationId, "America/Chicago")
    );

    expect(result.error?.category).toBe("notFound");
    expect(await locationOf(theirs)).toEqual(before);
    expect(await scheduleNotices(ours)).toEqual([]);
  });
});
