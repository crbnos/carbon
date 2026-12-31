// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { createHash } from "node:crypto";
import { type KyselyDatabase, withTransaction } from "@carbon/database/client";
import { getAppUrl } from "@carbon/env";
import { RuleError } from "@carbon/errors";
import { datetime } from "@carbon/utils/datetime";
import { type Kysely, type Selectable, sql } from "kysely";
import { createMappingService } from "../accounting/core/external-mapping";
import { PlaidItemGone } from "../plaid/client";
import { validatePlaidItem } from "../plaid/provider";
import { createBankFeedProvider } from "./registry";
import { BankFeedUnavailable } from "./types";

type Db = Kysely<KyselyDatabase>;
type Connection = Selectable<KyselyDatabase["bankFeedConnection"]>;

export const accountRefHash = (ref: string) =>
  createHash("sha256").update(ref).digest("hex");

export const secretName = (companyId: string, connectionId: string) =>
  `bank-feed:${companyId}:${connectionId}`;

export const plaidWebhook = (origin: string, companyId: string) =>
  `${origin}/api/webhook/plaid/${encodeURIComponent(companyId)}`;

async function verifyPendingConsent(
  companyId: string,
  integration: string,
  itemId: string | null,
  token: string
) {
  if (integration !== "plaid" || !itemId)
    throw new BankFeedUnavailable("Bank connection unavailable.");
  await validatePlaidItem(token, itemId, plaidWebhook(getAppUrl(), companyId));
}

export async function isInstalled(
  db: Db,
  companyId: string,
  integration: string,
  lock = false
) {
  const q = db
    .selectFrom("companyIntegration")
    .select("id")
    .where("companyId", "=", companyId)
    .where("id", "=", integration)
    .where("active", "=", true);
  return !!(await (lock ? q.forShare() : q).executeTakeFirst());
}

export async function readConnection(
  db: Db,
  companyId: string,
  id: string,
  lock = false
) {
  const q = db
    .selectFrom("bankFeedConnection")
    .selectAll()
    .where("companyId", "=", companyId)
    .where("id", "=", id)
    .where("status", "!=", "disconnected");
  const connection = await (lock ? q.forUpdate() : q).executeTakeFirst();
  if (!connection)
    throw new BankFeedUnavailable("Bank connection unavailable.");
  return connection;
}

/**
 * Read again under lock after a provider call. An install, consent or mapping
 * may have been revoked while the job was waiting for the bank.
 * @throws BankFeedUnavailable when the binding is no longer authorized.
 */
export async function loadBankFeed(
  db: Db,
  companyId: string,
  feedId: string,
  lock = false
) {
  const query = db
    .selectFrom("bankFeed")
    .selectAll()
    .where("companyId", "=", companyId)
    .where("id", "=", feedId)
    .where("active", "=", true);
  const initial = await query.executeTakeFirst();
  if (!initial) throw new BankFeedUnavailable("Bank feed unavailable.");
  const connection = await readConnection(
    db,
    companyId,
    initial.connectionId,
    lock
  );
  if (
    connection.status !== "active" ||
    !(await isInstalled(db, companyId, connection.integration, lock))
  ) {
    throw new BankFeedUnavailable("Bank connection unavailable.");
  }
  const feed = lock ? await query.forUpdate().executeTakeFirst() : initial;
  const accountRef = await createMappingService(db, companyId).getExternalId(
    "bankFeed",
    feedId,
    connection.integration
  );
  if (
    !feed ||
    connection.id !== feed.connectionId ||
    !accountRef ||
    accountRefHash(accountRef) !== feed.accountRefHash
  ) {
    throw new BankFeedUnavailable("Bank account mapping unavailable.");
  }
  return { feed, connection, accountRef };
}

