// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Creating a record again after it was deleted in QuickBooks: what the
// operation refuses, and what it leaves alone. The push that follows is in
// accounting-sync-retries.test.ts.

import { persistIntegrationSecrets } from "@carbon/ee/integrations/secrets";
import { type Company, seedBatch, USER } from "@tests/helpers/company";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterAll, vi } from "vitest";
import * as settings from "~/modules/settings/settings.server";

const DELETED_ID = "177";
const realFetch = globalThis.fetch;
/** QuickBooks' answer to a read of invoice 177. */
let answer: () => Response;
const reply = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
const fault = (code: string, status: number) =>
  reply({ Fault: { Error: [{ Message: "Refused", code }] } }, status);

vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input.toString());
  if (!url.hostname.endsWith("quickbooks.api.intuit.com")) {
    return realFetch(input, init);
  }
  if (!url.pathname.endsWith(`/invoice/${DELETED_ID}`)) {
    throw new Error(`fake QuickBooks: ${url.pathname}`);
  }
  return answer();
});
afterAll(() => vi.unstubAllGlobals());

/** A QuickBooks company with a failed push of the invoice linked to 177. */
async function failedPush(company: Company, linkedOrganizationId = "realm") {
  const id = `${company.prefix}-op`;
  await seedBatch(company, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("companyIntegration")
      .values({
        id: "quickbooks",
        companyId: company.companyId,
        active: true,
        metadata: JSON.stringify({})
      })
      .execute();
    await trx
      .insertInto("externalIntegrationMapping")
      .values({
        entityType: "invoice",
        entityId: `${company.prefix}-invoice`,
        integration: "quickbooks",
        externalId: DELETED_ID,
        companyId: company.companyId
      })
      .execute();
    await trx
      .insertInto("accountingSyncOperation")
      .values({
        id,
        companyId: company.companyId,
        integration: "quickbooks",
        entityType: "invoice",
        entityId: `${company.prefix}-invoice`,
        direction: "push-to-accounting",
        trigger: "event",
        status: "Failed",
        errorCode: "REMOTE_NOT_FOUND",
        attemptCount: 1,
        idempotencyKey: id,
        createdBy: USER
      })
      .execute();
  });
  await persistIntegrationSecrets(
    getTestServiceRoleClient(),
    company.companyId,
    "quickbooks",
    {
      credentials: {
        type: "oauth2",
        accessToken: "fake-access",
        refreshToken: "fake-refresh",
        expiresAt: "2099-01-01T00:00:00Z",
        providerMetadata: { realmId: "realm" }
      },
      settings: { linkedOrganizationId }
    }
  );
  return id;
}

/** The operation's status, and the QuickBooks id its invoice is linked to. */
async function state(company: Company, operationId: string) {
  const { status } = await company.db
    .selectFrom("accountingSyncOperation")
    .select("status")
    .where("id", "=", operationId)
    .executeTakeFirstOrThrow();
  const link = await company.db
    .selectFrom("externalIntegrationMapping")
    .select("externalId")
    .where("companyId", "=", company.companyId)
    .where("entityType", "=", "invoice")
    .executeTakeFirst();
  return [status, link?.externalId];
}

const EDIT = { "settings.integrations": "all" } as const;

test("a record is created again only once QuickBooks says it is gone, in its own company", async ({
  as,
  company,
  otherCompany
}) => {
  const ours = await failedPush(company);
  const theirs = await failedPush(otherCompany);
  const recreate = (id: string) =>
    settings.recreateSyncedRecord(as.employee(EDIT), { id });

  answer = () => reply({ Invoice: { Id: DELETED_ID, SyncToken: "3" } }, 200);
  expect(await recreate(ours)).toBeRefused({
    category: "rule",
    message:
      "QuickBooks still has this record, so it was not created again. Retry the sync instead."
  });

  // A read that fails says nothing about the record.
  answer = () => fault("3200", 400);
  expect(await recreate(ours)).toBeRefused({
    category: "internal",
    message: "Failed to check the record in QuickBooks"
  });
  expect(await state(company, ours)).toEqual(["Failed", DELETED_ID]);

  answer = () => fault("610", 400);
  expect(await recreate(theirs)).toBeRefused({ category: "rule" });
  expect(await state(otherCompany, theirs)).toEqual(["Failed", DELETED_ID]);

  expect(await recreate(ours)).toBeOk({ id: ours, status: "Pending" });
  expect(await state(company, ours)).toEqual(["Pending", undefined]);
});

// A second create of the same record would make two in QuickBooks.
test("a record is not created again while another sync of it is queued", async ({
  as,
  company
}) => {
  const id = await failedPush(company);
  await seedBatch(company, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("accountingSyncOperation")
      .values({
        id: `${company.prefix}-queued`,
        companyId: company.companyId,
        integration: "quickbooks",
        entityType: "invoice",
        entityId: `${company.prefix}-invoice`,
        direction: "push-to-accounting",
        trigger: "event",
        status: "Pending",
        attemptCount: 0,
        idempotencyKey: `${company.prefix}-queued`,
        createdBy: USER
      })
      .execute();
  });
  answer = () => fault("610", 400);

  expect(
    await settings.recreateSyncedRecord(as.employee(EDIT), { id })
  ).toBeRefused({
    category: "rule",
    message:
      "A sync of this record is already queued. Wait for it to finish, then try again."
  });
  expect(await state(company, id)).toEqual(["Failed", DELETED_ID]);
});

// Another QuickBooks company never had the record, so it reads as deleted.
test("a record linked in another QuickBooks company is not created again in this one", async ({
  as,
  company
}) => {
  const id = await failedPush(company, "previous-realm");
  answer = () => fault("610", 400);

  expect(
    await settings.recreateSyncedRecord(as.employee(EDIT), { id })
  ).toBeRefused({ category: "rule" });
  expect(await state(company, id)).toEqual(["Failed", DELETED_ID]);
});
