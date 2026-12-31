// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The MES write paths themselves, on an operation of a serial part with three
// units: with no unit named, nothing is written. Each test drives the function
// the route hands its clients to. `post` and the stubbed fetch stand in for
// the ERP's posting endpoint (HTTP), so what reaches the ERP is asserted, not
// posted.

import { getSessionFlash } from "@carbon/auth/session.server";
import { action as eventRoute } from "@mes/routes/x+/event";
import {
  completeOperationQuantity,
  scrapOperationQuantity
} from "@mes/services/complete.server";
import {
  issueScannedItem,
  unconsumeFromUnit
} from "@mes/services/issue.server";
import {
  endOperationByScan,
  scannedCompletion,
  scannedOperationConfirmation,
  startOperationByScan
} from "@mes/services/kanban-scan.server";
import { finishJobOperation } from "@mes/services/operations.service";
import { productionEventAction } from "@mes/services/production-event.server";
import type { postScrapWithApproval } from "@mes/services/scrap-approval.server";
import { completeAllSteps, recordStep } from "@mes/services/step-record.server";
import { issueTravelerUnit } from "@mes/services/traveler.server";
import { SELECT_UNIT_FIRST } from "@mes/services/work-unit.server";
import { type Company, seed, USER, seedBatch } from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { interceptErpPostings } from "@tests/helpers/erp-postings";
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { holdUnits, raiseIssue } from "@tests/helpers/job-unit-hold";
import { addActivity, mesFloor } from "@tests/helpers/mes-floor";
import { callRoute } from "@tests/helpers/route";
import { employeeSession } from "@tests/helpers/session";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterAll, beforeAll, vi } from "vitest";

type Client = Parameters<typeof issueTravelerUnit>[0];
type Floor = Awaited<ReturnType<typeof mesFloor>>;

let erp: ReturnType<typeof interceptErpPostings>;
beforeAll(() => {
  erp = interceptErpPostings();
});
afterAll(() => {
  vi.unstubAllGlobals();
});

const get = (path: string) => new Request(`http://mes.test${path}`);
const form = (fields: Record<string, string>) => {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  return new Request("http://mes.test/x", { method: "POST", body });
};
const location = (response: unknown) =>
  (response as Response).headers.get("Location");

/** The toast a response's flash cookie carries. */
async function toast(response: unknown) {
  const init = (response as { init?: { headers?: Record<string, string> } })
    .init;
  const cookie = init?.headers?.["Set-Cookie"]?.split(";")[0] ?? "";
  const flash = await getSessionFlash(
    new Request("http://mes.test", { headers: { Cookie: cookie } })
  );
  return flash?.result.message;
}