/** The vault lookup binds the generated name AND id to this company and consent. */
export async function accessToken(
  db: Db,
  companyId: string,
  connection: Connection
) {
  if (
    connection.companyId !== companyId ||
    !connection.secretRef ||
    connection.status === "disconnected"
  ) {
    throw new RuleError({ message: "Reconnect the bank to continue." });
  }
  const { rows } = await sql<{ token: string }>`
    SELECT decrypted_secret AS token FROM vault.decrypted_secrets
    WHERE name = ${secretName(companyId, connection.id)} AND id::text = ${connection.secretRef}
  `.execute(db);
  if (!rows[0]?.token)
    throw new RuleError({ message: "Reconnect the bank to continue." });
  if (connection.validationPending) {
    const itemId = await createMappingService(db, companyId).getExternalId(
      "bankFeedConnection",
      connection.id,
      connection.integration
    );
    await verifyPendingConsent(
      companyId,
      connection.integration,
      itemId,
      rows[0].token
    );
  }
  return rows[0].token;
}

export async function bankFeedProvider(
  db: Db,
  companyId: string,
  connection: Connection
) {
  return createBankFeedProvider(
    connection.integration,
    await accessToken(db, companyId, connection)
  );
}

/**
 * Stop pulls before contacting the bank. If a remote call fails, keep its
 * credential for a retry and leave that connection paused, even on reinstall.
 * Uninstall and disconnect share the same cleanup, including the Vault trigger.
 */
export async function revokeBankConnections(
  db: Db,
  companyId: string,
  integration: string,
  single?: { connectionId: string; userId: string }
) {
  const audit = {
    updatedAt: datetime.timestamp(),
    updatedBy: single?.userId ?? null
  };
  let pause = db
    .updateTable("bankFeedConnection")
    .set({ status: "reconnect", ...audit })
    .where("companyId", "=", companyId)
    .where("integration", "=", integration)
    .where("status", "!=", "disconnected");
  if (single) pause = pause.where("id", "=", single.connectionId);
  const paused = await pause.returning("id").execute();
  if (!paused.length) return;
  const { rows } = await sql<{
    id: string;
    token: string;
    validationPending: boolean;
    itemId: string | null;
  }>`
    SELECT c.id, s.decrypted_secret AS token, c."validationPending", m."externalId" AS "itemId"
    FROM "bankFeedConnection" c JOIN vault.decrypted_secrets s
      ON s.id::text = c."secretRef" AND s.name = 'bank-feed:' || c."companyId" || ':' || c.id
    LEFT JOIN "externalIntegrationMapping" m ON m."companyId" = c."companyId"
      AND m.integration = c.integration AND m."entityType" = 'bankFeedConnection' AND m."entityId" = c.id
    WHERE c."companyId" = ${companyId} AND c."integration" = ${integration}
      AND c.id = ANY(${paused.map((c) => c.id)}::text[])
  `.execute(db);
  const results = await Promise.allSettled(
    rows.map(async (row) => {
      if (row.validationPending) {
        try {
          await verifyPendingConsent(
            companyId,
            integration,
            row.itemId,
            row.token
          );
        } catch (error) {
          if (error instanceof PlaidItemGone) return row.id;
          throw error;
        }
      }
      await createBankFeedProvider(integration, row.token).disconnect();
      return row.id;
    })
  );
  const revoked = results.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : []
  );
  if (revoked.length)
    await withTransaction(db, async (tx) => {
      await tx
        .updateTable("bankFeedConnection")
        .set({
          status: "disconnected",
          validationPending: false,
          secretRef: null,
          ...audit
        })
        .where("companyId", "=", companyId)
        .where("integration", "=", integration)
        .where("id", "in", revoked)
        .execute();
      const feeds = await tx
        .updateTable("bankFeed")
        .set({ active: false, checkpoint: null, ...audit })
        .where("companyId", "=", companyId)
        .where("connectionId", "in", revoked)
        .where("active", "=", true)
        .returning("id")
        .execute();
      const mappings = tx
        .deleteFrom("externalIntegrationMapping")
        .where("companyId", "=", companyId)
        .where("integration", "=", integration);
      if (feeds.length)
        await mappings
          .where("entityType", "=", "bankFeed")
          .where(
            "entityId",
            "in",
            feeds.map((f) => f.id)
          )
          .execute();
      await mappings
        .where("entityType", "=", "bankFeedConnection")
        .where("entityId", "in", revoked)
        .execute();
    });
  if (revoked.length !== paused.length)
    throw new RuleError({
      message:
        "Sync is paused. The bank did not confirm removal. Try disconnecting again."
    });
}
