// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  toWebhookBody,
  type WebhookEvent
} from "@packages/jobs/src/inngest/functions/events/webhook-body";
import { createJob, insertMembers, USER } from "@tests/helpers/company";
import { withoutTriggers } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { getWebhookTables } from "~/modules/settings/settings.server";

test("the webhook picker offers job operations and maintenance dispatches", async ({
  as
}) => {
  const tables = await getWebhookTables(as.employee({}), {});
  expect(tables).toBeOk(
    expect.arrayContaining([
      { table: "jobOperation", module: "Production", name: "Job Operation" },
      {
        table: "maintenanceDispatch",
        module: "Resources",
        name: "Maintenance Dispatch"
      }
    ])
  );
});

test("completion webhooks identify the operation or dispatch and both sides of the status change", async ({
  company,
  transaction: { db }
}) => {
  const { companyId, locationId, prefix } = company;
  const { operationId } = await createJob(company);
  const dispatch = await db
    .insertInto("maintenanceDispatch")
    .values({
      maintenanceDispatchId: prefix + "-repair",
      severity: "Support Required",
      status: "In Progress",
      locationId,
      companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .updateTable("jobOperation")
    .set({ status: "In Progress" })
    .where("companyId", "=", companyId)
    .where("id", "=", operationId)
    .execute();

  const userId = crypto.randomUUID();
  await withoutTriggers(company.db, async (trx) => {
    await trx
      .insertInto("employeeType")
      .values({ id: userId, name: prefix, companyId })
      .execute();
    await insertMembers(trx, companyId, [
      {
        id: userId,
        employeeTypeId: userId,
        email: `${prefix}@example.com`,
        grants: [
          { module: "Settings", page: "settings.webhooks", level: "Edit" }
        ]
      }
    ]);
  });
  // Save as a webhook editor. Roll back all deliveries with the transaction.
  await sql`SELECT set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true)`.execute(
    db
  );
  await sql`SET LOCAL ROLE authenticated`.execute(db);
  await db
    .insertInto("webhook")
    .values(
      ["jobOperation", "maintenanceDispatch"].map((table) => ({
        table,
        name: prefix + "-" + table,
        url: "https://example.com/events",
        onUpdate: true,
        companyId,
        createdBy: userId
      }))
    )
    .execute();
  await sql`RESET ROLE`.execute(db);

  await db
    .updateTable("jobOperation")
    .set({ status: "Done" })
    .where("companyId", "=", companyId)
    .where("id", "=", operationId)
    .execute();
  await db
    .updateTable("maintenanceDispatch")
    .set({ status: "Completed" })
    .where("companyId", "=", companyId)
    .where("id", "=", dispatch.id)
    .execute();

  const { rows } = await sql<{ id: string; event: WebhookEvent }>`
    SELECT msg_id::text AS id, message->'event' AS event
    FROM pgmq.q_event_system
    WHERE message->>'companyId' = ${companyId}
      AND message->>'handlerType' = 'WEBHOOK'
      AND message->'event'->'old'->>'status' IS DISTINCT FROM message->'event'->'new'->>'status'
    ORDER BY message->'event'->>'table'
  `.execute(db);
  expect(
    rows.map(({ id, event }) => {
      const { table, type, old, record } = toWebhookBody(event, companyId, id);
      return [table, type, record?.id, old?.status, record?.status];
    })
  ).toEqual([
    ["jobOperation", "UPDATE", operationId, "In Progress", "Done"],
    ["maintenanceDispatch", "UPDATE", dispatch.id, "In Progress", "Completed"]
  ]);
});
