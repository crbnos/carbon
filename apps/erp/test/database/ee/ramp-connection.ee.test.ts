// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Runs against the local stack; skipped without one. Which parts of a Ramp
// install each save owns, what an uninstall takes down at Ramp, and the company
// setting a connect turns on. Only Ramp's API is faked.

import type { Database } from "@carbon/database";
import { resolveIntegrationSecrets } from "@carbon/ee/integrations/secrets";
import { rampHealthcheck, rampOnUninstall } from "@carbon/ee/ramp/hooks.server";
import { getRampIntegration } from "@carbon/ee/ramp.server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, vi } from "vitest";
// Not in the package's exports.
import {
  clearRampConnectionState,
  patchRampConnection,
  patchRampCursor,
  patchRampOAuthCredentials,
  patchRampRefreshedTokens,
  patchRampSettings,
  patchRampWebhook
} from "@packages/ee/src/ramp/lib/state";
import { applyPartyContactRequirements } from "@packages/ee/src/sync/party-contact";
import { alwaysPostFixture, type Fixture } from "../fixtures/always-post";
import { postgrestTest } from "../fixtures/local-supabase";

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

async function twoCompanies(
  run: (ours: Fixture, theirs: Fixture) => Promise<void>
) {
  const fixtures = await Promise.all([
    alwaysPostFixture(),
    alwaysPostFixture()
  ]);
  try {
    await run(...(fixtures as [Fixture, Fixture]));
  } finally {
    for (const f of fixtures) await f.cleanup();
  }
}

/** The whole stored install: the column and the vault, merged. */
async function stored(client: SupabaseClient<Database>, f: Fixture) {
  const row = await f.db
    .selectFrom("companyIntegration")
    .select(["metadata", "active"])
    .where("id", "=", "ramp")
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return {
    active: row.active,
    column: row.metadata,
    all: await resolveIntegrationSecrets(
      client,
      f.companyId,
      "ramp",
      row.metadata
    )
  };
}

/** Our install's token; also what the fake Ramp knows the business by. */
const tokenOf = (f: Fixture) => `access-${f.companyId}`;
const EXPIRES = "2099-01-01T00:00:00.000Z";

const connect = (
  client: SupabaseClient<Database>,
  f: Fixture,
  syncMode?: "provider" | "push-only"
) =>
  patchRampOAuthCredentials(client, f.companyId, {
    credentials: {
      type: "oauth2",
      accessToken: tokenOf(f),
      refreshToken: "refresh-1",
      expiresAt: EXPIRES
    },
    syncMode,
    updatedBy: "system"
  });

