// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Clearing an accounting integration's account, tax code and dimension value
// mappings: what is removed, and what stays.
import {
  createMappingService,
  getAccountMappings,
  getDimensionValueMappings,
  getTaxCodeMappings,
  upsertAccountMappings,
  upsertDimensionValueMapping,
  upsertTaxCodeMappings
} from "@carbon/ee/accounting";
import { type Company, seedBatch, USER } from "@tests/helpers/company";
import { testId } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import * as settings from "~/modules/settings/settings.server";
import {
  dimensionValueRowChanges,
  taxCodeRowChanges
} from "~/modules/settings/ui/Integrations/mapping-changes";

const INTEGRATIONS = { "settings.integrations": "all" } as const;

const byAccount = <T extends { accountId: string }>(rows: T[]) =>
  rows.toSorted((a, b) => a.accountId.localeCompare(b.accountId));

describe("clearing an account mapping", () => {
  const mapped = async (company: Company, integration: string) => {
    const { data, error } = await getAccountMappings(company.db, {
      companyId: company.companyId,
      integration
    });
    if (error) throw new Error(error);
    return byAccount(
      (data ?? []).map(({ accountId, externalId }) => ({
        accountId,
        externalId
      }))
    );
  };

  /** Supplies and sales mapped in QuickBooks; supplies also in Ramp's own
   *  account rows, which share the entity type. */
  const withMappings = async (company: Company) => {
    const saved = await upsertAccountMappings(company.db, {
      companyId: company.companyId,
      integration: "quickbooks",
      userId: USER,
      mappings: [
        { accountId: company.account("supplies"), externalId: "qb-supplies" },
        { accountId: company.account("sales"), externalId: "qb-sales" }
      ]
    });
    if (saved.error) throw new Error(saved.error);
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
      byAccount([
        {
          accountId: otherCompany.account("supplies"),
          externalId: "qb-supplies"
        },
        { accountId: otherCompany.account("sales"), externalId: "qb-sales" }
      ])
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
      byAccount([
        { accountId: company.account("supplies"), externalId: "qb-supplies" },
        { accountId: company.account("sales"), externalId: "qb-sales" }
      ])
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
      byAccount([
        { accountId: company.account("supplies"), externalId: "qb-supplies" },
        { accountId: company.account("sales"), externalId: "qb-sales" }
      ])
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

describe("clearing a tax code mapping", () => {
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
      .toSorted((a, b) => a.direction.localeCompare(b.direction));
  };

  // The screen posts the rates the row loaded with, and a kept rate is not
  // sent again: this file stubs no provider, so a save that asked QuickBooks
  // for its rates would fail to load them.
  test("clears the rate a row emptied and keeps the other, without asking the provider", async ({
    as,
    company
  }) => {
    const taxCodeId = await withTaxCodeMapped(company);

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
});

describe("clearing a dimension value mapping", () => {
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