async function setUp(client: Client, company: Company, floor: Floor) {
  // A client of its own, so each posting shows whether it ran as the operator
  // (`client`) or as the system: a wrong one either half-applies or skips a gate.
  const serviceRole = getTestServiceRoleClient();
  const posts: {
    name: string;
    as: "caller" | "system" | "other";
    input: Record<string, unknown>;
  }[] = [];
  const numbered: string[] = [];
  const post = async (
    name: string,
    caller: { client: unknown },
    input: Record<string, unknown>
  ) => {
    const as =
      caller.client === serviceRole
        ? "system"
        : caller.client === client
          ? "caller"
          : "other";
    posts.push({ name, as, input });
    return { data: {}, error: null };
  };
  const step = { id: `${company.prefix}-step` };
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("jobOperationStep")
      .values({
        id: step.id,
        operationId: floor.operationId,
        name: "Check the seal",
        type: "Value",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return {
    f: company,
    ...floor,
    op: floor.operationId,
    stepId: step.id,
    caller: { companyId: company.companyId, userId: USER, client },
    /** What the ERP was asked to post. */
    posts,
    /** The units numbered on first touch. */
    numbered,
    deps: {
      client,
      serviceRole,
      post: post as never,
      db: () => company.db,
      permitted: async () => true,
      numberUnit: async ({ trackedEntityId }: { trackedEntityId: string }) => {
        numbered.push(trackedEntityId);
      }
    },
    /** Every row a write here makes. */
    rows: async () => ({
      posts: posts.length,
      timers: await company.db
        .selectFrom("productionEvent")
        .select(["id", "type"])
        .where("companyId", "=", company.companyId)
        .execute(),
      quantities: await company.db
        .selectFrom("productionQuantity")
        .select("id")
        .where("companyId", "=", company.companyId)
        .execute(),
      records: await company.db
        .selectFrom("jobOperationStepRecord")
        .select(["jobOperationStepId", "index"])
        .where("companyId", "=", company.companyId)
        .execute(),
      outputs: await company.db
        .selectFrom("trackedActivityOutput")
        .select(["trackedActivityId", "trackedEntityId"])
        .where("companyId", "=", company.companyId)
        .execute()
    })
  };
}

type Scene = Awaited<ReturnType<typeof setUp>>;

/** Unit 1 is done here and units 2 and 3 are open, unless `floor` says. */
const createScene = async (
  client: Client,
  company: Company,
  floor: Parameters<typeof mesFloor>[1]
) => setUp(client, company, await mesFloor(company, { done: [1], ...floor }));

/** Runs `write` and expects it to change nothing. Returns its answer. */
async function refused<T>(scene: Scene, write: () => Promise<T>): Promise<T> {
  const before = await scene.rows();
  const answer = await write();
  expect(await scene.rows()).toEqual(before);
  return answer;
}

const hold = async ({ f }: Scene, number: number) => {
  await holdUnits(f, true);
  return raiseIssue(f, number);
};

/** Closes an issue that decided its unit's fate. */
async function dispositioned(
  scene: Scene,
  number: number,
  disposition: "Scrap" | "Return to Supplier"
) {
  const { f, unit } = scene;
  const issueId = await hold(scene, number);
  await seed(f, async (trx) => {
    const item = await trx
      .insertInto("nonConformanceItem")
      .values({
        nonConformanceId: issueId,
        itemId: f.assemblyId,
        disposition,
        quantity: 1,
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("nonConformanceItemTrackedEntity")
      .values({
        nonConformanceId: issueId,
        nonConformanceItemId: item.id,
        trackedEntityId: unit(number),
        quantity: 1,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("nonConformance")
      .set({ status: "Closed" })
      .where("id", "=", issueId)
      .execute();
  });
}

const LATER = { later: true };
const FIRST = { later: false };

// --- kanban Complete scan (end route) ---------------------------------------

const end = ({ deps, caller, op }: Scene, query = "") =>
  endOperationByScan(deps, {
    ...caller,
    request: get(`/x/end/${op}${query}`),
    operationId: op
  });

// The ERP's kanban Start and Complete cards pass their kanban ID with the
// link; anyone can write one into a link, so the confirm names only a card
// linked to the operation's job.
async function confirmStartFromCard(scene: Scene, linkedToJob: boolean) {
  const { deps, f, op, jobId } = scene;
  const kanbanId = "KB000901";
  await seed(f, (trx) =>
    trx
      .insertInto("kanban")
      .values({
        id: `${f.prefix}-kanban`,
        kanbanId,
        itemId: f.assemblyId,
        locationId: f.locationId,
        quantity: 1,
        replenishmentSystem: "Make",
        jobId: linkedToJob ? jobId : null,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  const confirm = await scannedOperationConfirmation(deps.serviceRole, {
    request: get(`/x/start/${op}?type=Labor&kanban=${kanbanId}&confirm=1`),
    companyId: f.companyId,
    operationId: op
  });
  return confirm.kanbanId;
}

test("a scanned Start's confirm names the kanban card linked to the operation's job", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, FIRST);
  expect(await confirmStartFromCard(scene, true)).toBe("KB000901");
});

test("a scanned Start's confirm names no kanban card the job is not linked to", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, FIRST);
  expect(await confirmStartFromCard(scene, false)).toBeNull();
});

// What the confirm of a Complete link opened from outside Carbon says the
// scan records: it must match what `end` then writes.
const confirmEnd = ({ deps, f, op }: Scene) =>
  scannedCompletion(deps.serviceRole, {
    request: get(`/x/end/${op}?confirm=1`),
    companyId: f.companyId,
    operationId: op
  });

test("a kanban Complete confirm on the last unit of a first operation whose units all exist says it finishes", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, {
    later: false,
    done: [],
    quantity: 1
  });
  expect(await confirmEnd(scene)).toEqual({ quantity: 1, finishes: true });
});

test("a kanban Complete confirm says nothing of what it records when the scan would ask for the unit", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  expect(await confirmEnd(scene)).toBeNull();
});

test("a kanban Complete scan asks for the unit instead of completing one nobody picked", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  const response = await refused(scene, () => end(scene));
  expect(location(response)).toBe(`/x/operation/${scene.op}`);
});

test("a kanban Complete scan completes the unit the screen held", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  await end(scene, `?trackedEntityId=${scene.unit(3)}`);
  expect(scene.posts).toEqual([
    {
      name: "issue",
      as: "system",
      input: {
        type: "jobOperationSerialComplete",
        quantity: 1,
        jobOperationId: scene.op,
        trackedEntityId: scene.unit(3),
        notes: "Generated by QR code"
      }
    }
  ]);
});

