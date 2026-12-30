// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import {
  getPostgresClient,
  getProcessPool,
  type KyselyDatabase
} from "@carbon/database/client";
import { revokeBankConnections } from "../banking/connection";
import type { IntegrationHealthcheckResult } from "../types";
import { isPlaidConfigured } from "./provider";

export async function plaidHealthcheck(
  companyId: string
): Promise<IntegrationHealthcheckResult> {
  if (!isPlaidConfigured())
    return {
      healthy: false,
      reason: "Configure Plaid on the server to connect a bank."
    };
  const db = getPostgresClient<KyselyDatabase>(getProcessPool());
  const fault = await db
    .selectFrom("bankFeedConnection as c")
    .leftJoin("bankFeed as f", (join) =>
      join
        .onRef("f.connectionId", "=", "c.id")
        .onRef("f.companyId", "=", "c.companyId")
        .on("f.active", "=", true)
    )
    .select("c.status")
    .where("c.companyId", "=", companyId)
    .where("c.integration", "=", "plaid")
    .where("c.status", "!=", "disconnected")
    .where(({ or, eb }) =>
      or([
        eb("c.status", "=", "reconnect"),
        eb("c.secretRef", "is", null),
        eb("f.lastError", "is not", null)
      ])
    )
    .executeTakeFirst();
  return fault
    ? {
        healthy: false,
        reason:
          "Open Bank Feeds to check the bank connection and retry the sync."
      }
    : { healthy: true };
}

export async function plaidOnUninstall(companyId: string) {
  const db = getPostgresClient<KyselyDatabase>(getProcessPool());
  await revokeBankConnections(db, companyId, "plaid");
}
