// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Which parts of a Ramp
// install each save owns, what an uninstall takes down at Ramp, and the company
// setting a connect turns on. Only Ramp's API is faked.

import type { Database } from "@carbon/database";
import { resolveIntegrationSecrets } from "@carbon/ee/integrations/secrets";
import {
  getRampIntegration,
  pushChartOfAccounts,
  pushCostCenters,
  pushProjects,
  rampBillPaymentAccounts
} from "@carbon/ee/ramp.server";
import { rampHealthcheck, rampOnUninstall } from "@carbon/ee/ramp/hooks.server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, describe, vi } from "vitest";
// Not in the package's exports.
import { stagePendingOAuthApp } from "@carbon/ee/integrations/pending-app";
import {
  clearRampConnectionState,
  patchRampConnection,
  patchRampCursor,
  patchRampRefreshedTokens,
  patchRampSettings,
  patchRampWebhook,
  saveRampOAuthConnection
} from "@packages/ee/src/ramp/lib/state";
import { RAMP_PROVIDER_SCOPES } from "@packages/ee/src/ramp/scopes";
import { applyPartyContactRequirements } from "@packages/ee/src/sync/party-contact";
import { createCompany, type Company } from "@tests/helpers/company";
import { type Db } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";

type Connection = { id: string; status: string; remote_provider_name: string };
/** A Ramp business, one per access token. */
type RampBusiness = { connections: Connection[]; webhooks: string[] };
const businesses = new Map<string, RampBusiness>();

const realFetch = globalThis.fetch;
vi.stubGlobal(
  "fetch",
  async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.hostname.endsWith("ramp.com")) return realFetch(input, init);
    const headers = init?.headers as Record<string, string> | undefined;
    const business = businesses.get(
      headers?.Authorization?.replace("Bearer ", "") ?? ""
    );
    if (!business) return new Response("{}", { status: 401 });
    const request = `${init?.method ?? "GET"} ${url.pathname.replace("/developer/v1", "")}`;
    const [, webhookId] = request.match(/^DELETE \/webhooks\/(.+)$/) ?? [];
    if (webhookId) {
      business.webhooks = business.webhooks.filter((id) => id !== webhookId);
      return new Response(null, { status: 204 });
    }
    switch (request) {
      case "GET /business":
        return Response.json({ id: "business" });
      case "GET /accounting/all-connections":
        return Response.json({ connections: business.connections });
      case "DELETE /accounting/connection":
        // Ramp unlinks whichever connection holds the business's one seat.
        business.connections = business.connections.map((connection) => ({
          ...connection,
          status: "unlinked"
        }));
        return new Response(null, { status: 204 });
      default:
        throw new Error(`The fake Ramp has no ${request}`);
    }
  }
);
afterAll(() => vi.unstubAllGlobals());

async function twoCompanies(
  db: Db,
  run: (ours: Company, theirs: Company) => Promise<void>
) {
  const fixtures = await Promise.all([createCompany(db), createCompany(db)]);
  await run(...(fixtures as [Company, Company]));
}

/** The whole stored install: the column and the vault, merged. */
async function stored(client: SupabaseClient<Database>, company: Company) {
  const row = await company.db
    .selectFrom("companyIntegration")
    .select(["metadata", "active"])
    .where("id", "=", "ramp")
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return {
    active: row.active,
    column: row.metadata,
    all: await resolveIntegrationSecrets(
      client,
      company.companyId,
      "ramp",
      row.metadata
    )
  };
}

/** Our install's token; also what the fake Ramp knows the business by. */
const tokenOf = (company: Company) => `access-${company.companyId}`;
const EXPIRES = "2099-01-01T00:00:00.000Z";

const connect = (company: Company, syncMode?: "provider" | "push-only") =>
  saveRampOAuthConnection(company.db, company.companyId, {
    credentials: {
      type: "oauth2",
      accessToken: tokenOf(company),
      refreshToken: "refresh-1",
      expiresAt: EXPIRES
    },
    syncMode,
    updatedBy: "system"
  });