test("a kanban Complete scan completes the next unit in order on the first operation", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, FIRST);
  await end(scene);
  expect(scene.posts.map(({ input }) => input.trackedEntityId)).toEqual([
    scene.unit(2)
  ]);
});

for (const type of ["Complete", "Produce"]) {
  test(`a kanban Complete scan skips a serial credited only by a prior ${type}`, async ({
    client,
    company
  }) => {
    const scene = await createScene(client, company, {
      later: false,
      done: []
    });
    const { f, op, unit } = scene;
    await addActivity(f, { type, operationId: op, outputs: [unit(1)] });
    await end(scene);
    expect(scene.posts.map(({ input }) => input.trackedEntityId)).toEqual([
      unit(2)
    ]);
  });
}

test("a kanban Complete scan completes nothing for a unit on hold", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  await hold(scene, 3);
  const query = `?trackedEntityId=${scene.unit(3)}`;
  const response = await refused(scene, () => end(scene, query));
  expect(location(response)).toBe(`/x/operation/${scene.op}${query}`);
});

test("a kanban Complete scan skips a unit on hold for the next unit", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, FIRST);
  await hold(scene, 2);
  await end(scene);
  expect(scene.posts.map(({ input }) => input.trackedEntityId)).toEqual([
    scene.unit(3)
  ]);
});

// The card is gated on Complete; closing the operation is a Finish too.
test("a kanban Complete scan that reaches the target completes the last unit under the Complete gate alone", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, {
    later: false,
    done: [],
    quantity: 1
  });
  await end(scene, `?trackedEntityId=${scene.unit(1)}`);
  expect(scene.posts).toMatchObject([
    {
      name: "issue",
      as: "system",
      input: {
        type: "jobOperationSerialComplete",
        trackedEntityId: scene.unit(1)
      }
    }
  ]);
});

// --- timers -----------------------------------------------------------------

/** The units the timers' activities name. */
const stamped = async (scene: Scene) =>
  (await scene.rows()).outputs.map((output) => output.trackedEntityId);

test("a kanban Start scan starts the timer with no unit on a later operation", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  const { deps, caller, op } = scene;
  const thrown = await startOperationByScan(deps, {
    ...caller,
    request: get(`/x/start/${op}`),
    operationId: op
  }).catch((response: unknown) => response);
  expect(location(thrown)).toContain(`/x/operation/${op}`);
  expect((await scene.rows()).timers).toHaveLength(1);
  // No unit is stamped on the timer: the screen asks for it next.
  expect(await stamped(scene)).toEqual([]);
});

