// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// One OEE run over every mapped device of a company's Sense install: what it
// does when Sense is down, and when one station cannot be read. The install is
// real (the API key in the vault, read back by `getOeeProvider`); only Sense's
// HTTP API is stubbed.

import type { Database } from "@carbon/database";
import { persistIntegrationSecrets } from "@carbon/ee/integrations/secrets";
import { syncDevices } from "@packages/jobs/src/inngest/functions/integrations/oee-sync";
import type { SupabaseClient } from "@supabase/supabase-js";
import { type Company, createWorkCenter, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterEach, vi } from "vitest";

const SENSE = "https://bifrost-staging.sensemfg.com";
const lastEventAt = "2026-10-13T08:00:00.000Z";

/** Sense answers with `answer`; every other request goes out as it would. */
function stubSense(answer: () => Response | Promise<Response>) {
  const network = globalThis.fetch;
  vi.stubGlobal("fetch", (async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(SENSE) ? answer() : network(input, init);
  }) satisfies typeof fetch);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Sense installed for `company`, with a station mapped to each of two work
 *  centers. A station with no site is one Sense cannot be asked about. */
async function installSense(
  company: Company,
  client: SupabaseClient<Database>,
  { site }: { site: [string | null, string | null] }
) {
  await company.db
    .insertInto("companyIntegration")
    .values({
      id: "sense",
      companyId: company.companyId,
      metadata: JSON.stringify({}),
      active: true
    })
    .execute();
  await persistIntegrationSecrets(client, company.companyId, "sense", {
    apiKey: "test-key",
    environment: "staging"
  });
  const second = await company.db
    .insertInto("workCenter")
    .values({
      name: `${company.prefix} lathe`,
      locationId: company.locationId,
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const workCenters = [await createWorkCenter(company), second.id];
  return company.db
    .insertInto("workCenterDevice")
    .values(
      workCenters.map((workCenterId, index) => ({
        workCenterId,
        integration: "sense",
        externalDeviceId: `${company.prefix}-station-${index}`,
        externalSiteId: site[index],
        deviceName: `Station ${index}`,
        lastEventAt,
        companyId: company.companyId,
        createdBy: USER
      }))
    )
    .returning("id")
    .execute();
}

/** Each device's sync state, in the order they were mapped: whether it
 *  synced, its error, and its cursor as a UTC ISO string. */
const syncStates = (company: Company, ids: { id: string }[]) =>
  Promise.all(
    ids.map(({ id }) =>
      company.db
        .selectFrom("workCenterDevice")
        .select([
          sql<boolean>`"lastSyncedAt" IS NOT NULL`.as("synced"),
          "lastSyncError",
          sql<string>`to_char("lastEventAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`.as(
            "lastEventAt"
          )
        ])
        .where("id", "=", id)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow()
    )
  );

test("Sense being down stops the run at the first station, which keeps the error and its cursor", async ({
  company,
  client
}) => {
  const devices = await installSense(company, client, {
    site: ["site-1", "site-1"]
  });
  stubSense(() => new Response("upstream down", { status: 503 }));

  const run = await syncDevices({
    companyId: company.companyId,
    integrationId: "sense"
  });
  if (run.skipped !== undefined)
    throw new Error(`the run was skipped: ${run.skipped}`);

  expect(run.stopped).toMatch(/failed with 503/);
  expect(run.failed).toHaveLength(1);
  const states = await syncStates(company, devices);
  // Which station is read first is not fixed: one failed, the other was never read.
  expect(
    states
      .map((state) => ({
        synced: state.synced,
        failed: state.lastSyncError !== null,
        lastEventAt: state.lastEventAt
      }))
      .toSorted((a, b) => Number(b.failed) - Number(a.failed))
  ).toEqual([
    { synced: false, failed: true, lastEventAt },
    { synced: false, failed: false, lastEventAt }
  ]);
});

test("a station that cannot be read keeps its error and cursor, and the others still sync", async ({
  company,
  client
}) => {
  const devices = await installSense(company, client, {
    site: ["site-1", null]
  });
  stubSense(() => Response.json({ events: [] }));

  const run = await syncDevices({
    companyId: company.companyId,
    integrationId: "sense"
  });
  if (run.skipped !== undefined)
    throw new Error(`the run was skipped: ${run.skipped}`);

  expect(run.stopped).toBeUndefined();
  expect(run.failed).toEqual([devices[1]?.id]);
  const [read, unread] = await syncStates(company, devices);
  expect(read).toMatchObject({ synced: true, lastSyncError: null });
  expect(unread).toEqual({
    synced: false,
    lastSyncError: "Station has no site",
    lastEventAt
  });
});