describe("what each Ramp save owns", () => {
  test("settings, tokens, connection, webhook and cursors leave each other's values alone", ({
    client,
    db
  }) =>
    twoCompanies(db, async (ours, theirs) => {
      await connect(theirs);
      const before = await stored(client, theirs);

      await connect(ours);
      await patchRampConnection(client, ours.companyId, "connection-1");
      await patchRampWebhook(client, ours.companyId, {
        webhookId: "webhook-1",
        webhookSecret: "whsec_1"
      });
      await patchRampCursor(
        client,
        ours.companyId,
        "repaymentsRepaidAt",
        "2026-09-11T15:00:00.000Z"
      );
      await patchRampSettings(client, ours.companyId, {
        metadata: { entityId: "entity-1", cashbackIncomeAccountId: "cash" },
        active: true
      });
      // A form posts back all it was given, some of it stale by now.
      await patchRampSettings(client, ours.companyId, {
        metadata: {
          cardLiabilityAccountId: "card",
          entityId: "",
          cashbackIncomeAccountId: null,
          pullTransactions: "false",
          pushInvoiceFiles: "true",
          pushPurchaseOrderFiles: "true",
          connectionId: "stale",
          webhookId: "stale",
          syncMode: "push-only",
          credentials: { accessToken: "stale", clientSecret: "stale" },
          cursors: { repaymentsRepaidAt: "stale" }
        }
      });
      await patchRampRefreshedTokens(client, ours.companyId, {
        accessToken: "access-2",
        expiresAt: "2099-02-02T00:00:00.000Z"
      });

      const column = {
        credentials: {
          type: "oauth2",
          environment: "production",
          expiresAt: "2099-02-02T00:00:00.000Z"
        },
        connectionId: "connection-1",
        webhookId: "webhook-1",
        cursors: { repaymentsRepaidAt: "2026-09-11T15:00:00.000Z" },
        cardLiabilityAccountId: "card",
        pullTransactions: "false",
        pushInvoiceFiles: "true",
        pushPurchaseOrderFiles: "true"
      };
      expect(await stored(client, ours)).toEqual({
        active: true,
        column,
        all: {
          ...column,
          credentials: {
            ...column.credentials,
            accessToken: "access-2",
            refreshToken: "refresh-1"
          },
          webhookSecret: "whsec_1"
        }
      });
      expect(await stored(client, theirs)).toEqual(before);

      // A connect that never came back left its own app staged.
      await stagePendingOAuthApp(
        client,
        ours.companyId,
        "ramp",
        {
          id: "pending-1",
          environment: "sandbox",
          clientId: "own-app",
          clientSecret: "own-secret"
        },
        "system"
      );
      await clearRampConnectionState(client, ours.companyId);
      const cleared = await stored(client, ours);
      expect(cleared.all).not.toHaveProperty("connectionId");
      expect(cleared.all).not.toHaveProperty("webhookId");
      expect(cleared.all).not.toHaveProperty("webhookSecret");
      expect(cleared.all).not.toHaveProperty("pendingApp");
      expect(cleared.all).toMatchObject({
        credentials: { accessToken: "access-2", refreshToken: "refresh-1" },
        cursors: column.cursors,
        cardLiabilityAccountId: "card"
      });
    }));

  test("a push-only bill payment account saved blank stops payments from the earlier mode's account", ({
    client,
    db
  }) =>
    twoCompanies(db, async (ours) => {
      // Connected in provider mode first, then reconnected push-only: the
      // provider pair stays stored, and the push-only form does not offer it.
      await connect(ours, "push-only");
      await patchRampSettings(client, ours.companyId, {
        metadata: {
          statementBankAccountId: "bank-old",
          cardLiabilityAccountId: "card-old",
          cashbackIncomeAccountId: "cashback"
        }
      });
      const before = (await stored(client, ours)).column;

      // The route saves the stored install with the form laid over it.
      await patchRampSettings(client, ours.companyId, {
        metadata: {
          ...(before as Record<string, unknown>),
          billPaymentBankAccountId: "",
          billPaymentCardAccountId: "card-new"
        }
      });

      const after = (await stored(client, ours)).column as Record<
        string,
        unknown
      >;
      expect(
        rampBillPaymentAccounts(
          after as Parameters<typeof rampBillPaymentAccounts>[0]
        )
      ).toEqual({ bankAccountId: undefined, cardAccountId: "card-new" });
      expect(after).toMatchObject({
        syncMode: "push-only",
        cardLiabilityAccountId: "card-old",
        cashbackIncomeAccountId: "cashback",
        billPaymentCardAccountId: "card-new"
      });
      expect(after).not.toHaveProperty("statementBankAccountId");
      expect(after).not.toHaveProperty("billPaymentBankAccountId");
    }));

  test("a save that leaves the bill payment accounts out keeps the earlier mode's accounts", ({
    client,
    db
  }) =>
    twoCompanies(db, async (ours) => {
      await connect(ours, "push-only");
      await patchRampSettings(client, ours.companyId, {
        metadata: {
          statementBankAccountId: "bank-old",
          cardLiabilityAccountId: "card-old"
        }
      });
      await patchRampSettings(client, ours.companyId, {
        metadata: { syncMode: "push-only", pullVendors: "true" }
      });

      const after = (await stored(client, ours)).column;
      expect(
        rampBillPaymentAccounts(
          after as Parameters<typeof rampBillPaymentAccounts>[0]
        )
      ).toEqual({ bankAccountId: "bank-old", cardAccountId: "card-old" });
    }));

  test("a new grant drops what the last one held and it does not", ({
    client,
    db
  }) =>
    twoCompanies(db, async (ours) => {
      await connect(ours);
      await saveRampOAuthConnection(ours.db, ours.companyId, {
        credentials: { type: "oauth2", accessToken: "access-2" },
        updatedBy: "system"
      });

      expect((await stored(client, ours)).all).toEqual({
        credentials: {
          type: "oauth2",
          environment: "production",
          accessToken: "access-2"
        }
      });
    }));
});