// Batch completion closes and costs only the events tagged with its batch.
test("a kanban Start scan clocks a running batch member on the batch's shared timer", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  const { deps, caller, op } = scene;
  const batchId = `${company.prefix}-batch`;
  await seedBatch(company, async (trx) => {
    const operation = await trx
      .selectFrom("jobOperation")
      .select("processId")
      .where("id", "=", op)
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("jobOperationBatch")
      .values({
        id: batchId,
        processId: operation.processId!,
        locationId: company.locationId,
        readableId: "BATCH-1",
        status: "Active",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({ jobOperationBatchId: batchId })
      .where("id", "=", op)
      .execute();
  });
  const thrown = await startOperationByScan(deps, {
    ...caller,
    request: get(`/x/start/${op}`),
    operationId: op
  }).catch((response: unknown) => response);
  expect(location(thrown)).toContain(`/x/operation/${op}`);
  const timers = await company.db
    .selectFrom("productionEvent")
    .select("jobOperationBatchId")
    .where("companyId", "=", company.companyId)
    .execute();
  expect(timers).toEqual([{ jobOperationBatchId: batchId }]);
});

test("a kanban Start scan starts no timer on a unit on hold", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  const { deps, caller, op, unit } = scene;
  await hold(scene, 2);
  const thrown = await refused(scene, () =>
    startOperationByScan(deps, {
      ...caller,
      request: get(`/x/start/${op}?trackedEntityId=${unit(2)}`),
      operationId: op
    }).catch((response: unknown) => response)
  );
  expect(location(thrown)).toContain(`/x/operation/${op}`);
});

const start = async ({ deps, caller, op }: Scene, fields = {}) => {
  const request = form({
    jobOperationId: op,
    action: "Start",
    type: "Labor",
    ...fields
  });
  return productionEventAction(deps, {
    ...caller,
    request,
    formData: await request.formData()
  });
};

test("Start runs a later operation's timer on no unit when none was picked", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  expect(await toast(await start(scene))).toBe("Started labor");
  expect((await scene.rows()).timers).toHaveLength(1);
  expect(await stamped(scene)).toEqual([]);
  expect(scene.numbered).toEqual([]);
});

test("Start runs a first operation's timer on the next open unit, not the finished one shown", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, FIRST);
  const { unit } = scene;
  const response = await start(scene, { trackedEntityId: unit(1) });
  expect(await toast(response)).toMatch(/on the next open unit/);
  expect(await stamped(scene)).toEqual([unit(2)]);
  expect(scene.numbered).toEqual([unit(2)]);
});

test("Start on a unit leaves no timer when its unit's activity cannot be written", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, FIRST);
  const activities = () =>
    company.db
      .selectFrom("trackedActivity")
      .select("id")
      .where("companyId", "=", company.companyId)
      .where("sourceDocument", "=", "Production Event")
      .execute();
  // The third write of the Start fails: the event and the activity roll back with it.
  await refused(scene, () =>
    withRefusedWrites(company.db, "trackedActivityOutput", sql`true`, () =>
      start(scene, { trackedEntityId: scene.unit(2) })
    )
  );
  expect(await activities()).toEqual([]);
});

test("Start runs no timer on a unit of another job", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  const response = await refused(scene, () =>
    start(scene, { trackedEntityId: "another-jobs-unit" })
  );
  expect(await toast(response)).toMatch(/not part of this job/);
});

// The route's gate is the timer's only page check: the shared timer trusts it.
test("the event route runs no timer for an operator who cannot create jobs", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, FIRST);
  const viewer = await employeeSession(company, [
    { module: "Production", page: "production.jobs", level: "View" }
  ]);
  const url = new URL("/x/event", "http://mes.test");
  const body = new FormData();
  body.set("jobOperationId", scene.op);
  body.set("action", "Start");
  body.set("type", "Labor");
  const refusal = await callRoute(
    eventRoute,
    new Request(url, {
      method: "POST",
      headers: {
        ...viewer.headers,
        Referer: `http://mes.test/x/operation/${scene.op}`
      },
      body
    })
  ).catch((thrown: unknown) => thrown);
  // Back on the operation screen, not home or the sign-in page.
  expect((refusal as Response).status).toBe(302);
  expect(location(refusal)).toBe(`/x/operation/${scene.op}`);
  expect((await scene.rows()).timers).toEqual([]);
});

test("Start runs on no unit, and says so, when every unit is done", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, {
    later: false,
    done: [1, 2, 3]
  });
  const response = await start(scene, { trackedEntityId: scene.unit(1) });
  expect(await toast(response)).toMatch(/with no unit/);
  expect((await scene.rows()).timers).toHaveLength(1);
  expect(await stamped(scene)).toEqual([]);
});

