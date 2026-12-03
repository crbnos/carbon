// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Onshape's webhook: which deliveries wake the sync that puts a released
// model on its Carbon item. What the sync then matches is in
// onshape-revisions.test.ts. Onshape itself is never called here.
import { createCompany, type Company, USER } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";

const { action } = await import("~/routes/api+/webhook.onshape.$companyId");

/** A company connected to Onshape, its released assets synced or not. */
async function connected(
  db: Db,
  {
    assetSyncEnabled,
    active = true
  }: { assetSyncEnabled: boolean; active?: boolean }
) {
  const company = await createCompany(db);
  await company.db
    .insertInto("companyIntegration")
    .values({
      id: "onshape",
      companyId: company.companyId,
      active,
      metadata: JSON.stringify({
        baseUrl: "https://cad.onshape.com",
        credentials: { type: "oauth", expiresAt: "2030-01-01T00:00:00.000Z" },
        assetSyncEnabled
      }),
      // Who installed it: the sync acts as them.
      updatedBy: USER
    })
    .execute();
  return company;
}

const deliver = (companyId: string, body: unknown) =>
  action({
    request: new Request(`http://localhost/api/webhook/onshape/${companyId}`, {
      method: "POST",
      body: JSON.stringify(body)
    }),
    params: { companyId },
    context: {}
  } as unknown as Parameters<typeof action>[0]);

/** What Onshape sends when a part is released. */
const released = {
  event: "onshape.revision.created",
  messageId: "message-1",
  documentId: "document",
  versionId: "version",
  elementId: "element",
  elementType: 0,
  partNumber: "BRACKET-100",
  revisionId: "revision"
};

const queued = (company: Company) =>
  receivedEvents({ companyId: company.companyId }).map(({ name, data }) => ({
    name,
    ...data
  }));

test("a released part wakes the sync for the company it names, while asset sync is on", async ({
  db
}) => {
  const syncing = await connected(db, { assetSyncEnabled: true });
  const notSyncing = await connected(db, { assetSyncEnabled: false });

  expect(await deliver(syncing.companyId, released)).toEqual({
    success: true
  });
  // Answered too, so Onshape does not send it again.
  expect(await deliver(notSyncing.companyId, released)).toEqual({
    success: true
  });

  expect(await queued(syncing)).toEqual([
    {
      name: "carbon/onshape-revision-sync",
      companyId: syncing.companyId,
      userId: USER,
      messageId: "message-1",
      partNumber: "BRACKET-100",
      documentId: "document",
      versionId: "version",
      elementId: "element",
      elementType: 0,
      revisionId: "revision"
    }
  ]);
  expect(await queued(notSyncing)).toEqual([]);
});

test("a workflow transition is answered and wakes nothing: the revisions it releases do", async ({
  db
}) => {
  const company = await connected(db, { assetSyncEnabled: true });

  expect(
    await deliver(company.companyId, {
      event: "onshape.workflow.transition",
      messageId: "message-2"
    })
  ).toEqual({ success: true });

  expect(await queued(company)).toEqual([]);
});

test("a delivery with no event, or for a company not connected to Onshape, is refused", async ({
  db
}) => {
  const company = await connected(db, { assetSyncEnabled: true });
  const unconnected = await createCompany(db);
  const disconnected = await connected(db, {
    assetSyncEnabled: true,
    active: false
  });

  const { event: _event, ...noEvent } = released;
  expect(await deliver(company.companyId, noEvent)).toMatchObject({
    init: { status: 400 }
  });
  expect(await deliver(unconnected.companyId, released)).toMatchObject({
    data: { error: "Integration not configured" },
    init: { status: 400 }
  });
  expect(await deliver(disconnected.companyId, released)).toMatchObject({
    data: { error: "Integration not active" },
    init: { status: 400 }
  });

  expect(await queued(company)).toEqual([]);
  expect(await queued(disconnected)).toEqual([]);
});
