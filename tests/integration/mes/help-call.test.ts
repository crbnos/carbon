// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  createHelpCall,
  HELP_CALL_NOT_FOUND,
  moveHelpCall
} from "@carbon/database/help-call";
import {
  type Company,
  createJob,
  createWorkCenter,
  seed,
  USER
} from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";

const AT = "2026-12-10T08:00:00.000Z";

/** A Call reason, a Material reason and an inactive one; the first notifies
 *  a group that holds `member`. `outsider` is in no group. */
async function helpCallSetup(company: Company) {
  const id = (key: string) => `${company.prefix}-${key}`;
  const member = id("member");
  const outsider = id("outsider");
  await seed(company, async (trx) => {
    await trx
      .insertInto("user")
      .values(
        [member, outsider].map((userId, i) => ({
          id: userId,
          email: `${userId}@example.com`,
          firstName: i === 0 ? "Sam" : "Ola",
          lastName: "Floor"
        }))
      )
      .execute();
    await trx
      .insertInto("group")
      .values({ id: id("leads"), name: "Leads", companyId: company.companyId })
      .execute();
    await trx
      .insertInto("membership")
      .values({ groupId: id("leads"), memberUserId: member })
      .execute();
    await trx
      .insertInto("helpCallReason")
      .values(
        [
          {
            id: id("call"),
            name: "Need a supervisor",
            action: "Call" as const,
            notifyGroupIds: [id("leads")],
            sortOrder: 1
          },
          { id: id("other"), name: "Don't know what to do", sortOrder: 2 },
          {
            id: id("tool"),
            name: "Need a tool",
            action: "Material" as const,
            sortOrder: 3
          },
          { id: id("off"), name: "Retired", active: false, sortOrder: 4 }
        ].map((reason) => ({
          ...reason,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  const workCenterId = await createWorkCenter(company);
  const call = (
    over: Partial<Parameters<typeof createHelpCall>[1]> = {},
    db = company.db
  ) =>
    createHelpCall(db, {
      companyId: company.companyId,
      userId: USER,
      reasonId: id("call"),
      locationId: company.locationId,
      workCenterId,
      ...over
    });
  const move = (
    helpCallId: string,
    to: "Acknowledged" | "Resolved" | "Cancelled",
    over: { userId?: string; canEdit?: boolean } = {},
    db = company.db
  ) =>
    moveHelpCall(db, {
      companyId: company.companyId,
      userId: over.userId ?? USER,
      helpCallId,
      to,
      canEdit: over.canEdit ?? true,
      at: AT
    });
  const rows = () =>
    company.db
      .selectFrom("helpCall")
      .selectAll()
      .where("companyId", "=", company.companyId)
      .orderBy("createdAt")
      .orderBy("id")
      .execute();
  return { id, member, outsider, workCenterId, call, move, rows };
}

const idOf = (result: {
  data: { id: string } | null;
  error: string | null;
}) => {
  expect(result.error).toBeNull();
  return result.data!.id;
};

// The worker's connection runs one statement at a time, so the second tap
// takes a connection of its own.
test("two taps at once for one reason and station make one call, and both get its id", async ({
  company,
  connect
}) => {
  const { call, rows } = await helpCallSetup(company);
  const other = await connect();
  const [first, second] = await Promise.all([call(), call({}, other)]);
  const all = await rows();

  expect(all).toHaveLength(1);
  expect([first.data, second.data].map((d) => d?.id)).toEqual([
    all[0]!.id,
    all[0]!.id
  ]);
  expect([first.data?.created, second.data?.created].sort()).toEqual([
    false,
    true
  ]);
});

test("a second call with no work center is the same call", async ({
  company
}) => {
  const { call, id, rows } = await helpCallSetup(company);
  const first = idOf(await call({ workCenterId: null }));
  expect(await call({ workCenterId: null })).toEqual({
    data: { id: first, created: false, notifyGroupIds: [id("leads")] },
    error: null
  });
  expect(await rows()).toHaveLength(1);
});

test("a call for another reason is a second call", async ({ company }) => {
  const { call, id, rows } = await helpCallSetup(company);
  await call();
  expect((await call({ reasonId: id("other") })).data?.created).toBe(true);
  expect(await rows()).toHaveLength(2);
});

test("after a call is resolved, the same tap raises a new one", async ({
  company
}) => {
  const { call, move, rows } = await helpCallSetup(company);
  const first = idOf(await call());
  idOf(await move(first, "Resolved"));
  const second = await call();
  expect(second.data?.created).toBe(true);
  expect(second.data?.id).not.toBe(first);
  expect((await rows()).map((r) => r.status)).toEqual(["Resolved", "Open"]);
});

test("a forwarding, an inactive and another company's reason raise no call", async ({
  company,
  otherCompany
}) => {
  const { call, id, rows } = await helpCallSetup(company);
  const foreign = await helpCallSetup(otherCompany);
  expect([
    await call({ reasonId: id("tool") }),
    await call({ reasonId: id("off") }),
    await call({ reasonId: foreign.id("call") })
  ]).toEqual([
    { data: null, error: "This reason opens another form" },
    { data: null, error: "This reason is not active" },
    { data: null, error: "Reason not found" }
  ]);
  expect(await rows()).toEqual([]);
});

test("a call from an operation is placed at the operation's work center and location", async ({
  company
}) => {
  const { call, workCenterId, rows } = await helpCallSetup(company);
  const job = await createJob(company, "help");
  await company.db
    .updateTable("jobOperation")
    .set({ workCenterId })
    .where("id", "=", job.operationId)
    .where("companyId", "=", company.companyId)
    .execute();

  await call({
    jobOperationId: job.operationId,
    workCenterId: null,
    locationId: company.otherLocationId
  });
  const [row] = await rows();
  expect({
    workCenterId: row!.workCenterId,
    locationId: row!.locationId,
    jobOperationId: row!.jobOperationId
  }).toEqual({
    workCenterId,
    locationId: company.locationId,
    jobOperationId: job.operationId
  });
});

test("two responders acknowledge at once: one moves the call, the other is told who came first", async ({
  company,
  connect
}) => {
  const { call, move, member, rows } = await helpCallSetup(company);
  const helpCallId = idOf(await call());
  const other = await connect();
  const results = await Promise.all([
    move(helpCallId, "Acknowledged"),
    move(helpCallId, "Acknowledged", { userId: member }, other)
  ]);
  const [row] = await rows();

  expect(results.filter((r) => r.data).length).toBe(1);
  const refusal = results.find((r) => r.error)!.error;
  expect(refusal).toMatch(/ already acknowledged it$/);
  expect(row!.status).toBe("Acknowledged");
});

test("a notify group member acknowledges without edit rights; anyone else is refused", async ({
  company
}) => {
  const { call, move, member, outsider, rows } = await helpCallSetup(company);
  const helpCallId = idOf(await call());

  expect(
    await move(helpCallId, "Acknowledged", { userId: outsider, canEdit: false })
  ).toEqual({ data: null, error: "You are not a responder for this reason" });
  expect((await rows())[0]!.status).toBe("Open");

  idOf(
    await move(helpCallId, "Acknowledged", { userId: member, canEdit: false })
  );
  expect((await rows())[0]!.acknowledgedBy).toBe(member);
});

test("a call resolved straight from Open is acknowledged at the same moment", async ({
  company
}) => {
  const { call, move, rows } = await helpCallSetup(company);
  idOf(await move(idOf(await call()), "Resolved"));
  const [row] = await rows();
  expect(row!.acknowledgedAt).toEqual(row!.resolvedAt);
  expect(row!.acknowledgedBy).toBe(USER);
});

test("only the caller cancels a call; to anyone else it is not there", async ({
  company
}) => {
  const { call, move, member } = await helpCallSetup(company);
  const helpCallId = idOf(await call());
  expect(await move(helpCallId, "Cancelled", { userId: member })).toEqual({
    data: null,
    error: HELP_CALL_NOT_FOUND
  });
  expect(idOf(await move(helpCallId, "Cancelled"))).toBe(helpCallId);
});

// The sheet offers Cancel on an acknowledged call: the operator may fix it
// before the responder arrives.
test("a caller cancels a call a responder already acknowledged, and it keeps who acknowledged it", async ({
  company
}) => {
  const { call, move, member, rows } = await helpCallSetup(company);
  const helpCallId = idOf(await call());
  idOf(await move(helpCallId, "Acknowledged", { userId: member }));
  expect(idOf(await move(helpCallId, "Cancelled"))).toBe(helpCallId);
  const [row] = await rows();
  expect([row!.status, row!.acknowledgedBy, row!.resolvedAt]).toEqual([
    "Cancelled",
    member,
    null
  ]);
});

test("a cancelled call cannot be resolved", async ({ company }) => {
  const { call, move } = await helpCallSetup(company);
  const helpCallId = idOf(await call());
  idOf(await move(helpCallId, "Cancelled"));
  expect(await move(helpCallId, "Resolved")).toEqual({
    data: null,
    error: "A Cancelled help call is final: it cannot move to Resolved."
  });
});