// --- Log completed (complete route) -----------------------------------------

const complete = (
  { deps, caller, op }: Scene,
  fields: Record<string, string>
) =>
  completeOperationQuantity(deps, {
    ...caller,
    request: form({ jobOperationId: op, quantity: "1", ...fields })
  });

test("Complete refuses a serial completion that names no unit", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  const response = await refused(scene, () =>
    complete(scene, { trackingType: "Serial" })
  );
  expect(await toast(response)).toBe(SELECT_UNIT_FIRST);
});

test("Complete refuses the empty serial from a stale form even with one eligible sibling", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, FIRST);
  await hold(scene, 2);
  const response = await refused(scene, () =>
    complete(scene, { trackingType: "Serial", trackedEntityId: "" })
  );
  expect(await toast(response)).toBe(SELECT_UNIT_FIRST);
});

test("Complete refuses a unit on hold for an open quality issue", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  await hold(scene, 2);
  const response = await refused(scene, () =>
    complete(scene, { trackedEntityId: scene.unit(2) })
  );
  expect(await toast(response)).toContain("NCR-2");
});

for (const disposition of ["Scrap", "Return to Supplier"] as const) {
  test(`Complete refuses a serial dispositioned ${disposition}`, async ({
    client,
    company
  }) => {
    const scene = await createScene(client, company, LATER);
    await dispositioned(scene, 2, disposition);
    const response = await refused(scene, () =>
      complete(scene, { trackedEntityId: scene.unit(2) })
    );
    expect(await toast(response)).toContain(disposition);
  });
}

test("Complete refuses a unit already complete here", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  const response = await refused(scene, () =>
    complete(scene, { trackedEntityId: scene.unit(1) })
  );
  expect(await toast(response)).toMatch(/already complete/);
});

test("Complete posts the named unit, whatever the form says about tracking", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  await complete(scene, { trackedEntityId: scene.unit(2) });
  expect(scene.posts).toMatchObject([
    {
      name: "issue",
      as: "system",
      input: {
        type: "jobOperationSerialComplete",
        trackedEntityId: scene.unit(2)
      }
    }
  ]);
});

// --- Scrap (scrap route) ----------------------------------------------------

// No scrap approval rule: the posting runs as it does without one.
const postWithoutApproval = (async ({ post: postScrap }) => {
  const posted = await postScrap();
  return posted.error
    ? { status: "refused", message: posted.error.message, error: posted.error }
    : { status: "posted", data: posted.data };
}) as typeof postScrapWithApproval;

const scrap = ({ deps, caller, op }: Scene, fields = {}) =>
  scrapOperationQuantity(
    { ...deps, postWithApproval: postWithoutApproval },
    {
      ...caller,
      sessionUserId: caller.userId,
      request: form({
        jobOperationId: op,
        quantity: "1",
        scrapReasonId: "reason",
        ...fields
      })
    }
  );

test("Scrap scraps only a named open unit", async ({ client, company }) => {
  const scene = await createScene(client, company, LATER);
  await refused(scene, () => scrap(scene));
  await refused(scene, () => scrap(scene, { trackedEntityId: scene.unit(1) }));
  await scrap(scene, { trackedEntityId: scene.unit(3) });
  expect(scene.posts).toMatchObject([
    {
      name: "issue",
      as: "caller",
      input: { type: "jobOperationScrap", trackedEntityId: scene.unit(3) }
    }
  ]);
});

// --- step records -----------------------------------------------------------

const record = ({ deps, caller, stepId }: Scene, fields = {}) =>
  recordStep(deps, {
    ...caller,
    request: form({ jobOperationStepId: stepId, value: "ok", ...fields })
  });
const recorded = async (scene: Scene) =>
  (await scene.rows()).records.map(({ index }) => index);

test("a step of a later operation is recorded for the named unit, never by index alone", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  await refused(scene, () => record(scene, { index: "0" }));
  await record(scene, { index: "0", trackedEntityId: scene.unit(3) });
  expect(await recorded(scene)).toEqual([2]);
});

