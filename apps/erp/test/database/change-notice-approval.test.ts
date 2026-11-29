// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @edition enterprise
// Runs against the local database and PostgREST; skipped without them.

import { describe, expect } from "vitest";
import * as items from "~/modules/items/items.server";
import { type Fixture, seed, USER } from "./fixtures/always-post";
import { twoCompanyTest } from "./two-companies";

/** A change notice in a company whose rule gates its implementation. */
async function gatedNotice(
  f: Fixture,
  status: "Engineering Complete" | "Implementation"
) {
  const id = `${f.prefix}-ECO`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("approvalRule")
      .values({
        documentType: "changeOrder",
        defaultApproverId: USER,
        companyId: f.companyId,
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
        openDate: f.today,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return {
    id,
    state: async () => ({
      notice: await f.db
        .selectFrom("changeOrder")
        .select("status")
        .where("id", "=", id)
        .executeTakeFirstOrThrow(),
      requests: await f.db
        .selectFrom("approvalRequest")
        .select(["documentId", "status"])
        .where("companyId", "=", f.companyId)
        .execute()
    })
  };
}

describe("a change notice an approval rule gates", () => {
  twoCompanyTest("is submitted instead of moved, once", async ({ ours, as }) => {
    const { id, state } = await gatedNotice(ours, "Engineering Complete");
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
    expect(submitted.data).toMatchObject({ approvalRequested: true });
    expect(await state()).toEqual(waiting);

    const again = await advance();
    expect(again.error?.category).toBe("conflict");
    expect(await state()).toEqual(waiting);
  });

  twoCompanyTest("opens no request once it has moved on", async ({ ours, as }) => {
    const { id, state } = await gatedNotice(ours, "Implementation");

    const result = await items.setChangeNoticeStatus(as.system(), {
      id,
      fromStatus: "Engineering Complete",
      status: "Implementation"
    });

    expect(result.error?.category).toBe("conflict");
    expect(await state()).toEqual({
      notice: { status: "Implementation" },
      requests: []
    });
  });
});
