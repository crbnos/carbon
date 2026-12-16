// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// A parked journal names the accounts it needs mapped, and the mapping tab
// offers them. An account outside the company's group cannot be mapped by it:
// offering one only led to a save that refused it.

import { getAccountsBlockingSync } from "@carbon/ee/accounting";
import { insertCompany, newCompany, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";

test("an account another company's group owns is never listed as blocking sync", async ({
  client,
  db
}) => {
  const mine = newCompany<"Sales">();
  const theirs = newCompany<"Sales">();
  await seedBatch({ db }, async (trx) => {
    await insertCompany(trx, mine, { accounts: { Sales: "Revenue" } });
    await insertCompany(trx, theirs, { accounts: { Sales: "Revenue" } });
  });
  await db
    .insertInto("accountingSyncOperation")
    .values({
      companyId: mine.companyId,
      integration: "xero",
      entityType: "journalEntry",
      entityId: `${mine.prefix}-journal`,
      direction: "push-to-accounting",
      trigger: "posting",
      idempotencyKey: crypto.randomUUID(),
      createdBy: "system",
      status: "Warning",
      errorCode: "UNMAPPED_ACCOUNTS",
      errorMessage: "Unmapped accounts",
      metadata: JSON.stringify({
        unmappedAccountIds: [mine.account("Sales"), theirs.account("Sales")]
      })
    })
    .execute();

  const blocking = await getAccountsBlockingSync(client, {
    companyId: mine.companyId,
    integration: "xero"
  });

  expect(blocking.data?.map((account) => account.id)).toEqual([
    mine.account("Sales")
  ]);
});