test("an older tablet's step is recorded by its index on the first operation", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, FIRST);
  await record(scene, { index: "1" });
  expect(await recorded(scene)).toEqual([1]);
});

const completeAll = ({ deps, caller, op }: Scene, fields = {}) =>
  completeAllSteps(deps, {
    ...caller,
    request: form({ operationId: op, ...fields })
  });

test("Complete all steps records for the held open unit only", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  const unheld = await refused(scene, () => completeAll(scene, { index: "1" }));
  expect(await toast(unheld)).toBe(SELECT_UNIT_FIRST);
  await refused(scene, () =>
    completeAll(scene, { index: "0", trackedEntityId: scene.unit(1) })
  );
  await completeAll(scene, { index: "0", trackedEntityId: scene.unit(3) });
  expect(await recorded(scene)).toEqual([2]);
});

// --- scans ------------------------------------------------------------------

test("an item sticker scan issues nothing and asks for the unit", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  const { caller, op, f, deps } = scene;
  const answer = await refused(scene, () =>
    issueScannedItem(caller, { jobOperationId: op, itemId: f.partId }, deps)
  );
  expect(answer).toEqual({
    success: false,
    message: SELECT_UNIT_FIRST,
    pickUnit: true
  });
});

test("a batch sticker scan reports a failed stock read and issues nothing", async ({
  client,
  company,
  transaction
}) => {
  const scene = await createScene(client, company, LATER);
  await company.db
    .updateTable("jobMaterial")
    .set({ requiresBatchTracking: true, requiresSerialTracking: false })
    .where("companyId", "=", company.companyId)
    .where("id", "=", scene.materialId)
    .executeTakeFirstOrThrow();
  // Only the stock reader uses this transaction. The job and its unit still load.
  await sql`SET LOCAL search_path = pg_catalog`.execute(transaction.db);
  const answer = await refused(scene, () =>
    issueScannedItem(
      scene.caller,
      {
        jobOperationId: scene.op,
        itemId: company.partId,
        parentTrackedEntityId: scene.unit(2)
      },
      { ...scene.deps, db: () => transaction.db }
    )
  );
  expect(answer).toEqual({
    success: false,
    message: "Failed to read the lots in stock"
  });
});

const claim = (scene: Scene, parent: string, heldUnitId: string | null) =>
  issueTravelerUnit(
    scene.deps.serviceRole,
    {
      ...scene.caller,
      trackedEntityId: "part",
      claim: {
        operationId: scene.op,
        parentTrackedEntityId: parent,
        materialId: scene.materialId
      },
      heldUnitId
    },
    scene.deps.post
  );

test("a traveler scan issues into no unit the operator did not hold", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  expect(await refused(scene, () => claim(scene, scene.unit(3), null))).toEqual(
    {
      error: SELECT_UNIT_FIRST,
      retryable: false,
      pickUnit: true
    }
  );
});

test("a traveler scan issues into no unit already credited at its operation", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  const { f, op, unit } = scene;
  await addActivity(f, {
    type: "Produce",
    operationId: op,
    outputs: [unit(3)]
  });
  const answer = await refused(scene, () => claim(scene, unit(3), unit(3)));
  expect(answer.error).toMatch(/already complete/i);
});

// --- Unconsume (unconsume route) --------------------------------------------

