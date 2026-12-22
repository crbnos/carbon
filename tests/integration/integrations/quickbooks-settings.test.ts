// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise","QUICKBOOKS_CLIENT_ID":"client","QUICKBOOKS_CLIENT_SECRET":"secret"}

// The QuickBooks Online settings screens, end to end but for Intuit's own API.
import { issueOAuthState } from "@carbon/auth/oauth-state.server";
import {
  createMappingService,
  getAccountMappings,
  getDimensionValueMappings,
  getTaxCodeMappings,
  upsertAccountMappings,
  upsertDimensionValueMapping,
  upsertTaxCodeMappings
} from "@carbon/ee/accounting";
import {
  type AccountName,
  ACCOUNTS,
  type Company,
  seedBatch,
  unwrap,
  USER
} from "@tests/helpers/company";
import { testId } from "@tests/helpers/database";
import { employeeSession } from "@tests/helpers/session";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test as base } from "@tests/helpers/test";
import { afterEach, beforeEach, describe, vi } from "vitest";
// The callback reads the stored integration through `api`, bound here.
import "~/modules/carbon.server";
import * as settings from "~/modules/settings/settings.server";
import {
  getProviderTaxRateOptions,
  upsertCompanyIntegration
} from "~/modules/settings/settings.service";
import {
  dimensionValueRowChanges,
  taxCodeRowChanges
} from "~/modules/settings/settings.utils";
import { loader as unlinkedParties } from "~/routes/api+/integrations.$id.unlinked-parties";
import { loader as oauthCallback } from "~/routes/api+/integrations.quickbooks.oauth";

/** Intuit's answer to a read of `/v3/company/<realm>/<path>` or a token call. */
let intuit: (path: string, query: string) => Response | undefined;

