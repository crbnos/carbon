// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCompanyTimeZone } from "@carbon/database";
import {
  journalPostingStatus,
  readAccountingCutoverDate,
  readPostingContext
} from "@carbon/database/journal-posting-status";
import { single } from "@carbon/database/rows";
import {
  insertCompany,
  newCompany,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";

describe("readPostingContext", () => {
  test("reads in one statement what a posting read one query at a time", async ({
    company
  }) => {
    const { db, companyId, groupId, prefix } = company;
    await seedBatch(company, (trx) =>
      trx
        .insertInto("dimension")
        .values(
          (
            [
              ["item", "Item", true],
              ["location", "Location", false],
              ["customer", "Customer", true]
            ] as const
          ).map(([key, entityType, active]) => ({
            id: `${prefix}-dimension-${key}`,
            name: key,
            entityType,
            active,
            companyGroupId: groupId,
            createdBy: USER
          }))
        )
        .execute()
    );

    const context = await readPostingContext(db, companyId, [
      "Item",
      "Location"
    ]);

    expect(context).toEqual({
      timeZone: await getCompanyTimeZone(db, companyId),
      cutoverDate: await readAccountingCutoverDate(db, companyId),
      postingStatus: await journalPostingStatus(db, companyId),
      companyGroupId: groupId,
      accountDefaults: (await single(db, "accountDefault", { companyId })).data,
      dimensions: [{ id: `${prefix}-dimension-item`, entityType: "Item" }]
    });
  });

  test("holds the company's settings FOR SHARE until its transaction ends", async ({
    company,
    connect
  }) => {
    const [holder, waiter] = await Promise.all([connect(), connect()]);
    const [holderPid, waiterPid] = await Promise.all([
      backendPid(holder),
      backendPid(waiter)
    ]);
    let read!: () => void;
    const hasRead = new Promise<void>((resolve) => (read = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const holding = holder.transaction().execute(async (trx) => {
      await readPostingContext(trx, company.companyId, ["Item"]);
      read();
      await released;
    });
    // A failed read ends `holding` first: the test fails instead of waiting.
    await Promise.race([hasRead, holding]);

    const updating =
      sql`SELECT 1 FROM "companySettings" WHERE "id" = ${company.companyId} FOR UPDATE`.execute(
        waiter
      );
    void updating.catch(() => undefined);
    // Released whatever happens, or the open transaction holds the test's
    // connections past its end.
    try {
      await waitUntilBlocked(company.db, holderPid, waiterPid);
    } finally {
      release();
      await Promise.allSettled([holding, updating]);
    }
    await Promise.all([holding, updating]);
  });

  test("refuses a company with no account defaults", async ({ db }) => {
    const company = newCompany();
    await seedBatch({ db }, (trx) => insertCompany(trx, company));

    await expect(
      readPostingContext(db, company.companyId, ["Item"])
    ).rejects.toThrow("Error getting account defaults");
  });
});