describe("rampOnUninstall", () => {
  const carbon = (status: string): Connection => ({
    id: "carbon",
    status,
    remote_provider_name: "Carbon"
  });
  const rillet = (status: string): Connection => ({
    id: "rillet",
    status,
    remote_provider_name: "Rillet"
  });
  /** Uninstalls as the route does: the row is inactive when the hook runs. */
  const uninstall = async (
    client: SupabaseClient<Database>,
    company: Company,
    connections: Connection[],
    syncMode?: "provider" | "push-only"
  ) => {
    const business = { connections, webhooks: ["webhook-1", "someone-else"] };
    businesses.set(tokenOf(company), business);
    await connect(company, syncMode);
    await patchRampWebhook(client, company.companyId, {
      webhookId: "webhook-1",
      webhookSecret: "whsec_1"
    });
    await patchRampConnection(client, company.companyId, connections[0]!.id);
    await company.db
      .updateTable("companyIntegration")
      .set({ active: false })
      .where("id", "=", "ramp")
      .where("companyId", "=", company.companyId)
      .execute();

    await rampOnUninstall(company.companyId);

    expect(business.webhooks).toEqual(["someone-else"]);
    const { column } = await stored(client, company);
    expect(column).not.toHaveProperty("webhookId");
    expect(column).not.toHaveProperty("connectionId");
    return business.connections.map((c) => [c.id, c.status]);
  };

  test("unlinks the connection that is Carbon's", ({ client, db }) =>
    twoCompanies(db, async (ours) => {
      expect(await uninstall(client, ours, [carbon("linked")])).toEqual([
        ["carbon", "unlinked"]
      ]);
    }));

  // An install made before Carbon refused to adopt a peer's connection still
  // carries that peer's id.
  test("leaves the seat to another system that holds it, even when the install took its id", ({
    client,
    db
  }) =>
    twoCompanies(db, async (ours) => {
      expect(
        await uninstall(client, ours, [rillet("linked"), carbon("unlinked")])
      ).toEqual([
        ["rillet", "linked"],
        ["carbon", "unlinked"]
      ]);
    }));

  test("never touches the seat in push-only mode", ({ client, db }) =>
    twoCompanies(db, async (ours) => {
      expect(
        await uninstall(client, ours, [carbon("linked")], "push-only")
      ).toEqual([["carbon", "linked"]]);
    }));
});

describe("the hourly push of Carbon's accounts, cost centers and projects", () => {
  // The fake Ramp refuses any request it does not know, as Ramp refuses these
  // without `accounting:write`.
  test("sends nothing while another system holds Ramp's accounting connection", ({
    client,
    db
  }) =>
    twoCompanies(db, async (ours) => {
      businesses.set(tokenOf(ours), { connections: [], webhooks: [] });
      await connect(ours, "push-only");

      expect(await pushChartOfAccounts(client, ours.companyId)).toMatchObject({
        pushed: 0
      });
      expect(await pushCostCenters(client, ours.companyId)).toMatchObject({
        pushed: 0
      });
      expect(await pushProjects(client, ours.companyId)).toMatchObject({
        pushed: 0
      });
    }));
});

