// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What
// the published settings operations write, and refuse, read back from the
// rows. The writes a page makes past RLS are in settings-scoping.test.ts, and
// one record's custom fields in record-custom-fields.test.ts.

import {
  clientRefusingWritesTo,
  keyCaller,
  type TwoCompanies
} from "@tests/helpers/callers";
import { type Company, seed, USER } from "@tests/helpers/company";
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import * as settings from "~/modules/settings/settings.server";
import { DataType } from "~/modules/shared/types";

type Client = TwoCompanies["client"];

describe("a settings page", () => {
  test("writes only the fields sent, of its own company", async ({
    as,
    company: ours,
    otherCompany
  }) => {
    const stored = (company: Company) =>
      company.db
        .selectFrom("companySettings")
        .select(["kanbanOutput", "requireSupplierContactEmail", "mrpRunTime"])
        .where("id", "=", company.companyId)
        .executeTakeFirstOrThrow();
    const before = await stored(ours);
    const theirsBefore = await stored(otherCompany);
    expect(before.kanbanOutput).not.toBe("label");

    const result = await settings.updateInventorySettings(
      as.employee({ "settings.inventory": "all" }),
      { kanbanOutput: "label" }
    );

    expect(result.error).toBeNull();
    expect(await stored(ours)).toEqual({ ...before, kanbanOutput: "label" });
    expect(await stored(otherCompany)).toEqual(theirsBefore);
  });

  test("stores the daily MRP time with its seconds, and clears it for the 3-hourly default", async ({
    as,
    company
  }) => {
    const ctx = as.employee({ "settings.planning": "all" });
    const stored = async () =>
      (
        await company.db
          .selectFrom("companySettings")
          .select("mrpRunTime")
          .where("id", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ).mrpRunTime;

    await settings.updatePlanningSettings(ctx, { mrpRunTime: "14:30" });
    expect(await stored()).toBe("14:30:00");
    await settings.updatePlanningSettings(ctx, { mrpRunTime: null });
    expect(await stored()).toBeNull();
  });

  // The week start change commits before the owners are written: its rows are
  // moved and MRP's actuals deleted, so MRP must run on every way out.
  test("runs MRP after a planning week start change whose owner it refuses", async ({
    as,
    company
  }) => {
    const result = await settings.updatePlanningSettings(
      as.employee({ "settings.planning": "all" }),
      {
        planningWeekStartDay: "Monday",
        locationResponsibleEmployee: {
          locationId: "not-a-location",
          responsibleEmployee: null
        }
      }
    );

    expect(result.error?.message).toBe("Location not found");
    expect(
      await company.db
        .selectFrom("companySettings")
        .select([
          "planningWeekStartDay",
          sql<boolean>`"lastMrpRunStartedAt" IS NOT NULL`.as("mrpRan")
        ])
        .where("id", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).toEqual({ planningWeekStartDay: "Monday", mrpRan: true });
  });

  test("runs no MRP when the planning week start is the day it was", async ({
    as,
    company
  }) => {
    const result = await settings.updatePlanningSettings(
      as.employee({ "settings.planning": "all" }),
      { planningWeekStartDay: "Sunday" }
    );

    expect(result.data).toMatchObject({ warning: null });
    expect(
      (
        await company.db
          .selectFrom("companySettings")
          .select("lastMrpRunStartedAt")
          .where("id", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ).lastMrpRunStartedAt
    ).toBeNull();
  });

  test("refuses a planning week start for a company with no settings row", async ({
    as,
    company
  }) => {
    await seed(company, (trx) =>
      trx
        .deleteFrom("companySettings")
        .where("id", "=", company.companyId)
        .execute()
    );

    const result = await settings.updatePlanningSettings(
      as.employee({ "settings.planning": "all" }),
      { planningWeekStartDay: "Monday" }
    );

    expect(result.error?.message).toBe("Failed to update planning settings");
  });

  test("saves the receivables billing address with its cleared fields", async ({
    as,
    company
  }) => {
    const ctx = as.employee({ "settings.invoicing": "all" });
    const save = (address: Record<string, string | null>) =>
      settings.updateInvoicingSettings(ctx, {
        accountsReceivableBillingAddress: address
      });

    await save({ name: "Acme", city: "Chicago", postalCode: "60601" });
    const result = await save({ city: null });

    expect(result.error).toBeNull();
    expect(
      await company.db
        .selectFrom("companyAccountsReceivableBillingAddress")
        .select(["name", "city", "postalCode", "updatedBy"])
        .where("id", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).toEqual({
      name: "Acme",
      city: null,
      postalCode: "60601",
      updatedBy: USER
    });
  });

  test("sends no recurring invoices via Stripe before Stripe is connected", async ({
    as,
    company
  }) => {
    const result = await settings.updateInvoicingSettings(
      as.employee({ "settings.invoicing": "all" }),
      { invoiceAutomation: "Post and Send via Stripe" }
    );

    expect(result.error?.category).toBe("rule");
    expect(
      await company.db
        .selectFrom("companySettings")
        .select("invoiceAutomation")
        .where("id", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).not.toEqual({ invoiceAutomation: "Post and Send via Stripe" });
  });

  const requirePauseReasonStored = async (company: Company) =>
    (
      await company.db
        .selectFrom("companySettings")
        .select("requirePauseReason")
        .where("id", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).requirePauseReason;

  test("saves Require a pause reason even before the company has any", async ({
    as,
    company
  }) => {
    const result = await settings.updateProductionSettings(
      as.employee({ "settings.production": "all" }),
      { requirePauseReason: true }
    );

    expect(result.error).toBeNull();
    expect(await requirePauseReasonStored(company)).toBe(true);
  });
});

describe("a location's staffing requirement", () => {
  // While it is on, the scheduler places work only where someone is manned.
  test("re-plans the location when it changes, and only then", async ({
    as,
    company
  }) => {
    const require = async () => {
      const result = await settings.updateProductionSettings(
        as.employee({ "settings.production": "all" }),
        {
          locationStaffing: {
            locationId: company.locationId,
            requiresStaffing: true
          }
        }
      );
      expect(result.error).toBeNull();
      return receivedEvents({ companyId: company.companyId })
        .filter(({ name }) => name === "carbon/schedule.inputs.changed")
        .map(({ data }) => data.entityId);
    };

    expect(await require()).toEqual([company.locationId]);
    expect(await require()).toEqual([company.locationId]);
    expect(
      await company.db
        .selectFrom("location")
        .select("requiresStaffing")
        .where("id", "=", company.locationId)
        .executeTakeFirstOrThrow()
    ).toEqual({ requiresStaffing: true });
  });
});

describe("a printer route", () => {
  const PRINTING = { "settings.printing": "all" } as const;
  const route = {
    name: "Zebra 2x1",
    format: "zpl" as const,
    mediaSizeId: "label2x1",
    printerUrl: "https://pbx.example/print"
  };
  const routesOf = (company: Company) =>
    company.db
      .selectFrom("printerRoute")
      .selectAll()
      .where("companyId", "=", company.companyId)
      .execute();
  const seedRoute = async (
    company: Company,
    client: Client,
    apiKey: string
  ) => {
    const id = `${company.prefix}-route`;
    await seed(company, (trx) =>
      trx
        .insertInto("printerRoute")
        .values({
          id,
          companyId: company.companyId,
          name: "Old",
          format: "zpl",
          mediaSizeId: "label2x1",
          printerUrl: "https://pbx.example/old"
        })
        .execute()
    );
    await client.rpc("set_printer_api_key", {
      p_company_id: company.companyId,
      p_printer_route_id: id,
      p_api_key: apiKey
    });
    return id;
  };
  const keyOf = async (company: Company, client: Client, id: string) =>
    (
      await client.rpc("get_printer_api_key", {
        p_company_id: company.companyId,
        p_printer_route_id: id
      })
    ).data;

  test("keeps its saved API key when the field is blank, and changes or removes it when asked", async ({
    as,
    client,
    company
  }) => {
    const id = await seedRoute(company, client, "first");
    const save = async (sent: { apiKey?: string; removeApiKey?: string }) => {
      const result = await settings.savePrinterRoute(as.employee(PRINTING), {
        ...route,
        id,
        ...sent
      });
      expect(result.error).toBeNull();
      return keyOf(company, client, id);
    };

    expect(await save({})).toBe("first");
    expect(await save({ apiKey: "   " })).toBe("first");
    expect(await save({ apiKey: "second" })).toBe("second");
    // The key is in the vault, never on the route row.
    expect(JSON.stringify(await routesOf(company))).not.toContain("second");
    expect(await routesOf(company)).toMatchObject([
      { id, name: "Zebra 2x1", hasApiKey: true }
    ]);
    // Whatever the field holds.
    expect(await save({ apiKey: "typed", removeApiKey: "on" })).toBeNull();
    expect(await routesOf(company)).toMatchObject([{ id, hasApiKey: false }]);
  });

  test("needs a media size for labels, and none for documents", async ({
    as,
    company
  }) => {
    const ctx = as.employee(PRINTING);
    const label = await settings.savePrinterRoute(ctx, {
      ...route,
      mediaSizeId: ""
    });
    expect(label.error).toMatchObject({
      category: "validation",
      message: expect.stringContaining("Media size is required")
    });
    expect(await routesOf(company)).toEqual([]);

    const document = await settings.savePrinterRoute(ctx, {
      ...route,
      format: "pdf",
      mediaSizeId: ""
    });
    expect(document.error).toBeNull();
    expect(await routesOf(company)).toMatchObject([
      { format: "pdf", mediaSizeId: null }
    ]);
  });

  test("is not left behind by a create whose key cannot be stored", async ({
    as,
    company
  }) => {
    const result = await settings.savePrinterRoute(
      as.employee(PRINTING, {
        system: clientRefusingWritesTo("rpc/set_printer_api_key")
      }),
      { ...route, apiKey: "secret" }
    );

    expect(result.error).toMatchObject({
      category: "internal",
      message: "Failed to save the printer API key"
    });
    expect(await routesOf(company)).toEqual([]);
  });

  test("takes its key and its assignments with it when deleted, and no others", async ({
    as,
    client,
    company
  }) => {
    const id = await seedRoute(company, client, "secret");
    const printing = (cleared: string | null) => ({
      assignments: {
        "loc-1": {
          defaultPrinterRouteId: cleared,
          shipping: { printerRouteId: "route-2", autoPrint: true },
          receiving: { printerRouteId: cleared, autoPrint: false },
          workCenters: {
            "wc-1": { printerRouteId: cleared, autoPrint: true },
            "wc-2": { printerRouteId: "route-2", autoPrint: true }
          }
        }
      }
    });
    await company.db
      .updateTable("companySettings")
      .set({ printing: JSON.stringify(printing(id)) })
      .where("id", "=", company.companyId)
      .execute();

    const result = await settings.removePrinterRoute(as.employee(PRINTING), {
      id
    });

    expect(result.error).toBeNull();
    expect(await routesOf(company)).toEqual([]);
    // `get_printer_api_key` finds no key without its route: read the vault.
    const { rows } = await sql`
      SELECT name FROM vault.secrets
      WHERE name = ${`printer:${company.companyId}:${id}`}`.execute(company.db);
    expect(rows).toEqual([]);
    const saved = await company.db
      .selectFrom("companySettings")
      .select("printing")
      .where("id", "=", company.companyId)
      .executeTakeFirstOrThrow();
    expect(saved.printing).toEqual(printing(null));
  });

  test("keeps its key when RLS or its company keeps the route", async ({
    as,
    client,
    company,
    otherCompany
  }) => {
    const id = await seedRoute(company, client, "secret");
    const foreign = await seedRoute(otherCompany, client, "their secret");

    // A caller RLS refuses the delete, without an error.
    await settings.removePrinterRoute(
      as.employee(PRINTING, {
        caller: await keyCaller(company, { "settings.printing": "View" })
      }),
      { id }
    );
    await settings.removePrinterRoute(as.employee(PRINTING), { id: foreign });

    expect(await keyOf(company, client, id)).toBe("secret");
    expect(await keyOf(otherCompany, client, foreign)).toBe("their secret");
    expect(await routesOf(otherCompany)).toMatchObject([{ id: foreign }]);
  });
});

describe("managing the companies of a group", () => {
  test("is refused to a user outside Carbon", async ({ as, company }) => {
    const userId = `${company.prefix}-outsider`;
    await seed(company, (trx) =>
      trx
        .insertInto("user")
        .values({
          id: userId,
          email: `${userId}@acme.com`,
          firstName: "Sam",
          lastName: "Test"
        })
        .execute()
    );

    const result = await settings.updateSubsidiaryDetails(
      as.employee({ settings: "all" }, { userId }),
      {
        id: company.companyId,
        name: "Renamed",
        addressLine1: "1 Main St",
        city: "Springfield",
        postalCode: "12345",
        countryCode: "US",
        baseCurrencyCode: "USD",
        timezone: "America/New_York"
      }
    );

    expect(result.error?.category).toBe("forbidden");
    expect(
      await company.db
        .selectFrom("company")
        .select("name")
        .where("id", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).toEqual({ name: company.prefix });
  });
});

describe("an accounting integration", () => {
  const INTEGRATIONS = { "settings.integrations": "all" } as const;
  const connect = (company: Company, stored: Record<string, unknown>) =>
    seed(company, (trx) =>
      trx
        .insertInto("companyIntegration")
        .values({
          id: "xero",
          active: true,
          metadata: JSON.stringify({ tenantId: "t-1", settings: stored }),
          companyId: company.companyId
        })
        .execute()
    );
  const metadataOf = async (company: Company) =>
    (
      await company.db
        .selectFrom("companyIntegration")
        .select("metadata")
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).metadata as Record<string, any>;

  test("does not turn sync on while a required account is unmapped", async ({
    as,
    company
  }) => {
    await connect(company, { syncEnabled: false });

    const result = await settings.setIntegrationSyncEnabled(
      as.employee(INTEGRATIONS),
      { integrationId: "xero", syncEnabled: true }
    );

    expect(result.error?.category).toBe("rule");
    expect((await metadataOf(company)).settings).toEqual({
      syncEnabled: false
    });
  });

  test("saves posting sync in the v3 shape, keeping the keys the form does not own", async ({
    as,
    company,
    otherCompany
  }) => {
    const stored = {
      syncEnabled: true,
      postingSync: {
        enabled: false,
        includeManual: true,
        consolidation: "daily",
        sourceTypes: ["Sales Invoice"],
        lastReconciliation: { at: "2026-10-01" }
      }
    };
    await connect(company, stored);
    await connect(otherCompany, stored);

    const result = await settings.updatePostingSync(as.employee(INTEGRATIONS), {
      integrationId: "xero",
      sourceTypeConfigs: ["Sales Shipment|daily-summary"],
      familyAr: "documents",
      familyAp: "none",
      familyCreditMemo: "none",
      familySupplierCredit: "none",
      periodLockPolicy: "park"
    });

    expect(result.error).toBeNull();
    const saved = await metadataOf(company);
    expect(saved.tenantId).toBe("t-1");
    expect(saved.settings.syncEnabled).toBe(true);
    expect(saved.settings.postingSync).toEqual({
      lastReconciliation: { at: "2026-10-01" },
      families: {
        ar: "documents",
        ap: "none",
        creditMemo: "none",
        supplierCredit: "none"
      },
      sourceTypes: expect.objectContaining({
        "Sales Shipment": { enabled: true, granularity: "daily-summary" },
        "Transfer Receipt": { enabled: true, granularity: "individual" }
      }),
      periodLockPolicy: "park"
    });
    expect((await metadataOf(otherCompany)).settings).toEqual(stored);
  });

  test("moves the sync operations that may move, and says why of the rest", async ({
    as,
    company: ours,
    otherCompany
  }) => {
    const operation = async (
      company: Company,
      key: string,
      status: "Failed" | "Completed" | "In Flight"
    ) => {
      const id = `${company.prefix}-op-${key}`;
      await seed(company, (trx) =>
        trx
          .insertInto("accountingSyncOperation")
          .values({
            id,
            companyId: company.companyId,
            integration: "xero",
            entityType: "invoice",
            entityId: id,
            direction: "push-to-accounting",
            trigger: "event",
            status,
            idempotencyKey: id,
            createdBy: USER
          })
          .execute()
      );
      return id;
    };
    const statusOf = async (company: Company, id: string) =>
      (
        await company.db
          .selectFrom("accountingSyncOperation")
          .select("status")
          .where("id", "=", id)
          .executeTakeFirstOrThrow()
      ).status;
    const failed = await operation(ours, "failed", "Failed");
    const completed = await operation(ours, "completed", "Completed");
    const inFlight = await operation(ours, "in-flight", "In Flight");
    const foreign = await operation(otherCompany, "failed", "Failed");
    const retry = (ids: string[]) =>
      settings.transitionSyncOperations(as.employee(INTEGRATIONS), {
        ids,
        to: "Pending"
      });

    expect(await retry([failed, completed])).toEqual({
      data: { count: 2, to: "Pending" },
      error: null
    });

    const refused = await retry([inFlight, foreign]);
    expect(refused.error?.category).toBe("rule");
    expect(refused.error?.cause).toEqual([
      {
        id: inFlight,
        reason: `Sync operation ${inFlight} is being synced now. Wait for it to finish, then try again.`
      },
      { id: foreign, reason: `Sync operation ${foreign} not found` }
    ]);
    expect(await statusOf(ours, failed)).toBe("Pending");
    expect(await statusOf(ours, completed)).toBe("Pending");
    expect(await statusOf(ours, inFlight)).toBe("In Flight");
    expect(await statusOf(otherCompany, foreign)).toBe("Failed");
  });
});

describe("a record's custom fields", () => {
  const color = (company: Company) => `${company.prefix}-color`;
  /** A Text field of the company on `table`. */
  const textField = (company: Company, table: string) =>
    seed(company, (trx) =>
      trx
        .insertInto("customField")
        .values({
          id: color(company),
          name: "Color",
          table,
          dataTypeId: DataType.Text,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
  /** The part number P-1, which each company has. */
  const part = (company: Company) =>
    seed(company, (trx) =>
      trx
        .insertInto("part")
        .values({
          id: "P-1",
          companyId: company.companyId,
          customFields: JSON.stringify({}),
          createdBy: USER
        })
        .execute()
    );
  const partFields = async (company: Company) =>
    (
      await company.db
        .selectFrom("part")
        .select("customFields")
        .where("id", "=", "P-1")
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).customFields;

  // A part number repeats across companies, so an unscoped write would change
  // another company's part of the same number.
  test("are changed on this company's record of a number another company also has", async ({
    as,
    company,
    otherCompany
  }) => {
    await textField(company, "part");
    await part(company);
    await part(otherCompany);

    const result = await settings.setRecordCustomFields(
      as.employee({ parts: "all" }),
      {
        table: "part",
        ids: ["P-1", "P-2"],
        customFields: { [color(company)]: "Red" }
      }
    );

    expect(result).toEqual({ data: { ids: ["P-1"] }, error: null });
    expect(await partFields(company)).toEqual({ [color(company)]: "Red" });
    expect(await partFields(otherCompany)).toEqual({});

    const missing = await settings.setRecordCustomFields(
      as.employee({ parts: "all" }),
      { table: "part", ids: ["P-2"], customFields: { [color(company)]: "Red" } }
    );
    expect(missing.error?.category).toBe("notFound");
  });

  test("of a table the company group shares are changed in the group only", async ({
    as,
    company: ours,
    otherCompany
  }) => {
    await textField(ours, "account");
    const fieldsOf = async (company: Company) =>
      (
        await company.db
          .selectFrom("account")
          .select("customFields")
          .where("id", "=", company.account("sales"))
          .executeTakeFirstOrThrow()
      ).customFields;
    const theirsBefore = await fieldsOf(otherCompany);

    const result = await settings.setRecordCustomFields(
      as.employee({ accounting: "all" }),
      {
        table: "account",
        ids: [ours.account("sales"), otherCompany.account("sales")],
        customFields: { [color(ours)]: "Red" }
      }
    );

    expect(result.data).toEqual({ ids: [ours.account("sales")] });
    expect(await fieldsOf(ours)).toEqual({ [color(ours)]: "Red" });
    expect(await fieldsOf(otherCompany)).toEqual(theirsBefore);
  });

  test("need Edit on the page of the record's table", async ({
    as,
    company
  }) => {
    await textField(company, "part");
    await part(company);
    const save = (
      held: Parameters<typeof as.apiKey>[0],
      customFields: Record<string, string>
    ) =>
      settings.setRecordCustomFields(as.apiKey(held), {
        table: "part",
        ids: ["P-1"],
        customFields
      });
    const red = { [color(company)]: "Red" };

    const refused: Parameters<typeof as.apiKey>[0][] = [
      { parts: ["view"] },
      // The table's module name, which is not a page.
      { items: ["update"] },
      { "parts.materials": ["update"] },
      { sales: ["update"] }
    ];
    for (const held of refused) {
      expect((await save(held, red)).error?.category).toBe("forbidden");
    }
    expect(await partFields(company)).toEqual({});

    expect((await save({ parts: ["update"] }, red)).error).toBeNull();
    expect(await partFields(company)).toEqual(red);
  });

  test("are refused on a table that has none, and for a key that is not one of its fields", async ({
    as,
    company
  }) => {
    await textField(company, "part");
    await part(company);
    const save = (table: string, customFields: Record<string, string>) =>
      settings.setRecordCustomFields(as.system(), {
        table,
        ids: ["P-1"],
        customFields
      });

    expect((await save("apiKey", {})).error?.category).toBe("validation");
    const unknown = await save("part", {
      [color(company)]: "Red",
      notAField: "junk"
    });
    expect(unknown.error?.category).toBe("validation");
    expect(await partFields(company)).toEqual({});
  });
});

describe("a custom field definition", () => {
  const FIELDS = { "settings.customFields": "all" } as const;
  const definition = async (company: Company) => {
    const id = `${company.prefix}-field`;
    await seed(company, (trx) =>
      trx
        .insertInto("customField")
        .values({
          id,
          name: "Color",
          table: "part",
          dataTypeId: DataType.List,
          listOptions: ["Red"],
          tags: ["paint"],
          required: true,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
    return id;
  };
  const stored = (company: Company) =>
    company.db
      .selectFrom("customField")
      .select(["name", "listOptions", "tags", "required"])
      .where("companyId", "=", company.companyId)
      .executeTakeFirst();

  // The merged definition is validated, but a field left out is not written:
  // a change saved since the read keeps its value. The edit form posts no
  // tags once the last one is removed; its route sends that as an empty list.
  test("changes only in the fields sent, an empty tag list included", async ({
    as,
    company
  }) => {
    const id = await definition(company);
    const update = async (
      sent: Omit<Parameters<typeof settings.updateCustomField>[1], "id">
    ) => {
      const result = await settings.updateCustomField(as.employee(FIELDS), {
        id,
        ...sent
      });
      expect(result).toEqual({ data: { id }, error: null });
      return stored(company);
    };
    const before = await stored(company);

    expect(await update({ name: "Hue" })).toEqual({ ...before, name: "Hue" });
    expect(await update({ listOptions: ["Red", "Blue"] })).toEqual({
      ...before,
      name: "Hue",
      listOptions: ["Red", "Blue"]
    });
    expect(await update({ tags: [] })).toEqual({
      ...before,
      name: "Hue",
      listOptions: ["Red", "Blue"],
      tags: []
    });
  });

  test("of another company is neither changed nor deleted", async ({
    as,
    otherCompany
  }) => {
    const id = await definition(otherCompany);
    const before = await stored(otherCompany);

    const updated = await settings.updateCustomField(as.employee(FIELDS), {
      id,
      name: "Hue"
    });
    const deleted = await settings.deleteCustomField(as.employee(FIELDS), {
      id
    });

    expect(updated.error).toMatchObject({
      category: "notFound",
      message: "The custom field could not be found"
    });
    expect(deleted.error?.category).toBe("notFound");
    expect(await stored(otherCompany)).toEqual(before);
  });

  test("is deleted by its own company", async ({ as, company }) => {
    const id = await definition(company);

    const result = await settings.deleteCustomField(as.employee(FIELDS), {
      id
    });

    expect(result.error).toBeNull();
    expect(await stored(company)).toBeUndefined();
  });
});

describe("a serial sequence", () => {
  const SEQUENCES = { "settings.serialNumbers": "all" } as const;
  const sequence = (itemId: string) => ({
    itemId,
    prefix: "SN",
    next: 0,
    step: 1,
    size: 5
  });
  const sequencesOf = (company: Company) =>
    company.db
      .selectFrom("itemSerialSequence")
      .select(["id", "itemId", "prefix", "createdBy"])
      .where("companyId", "=", company.companyId)
      .execute();

  test("is created with an id of its own, for the company's item only", async ({
    as,
    company,
    otherCompany
  }) => {
    const ctx = as.employee(SEQUENCES);
    const created = await settings.createItemSerialSequence(ctx, {
      ...sequence(company.partId),
      id: "seq-chosen"
    } as never);
    // The sequence's item reference is not company-scoped in the database.
    const foreign = await settings.createItemSerialSequence(
      ctx,
      sequence(otherCompany.partId)
    );

    expect(created.error).toBeNull();
    expect(foreign.error?.category).toBe("notFound");
    expect(await sequencesOf(company)).toEqual([
      {
        id: expect.not.stringMatching("seq-chosen"),
        itemId: company.partId,
        prefix: "SN",
        createdBy: USER
      }
    ]);
  });

  test("is updated only on its own item, in its own company", async ({
    as,
    company,
    otherCompany
  }) => {
    const ctx = as.employee(SEQUENCES);
    for (const f of [company, otherCompany]) {
      await seed(f, (trx) =>
        trx
          .insertInto("itemSerialSequence")
          .values({
            ...sequence(f.partId),
            id: `${f.prefix}-seq`,
            companyId: f.companyId,
            createdBy: USER
          })
          .execute()
      );
    }
    const update = (id: string, itemId: string) =>
      settings.updateItemSerialSequence(ctx, {
        ...sequence(itemId),
        id,
        prefix: "NEW"
      });

    const otherItem = await update(`${company.prefix}-seq`, company.assemblyId);
    const foreign = await update(
      `${otherCompany.prefix}-seq`,
      otherCompany.partId
    );
    expect(otherItem.error?.category).toBe("notFound");
    expect(foreign.error?.category).toBe("notFound");
    expect(await sequencesOf(company)).toMatchObject([{ prefix: "SN" }]);
    expect(await sequencesOf(otherCompany)).toMatchObject([{ prefix: "SN" }]);

    expect(await update(`${company.prefix}-seq`, company.partId)).toEqual({
      data: { id: `${company.prefix}-seq` },
      error: null
    });
    expect(await sequencesOf(company)).toMatchObject([
      { itemId: company.partId, prefix: "NEW" }
    ]);
  });
});
