// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @vitest-environment-options {"CARBON_EDITION":"enterprise","QUICKBOOKS_CLIENT_ID":"client","QUICKBOOKS_CLIENT_SECRET":"secret"}

// What an uninstall ends at Intuit. Only Intuit's revoke endpoint is faked.

import { persistIntegrationSecrets } from "@carbon/ee/integrations/secrets";
import { quickbooksOnUninstall } from "@carbon/ee/quickbooks/hooks.server";
import { expect, test } from "@tests/helpers/test";
import { afterAll, afterEach, vi } from "vitest";

const INTUIT_REVOKE_URL =
  "https://developer.api.intuit.com/v2/oauth2/tokens/revoke";

/** The tokens Intuit was asked to revoke. */
const revoked: string[] = [];
const realFetch = globalThis.fetch;
vi.stubGlobal(
  "fetch",
  async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.includes("intuit.com")) return realFetch(input, init);
    if (url !== INTUIT_REVOKE_URL) {
      throw new Error(`The fake Intuit has no ${url}`);
    }
    revoked.push(JSON.parse(String(init?.body)).token);
    return new Response(null, { status: 200 });
  }
);
afterEach(() => {
  revoked.length = 0;
});
afterAll(() => vi.unstubAllGlobals());

// The tokens live in the vault, not in the row's metadata: reading the
// column alone found no grant, so an uninstall never revoked one.
test("an uninstall revokes the grant whose tokens are in the vault", async ({
  client,
  company
}) => {
  await company.db
    .insertInto("companyIntegration")
    .values({
      id: "quickbooks",
      companyId: company.companyId,
      metadata: JSON.stringify({}),
      active: true
    })
    .execute();
  await persistIntegrationSecrets(client, company.companyId, "quickbooks", {
    tenantId: "realm-1",
    credentials: {
      type: "oauth2",
      accessToken: "at-1",
      refreshToken: "rt-1"
    }
  });

  await quickbooksOnUninstall(company.companyId);

  expect(revoked).toEqual(["rt-1"]);
});

test("an uninstall of an install that never connected revokes nothing", async ({
  company
}) => {
  await company.db
    .insertInto("companyIntegration")
    .values({
      id: "quickbooks",
      companyId: company.companyId,
      metadata: JSON.stringify({}),
      active: true
    })
    .execute();

  await quickbooksOnUninstall(company.companyId);

  expect(revoked).toEqual([]);
});
