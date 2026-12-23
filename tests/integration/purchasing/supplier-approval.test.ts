// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// A supplier under the company's supplier approval rule. Asking and deciding
// notify the other side, but a notification that cannot be queued changes
// nothing: the supplier still moves.

import { type Db, testId } from "@tests/helpers/database";
import {
  receivedEvents,
  refusingEvents
} from "@tests/helpers/inngest-receiver";
import { type Buyer, createBuyer } from "@tests/helpers/purchasing";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";

// Approval rules are a feature of the enterprise edition this file runs:
// the module is imported after the edition is set.
const purchasing = await import("~/modules/purchasing/purchasing.server");

/** An Active supplier under a supplier rule with one approver, and a buyer
 *  who asks. */
async function supplierUnderRule(db: Db) {
  const f = await createBuyer(db);
  const requester = `${f.companyId}-requester`;
  // A real person: they have the identity group that a rule's list is read through.
  const approver = `${f.companyId}-approver`;
  await sql`
    INSERT INTO "user" (id, email, "firstName", "lastName")
    VALUES (${requester}, ${`${testId()}@example.test`}, 'Bea', 'Buyer'),
      (${approver}, ${`${testId()}@example.test`}, 'Ana', 'Approver')
  `.execute(db);
  await sql`
    UPDATE "supplier" SET "supplierStatus" = 'Active'
    WHERE id = ${f.ids.supplier} AND "companyId" = ${f.companyId}
  `.execute(db);
  await sql`
    INSERT INTO "approvalRule" ("documentType", "approverGroupIds", "lowerBoundAmount",
      "companyId", "createdBy")
    VALUES ('supplier', ARRAY[${approver}]::text[], 0, ${f.companyId}, 'system')
  `.execute(db);
  return { ...f, requester, approver };
}

type Supplier = Awaited<ReturnType<typeof supplierUnderRule>>;

const ask = (f: Supplier) =>
  purchasing.requestSupplierApproval(f.contextAs(f.requester), {
    supplierId: f.ids.supplier
  });

const statusOf = async (f: Buyer) =>
  (
    await f.db
      .selectFrom("supplier")
      .select("supplierStatus")
      .where("id", "=", f.ids.supplier)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow()
  ).supplierStatus;

const requestsOf = (f: Supplier) =>
  f.db
    .selectFrom("approvalRequest")
    .select(["id", "status", "requestedBy"])
    .where("documentType", "=", "supplier")
    .where("documentId", "=", f.ids.supplier)
    .where("companyId", "=", f.companyId)
    .execute();

const notificationsOf = (f: Supplier) =>
  receivedEvents({ companyId: f.companyId, documentId: f.ids.supplier }).map(
    (event) => ({ event: event.data.event, recipient: event.data.recipient })
  );

describe("asking approval for a supplier", () => {
  test("sets it Pending and notifies the rule's approver", async ({ db }) => {
    const f = await supplierUnderRule(db);

    const result = await ask(f);

    expect(result).toBeOk({ supplierId: f.ids.supplier });
    expect(await statusOf(f)).toBe("Pending");
    expect(await requestsOf(f)).toEqual([
      { id: expect.any(String), status: "Pending", requestedBy: f.requester }
    ]);
    expect(notificationsOf(f)).toEqual([
      {
        event: "approval-requested",
        recipient: { type: "users", userIds: [f.approver] }
      }
    ]);
  });

  test("still sets it Pending when the approver cannot be notified", async ({
    db
  }) => {
    const f = await supplierUnderRule(db);

    const result = await refusingEvents({ companyId: f.companyId }, () =>
      ask(f)
    );

    expect(result).toBeOk({ supplierId: f.ids.supplier });
    expect(await statusOf(f)).toBe("Pending");
    expect((await requestsOf(f)).map((request) => request.status)).toEqual([
      "Pending"
    ]);
    expect(notificationsOf(f)).toEqual([]);
  });
});

describe("approving a supplier", () => {
  async function asked(db: Db) {
    const f = await supplierUnderRule(db);
    expect(await ask(f)).toBeOk();
    const [request] = await requestsOf(f);
    const approve = () =>
      purchasing.decideSupplierApproval(f.contextAs(f.approver), {
        supplierId: f.ids.supplier,
        approvalRequestId: request!.id,
        decision: "Approved"
      });
    return { f, approve };
  }

  const decisionsOf = (f: Supplier) =>
    notificationsOf(f).filter(
      (notification) => notification.event !== "approval-requested"
    );

  test("sets it Active and tells the buyer who asked", async ({ db }) => {
    const { f, approve } = await asked(db);

    const result = await approve();

    expect(result).toBeOk({
      supplierId: f.ids.supplier,
      decision: "Approved"
    });
    expect(await statusOf(f)).toBe("Active");
    expect((await requestsOf(f)).map((request) => request.status)).toEqual([
      "Approved"
    ]);
    expect(decisionsOf(f)).toEqual([
      {
        event: "approval-approved",
        recipient: { type: "user", userId: f.requester }
      }
    ]);
  });

  test("still sets it Active when the buyer cannot be told", async ({ db }) => {
    const { f, approve } = await asked(db);

    const result = await refusingEvents({ companyId: f.companyId }, approve);

    expect(result).toBeOk({
      supplierId: f.ids.supplier,
      decision: "Approved"
    });
    expect(await statusOf(f)).toBe("Active");
    expect((await requestsOf(f)).map((request) => request.status)).toEqual([
      "Approved"
    ]);
    expect(decisionsOf(f)).toEqual([]);
  });
});