describe("what each Ramp save owns", () => {
  postgrestTest(
    "settings, tokens, connection, webhook and cursors leave each other's values alone",
    (client) =>
      twoCompanies(async (ours, theirs) => {
        await connect(client, theirs);
        const before = await stored(client, theirs);

        await connect(client, ours);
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
            expiresAt: "2099-02-02T00:00:00.000Z"
          },
          connectionId: "connection-1",
          webhookId: "webhook-1",
          cursors: { repaymentsRepaidAt: "2026-09-11T15:00:00.000Z" },
          cardLiabilityAccountId: "card",
          pullTransactions: "false"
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

        await clearRampConnectionState(client, ours.companyId);
        const cleared = await stored(client, ours);
        expect(cleared.all).not.toHaveProperty("connectionId");
        expect(cleared.all).not.toHaveProperty("webhookId");
        expect(cleared.all).not.toHaveProperty("webhookSecret");
        expect(cleared.all).toMatchObject({
          credentials: { accessToken: "access-2", refreshToken: "refresh-1" },
          cursors: column.cursors,
          cardLiabilityAccountId: "card"
        });
      })
  );

  postgrestTest(
    "a new grant drops what the last one held and it does not",
    (client) =>
      twoCompanies(async (ours) => {
        await connect(client, ours);
        await patchRampOAuthCredentials(client, ours.companyId, {
          credentials: { type: "oauth2", accessToken: "access-2" },
          updatedBy: "system"
        });

        expect((await stored(client, ours)).all).toEqual({
          credentials: { type: "oauth2", accessToken: "access-2" }
        });
      })
  );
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
    f: Fixture,
    connections: Connection[],
    syncMode?: "provider" | "push-only"
  ) => {
    const business = { connections, webhooks: ["webhook-1", "someone-else"] };
    businesses.set(tokenOf(f), business);
    await connect(client, f, syncMode);
    await patchRampWebhook(client, f.companyId, {
      webhookId: "webhook-1",
      webhookSecret: "whsec_1"
    });
    await patchRampConnection(client, f.companyId, connections[0]!.id);
    await f.db
      .updateTable("companyIntegration")
      .set({ active: false })
      .where("id", "=", "ramp")
      .where("companyId", "=", f.companyId)
      .execute();

    await rampOnUninstall(f.companyId);

    expect(business.webhooks).toEqual(["someone-else"]);
    const { column } = await stored(client, f);
    expect(column).not.toHaveProperty("webhookId");
    expect(column).not.toHaveProperty("connectionId");
    return business.connections.map((c) => [c.id, c.status]);
  };

  postgrestTest("unlinks the connection that is Carbon's", (client) =>
    twoCompanies(async (ours) => {
      expect(await uninstall(client, ours, [carbon("linked")])).toEqual([
        ["carbon", "unlinked"]
      ]);
    })
  );

  // An install made before Carbon refused to adopt a peer's connection still
  // carries that peer's id.
  postgrestTest(
    "leaves the seat to another system that holds it, even when the install took its id",
    (client) =>
      twoCompanies(async (ours) => {
        expect(
          await uninstall(client, ours, [rillet("linked"), carbon("unlinked")])
        ).toEqual([
          ["rillet", "linked"],
          ["carbon", "unlinked"]
        ]);
      })
  );

  postgrestTest("never touches the seat in push-only mode", (client) =>
    twoCompanies(async (ours) => {
      expect(
        await uninstall(client, ours, [carbon("linked")], "push-only")
      ).toEqual([["carbon", "linked"]]);
    })
  );
});

describe("rampHealthcheck", () => {
  const check = async (
    client: SupabaseClient<Database>,
    f: Fixture,
    holder: "Carbon" | "Rillet",
    {
      syncMode,
      status = "linked"
    }: { syncMode?: "push-only"; status?: string } = {}
  ) => {
    businesses.set(tokenOf(f), {
      connections: [{ id: "c", status, remote_provider_name: holder }],
      webhooks: []
    });
    await connect(client, f, syncMode);
    return rampHealthcheck(f.companyId, {});
  };

  postgrestTest(
    "needs Carbon's own live connection and a card account, unless another system posts the ledger",
    (client) =>
      twoCompanies(async (ours, theirs) => {
        expect(await check(client, ours, "Carbon")).toBe(false);
        await patchRampSettings(client, ours.companyId, {
          metadata: { cardLiabilityAccountId: "card" }
        });
        expect(await check(client, ours, "Carbon")).toBe(true);
        expect(await check(client, ours, "Rillet")).toBe(false);
        expect(
          await check(client, ours, "Carbon", { status: "unlinked" })
        ).toBe(false);

        expect(
          await check(client, theirs, "Rillet", { syncMode: "push-only" })
        ).toBe(true);
        businesses.delete(tokenOf(theirs));
        expect(await rampHealthcheck(theirs.companyId, {})).toBe(false);
      })
  );

  postgrestTest("reads the company's own install only", (client) =>
    twoCompanies(async (ours, theirs) => {
      await connect(client, theirs);
      expect(await getRampIntegration(client, ours.companyId)).toBeNull();
      expect(await rampHealthcheck(ours.companyId, {})).toBe(false);
    })
  );
});

describe("applyPartyContactRequirements", () => {
  const needsSupplier = {
    requiresPartyContactAndLocation: ["supplier" as const]
  };
  const settings = (f: Fixture) =>
    f.db
      .selectFrom("companySettings")
      .select([
        "requireSupplierContactAndLocation as supplier",
        "requireCustomerContactAndLocation as customer"
      ])
      .where("id", "=", f.companyId)
      .executeTakeFirstOrThrow();

  postgrestTest(
    "turns one company's setting on once, and says so once",
    (client) =>
      twoCompanies(async (ours, theirs) => {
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
      })
  );

  // What it returns is logged as done, so it may not guess.
  postgrestTest(
    "throws when it cannot read the settings, or there are none",
    async (client) => {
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
    }
  );
});
