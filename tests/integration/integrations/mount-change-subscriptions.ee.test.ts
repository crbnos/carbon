// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Mount push on change listens to a company's customers, suppliers or parts
// only while that type's switch is on. An install that never turned one on
// must queue nothing, so it behaves as it did before the switch.

import {
  convergeMountChangeSubscriptions,
  MOUNT_CHANGE_SUBSCRIPTION_NAME,
  MOUNT_INTEGRATION_ID,
  updateMountPushOnChange
} from "@carbon/ee/mount.server";
import { mountOnSave } from "@carbon/ee/mount/hooks.server";
import { type Company, USER } from "@tests/helpers/company";
import { testId } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";

const subscriptions = (company: Company) =>
  company.db
    .selectFrom("eventSystemSubscription")
    .select(["table", "operations", "handlerType", "filter", "active"])
    .where("companyId", "=", company.companyId)
    .where("name", "=", MOUNT_CHANGE_SUBSCRIPTION_NAME)
    .orderBy("table")
    .execute();

const tablesOf = async (company: Company) =>
  (await subscriptions(company)).map((row) => row.table);

const installMount = (company: Company, metadata: Record<string, unknown>) =>
  company.db
    .insertInto("companyIntegration")
    .values({
      id: MOUNT_INTEGRATION_ID,
      companyId: company.companyId,
      active: true,
      metadata: JSON.stringify(metadata)
    })
    .execute();

/** The MOUNT_PUBLISH messages queued for a company's customer. */
const queuedFor = async (company: Company, customerId: string) => {
  const { rows } = await sql<{ table: string; operation: string }>`
    SELECT message->'event'->>'table' AS "table",
           message->'event'->>'operation' AS "operation"
      FROM pgmq.q_event_system
     WHERE message->>'companyId' = ${company.companyId}
       AND message->>'handlerType' = 'MOUNT_PUBLISH'
       AND message->'event'->>'recordId' = ${customerId}
     ORDER BY 1
  `.execute(company.db);
  return rows;
};

const insertCustomer = async (company: Company) => {
  const id = testId();
  await company.db
    .insertInto("customer")
    .values({
      id,
      readableId: id,
      name: id,
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
  return id;
};

test("convergeMountChangeSubscriptions listens to the source tables of each type that is on", async ({
  client,
  company,
  otherCompany
}) => {
  await convergeMountChangeSubscriptions(client, otherCompany.companyId, {
    customer: true
  });
  const before = await subscriptions(otherCompany);

  const all = { customer: true, supplier: true, item: true };
  await convergeMountChangeSubscriptions(client, company.companyId, all);
  const again = await convergeMountChangeSubscriptions(
    client,
    company.companyId,
    all
  );

  expect(again.removed).toEqual([]);
  const listens = (table: string, filter: Record<string, string> = {}) => ({
    table,
    operations: ["INSERT", "UPDATE"],
    handlerType: "MOUNT_PUBLISH",
    filter,
    active: true
  });
  expect(await subscriptions(company)).toEqual([
    listens("customer"),
    listens("customerTax"),
    listens("item", { type: "Part" }),
    listens("supplier"),
    listens("supplierTax")
  ]);

  const off = await convergeMountChangeSubscriptions(
    client,
    company.companyId,
    { customer: false, supplier: false, item: false }
  );

  expect(off.removed.toSorted()).toEqual([
    "customer",
    "customerTax",
    "item",
    "supplier",
    "supplierTax"
  ]);
  expect(await subscriptions(company)).toEqual([]);
  expect(await subscriptions(otherCompany)).toEqual(before);
});

test("a Mount install saved without turning push on change on queues nothing for its customers", async ({
  company
}) => {
  await installMount(company, { tenant: "acme", ncSync: true });

  await mountOnSave(company.companyId);
  const customerId = await insertCustomer(company);

  expect(await subscriptions(company)).toEqual([]);
  expect(await queuedFor(company, customerId)).toEqual([]);
});

test("a customer switch turned on queues customer changes and leaves the other types off", async ({
  client,
  company
}) => {
  await installMount(company, { tenant: "acme" });

  const saved = await updateMountPushOnChange(client, {
    companyId: company.companyId,
    entityType: "customer",
    enabled: true,
    userId: USER
  });
  const customerId = await insertCustomer(company);

  expect(saved).toEqual({ customer: true, supplier: false, item: false });
  expect(await tablesOf(company)).toEqual(["customer", "customerTax"]);
  // A new customer also gets its tax row; the handler makes one push of both.
  expect(await queuedFor(company, customerId)).toEqual([
    { table: "customer", operation: "INSERT" },
    { table: "customerTax", operation: "INSERT" }
  ]);
});

test("turning one switch off removes only its own subscriptions", async ({
  client,
  company
}) => {
  await installMount(company, { tenant: "acme" });
  const set = (entityType: "customer" | "item", enabled: boolean) =>
    updateMountPushOnChange(client, {
      companyId: company.companyId,
      entityType,
      enabled,
      userId: USER
    });
  await set("customer", true);
  await set("item", true);

  const saved = await set("customer", false);

  expect(saved).toEqual({ customer: false, supplier: false, item: true });
  expect(await tablesOf(company)).toEqual(["item"]);
});
