// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { KyselyDatabase } from "@carbon/database/client";
import { datetime } from "@carbon/utils/datetime";
import type { Kysely } from "kysely";
import { z } from "zod";
import { createMappingService } from "../accounting/core/external-mapping";
import { isInstalled } from "../banking/connection";
import { companyHasFeature } from "../plan.server";

export { verifyPlaidWebhook } from "./webhook";

const eventSchema = z.object({
  item_id: z.string().min(1),
  webhook_type: z.string(),
  webhook_code: z.string(),
  error: z.object({ error_code: z.string() }).nullish()
});

/** Only the verified Item identifies a consent. The payload cannot supply a register or rows. */
export async function bankFeedWebhook(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  body: unknown
) {
  const { data: event } = eventSchema.safeParse(body);
  if (!event) return [];
  const sync =
    event.webhook_type === "TRANSACTIONS" &&
    event.webhook_code === "SYNC_UPDATES_AVAILABLE";
  const repair =
    event.webhook_type === "ITEM" &&
    (event.webhook_code === "USER_PERMISSION_REVOKED" ||
      event.webhook_code === "USER_ACCOUNT_REVOKED" ||
      (event.webhook_code === "ERROR" &&
        event.error?.error_code === "ITEM_LOGIN_REQUIRED"));
  if (!repair && !sync) return [];
  const mapping = await createMappingService(db, companyId).getByExternalId(
    "plaid",
    event.item_id,
    "bankFeedConnection"
  );
  if (!mapping || !(await isInstalled(db, companyId, "plaid"))) return [];
  if (repair) {
    await db
      .updateTable("bankFeedConnection")
      .set({ status: "reconnect", updatedAt: datetime.timestamp() })
      .where("companyId", "=", companyId)
      .where("integration", "=", "plaid")
      .where("id", "=", mapping.entityId)
      .where("status", "=", "active")
      .execute();
    return [];
  }
  if (!(await companyHasFeature(companyId, { feature: "INTEGRATIONS" })))
    return [];
  const feeds = await db
    .selectFrom("bankFeed as f")
    .innerJoin("bankFeedConnection as c", (j) =>
      j
        .onRef("c.id", "=", "f.connectionId")
        .onRef("c.companyId", "=", "f.companyId")
    )
    .select("f.id")
    .where("f.companyId", "=", companyId)
    .where("f.active", "=", true)
    .where("c.id", "=", mapping.entityId)
    .where("c.integration", "=", "plaid")
    .where("c.status", "=", "active")
    .execute();
  return feeds.map((f) => f.id);
}