test("Unconsume gives back only what a unit of the operation consumed, from a finished unit too", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  const { f, caller, deps, unit, materialId } = scene;
  const part = (key: string) => `${f.prefix}-part-${key}`;
  const stranger = part("stranger");
  await seed(f, async (trx) => {
    await trx
      .insertInto("trackedEntity")
      .values(
        [part("1"), part("2"), stranger].map((id) => ({
          id,
          readableId: id,
          quantity: 1,
          status: "Consumed" as const,
          sourceDocument: "Item",
          sourceDocumentId: f.partId,
          itemId: f.partId,
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  for (const [input, output] of [
    [part("1"), unit(1)],
    // A unit that is not this operation's.
    [part("2"), stranger]
  ] as const) {
    await addActivity(f, {
      type: "Consume",
      inputs: [input],
      outputs: [output]
    });
  }
  const unconsume = (parentTrackedEntityId: string, child: string) =>
    unconsumeFromUnit(
      caller,
      {
        materialId,
        parentTrackedEntityId,
        children: [{ trackedEntityId: child, quantity: 1 }]
      },
      deps
    );
  for (const [parent, child] of [
    [unit(2), part("1")],
    [stranger, part("2")]
  ] as const) {
    expect(await refused(scene, () => unconsume(parent, child))).toMatchObject({
      data: { success: false },
      init: { status: 400 }
    });
  }
  await unconsume(unit(1), part("1"));
  expect(scene.posts).toMatchObject([
    {
      name: "issue",
      as: "caller",
      input: {
        type: "unconsumeTrackedEntities",
        parentTrackedEntityId: unit(1)
      }
    }
  ]);
});

// --- Finish -----------------------------------------------------------------

/** A timer on the operation, stopped unless it is running. */
async function addTimer(
  { f, op }: Scene,
  key: string,
  over: { running?: boolean; postedToGL?: boolean } = {}
) {
  const id = `${f.prefix}-${key}`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("productionEvent")
      .values({
        id,
        jobOperationId: op,
        type: "Labor",
        startTime: "2026-01-01T08:00:00Z",
        endTime: over.running ? null : "2026-01-01T09:00:00Z",
        postedToGL: over.postedToGL ?? false,
        employeeId: USER,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return id;
}

const operationStatus = async ({ f, op }: Scene) =>
  (
    await f.db
      .selectFrom("jobOperation")
      .select("status")
      .where("id", "=", op)
      .executeTakeFirstOrThrow()
  ).status;

test("Finish posts the unposted timers, the running one it stops too, and returns the picked remainders, as the system", async ({
  client,
  company
}) => {
  const scene = await createScene(client, company, LATER);
  const { f, op, jobId, deps } = scene;
  const stopped = await addTimer(scene, "stopped");
  const running = await addTimer(scene, "running", { running: true });
  await addTimer(scene, "posted", { postedToGL: true });
  const args = { jobOperationId: op, companyId: f.companyId, userId: USER };
  expect((await finishJobOperation(deps, args)).error).toBeNull();

  expect(await operationStatus(scene)).toBe("Done");
  const postings = await vi.waitUntil(
    async () => {
      const found = erp.sentFor(f.companyId);
      return found.length >= 3 && found;
    },
    { timeout: 10_000 }
  );
  expect(postings.map(({ name, input }) => ({ name, input }))).toEqual(
    expect.arrayContaining([
      {
        name: "post-picking",
        input: { type: "returnOperationRemainders", ...args }
      },
      {
        name: "post-production-event",
        input: { productionEventId: stopped }
      },
      {
        name: "post-production-event",
        input: { productionEventId: running }
      }
    ])
  );
  expect(postings).toHaveLength(3);
  for (const { caller } of postings) {
    expect(caller).toMatchObject({
      companyId: f.companyId,
      userId: USER,
      mode: "system"
    });
  }
  expect(receivedEvents({ companyId: f.companyId })).toMatchObject([
    {
      name: "carbon/workflow-moment.raised",
      data: {
        moment: "production.jobOperationCompleted",
        outputs: {
          job: { id: jobId },
          jobOperation: { id: op },
          completedBy: { id: USER }
        },
        actorId: USER
      }
    }
  ]);
});

test("Finish refuses another company's operation and does nothing", async ({
  client,
  company,
  otherCompany
}) => {
  const scene = await createScene(client, company, LATER);
  const { op, deps } = scene;
  await addTimer(scene, "timer");
  const before = await operationStatus(scene);
  const finished = await finishJobOperation(deps, {
    jobOperationId: op,
    companyId: otherCompany.companyId,
    userId: USER
  });
  expect(finished).toMatchObject({ status: 404 });
  expect(await operationStatus(scene)).toBe(before);
  expect(erp.sentFor(otherCompany.companyId)).toEqual([]);
  expect(receivedEvents({ companyId: otherCompany.companyId })).toEqual([]);
});
