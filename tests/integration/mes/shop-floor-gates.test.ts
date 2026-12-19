// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The shop-floor gates on a live database: step order on a timer Start, a
// kanban Start scan and any status move to In Progress or Done (MES Mark as
// Done, the ERP's status menu), a paused job on a kanban Start scan and an ERP
// move to In Progress, and the pause reason on a timer End. The operation has a
// "Prepare" step before it (`mesFloor`, `later`). `interceptErpPostings`
// stands in for the ERP's posting endpoint (HTTP).

import { getSessionFlash } from "@carbon/auth/session.server";
import { startOperationByScan } from "@mes/services/kanban-scan.server";
import {
  finishJobOperation,
  insertProductionQuantity,
  insertReworkQuantity
} from "@mes/services/operations.service";
import { productionEventAction } from "@mes/services/production-event.server";
import { insertProductionQuantityIfCurrent } from "@mes/services/production-quantity.server";
import { type Company, seed, USER, seedBatch } from "@tests/helpers/company";
import { interceptErpPostings } from "@tests/helpers/erp-postings";
import { handlesOf } from "@tests/helpers/handles";
import { mesFloor } from "@tests/helpers/mes-floor";
import {
  backendPid,
  waitUntilAnyBlockedBy
} from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeAll, vi } from "vitest";
import { issueMaterial } from "~/modules/inventory/inventory.service";
import * as production from "~/modules/production/production.server";
import { invokePosting } from "~/modules/shared/shared.service";

const JOBS = { "production.jobs": "all" } as const;

type Client = Parameters<typeof productionEventAction>[0]["client"];

beforeAll(() => {
  interceptErpPostings();
});
afterAll(() => {
  vi.unstubAllGlobals();
});

const form = (fields: Record<string, string>) => {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  return new Request("http://mes.test/x", { method: "POST", body });
};

/** The toast a response's flash cookie carries (a `data` result or a redirect). */
async function toast(response: unknown) {
  const header =
    response instanceof Response
      ? response.headers.get("Set-Cookie")
      : (response as { init?: { headers?: Record<string, string> } }).init
          ?.headers?.["Set-Cookie"];
  const cookie = header?.split(";")[0] ?? "";
  const flash = await getSessionFlash(
    new Request("http://mes.test", { headers: { Cookie: cookie } })
  );
  return flash?.result.message;
}

async function gates(
  client: Client,
  company: Company,
  {
    policy = "Off",
    requirePauseReason = false,
    predecessorStatus,
    jobStatus
  }: {
    policy?: "Off" | "Warn" | "Block";
    requirePauseReason?: boolean;
    predecessorStatus?: "Done" | "Canceled";
    jobStatus?: "Paused";
  } = {}
) {
  const floor = await mesFloor(company, { later: true });
  const op = floor.operationId;
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("companySettings")
      .set({ stepOrderPolicy: policy, requirePauseReason })
      .where("id", "=", company.companyId)
      .execute();
    if (jobStatus) {
      await trx
        .updateTable("job")
        .set({ status: jobStatus })
        .where("id", "=", floor.jobId)
        .where("companyId", "=", company.companyId)
        .execute();
    }
    if (predecessorStatus) {
      await trx
        .updateTable("jobOperation")
        .set({ status: predecessorStatus })
        .where("jobId", "=", floor.jobId)
        .where("description", "=", "Prepare")
        .where("companyId", "=", company.companyId)
        .execute();
    }
  });
  const caller = { companyId: company.companyId, userId: USER };
  const deps = {
    client,
    serviceRole: client,
    post: (async () => ({ data: {}, error: null })) as never,
    db: () => company.db,
    permitted: async () => true,
    requireMachinePermission: async () => undefined,
    numberUnit: async () => undefined
  };
  const action = async (fields: Record<string, string>) => {
    const request = form({ jobOperationId: op, type: "Labor", ...fields });
    return productionEventAction(deps, {
      ...caller,
      request,
      formData: await request.clone().formData()
    });
  };
  return {
    op,
    jobId: floor.jobId,
    unit: floor.unit,
    deps,
    caller,
    start: (fields: Record<string, string> = {}) =>
      action({ action: "Start", ...fields }),
    end: (id: string, fields: Record<string, string> = {}) =>
      action({ action: "End", id, ...fields }),
    timers: () =>
      company.db
        .selectFrom("productionEvent")
        .select(["id", "type", "endTime", "pauseReasonId", "notes"])
        .where("companyId", "=", company.companyId)
        .orderBy("id")
        .execute(),
    addReason: (name: string) =>
      seedBatch(company, (trx) =>
        trx
          .insertInto("pauseReason")
          .values({ name, companyId: company.companyId, createdBy: USER })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).then((row) => row.id)
  };
}