beforeEach(() => {
  intuit = () => undefined;
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (["localhost", "127.0.0.1"].includes(url.hostname))
      return real(input, init);
    if (url.hostname.endsWith(".xero.com"))
      return new Response("down", { status: 400 });
    if (!url.hostname.endsWith(".intuit.com"))
      throw new Error(`Unexpected call to ${url}`);
    const path = url.pathname.replace(/^\/v3\/company\/[^/]+/, "");
    return (
      intuit(path, url.searchParams.get("query") ?? "") ??
      Response.json(
        path.endsWith("/tokens/bearer")
          ? { access_token: "access", refresh_token: "refresh", expires_in: 60 }
          : { QueryResponse: {}, Preferences: {} }
      )
    );
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const refused = () =>
  Response.json(
    { Fault: { Error: [{ Message: "refused" }] } },
    { status: 400 }
  );

/** An install as the callback leaves it, its tokens in the vault. */
const connect = async (
  company: Company,
  id = "quickbooks",
  postingSync: { families?: Record<string, string> } = {}
) => {
  const saved = await upsertCompanyIntegration(getTestServiceRoleClient(), {
    id,
    active: true,
    metadata: {
      credentials: {
        type: "oauth2",
        accessToken: "access",
        refreshToken: "refresh",
        expiresAt: "2999-01-01T00:00:00.000Z",
        providerMetadata: { realmId: "realm-1", tenantId: "tenant-1" }
      },
      settings: { syncEnabled: false, postingSync }
    },
    companyId: company.companyId,
    updatedBy: USER
  });
  if (saved.error) throw saved.error;
};

const INTEGRATIONS = { "settings.integrations": "all" } as const;

const test = base.extend("session", async ({ company }) =>
  employeeSession(company, [
    { module: "Settings", page: "settings.integrations", level: "Edit" }
  ])
);

describe("the QuickBooks connection", () => {
  /** Where Intuit's redirect back sends the browser. */
  const callback = async (
    company: Company,
    session: { userId: string; headers: { Cookie: string } },
    /** Appended, so its `state` wins over the one issued. */
    query: string
  ) => {
    const issued = await issueOAuthState({
      integrationId: "quickbooks",
      userId: session.userId,
      companyId: company.companyId
    });
    const url = new URL("http://localhost/api/integrations/quickbooks/oauth");
    url.search = `state=${encodeURIComponent(issued.state)}&${query}`;
    const response = (await oauthCallback({
      request: new Request(url, {
        headers: {
          Cookie: [session.headers.Cookie, issued.cookie]
            .map((cookie) => cookie.split(";")[0])
            .join("; ")
        }
      }),
      params: {}
    } as never)) as Response;
    const location = new URL(response.headers.get("Location") ?? "about:blank");
    return {
      location: location.pathname + location.search,
      cookie: response.headers.get("Set-Cookie")
    };
  };

  test.for([
    {
      when: "the person refuses it in QuickBooks",
      query: "error=access_denied",
      reason: "denied"
    },
    {
      when: "the state is not the one issued",
      query: "code=code&realmId=realm-1&state=another",
      reason: "invalid-state"
    },
    {
      when: "QuickBooks names no company",
      query: "code=code",
      reason: "invalid-response"
    },
    {
      when: "QuickBooks refuses the code",
      query: "code=code&realmId=realm-1",
      token: refused,
      reason: "token-exchange"
    },
    {
      // A route's own user client reaches nothing in a test.
      when: "the connection cannot be saved",
      query: "code=code&realmId=realm-1",
      reason: "save-failed"
    }
  ])(
    "returns to the integrations page with the reason when $when",
    async ({ query, token, reason }, { company, session }) => {
      intuit = (path) =>
        path.endsWith("/tokens/bearer") ? token?.() : undefined;

      expect(await callback(company, session, query)).toEqual({
        location: `/x/settings/integrations?integration=quickbooks&error=${reason}`,
        // The state is used up either way.
        cookie: expect.stringContaining("oauth")
      });
    }
  );
});

describe("dimension sync", () => {
  test("names the targets QuickBooks offers when it refuses one", async ({
    as,
    company
  }) => {
    await connect(company);

    const result = await settings.updateDimensionSync(
      as.employee(INTEGRATIONS),
      {
        integrationId: "quickbooks",
        slots: [{ dimensionId: "location", target: "Class" }],
        onUnmappedDimensionValue: "warn"
      }
    );

    expect(result).toBeRefused({
      category: "rule",
      message:
        'Invalid dimension slot configuration. Unknown provider target "Class". The provider offers: class, department.'
    });
  });
});

describe("the tax directions shown after a failed read", () => {
  test.for([
    // A US company maps sales codes only: purchases would show its mapped
    // codes as unmapped.
    { provider: "quickbooks", directions: ["sales"] },
    { provider: "xero", directions: ["sales", "purchase"] }
  ])(
    "are $directions for $provider",
    async ({ provider, directions }, { company }) => {
      await connect(company, provider);
      intuit = refused;

      expect(
        await getProviderTaxRateOptions(
          getTestServiceRoleClient(),
          company.companyId,
          provider
        )
      ).toMatchObject({ optionsError: true, directions });
    }
  );
});

describe("turning sync on", () => {
  test("counts the active customers and suppliers QuickBooks would get", async ({
    company,
    // Made so its customer and supplier are there to be left out.
    otherCompany: _,
    session
  }) => {
    const { companyId, prefix } = company;
    await seedBatch(company, async (trx) => {
      const { id: customerStatusId } = await trx
        .insertInto("customerStatus")
        .values({ name: "Inactive ", companyId, createdBy: USER })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("customer")
        .values([
          {
            id: `${prefix}-linked`,
            readableId: "C-1",
            name: "Linked",
            companyId
          },
          {
            id: `${prefix}-elsewhere`,
            readableId: "C-2",
            name: "Linked in Xero",
            companyId
          },
          {
            id: `${prefix}-inactive`,
            readableId: "C-3",
            name: "Inactive",
            customerStatusId,
            companyId
          }
        ])
        .execute();
      await trx
        .insertInto("supplier")
        .values({
          id: `${prefix}-inactive-supplier`,
          readableId: "S-1",
          name: "Inactive",
          supplierStatus: "Inactive",
          companyId
        })
        .execute();
    });
    const link = (entityId: string, integration: string) =>
      createMappingService(company.db, companyId).link(
        "customer",
        entityId,
        integration,
        entityId
      );
    await link(`${prefix}-linked`, "quickbooks");
    await link(`${prefix}-elsewhere`, "xero");

    // The company's own customer and the one linked elsewhere; its supplier.
    expect(
      await unlinkedParties({
        request: new Request("http://localhost/", {
          headers: session.headers
        }),
        params: { id: "quickbooks" }
      } as never)
    ).toEqual({ customers: 2, suppliers: 1 });
  });

  /** A customer taxed under a code with no rate in QuickBooks, and an order
   *  line charged to the supplies account. */
  const withUnmappedUses = (company: Company) =>
    seedBatch(company, async (trx) => {
      const { companyId, customerId, prefix, supplierId } = company;
      const taxCodeId = `${prefix}-code`;
      await trx
        .insertInto("taxCode")
        .values({
          id: taxCodeId,
          name: "State 7%",
          companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("customerTax")
        .values({ customerId, companyId, taxCodeId })
        .onConflict((oc) => oc.column("customerId").doUpdateSet({ taxCodeId }))
        .execute();
      const interaction = await trx
        .insertInto("supplierInteraction")
        .values({ supplierId, companyId })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("purchaseOrder")
        .values({
          id: `${prefix}-po`,
          purchaseOrderId: "PO-1",
          supplierId,
          supplierInteractionId: interaction.id,
          currencyCode: "USD",
          exchangeRate: 1,
          status: "Draft",
          companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("purchaseOrderLine")
        .values({
          purchaseOrderId: `${prefix}-po`,
          purchaseOrderLineType: "G/L Account",
          accountId: company.account("supplies"),
          exchangeRate: 1,
          companyId,
          createdBy: USER
        })
        .execute();
    });

  const OFF = { ar: "none", ap: "documents" };

  // Labor absorption is an Expense account nothing uses: it is never asked for.
  const UNUSED: AccountName = "labor-absorption";

  test.for<{
    when: string;
    families?: Record<string, string>;
    unmapped: AccountName[];
    refusal?: string;
  }>([
    {
      when: "customer accounts and a used expense account are not mapped",
      unmapped: ["receivables", "sales-discount", "supplies", UNUSED],
      refusal: "Map the remaining 3 required accounts before turning on sync"
    },
    {
      when: "the same are not mapped and receivables are off",
      families: OFF,
      unmapped: ["receivables", "sales-discount", "supplies", UNUSED],
      refusal: "Map the remaining 1 required account before turning on sync"
    },
    {
      when: "only a sales tax code has no rate",
      unmapped: [UNUSED],
      refusal: "Map the remaining 1 tax code before turning on sync"
    },
    {
      when: "only customer accounts and a sales tax code are left, with receivables off",
      families: OFF,
      unmapped: ["receivables", "sales-discount", UNUSED]
    }
  ])(
    "asks only for what this company sends: $when",
    async ({ families, unmapped, refusal }, { as, company }) => {
      await connect(company, "quickbooks", families ? { families } : {});
      await withUnmappedUses(company);
      unwrap(
        await upsertAccountMappings(company.db, {
          companyId: company.companyId,
          integration: "quickbooks",
          userId: USER,
          mappings: (Object.keys(ACCOUNTS) as AccountName[])
            .filter((name) => !unmapped.includes(name))
            .map((name) => ({
              accountId: company.account(name),
              externalId: name
            }))
        }).then(({ data, error }) => ({
          data,
          error: error ? new Error(error) : null
        }))
      );
      intuit = (path) =>
        path.startsWith("/companyinfo/")
          ? Response.json({ CompanyInfo: { Id: "1", Country: "US" } })
          : undefined;

      const result = await settings.setIntegrationSyncEnabled(
        as.employee(INTEGRATIONS),
        { integrationId: "quickbooks", syncEnabled: true }
      );

      if (refusal) {
        expect(result).toBeRefused({ category: "rule", message: refusal });
      } else {
        expect(result).toBeOk({ syncEnabled: true });
      }
    }
  );
});

describe("clearing an account mapping", () => {
  /** Each mapped account and its provider account, in one integration. */
  const mapped = async (company: Company, integration: string) => {
    const { data, error } = await getAccountMappings(company.db, {
      companyId: company.companyId,
      integration
    });
    if (error) throw new Error(error);
    return (data ?? [])
      .map(({ accountId, externalId }) => ({ accountId, externalId }))
      .sort((a, b) => a.accountId.localeCompare(b.accountId));
  };

  /** Supplies and sales mapped in QuickBooks; supplies also in Ramp's own
   *  account rows, which share the entity type. */
  const withMappings = async (company: Company) => {
    unwrap(
      await upsertAccountMappings(company.db, {
        companyId: company.companyId,
        integration: "quickbooks",
        userId: USER,
        mappings: [
          { accountId: company.account("supplies"), externalId: "qb-supplies" },
          { accountId: company.account("sales"), externalId: "qb-sales" }
        ]
      }).then(({ data, error }) => ({
        data,
        error: error ? new Error(error) : null
      }))
    );
    await createMappingService(company.db, company.companyId).link(
      "account",
      company.account("supplies"),
      "ramp",
      "ramp-supplies"
    );
  };

  test("leaves the account unmapped in that integration only, beside the accounts mapped in the same save", async ({
    as,
    company
  }) => {
    await withMappings(company);

    const result = await settings.saveAccountMappings(
      as.employee(INTEGRATIONS),
      {
        integrationId: "quickbooks",
        mappings: [{ accountId: company.account("sales"), externalId: "qb-9" }],
        clear: [
          { accountId: company.account("supplies"), externalId: "qb-supplies" }
        ]
      }
    );

    expect(result).toBeOk({
      count: 1,
      clearedAccountIds: [company.account("supplies")]
    });
    expect(await mapped(company, "quickbooks")).toEqual([
      { accountId: company.account("sales"), externalId: "qb-9" }
    ]);
    expect(await mapped(company, "ramp")).toEqual([
      { accountId: company.account("supplies"), externalId: "ramp-supplies" }
    ]);
  });

  test("clears nothing of another company's mappings", async ({
    as,
    company,
    otherCompany
  }) => {
    await withMappings(otherCompany);

    const result = await settings.saveAccountMappings(
      as.employee(INTEGRATIONS),
      {
        integrationId: "quickbooks",
        clear: [
          {
            accountId: otherCompany.account("supplies"),
            externalId: "qb-supplies"
          }
        ]
      }
    );

    expect(result).toBeOk({ count: 0, clearedAccountIds: [] });
    expect(await mapped(otherCompany, "quickbooks")).toEqual(
      [
        {
          accountId: otherCompany.account("supplies"),
          externalId: "qb-supplies"
        },
        { accountId: otherCompany.account("sales"), externalId: "qb-sales" }
      ].sort((a, b) => a.accountId.localeCompare(b.accountId))
    );
  });

  test("is refused for an integration that does not map accounts", async ({
    as,
    company
  }) => {
    await withMappings(company);

    const result = await settings.saveAccountMappings(
      as.employee(INTEGRATIONS),
      {
        integrationId: "ramp",
        clear: [
          {
            accountId: company.account("supplies"),
            externalId: "ramp-supplies"
          }
        ]
      }
    );

    expect(result).toBeRefused({
      category: "rule",
      message: "This integration does not map accounts"
    });
    expect(await mapped(company, "ramp")).toEqual([
      { accountId: company.account("supplies"), externalId: "ramp-supplies" }
    ]);
  });

  test("is refused when the same save also maps the account", async ({
    as,
    company
  }) => {
    await withMappings(company);

    const result = await settings.saveAccountMappings(
      as.employee(INTEGRATIONS),
      {
        integrationId: "quickbooks",
        mappings: [
          { accountId: company.account("supplies"), externalId: "qb-9" }
        ],
        clear: [
          { accountId: company.account("supplies"), externalId: "qb-supplies" }
        ]
      }
    );

    expect(result).toBeRefused({ category: "validation" });
    expect(await mapped(company, "quickbooks")).toEqual(
      [
        { accountId: company.account("supplies"), externalId: "qb-supplies" },
        { accountId: company.account("sales"), externalId: "qb-sales" }
      ].sort((a, b) => a.accountId.localeCompare(b.accountId))
    );
  });

  // Another person re-mapped supplies after this page loaded: its clear names
  // the account it was read as, so the new mapping must not be removed.
  test("is refused, with nothing in the save applied, when the account was mapped again since it was read", async ({
    as,
    company
  }) => {
    await withMappings(company);

    const result = await settings.saveAccountMappings(
      as.employee(INTEGRATIONS),
      {
        integrationId: "quickbooks",
        mappings: [{ accountId: company.account("sales"), externalId: "qb-9" }],
        clear: [
          { accountId: company.account("supplies"), externalId: "qb-old" }
        ]
      }
    );

    expect(result).toBeRefused({
      category: "conflict",
      message:
        "An account's mapping changed since the page loaded. Reload to see it."
    });
    expect(await mapped(company, "quickbooks")).toEqual(
      [
        { accountId: company.account("supplies"), externalId: "qb-supplies" },
        { accountId: company.account("sales"), externalId: "qb-sales" }
      ].sort((a, b) => a.accountId.localeCompare(b.accountId))
    );
  });

  // A second tab cleared it first.
  test("accepts a clear of an account already unmapped, clearing nothing", async ({
    as,
    company
  }) => {
    await withMappings(company);
    const clear = [
      { accountId: company.account("supplies"), externalId: "qb-supplies" }
    ];
    await settings.saveAccountMappings(as.employee(INTEGRATIONS), {
      integrationId: "quickbooks",
      clear
    });

    const result = await settings.saveAccountMappings(
      as.employee(INTEGRATIONS),
      { integrationId: "quickbooks", clear }
    );

    expect(result).toBeOk({ count: 0, clearedAccountIds: [] });
    expect(await mapped(company, "quickbooks")).toEqual([
      { accountId: company.account("sales"), externalId: "qb-sales" }
    ]);
  });
});

describe("clearing a tax code or dimension value mapping", () => {
  /** A tax code of the company, mapped in QuickBooks for sales and purchases. */
  const withTaxCodeMapped = async (company: Company) => {
    const taxCodeId = testId();
    await seedBatch(company, (trx) =>
      trx
        .insertInto("taxCode")
        .values({
          id: taxCodeId,
          name: `State 7% ${taxCodeId}`,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
    const saved = await upsertTaxCodeMappings(company.db, {
      companyId: company.companyId,
      integration: "quickbooks",
      userId: USER,
      mappings: [
        {
          taxCodeId,
          direction: "sales",
          externalId: "qb-tax-7",
          externalName: "State",
          externalRate: 0.07
        },
        {
          taxCodeId,
          direction: "purchase",
          externalId: "qb-tax-7p",
          externalName: "State",
          externalRate: 0.07
        }
      ]
    });
    if (saved.error) throw new Error(saved.error);
    return taxCodeId;
  };

  const taxMapped = async (company: Company, taxCodeId: string) => {
    const { data, error } = await getTaxCodeMappings(company.db, {
      companyId: company.companyId,
      integration: "quickbooks"
    });
    if (error) throw new Error(error);
    return (data ?? [])
      .filter((mapping) => mapping.taxCodeId === taxCodeId)
      .map(({ direction, externalId }) => ({ direction, externalId }))
      .sort((a, b) => a.direction.localeCompare(b.direction));
  };

  // The screen posts the rates the row loaded with; a kept rate is not sent
  // again, so clearing one needs no provider rates.
  test("clears the rate a row emptied and keeps the other, with QuickBooks unreachable", async ({
    as,
    company
  }) => {
    const taxCodeId = await withTaxCodeMapped(company);
    intuit = () => refused();

    const result = await settings.saveTaxCodeMappings(
      as.employee(INTEGRATIONS),
      {
        integrationId: "quickbooks",
        ...taxCodeRowChanges({
          taxCodeId,
          salesExternalId: "qb-tax-7",
          salesLoadedExternalId: "qb-tax-7",
          purchaseLoadedExternalId: "qb-tax-7p"
        })
      }
    );

    expect(result).toBeOk({
      count: 0,
      cleared: [{ taxCodeId, direction: "purchase" }]
    });
    expect(await taxMapped(company, taxCodeId)).toEqual([
      { direction: "sales", externalId: "qb-tax-7" }
    ]);
  });

  test("refuses a clear of a rate re-mapped since the page loaded, and clears nothing", async ({
    as,
    company
  }) => {
    const taxCodeId = await withTaxCodeMapped(company);
    const remapped = await upsertTaxCodeMappings(company.db, {
      companyId: company.companyId,
      integration: "quickbooks",
      userId: USER,
      mappings: [
        {
          taxCodeId,
          direction: "sales",
          externalId: "qb-tax-8",
          externalName: "State",
          externalRate: 0.07
        }
      ]
    });
    if (remapped.error) throw new Error(remapped.error);

    const result = await settings.saveTaxCodeMappings(
      as.employee(INTEGRATIONS),
      {
        integrationId: "quickbooks",
        clear: [
          { taxCodeId, direction: "sales", externalId: "qb-tax-7" },
          { taxCodeId, direction: "purchase", externalId: "qb-tax-7p" }
        ]
      }
    );

    expect(result).toBeRefused({
      category: "conflict",
      message:
        "A rate of this tax code changed since the page loaded. Reload to see it."
    });
    expect(await taxMapped(company, taxCodeId)).toEqual([
      { direction: "purchase", externalId: "qb-tax-7p" },
      { direction: "sales", externalId: "qb-tax-8" }
    ]);
  });

  test("takes a clear of a rate already cleared, as from a second tab", async ({
    as,
    company
  }) => {
    const taxCodeId = await withTaxCodeMapped(company);
    const clear = [
      { taxCodeId, direction: "purchase" as const, externalId: "qb-tax-7p" }
    ];
    await settings.saveTaxCodeMappings(as.employee(INTEGRATIONS), {
      integrationId: "quickbooks",
      clear
    });

    const again = await settings.saveTaxCodeMappings(
      as.employee(INTEGRATIONS),
      { integrationId: "quickbooks", clear }
    );

    expect(again).toBeOk({ count: 0, cleared: [] });
    expect(await taxMapped(company, taxCodeId)).toEqual([
      { direction: "sales", externalId: "qb-tax-7" }
    ]);
  });

  test("clears nothing of another company's tax code mappings", async ({
    as,
    otherCompany
  }) => {
    const taxCodeId = await withTaxCodeMapped(otherCompany);

    const result = await settings.saveTaxCodeMappings(
      as.employee(INTEGRATIONS),
      {
        integrationId: "quickbooks",
        clear: [{ taxCodeId, direction: "sales", externalId: "qb-tax-7" }]
      }
    );

    expect(result).toBeOk({ count: 0, cleared: [] });
    expect(await taxMapped(otherCompany, taxCodeId)).toEqual([
      { direction: "purchase", externalId: "qb-tax-7p" },
      { direction: "sales", externalId: "qb-tax-7" }
    ]);
  });

  test("is refused for an integration that does not map tax codes", async ({
    as,
    company
  }) => {
    const taxCodeId = await withTaxCodeMapped(company);

    const result = await settings.saveTaxCodeMappings(
      as.employee(INTEGRATIONS),
      {
        integrationId: "rillet",
        clear: [{ taxCodeId, direction: "sales", externalId: "qb-tax-7" }]
      }
    );

    expect(result).toBeRefused({
      category: "rule",
      message: "This integration does not map tax codes"
    });
  });

  /** A cost center dimension value, mapped to a QuickBooks class. */
  const withDimensionValueMapped = async (company: Company) => {
    const dimensionId = testId();
    const valueId = testId();
    await seedBatch(company, async (trx) => {
      await trx
        .insertInto("dimension")
        .values({
          id: dimensionId,
          name: `Cost Center ${dimensionId}`,
          entityType: "CostCenter",
          companyGroupId: company.groupId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("costCenter")
        .values({
          id: valueId,
          name: "Shop",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });
    const saved = await upsertDimensionValueMapping(company.db, {
      companyId: company.companyId,
      integration: "quickbooks",
      dimensionId,
      valueId,
      externalId: "qb-class-1"
    });
    if (saved.error) throw new Error(saved.error);
    return { dimensionId, valueId };
  };

  const dimensionMapped = async (company: Company, dimensionId: string) => {
    const { data, error } = await getDimensionValueMappings(company.db, {
      companyId: company.companyId,
      integration: "quickbooks",
      dimensionId
    });
    if (error) throw new Error(error);
    return (data ?? []).map(({ valueId, externalId }) => ({
      valueId,
      externalId
    }));
  };

  test("leaves a cleared dimension value unmapped", async ({ as, company }) => {
    const value = await withDimensionValueMapped(company);

    const result = await settings.saveDimensionValueMappings(
      as.employee(INTEGRATIONS),
      {
        integrationId: "quickbooks",
        ...dimensionValueRowChanges({
          ...value,
          loadedExternalId: "qb-class-1"
        })
      }
    );

    expect(result).toBeOk({ count: 0, cleared: [value] });
    expect(await dimensionMapped(company, value.dimensionId)).toEqual([]);
  });

  test("refuses a clear of a dimension value re-mapped since the page loaded", async ({
    as,
    company
  }) => {
    const value = await withDimensionValueMapped(company);
    const remapped = await upsertDimensionValueMapping(company.db, {
      companyId: company.companyId,
      integration: "quickbooks",
      ...value,
      externalId: "qb-class-2"
    });
    if (remapped.error) throw new Error(remapped.error);

    const result = await settings.saveDimensionValueMappings(
      as.employee(INTEGRATIONS),
      {
        integrationId: "quickbooks",
        clear: [{ ...value, externalId: "qb-class-1" }]
      }
    );

    expect(result).toBeRefused({
      category: "conflict",
      message:
        "This value's mapping changed since the page loaded. Reload to see it."
    });
    expect(await dimensionMapped(company, value.dimensionId)).toEqual([
      { valueId: value.valueId, externalId: "qb-class-2" }
    ]);
  });

  test("clears nothing of another company's dimension value mappings", async ({
    as,
    otherCompany
  }) => {
    const value = await withDimensionValueMapped(otherCompany);

    const result = await settings.saveDimensionValueMappings(
      as.employee(INTEGRATIONS),
      {
        integrationId: "quickbooks",
        clear: [{ ...value, externalId: "qb-class-1" }]
      }
    );

    expect(result).toBeOk({ count: 0, cleared: [] });
    expect(await dimensionMapped(otherCompany, value.dimensionId)).toEqual([
      { valueId: value.valueId, externalId: "qb-class-1" }
    ]);
  });
});