describe("rampHealthcheck", () => {
  const check = async (
    client: SupabaseClient<Database>,
    company: Company,
    holder: "Carbon" | "Rillet",
    {
      syncMode,
      status = "linked"
    }: { syncMode?: "push-only"; status?: string } = {}
  ) => {
    businesses.set(tokenOf(company), {
      connections: [{ id: "c", status, remote_provider_name: holder }],
      webhooks: []
    });
    await connect(company, syncMode);
    return rampHealthcheck(company.companyId, {});
  };

  test("needs Carbon's own live connection and a card account, unless another system posts the ledger", ({
    client,
    db
  }) =>
    twoCompanies(db, async (ours, theirs) => {
      expect(await check(client, ours, "Carbon")).toBe(false);
      await patchRampSettings(client, ours.companyId, {
        metadata: { cardLiabilityAccountId: "card" }
      });
      expect(await check(client, ours, "Carbon")).toBe(true);
      expect(await check(client, ours, "Rillet")).toBe(false);
      expect(await check(client, ours, "Carbon", { status: "unlinked" })).toBe(
        false
      );

      expect(
        await check(client, theirs, "Rillet", { syncMode: "push-only" })
      ).toBe(true);
      // Ramp refuses a token it no longer knows: the fix is a reconnect.
      businesses.delete(tokenOf(theirs));
      expect(await rampHealthcheck(theirs.companyId, {})).toEqual({
        healthy: false,
        reason:
          "Ramp refused Carbon's access. Uninstall Ramp and connect it again."
      });
    }));

  test("names the scopes a reconnect must grant, and does not judge an install with none recorded", ({
    client,
    db
  }) =>
    twoCompanies(db, async (ours) => {
      await patchRampSettings(client, ours.companyId, {
        metadata: { cardLiabilityAccountId: "card" }
      });
      expect(await check(client, ours, "Carbon")).toBe(true);
      const grant = (grantedScopes: string[]) =>
        saveRampOAuthConnection(ours.db, ours.companyId, {
          credentials: {
            type: "oauth2",
            accessToken: tokenOf(ours),
            refreshToken: "refresh-1",
            expiresAt: EXPIRES
          },
          grantedScopes,
          updatedBy: "system"
        });

      await grant(
        RAMP_PROVIDER_SCOPES.filter((scope) => scope !== "repayments:read")
      );
      expect(await rampHealthcheck(ours.companyId, {})).toEqual({
        healthy: false,
        reason: "Reconnect Ramp to grant: repayments:read"
      });

      await grant([...RAMP_PROVIDER_SCOPES]);
      expect(await rampHealthcheck(ours.companyId, {})).toBe(true);
    }));

  test("reads the company's own install only", ({ client, db }) =>
    twoCompanies(db, async (ours, theirs) => {
      await connect(theirs);
      expect(await getRampIntegration(client, ours.companyId)).toBeNull();
      expect(await rampHealthcheck(ours.companyId, {})).toBe(false);
    }));
});

describe("applyPartyContactRequirements", () => {
  const needsSupplier = {
    requiresPartyContactAndLocation: ["supplier" as const]
  };
  const settings = (company: Company) =>
    company.db
      .selectFrom("companySettings")
      .select([
        "requireSupplierContactAndLocation as supplier",
        "requireCustomerContactAndLocation as customer"
      ])
      .where("id", "=", company.companyId)
      .executeTakeFirstOrThrow();

  test("turns one company's setting on once, and says so once", ({
    client,
    db
  }) =>
    twoCompanies(db, async (ours, theirs) => {
      const apply = () =>
        applyPartyContactRequirements(client, ours.companyId, needsSupplier);

      expect(await apply()).toEqual(["requireSupplierContactAndLocation"]);
      expect(await apply()).toEqual([]);
      expect(await settings(ours)).toEqual({
        supplier: true,
        customer: false
      });
      expect(await settings(theirs)).toEqual({
        supplier: false,
        customer: false
      });
    }));

  // What it returns is logged as done, so it may not guess.
  test("throws when it cannot read the settings, or there are none", async ({
    client
  }) => {
    const nobody = crypto.randomUUID();
    await expect(
      applyPartyContactRequirements(client, nobody, needsSupplier)
    ).rejects.toThrow(nobody);
    await expect(
      applyPartyContactRequirements(
        client.schema("unexposed" as never) as never,
        nobody,
        needsSupplier
      )
    ).rejects.toThrow("Could not read companySettings");
  });
});