test("Start refuses an operation out of step order under Block and writes no timer", async ({
  client,
  company
}) => {
  const scene = await gates(client, company, { policy: "Block" });
  expect(await toast(await scene.start())).toBe('Finish "Prepare" first');
  expect(await scene.timers()).toEqual([]);
});

// A Canceled step is finished too: nothing would ever release its dependents.
test.for(["Done", "Canceled"] as const)(
  "Start allows an operation whose earlier step is %s under Block",
  async (predecessorStatus, { client, company }) => {
    const scene = await gates(client, company, {
      policy: "Block",
      predecessorStatus
    });
    expect(await toast(await scene.start())).toBe("Started labor");
    expect((await scene.timers()).map((timer) => timer.type)).toEqual([
      "Labor"
    ]);
  }
);

test("Start under Warn asks first, then starts when the operator confirms", async ({
  client,
  company
}) => {
  const scene = await gates(client, company, { policy: "Warn" });
  const asked = (await scene.start()) as { data: unknown };
  expect(asked.data).toEqual({
    outOfOrder: ["Prepare"],
    message: 'Finish "Prepare" first'
  });
  expect(await scene.timers()).toEqual([]);

  await scene.start({ allowOutOfOrder: "true" });
  expect((await scene.timers()).map((timer) => timer.type)).toEqual(["Labor"]);
});

