// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  toWebhookBody,
  type WebhookEvent
} from "@packages/jobs/src/inngest/functions/events/webhook-body";
import { createJob, USER } from "@tests/helpers/company";
import { employeeSession } from "@tests/helpers/session";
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

test("a webhook editor can subscribe to shop floor updates only in their company", async ({
  company,
  otherCompany
}) => {
  const { client, userId } = await employeeSession(company, [
    { module: "Settings", page: "settings.webhooks", level: "Edit" }
  ]);
  const subscribe = (companyId: string) =>
    client.from("webhook").insert({
      companyId,
      name: company.prefix + "-operations",
      table: "jobOperation",
      url: "https://example.com/events",
      onUpdate: true,
      active: true,
      createdBy: userId
    });
  expect((await subscribe(company.companyId)).error).toBeNull();
  expect((await subscribe(otherCompany.companyId)).error?.code).toBe("42501");
});

test("only active webhooks receive both sides of an operation or dispatch completion", async ({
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

  const { client, userId } = await employeeSession(company, [
    { module: "Settings", page: "settings.webhooks", level: "Edit" }
  ]);
  const { error } = await client.from("webhook").insert(
    ["jobOperation", "maintenanceDispatch"].flatMap((table) =>
      [true, false].map((active) => ({
        table,
        name: `${prefix}-${table}-${active}`,
        url: active
          ? "https://example.com/events"
          : "https://example.com/paused",
        onUpdate: true,
        active,
        companyId,
        createdBy: userId
      }))
    )
  );
  expect(error).toBeNull();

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

  const { rows } = await sql<{ id: string; event: WebhookEvent; url: string }>`
    SELECT msg_id::text AS id, message->'event' AS event,
      message->'handlerConfig'->>'url' AS url
    FROM pgmq.q_event_system
    WHERE message->>'companyId' = ${companyId}
      AND message->>'handlerType' = 'WEBHOOK'
    ORDER BY message->'event'->>'table', message->'event'->'old'->>'status'
  `.execute(db);
  expect(
    rows.map(({ id, event, url }) => {
      expect(url).toBe("https://example.com/events");
      const { table, type, old, record } = toWebhookBody(event, companyId, id);
      return [table, type, record?.id, old?.status, record?.status];
    })
  ).toEqual([
    ["jobOperation", "UPDATE", operationId, "In Progress", "Done"],
    // Filling the missing end time sends an update without another completion.
    ["maintenanceDispatch", "UPDATE", dispatch.id, "Completed", "Completed"],
    ["maintenanceDispatch", "UPDATE", dispatch.id, "In Progress", "Completed"]
  ]);
});
