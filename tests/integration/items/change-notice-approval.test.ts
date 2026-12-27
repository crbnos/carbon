// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

//
import { NotificationEvent } from "@packages/notifications/src";
import type { TwoCompanies } from "@tests/helpers/callers";
import { type Company, USER, seedBatch } from "@tests/helpers/company";
import {
  receivedEvents,
  refusingEvents
} from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import * as items from "~/modules/items/items.server";

/** A change notice in a company whose rule gates its implementation. */
async function gatedNotice(
  company: Company,
  status: "Engineering Complete" | "Implementation"
) {
  const id = `${company.prefix}-ECO`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("approvalRule")
      .values({
        documentType: "changeOrder",
        approverGroupIds: [USER],
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("changeOrder")
      .values({
        id,
        changeOrderId: id,
        name: "Notice",
        status,
        openDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return {
    id,
    state: async () => ({
      notice: await company.db
        .selectFrom("changeOrder")
        .select("status")
        .where("id", "=", id)
        .executeTakeFirstOrThrow(),
      requests: await company.db
        .selectFrom("approvalRequest")
        .select(["documentId", "status"])
        .where("companyId", "=", company.companyId)
        .execute()
    })
  };
}

describe("a change notice an approval rule gates", () => {
  test("is submitted instead of moved, once", async ({ as, company }) => {
    const { id, state } = await gatedNotice(company, "Engineering Complete");
    const advance = () =>
      items.setChangeNoticeStatus(
        as.employee({ "parts.changeNotices": "all" }),
        { id, fromStatus: "Engineering Complete", status: "Implementation" }
      );
    const waiting = {
      notice: { status: "Engineering Complete" },
      requests: [{ documentId: id, status: "Pending" }]
    };

    const submitted = await advance();
    expect(submitted.unwrap()).toMatchObject({ approvalRequested: true });
    expect(await state()).toEqual(waiting);

    const again = await advance();
    expect(again).toBeRefused({ category: "conflict" });
    expect(await state()).toEqual(waiting);
  });

  test("opens no request once it has moved on", async ({ as, company }) => {
    const { id, state } = await gatedNotice(company, "Implementation");

    const result = await items.setChangeNoticeStatus(as.system(), {
      id,
      fromStatus: "Engineering Complete",
      status: "Implementation"
    });

    expect(result).toBeRefused({ category: "conflict" });
    expect(await state()).toEqual({
      notice: { status: "Implementation" },
      requests: []
    });
  });
});

describe("a change notice's approval decision", () => {
  const NOTICES = { "parts.changeNotices": "all" } as const;

  /** A gated notice an engineer submitted, waiting on its approver (`USER`). */
  async function submitted(company: Company, as: TwoCompanies["as"]) {
    const notice = await gatedNotice(company, "Engineering Complete");
    const engineer = `${company.prefix}-engineer`;
    await seedBatch(company, (trx) =>
      trx
        .insertInto("user")
        .values({
          id: engineer,
          email: `${engineer}@acme.com`,
          firstName: "Eve",
          lastName: "Engineer"
        })
        .execute()
    );
    const submit = await items.setChangeNoticeStatus(
      as.employee(NOTICES, { userId: engineer }),
      {
        id: notice.id,
        fromStatus: "Engineering Complete",
        status: "Implementation"
      }
    );
    expect(submit.unwrap()).toMatchObject({ approvalRequested: true });
    const request = await company.db
      .selectFrom("approvalRequest")
      .select("id")
      .where("documentId", "=", notice.id)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    return {
      ...notice,
      engineer,
      decide: (decision: "Approved" | "Rejected") =>
        items.decideChangeNoticeApproval(as.employee(NOTICES), {
          changeNoticeId: notice.id,
          approvalRequestId: request.id,
          decision
        })
    };
  }

  // The engineer is told after the decision commits: telling them is best effort.
  test("moves it to Implementation when approved, even when the engineer who asked cannot be told", async ({
    as,
    company
  }) => {
    const { id, state, decide } = await submitted(company, as);

    const result = await refusingEvents({ companyId: company.companyId }, () =>
      decide("Approved")
    );

    expect(result).toBeOk({ changeNoticeId: id, decision: "Approved" });
    expect(await state()).toEqual({
      notice: { status: "Implementation" },
      requests: [{ documentId: id, status: "Approved" }]
    });
  });

  test("leaves it in Engineering Complete when rejected, and tells the engineer who asked", async ({
    as,
    company
  }) => {
    const { id, state, decide, engineer } = await submitted(company, as);

    const result = await decide("Rejected");

    expect(result).toBeOk({ changeNoticeId: id, decision: "Rejected" });
    expect(await state()).toEqual({
      notice: { status: "Engineering Complete" },
      requests: [{ documentId: id, status: "Rejected" }]
    });
    expect(
      receivedEvents({ companyId: company.companyId, documentId: id })
    ).toContainEqual({
      name: "carbon/notify",
      data: expect.objectContaining({
        event: NotificationEvent.ApprovalRejected,
        recipient: { type: "user", userId: engineer }
      })
    });
  });
});