test("Start never gates resuming an operation that already has time on it", async ({
  client,
  company
}) => {
  const scene = await gates(client, company, { policy: "Block" });
  await seedBatch(company, (trx) =>
    trx
      .insertInto("productionEvent")
      .values({
        jobOperationId: scene.op,
        type: "Labor",
        startTime: "2026-12-08T08:00:00Z",
        endTime: "2026-12-08T09:00:00Z",
        employeeId: USER,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  expect(await toast(await scene.start())).toBe("Started labor");
  expect(
    (await scene.timers()).filter((timer) => timer.endTime === null)
  ).toHaveLength(1);
});

test("a kanban Start scan refuses an operation out of step order under Block", async ({
  client,
  company
}) => {
  const { deps, caller, op, timers } = await gates(client, company, {
    policy: "Block"
  });
  const thrown = await startOperationByScan(deps, {
    ...caller,
    request: new Request(`http://mes.test/x/start/${op}`),
    operationId: op
  }).catch((response: unknown) => response);
  expect((thrown as Response).headers.get("Location")).toContain(
    `/x/operation/${op}`
  );
  expect(await toast(thrown)).toBe('Finish "Prepare" first');
  expect(await timers()).toEqual([]);
});

// A paused job is on hold: its operation still opens, but no new time starts.
test("a kanban Start scan of a paused job opens its operation and writes no timer", async ({
  client,
  company
}) => {
  const { deps, caller, op, timers } = await gates(client, company, {
    jobStatus: "Paused"
  });
  const thrown = await startOperationByScan(deps, {
    ...caller,
    request: new Request(`http://mes.test/x/start/${op}`),
    operationId: op
  }).catch((response: unknown) => response);
  expect((thrown as Response).headers.get("Location")).toContain(
    `/x/operation/${op}`
  );
  expect(await toast(thrown)).toBe(
    "This job is paused. No time can be logged on it until it's resumed."
  );
  expect(await timers()).toEqual([]);
});

// A pause that commits between a Start's checks and its write: the write
// waits on the job's row and reads Paused, so no timer runs on the paused job.
test("a Start that read the job before a pause committed writes no timer", async ({
  client,
  company,
  connect
}) => {
  const { start, timers, jobId } = await gates(client, company);
  const [holder, monitor] = await Promise.all([connect(), connect()]);
  let started: ReturnType<typeof start> | undefined;

  await holder.transaction().execute(async (trx) => {
    // The pause's status write, not yet committed.
    await trx
      .updateTable("job")
      .set({ status: "Paused" })
      .where("id", "=", jobId)
      .where("companyId", "=", company.companyId)
      .execute();
    let settled = false;
    started = start().finally(() => {
      settled = true;
    });
    await waitUntilAnyBlockedBy(monitor, await backendPid(trx), () => settled);
  });

  expect(await toast(await started)).toBe(
    "This job is paused. No time can be logged on it until it's resumed."
  );
  expect(await timers()).toEqual([]);
});

test("Pause without a reason is refused when the company requires one, and the timer keeps running", async ({
  client,
  company
}) => {
  const scene = await gates(client, company, { requirePauseReason: true });
  await scene.addReason("Break");
  await scene.start();
  const [timer] = await scene.timers();
  expect(await toast(await scene.end(timer!.id))).toBe(
    "Choose why you are pausing"
  );
  expect((await scene.timers())[0]?.endTime).toBeNull();
});

test("Pause needs no reason while the company requires one but has none to pick", async ({
  client,
  company
}) => {
  const scene = await gates(client, company, { requirePauseReason: true });
  await scene.start();
  const [timer] = await scene.timers();
  expect(await toast(await scene.end(timer!.id))).toBe("Paused labor");
  expect((await scene.timers()).map((t) => t.endTime === null)).toEqual([
    false
  ]);
});

test("Pause with a reason writes it and the note on the ended event only", async ({
  client,
  company
}) => {
  const scene = await gates(client, company, { requirePauseReason: true });
  const breakId = await scene.addReason("Break");
  await scene.start();
  const [timer] = await scene.timers();
  expect(
    await toast(
      await scene.end(timer!.id, { pauseReasonId: breakId, notes: "Coffee" })
    )
  ).toBe("Paused labor");
  const [ended] = await scene.timers();
  expect({
    ended: ended?.endTime != null,
    pauseReasonId: ended?.pauseReasonId,
    notes: ended?.notes
  }).toEqual({ ended: true, pauseReasonId: breakId, notes: "Coffee" });
});

test("a Machine Pause writes the reason on the operator's event, not the other machine time it ends", async ({
  client,
  company
}) => {
  const scene = await gates(client, company);
  const breakId = await scene.addReason("Break");
  const workCenterId = await seed(company, async (trx) => {
    const workCenter = await trx
      .insertInto("workCenter")
      .values({
        name: `${company.prefix} press`,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const open = (employeeId: string | null, startTime: string) => ({
      jobOperationId: scene.op,
      type: "Machine" as const,
      workCenterId: workCenter.id,
      startTime,
      employeeId,
      companyId: company.companyId,
      createdBy: USER
    });
    // The operator's machine time, and the sensor's (no operator).
    await trx
      .insertInto("productionEvent")
      .values([
        open(USER, "2026-12-08T08:00:00Z"),
        open(null, "2026-12-08T08:05:00Z")
      ])
      .execute();
    return workCenter.id;
  });
  const operator = await company.db
    .selectFrom("productionEvent")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("employeeId", "=", USER)
    .executeTakeFirstOrThrow();

  await scene.end(operator.id, {
    type: "Machine",
    workCenterId,
    pauseReasonId: breakId
  });
  const timers = (await scene.timers()).map((timer) => ({
    operator: timer.id === operator.id,
    ended: timer.endTime !== null,
    pauseReasonId: timer.pauseReasonId
  }));
  expect(
    timers.sort((a, b) => Number(b.operator) - Number(a.operator))
  ).toEqual([
    { operator: true, ended: true, pauseReasonId: breakId },
    { operator: false, ended: true, pauseReasonId: null }
  ]);
});

test("a pause reason in use cannot be deleted", async ({ client, company }) => {
  const scene = await gates(client, company);
  const breakId = await scene.addReason("Break");
  await scene.start();
  const [timer] = await scene.timers();
  await scene.end(timer!.id, { pauseReasonId: breakId });
  await expect(
    company.db
      .deleteFrom("pauseReason")
      .where("id", "=", breakId)
      .where("companyId", "=", company.companyId)
      .execute()
  ).rejects.toMatchObject({ code: "23503" });
});

const statusOf = (company: Company, id: string) =>
  company.db
    .selectFrom("jobOperation")
    .select("status")
    .where("id", "=", id)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow()
    .then((row) => row.status);

test.for(["In Progress", "Done"] as const)(
  "the ERP refuses moving an operation to %s out of step order under Block, and changes nothing",
  async (status, { as, client, company }) => {
    const scene = await gates(client, company, { policy: "Block" });
    const before = await statusOf(company, scene.op);
    expect(
      await production.setJobOperationStatus(as.employee(JOBS), {
        id: scene.op,
        status
      })
    ).toBeRefused({ category: "rule", message: 'Finish "Prepare" first' });
    expect(await statusOf(company, scene.op)).toBe(before);
  }
);

test("the ERP marks an operation Done under Block once its earlier step is Done, and again as a no-op", async ({
  as,
  client,
  company
}) => {
  const scene = await gates(client, company, {
    policy: "Block",
    predecessorStatus: "Done"
  });
  const done = () =>
    production.setJobOperationStatus(as.employee(JOBS), {
      id: scene.op,
      status: "Done"
    });
  expect(await done()).toBeOk();
  expect(await done()).toBeOk();
  expect(await statusOf(company, scene.op)).toBe("Done");
});

test("the ERP refuses moving an operation of a paused job to In Progress", async ({
  as,
  client,
  company
}) => {
  const scene = await gates(client, company, { jobStatus: "Paused" });
  const before = await statusOf(company, scene.op);
  expect(
    await production.setJobOperationStatus(as.employee(JOBS), {
      id: scene.op,
      status: "In Progress"
    })
  ).toBeRefused({
    category: "rule",
    message:
      "This job is paused. No time can be logged on it until it's resumed."
  });
  expect(await statusOf(company, scene.op)).toBe(before);
});

test("MES Mark as Done refuses an operation out of step order under Block, and changes nothing", async ({
  client,
  company
}) => {
  const scene = await gates(client, company, { policy: "Block" });
  const before = await statusOf(company, scene.op);
  const finished = await finishJobOperation(scene.deps, {
    jobOperationId: scene.op,
    ...scene.caller
  });
  expect(finished).toMatchObject({
    status: 422,
    error: { message: 'Finish "Prepare" first' }
  });
  expect(await statusOf(company, scene.op)).toBe(before);
});

const quantitiesOf = (company: Company, id: string) =>
  company.db
    .selectFrom("productionQuantity")
    .select(["type", "quantity"])
    .where("jobOperationId", "=", id)
    .where("companyId", "=", company.companyId)
    .execute();

// Reaching the target sets an operation Done (the quantity interceptor), so a
// good or rework quantity meets step order as Done does.
test.for(["Production", "Rework"] as const)(
  "the ERP refuses a %s quantity out of step order under Block, and records nothing",
  async (type, { as, client, company }) => {
    const scene = await gates(client, company, { policy: "Block" });
    expect(
      await production.createProductionQuantity(as.employee(JOBS), {
        jobOperationId: scene.op,
        type,
        quantity: 3
      })
    ).toBeRefused({ category: "rule", message: 'Finish "Prepare" first' });
    expect(await quantitiesOf(company, scene.op)).toEqual([]);
  }
);

test("the MES refuses a good or rework quantity out of step order under Block, and records nothing", async ({
  client,
  company
}) => {
  const scene = await gates(client, company, { policy: "Block" });
  const row = {
    jobOperationId: scene.op,
    quantity: 3,
    companyId: company.companyId,
    createdBy: USER
  };
  const refused = { status: 422, error: { message: 'Finish "Prepare" first' } };
  expect(await insertProductionQuantity(scene.deps, row)).toMatchObject(
    refused
  );
  expect(await insertReworkQuantity(scene.deps, row)).toMatchObject(refused);
  expect(await insertProductionQuantityIfCurrent(company.db, row, 0)).toEqual({
    refused: 'Finish "Prepare" first'
  });
  expect(await quantitiesOf(company, scene.op)).toEqual([]);
});

test("the MES records a good quantity under Block once the earlier step is Done", async ({
  client,
  company
}) => {
  const scene = await gates(client, company, {
    policy: "Block",
    predecessorStatus: "Done"
  });
  const inserted = await insertProductionQuantity(scene.deps, {
    jobOperationId: scene.op,
    quantity: 1,
    companyId: company.companyId,
    createdBy: USER
  });
  expect(inserted.error).toBeNull();
  expect(await quantitiesOf(company, scene.op)).toMatchObject([
    { type: "Production" }
  ]);
});

test("a serial unit's completion posting is refused out of step order under Block, and records nothing", async ({
  client,
  company
}) => {
  const scene = await gates(client, company, { policy: "Block" });
  const { error } = await invokePosting(
    handlesOf(company.ctx),
    "issue",
    {
      type: "jobOperationSerialComplete",
      trackedEntityId: scene.unit(1),
      quantity: 1,
      jobOperationId: scene.op
    },
    issueMaterial
  );
  expect(error).toMatchObject({ message: 'Finish "Prepare" first' });
  expect(await quantitiesOf(company, scene.op)).toEqual([]);
});
