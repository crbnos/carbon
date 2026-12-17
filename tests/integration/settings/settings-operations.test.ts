// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What
// the published settings operations write, and refuse, read back from the
// rows. The writes a page makes past RLS are in settings-scoping.test.ts, and
// one record's custom fields in record-custom-fields.test.ts.

import {
  BUILT_IN_SECTION_IDS,
  DEFAULT_DOCUMENT_SETTINGS,
  DEFAULT_THEME
} from "@packages/documents/src/template";
import {
  DATE_FORMATS,
  NUMBER_FORMATS
} from "@packages/documents/src/utils/formats";
import {
  clientRefusingWritesTo,
  keyCaller,
  type TwoCompanies
} from "@tests/helpers/callers";
import {
  type Company,
  seed,
  TIME_ZONE,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import {
  receivedEvents,
  refusingEvents
} from "@tests/helpers/inngest-receiver";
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

    expect(result).toBeOk();
    expect(await stored(ours)).toEqual({ ...before, kanbanOutput: "label" });
    expect(await stored(otherCompany)).toEqual(theirsBefore);
  });

  test("changes one document format and leaves the others, and refuses an unknown one", async ({
    as,
    company
  }) => {
    const ctx = as.employee({ "settings.company": "all" });

    expect(
      await settings.updateCompanyFormats(ctx, { dateFormat: "dd.MM.yyyy" })
    ).toBeOk();
    expect(
      await company.db
        .selectFrom("companySettings")
        .select(["language", "dateFormat", "numberFormat"])
        .where("id", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).toEqual({
      language: "en",
      dateFormat: "dd.MM.yyyy",
      numberFormat: "1,234.56"
    });

    // The columns' CHECKs list the same values as the app.
    for (const dateFormat of DATE_FORMATS) {
      expect(await settings.updateCompanyFormats(ctx, { dateFormat })).toBeOk();
    }
    for (const numberFormat of NUMBER_FORMATS) {
      expect(
        await settings.updateCompanyFormats(ctx, { numberFormat })
      ).toBeOk();
    }

    expect(
      await settings.updateCompanyFormats(ctx, {
        // @ts-expect-error -- not one of the formats
        dateFormat: "MM-dd"
      })
    ).toBeRefused({ category: "validation" });
    expect(
      await settings.updateCompanyFormats(
        as.employee({ "settings.company": ["view"] }),
        { language: "de" }
      )
    ).toBeRefused({ category: "forbidden" });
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

    expect(result).toBeRefused({ message: "Location not found" });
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

    expect(result).toBeOk(expect.objectContaining({ warning: null }));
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
    await seedBatch(company, (trx) =>
      trx
        .deleteFrom("companySettings")
        .where("id", "=", company.companyId)
        .execute()
    );

    const result = await settings.updatePlanningSettings(
      as.employee({ "settings.planning": "all" }),
      { planningWeekStartDay: "Monday" }
    );

    expect(result).toBeRefused({
      message: "Failed to update planning settings"
    });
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

    expect(result).toBeOk();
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

    expect(result).toBeRefused({ category: "rule" });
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

    expect(result).toBeOk();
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
      expect(result).toBeOk();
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
    await seedBatch(company, (trx) =>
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
      expect(result).toBeOk();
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
    expect(label).toBeRefused({
      category: "validation",
      message: expect.stringContaining("Media size is required")
    });
    expect(await routesOf(company)).toEqual([]);

    const document = await settings.savePrinterRoute(ctx, {
      ...route,
      format: "pdf",
      mediaSizeId: ""
    });
    expect(document).toBeOk();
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

    expect(result).toBeRefused({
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

    expect(result).toBeOk();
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

  test("prints a test label on a ZPL route only, and says when its printer cannot be reached", async ({
    as,
    company
  }) => {
    const testRoute = async (format: "zpl" | "pdf") => {
      const id = `${company.prefix}-${format}`;
      await seedBatch(company, (trx) =>
        trx
          .insertInto("printerRoute")
          .values({
            id,
            companyId: company.companyId,
            name: `Test ${format}`,
            format,
            mediaSizeId: "label2x1",
            // Nothing listens on port 1.
            printerUrl: "http://127.0.0.1:1/print"
          })
          .execute()
      );
      return settings.testPrinterRoute(as.employee(PRINTING), { routeId: id });
    };

    expect(await testRoute("pdf")).toBeRefused({
      category: "rule",
      message:
        "Test print is only supported for ZPL label printers with a media size configured."
    });
    expect(await testRoute("zpl")).toBeRefused({
      category: "unavailable",
      message: expect.stringContaining("Print failed:")
    });
  });
});

describe("a print job", () => {
  const PRINTING = { "settings.printing": "all" } as const;
  const job = async (company: Company, content: string | null) => {
    const id = `${company.prefix}-job`;
    await seedBatch(company, (trx) =>
      trx
        .insertInto("printJob")
        .values({
          id,
          companyId: company.companyId,
          status: content ? "completed" : "generating",
          contentType: content ? "zpl" : null,
          content,
          printerUrl: "https://pbx.example/print",
          sourceDocument: "Receipt",
          sourceDocumentId: `${company.prefix}-receipt`,
          description: "Receipt labels",
          createdBy: USER
        })
        .execute()
    );
    return id;
  };
  const jobsOf = (company: Company) =>
    company.db
      .selectFrom("printJob")
      .select(["origin", "status", "content", "printerUrl"])
      .where("companyId", "=", company.companyId)
      .orderBy("createdAt")
      .execute();

  // Delivery runs in a job; a reprint that could not start it is still queued.
  test("is queued again with its content even when its delivery cannot be started", async ({
    as,
    company
  }) => {
    const printJobId = await job(company, "^XA^FDBracket^FS^XZ");

    const result = await refusingEvents({ companyId: company.companyId }, () =>
      settings.reprintPrintJob(as.employee(PRINTING), { printJobId })
    );

    expect(result).toBeOk({ printJobId: expect.any(String) });
    expect(await jobsOf(company)).toEqual([
      {
        origin: "auto",
        status: "completed",
        content: "^XA^FDBracket^FS^XZ",
        printerUrl: "https://pbx.example/print"
      },
      {
        origin: "reprint",
        status: "queued",
        content: "^XA^FDBracket^FS^XZ",
        printerUrl: "https://pbx.example/print"
      }
    ]);
  });

  test("still generating is not reprinted", async ({ as, company }) => {
    const printJobId = await job(company, null);

    const result = await settings.reprintPrintJob(as.employee(PRINTING), {
      printJobId
    });

    expect(result).toBeRefused({
      category: "rule",
      message: "Cannot reprint a job that is still generating"
    });
    expect(await jobsOf(company)).toHaveLength(1);
  });
});

describe("the company's details", () => {
  const COMPANY = { "settings.company": "all" } as const;
  const address = {
    addressLine1: "1 Main St",
    city: "Springfield",
    postalCode: "00000",
    countryCode: "US",
    timezone: TIME_ZONE
  };
  const stored = (company: Company) =>
    company.db
      .selectFrom("company")
      .select(["name", "city", "baseCurrencyCode"])
      .where("id", "=", company.companyId)
      .executeTakeFirstOrThrow();

  test("save without a base currency, keeping the one the company has", async ({
    as,
    company
  }) => {
    const result = await settings.updateCompanyDetails(as.employee(COMPANY), {
      ...address,
      name: "Renamed"
    });

    expect(result).toBeOk({ id: company.companyId });
    expect(await stored(company)).toEqual({
      name: "Renamed",
      city: "Springfield",
      baseCurrencyCode: "USD"
    });
  });

  // The rows written in the old base move with it, in the same transaction.
  test("move to a new base currency with the company's records, or not at all", async ({
    as,
    company
  }) => {
    const before = await stored(company);
    const change = () =>
      settings.updateCompanyDetails(as.employee(COMPANY), {
        ...address,
        name: "Renamed",
        baseCurrencyCode: "CAD"
      });

    const refused = await withRefusedWrites(
      company.db,
      "currency",
      sql`"code" = 'CAD'`,
      change
    );
    expect(refused).toBeRefused({
      category: "internal",
      message: "Failed to update company"
    });
    expect(await stored(company)).toEqual(before);

    expect(await change()).toBeOk({ id: company.companyId });
    expect(await stored(company)).toEqual({
      name: "Renamed",
      city: "Springfield",
      baseCurrencyCode: "CAD"
    });
  });
});

describe("a document layout", () => {
  const TEMPLATES = { "settings.documentTemplates": "all" } as const;
  const layout = {
    documentType: "salesInvoice" as const,
    blocks: [],
    theme: { ...DEFAULT_THEME },
    settings: { ...DEFAULT_DOCUMENT_SETTINGS },
    headerSectionId: BUILT_IN_SECTION_IDS.header,
    headerConfig: { showLogo: false }
  };
  const saved = async (company: Company) => ({
    sections: await company.db
      .selectFrom("documentSection")
      .select(["id", "name", "placement", "config"])
      .where("companyId", "=", company.companyId)
      .execute(),
    templates: await company.db
      .selectFrom("documentTemplate")
      .select(["documentType", "headerSectionId"])
      .where("companyId", "=", company.companyId)
      .execute()
  });

  test("forks the built-in header with its new layout, in the save of the template", async ({
    as,
    company
  }) => {
    const result = await settings.saveDocumentTemplate(
      as.employee(TEMPLATES),
      layout
    );

    expect(result).toBeOk({ documentType: "salesInvoice" });
    expect(await saved(company)).toMatchObject({
      sections: [
        {
          id: BUILT_IN_SECTION_IDS.header,
          name: "Default Header",
          placement: "header",
          config: { showLogo: false }
        }
      ],
      templates: [
        {
          documentType: "salesInvoice",
          headerSectionId: BUILT_IN_SECTION_IDS.header
        }
      ]
    });
  });

  test("keeps the header's layout unsaved when the template cannot be saved", async ({
    as,
    company
  }) => {
    const result = await withRefusedWrites(
      company.db,
      "documentTemplate",
      sql`true`,
      () => settings.saveDocumentTemplate(as.employee(TEMPLATES), layout)
    );

    expect(result).toBeRefused({
      category: "internal",
      message: "Failed to save document layout"
    });
    expect(await saved(company)).toEqual({ sections: [], templates: [] });
  });
});

describe("a workflow integration's account", () => {
  const INTEGRATIONS = { "settings.integrations": "all" } as const;
  const account = async (company: Company) => {
    const id = `${company.prefix}-account`;
    await seedBatch(company, (trx) =>
      trx
        .insertInto("integrationConnection")
        .values({
          id,
          companyId: company.companyId,
          pieceName: "slack",
          name: "Acme workspace",
          createdBy: USER
        })
        .execute()
    );
    return id;
  };
  const statusOf = async (company: Company, id: string) =>
    (
      await company.db
        .selectFrom("integrationConnection")
        .select("status")
        .where("id", "=", id)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).status;

  test("is revoked when disconnected; another company's is not found", async ({
    as,
    company,
    otherCompany
  }) => {
    const ours = await account(company);
    const theirs = await account(otherCompany);
    const disconnect = (id: string) =>
      settings.disconnectIntegrationConnection(as.employee(INTEGRATIONS), {
        id
      });

    expect(await disconnect(ours)).toBeOk({ id: ours });
    expect(await disconnect(theirs)).toBeRefused({
      category: "notFound",
      message: "Connection not found"
    });
    expect(await statusOf(company, ours)).toBe("Revoked");
    expect(await statusOf(otherCompany, theirs)).toBe("Active");
  });

  test("stays connected when its token cannot be dropped", async ({
    as,
    company
  }) => {
    const id = await account(company);

    const result = await settings.disconnectIntegrationConnection(
      as.employee(INTEGRATIONS, {
        system: clientRefusingWritesTo("rpc/revoke_connections")
      }),
      { id }
    );

    expect(result).toBeRefused({
      category: "internal",
      message: "Failed to disconnect"
    });
    expect(await statusOf(company, id)).toBe("Active");
  });
});

describe("managing the companies of a group", () => {
  test("is refused to a user outside Carbon", async ({ as, company }) => {
    const userId = `${company.prefix}-outsider`;
    await seedBatch(company, (trx) =>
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

    expect(result).toBeRefused({ category: "forbidden" });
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
  const connect = (
    company: Company,
    stored: Record<string, unknown>,
    id = "xero",
    metadata: Record<string, unknown> = { tenantId: "t-1" }
  ) =>
    seedBatch(company, (trx) =>
      trx
        .insertInto("companyIntegration")
        .values({
          id,
          active: true,
          metadata: JSON.stringify({ ...metadata, settings: stored }),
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

    expect(result).toBeRefused({ category: "rule" });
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

    expect(result).toBeOk();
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
      familyStartDates: {},
      sourceTypes: expect.objectContaining({
        "Sales Shipment": { enabled: true, granularity: "daily-summary" },
        "Transfer Receipt": { enabled: true, granularity: "individual" }
      }),
      periodLockPolicy: "park"
    });
    expect((await metadataOf(otherCompany)).settings).toEqual(stored);
  });

  const POSTING = {
    integrationId: "xero",
    sourceTypeConfigs: [] as string[],
    familyAr: "documents",
    familyAp: "documents",
    familyCreditMemo: "none",
    familySupplierCredit: "none",
    periodLockPolicy: "park"
  } as const;

  test("keeps a QuickBooks option the save leaves out, and turns off one it clears", async ({
    as,
    company
  }) => {
    await connect(company, { syncEnabled: true }, "quickbooks");
    const ctx = as.employee(INTEGRATIONS);
    const save = async (options: Record<string, boolean>) => {
      expect(
        await settings.updatePostingSync(ctx, {
          ...POSTING,
          integrationId: "quickbooks",
          ...options
        })
      ).toBeOk();
      const { paymentDetail, keepPartyNames, debitMemos } = (
        await metadataOf(company)
      ).settings.postingSync;
      return { paymentDetail, keepPartyNames, debitMemos };
    };

    expect(await save({})).toEqual({});
    expect(await save({ paymentDetail: true, debitMemos: true })).toEqual({
      paymentDetail: true,
      debitMemos: true
    });
    expect(await save({ debitMemos: false })).toEqual({
      paymentDetail: true,
      debitMemos: false
    });
  });

  // The app shows these fields only for QuickBooks Online; another provider
  // never reads them, and its go-live date is the one journal backfill set.
  test("refuses QuickBooks options and a go-live date for another integration, keeping what is stored", async ({
    as,
    company
  }) => {
    const postingSync = { syncFromDate: "2026-07-01" };
    await connect(company, { syncEnabled: true, postingSync });
    const ctx = as.employee(INTEGRATIONS);

    expect(
      await settings.updatePostingSync(ctx, {
        ...POSTING,
        paymentDetail: true,
        debitMemos: false
      })
    ).toBeRefused({
      category: "rule",
      message: "paymentDetail, debitMemos are only for QuickBooks Online"
    });
    expect(
      await settings.updatePostingSync(ctx, {
        ...POSTING,
        syncFromDate: "2026-08-01"
      })
    ).toBeRefused({
      category: "rule",
      message: "syncFromDate is only for QuickBooks Online"
    });
    expect((await metadataOf(company)).settings.postingSync).toEqual(
      postingSync
    );
  });

  test.for(["2026-7-1", "2026-13-01", "01/07/2026"])(
    "refuses the date %s",
    async (date, { as, company }) => {
      const postingSync = {
        lockDate: "2026-09-30",
        syncFromDate: "2026-07-01"
      };
      await connect(company, { syncEnabled: true, postingSync }, "quickbooks");
      const ctx = as.employee(INTEGRATIONS);
      const posting = { ...POSTING, integrationId: "quickbooks" };

      expect(
        await settings.updatePostingSync(ctx, { ...posting, lockDate: date })
      ).toBeRefused({ category: "validation" });
      expect(
        await settings.updatePostingSync(ctx, {
          ...posting,
          syncFromDate: date
        })
      ).toBeRefused({ category: "validation" });
      expect((await metadataOf(company)).settings.postingSync).toEqual(
        postingSync
      );
    }
  );

  test("turns a journal type on or off only when the save says so", async ({
    as,
    company
  }) => {
    await connect(company, { syncEnabled: true });
    const ctx = as.employee(INTEGRATIONS);
    const enabledAfter = async (sourceTypeConfigs: string[]) => {
      expect(
        await settings.updatePostingSync(ctx, { ...POSTING, sourceTypeConfigs })
      ).toBeOk();
      const { sourceTypes } = (await metadataOf(company)).settings.postingSync;
      return {
        revenue: sourceTypes["Revenue Recognition"].enabled,
        lease: sourceTypes.Lease.enabled,
        receipt: sourceTypes["Purchase Receipt"].enabled
      };
    };

    expect(
      await enabledAfter([
        "Revenue Recognition|individual",
        "Lease|individual|off"
      ])
    ).toEqual({ revenue: false, lease: false, receipt: true });
    expect(
      await enabledAfter(["Revenue Recognition|daily-summary|on"])
    ).toEqual({ revenue: true, lease: false, receipt: true });
    expect(await enabledAfter(["Revenue Recognition|individual"])).toEqual({
      revenue: true,
      lease: false,
      receipt: true
    });

    expect(
      await settings.updatePostingSync(ctx, {
        ...POSTING,
        sourceTypeConfigs: ["Purchase Receipt|individual|off"]
      })
    ).toBeRefused({ message: "Purchase Receipt cannot be turned on or off" });
  });

  test("clears the books lock date sent empty, and keeps the one left out", async ({
    as,
    company
  }) => {
    await connect(company, {
      syncEnabled: true,
      postingSync: { lockDate: "2026-09-30", syncFromDate: "2026-07-01" }
    });
    const ctx = as.employee(INTEGRATIONS);
    const stored = async () =>
      (await metadataOf(company)).settings.postingSync as Record<
        string,
        unknown
      >;

    expect(await settings.updatePostingSync(ctx, POSTING)).toBeOk();
    expect((await stored()).lockDate).toBe("2026-09-30");

    expect(
      await settings.updatePostingSync(ctx, { ...POSTING, lockDate: null })
    ).toBeOk();
    expect(await stored()).not.toHaveProperty("lockDate");
    expect((await stored()).syncFromDate).toBe("2026-07-01");
  });

  describe("starting fresh with the connected company", () => {
    /** Connected to ledger company t-2, its links made in t-1. */
    const reconnected = {
      credentials: { type: "oauth2", providerMetadata: { tenantId: "t-2" } }
    };
    const stored = {
      syncEnabled: true,
      linkedOrganizationId: "t-1",
      postingSync: { lockDate: "2026-09-30" }
    };
    const linkCustomer = (company: Company) =>
      seedBatch(company, (trx) =>
        trx
          .insertInto("externalIntegrationMapping")
          .values({
            entityType: "customer",
            entityId: company.customerId,
            integration: "xero",
            externalId: "58",
            companyId: company.companyId
          })
          .execute()
      );
    const linkCount = async (company: Company) =>
      (
        await company.db
          .selectFrom("externalIntegrationMapping")
          .select("id")
          .where("companyId", "=", company.companyId)
          .where("integration", "=", "xero")
          .execute()
      ).length;
    const reset = (ctx: ReturnType<TwoCompanies["as"]["employee"]>) =>
      settings.resetIntegrationLinks(ctx, { integrationId: "xero" });
    const ALREADY_LINKED = {
      category: "rule",
      message: "The integration's links already belong to the connected company"
    } as const;

    test("is refused while the links belong to the connected company", async ({
      as,
      company
    }) => {
      await connect(
        company,
        { ...stored, linkedOrganizationId: "t-2" },
        "xero",
        reconnected
      );
      await linkCustomer(company);

      expect(await reset(as.employee(INTEGRATIONS))).toBeRefused(
        ALREADY_LINKED
      );
      expect(await linkCount(company)).toBe(1);
    });

    // Two calls at once, on two connections: the one that takes the lock
    // second finds no change left, before the lock or under it.
    test("clears the links once, and sets only this company's link and sync switch", async ({
      as,
      company,
      otherCompany,
      connect: open
    }) => {
      await connect(company, stored, "xero", reconnected);
      await connect(otherCompany, stored, "xero", reconnected);
      await linkCustomer(company);
      await linkCustomer(otherCompany);
      const ctx = as.employee(INTEGRATIONS, {
        pg: await open({ maxConnections: 2 })
      });

      const results = await Promise.all([reset(ctx), reset(ctx)]);

      expect(results.find((result) => result.isOk())).toBeOk({
        links: 1,
        operations: 0,
        tieOutCells: 0
      });
      expect(results.find((result) => result.isErr())).toBeRefused(
        ALREADY_LINKED
      );
      expect(await metadataOf(company)).toEqual({
        ...reconnected,
        settings: { ...stored, syncEnabled: false, linkedOrganizationId: "t-2" }
      });
      expect(await linkCount(company)).toBe(0);
      expect(await metadataOf(otherCompany)).toEqual({
        ...reconnected,
        settings: stored
      });
      expect(await linkCount(otherCompany)).toBe(1);
    });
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
      await seedBatch(company, (trx) =>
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

    expect(await retry([failed, completed])).toBeOk({
      count: 2,
      to: "Pending"
    });

    const refused = await retry([inFlight, foreign]);
    expect(refused).toBeRefused({ category: "rule" });
    expect(refused).toBeRefused({
      cause: [
        {
          id: inFlight,
          reason: `Sync operation ${inFlight} is being synced now. Wait for it to finish, then try again.`
        },
        { id: foreign, reason: `Sync operation ${foreign} not found` }
      ]
    });
    expect(await statusOf(ours, failed)).toBe("Pending");
    expect(await statusOf(ours, completed)).toBe("Pending");
    expect(await statusOf(ours, inFlight)).toBe("In Flight");
    expect(await statusOf(otherCompany, foreign)).toBe("Failed");
  });

  test("starts the sync of each accounting integration a retry queues, and none for a skip", async ({
    as,
    company
  }) => {
    const failedOperation = async (integration: string, key: string) => {
      const id = `${company.prefix}-op-${integration}-${key}`;
      await seedBatch(company, (trx) =>
        trx
          .insertInto("accountingSyncOperation")
          .values({
            id,
            companyId: company.companyId,
            integration,
            entityType: "invoice",
            entityId: id,
            direction: "push-to-accounting",
            trigger: "event",
            status: "Failed",
            idempotencyKey: id,
            createdBy: USER
          })
          .execute()
      );
      return id;
    };
    const drains = () =>
      receivedEvents({ companyId: company.companyId })
        .filter(({ name }) => name === "carbon/sync-external-accounting")
        .map(({ data }) => data.provider)
        .sort();
    const xero = await failedOperation("xero", "retry");
    const quickBooks = await failedOperation("quickbooks", "retry");
    // Not an accounting provider: its operations wait for its own sweep.
    const spend = await failedOperation("ramp", "retry");
    const skipped = await failedOperation("xero", "skip");
    const transition = (ids: string[], to: "Pending" | "Skipped") =>
      settings.transitionSyncOperations(as.employee(INTEGRATIONS), {
        ids,
        to
      });

    expect(await transition([xero, quickBooks, spend], "Pending")).toBeOk({
      count: 3,
      to: "Pending"
    });
    expect(drains()).toEqual(["quickbooks", "xero"]);

    expect(await transition([skipped], "Skipped")).toBeOk({
      count: 1,
      to: "Skipped"
    });
    expect(drains()).toEqual(["quickbooks", "xero"]);
  });

  describe("a history send", () => {
    const QUICKBOOKS = {
      credentials: { type: "oauth2", providerMetadata: { realmId: "r-1" } }
    };
    const preview = (ctx: ReturnType<TwoCompanies["as"]["employee"]>) =>
      settings.previewHistorySend(ctx, { integrationId: "quickbooks" });

    test("says what it sends from the go-live date", async ({
      as,
      company
    }) => {
      await connect(
        company,
        { syncEnabled: true, postingSync: { syncFromDate: "2026-09-01" } },
        "quickbooks",
        QUICKBOOKS
      );

      expect(await preview(as.employee(INTEGRATIONS))).toBeOk({
        message: expect.stringContaining("2026-09-01")
      });
    });

    test("is refused for an integration that sends no history", async ({
      as,
      company
    }) => {
      await connect(company, { syncEnabled: true });

      expect(
        await settings.previewHistorySend(as.employee(INTEGRATIONS), {
          integrationId: "xero"
        })
      ).toBeRefused({
        category: "validation",
        message: "This integration cannot send history"
      });
    });

    test("is refused until the integration is connected, with sync on and a go-live date", async ({
      as,
      company
    }) => {
      const ctx = as.employee(INTEGRATIONS);
      expect(await preview(ctx)).toBeRefused({
        category: "validation",
        message: "quickbooks integration not found or inactive"
      });

      await connect(
        company,
        { syncEnabled: false, postingSync: { syncFromDate: "2026-09-01" } },
        "quickbooks",
        QUICKBOOKS
      );
      expect(await preview(ctx)).toBeRefused({
        category: "validation",
        message: "Turn on sync for this integration first"
      });

      await seedBatch(company, (trx) =>
        trx
          .updateTable("companyIntegration")
          .set({
            metadata: JSON.stringify({
              ...QUICKBOOKS,
              settings: { syncEnabled: true }
            })
          })
          .where("companyId", "=", company.companyId)
          .where("id", "=", "quickbooks")
          .execute()
      );
      expect(await preview(ctx)).toBeRefused({
        category: "validation",
        message: "Set a go-live date in Posting settings first"
      });
    });

    test("is refused while the links belong to another ledger company", async ({
      as,
      company
    }) => {
      await connect(
        company,
        {
          syncEnabled: true,
          linkedOrganizationId: "r-1",
          postingSync: { syncFromDate: "2026-09-01" }
        },
        "quickbooks",
        {
          credentials: { type: "oauth2", providerMetadata: { realmId: "r-2" } }
        }
      );

      expect(await preview(as.employee(INTEGRATIONS))).toBeRefused({
        category: "validation",
        message:
          "Start fresh with the connected company first: Carbon's links belong to another company"
      });
    });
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
    seedBatch(company, (trx) =>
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

    expect(result).toBeOk({ ids: ["P-1"] });
    expect(await partFields(company)).toEqual({ [color(company)]: "Red" });
    expect(await partFields(otherCompany)).toEqual({});

    const missing = await settings.setRecordCustomFields(
      as.employee({ parts: "all" }),
      { table: "part", ids: ["P-2"], customFields: { [color(company)]: "Red" } }
    );
    expect(missing).toBeRefused({ category: "notFound" });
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

    expect(result.unwrap()).toEqual({ ids: [ours.account("sales")] });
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
      expect(await save(held, red)).toBeRefused({ category: "forbidden" });
    }
    expect(await partFields(company)).toEqual({});

    expect(await save({ parts: ["update"] }, red)).toBeOk();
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

    expect(await save("apiKey", {})).toBeRefused({ category: "validation" });
    const unknown = await save("part", {
      [color(company)]: "Red",
      notAField: "junk"
    });
    expect(unknown).toBeRefused({ category: "validation" });
    expect(await partFields(company)).toEqual({});
  });
});

describe("a custom field definition", () => {
  const FIELDS = { "settings.customFields": "all" } as const;
  const definition = async (company: Company) => {
    const id = `${company.prefix}-field`;
    await seedBatch(company, (trx) =>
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
      expect(result).toBeOk({ id });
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

    expect(updated).toBeRefused({
      category: "notFound",
      message: "The custom field could not be found"
    });
    expect(deleted).toBeRefused({ category: "notFound" });
    expect(await stored(otherCompany)).toEqual(before);
  });

  test("is deleted by its own company", async ({ as, company }) => {
    const id = await definition(company);

    const result = await settings.deleteCustomField(as.employee(FIELDS), {
      id
    });

    expect(result).toBeOk();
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

    expect(created).toBeOk();
    expect(foreign).toBeRefused({ category: "notFound" });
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
    expect(otherItem).toBeRefused({ category: "notFound" });
    expect(foreign).toBeRefused({ category: "notFound" });
    expect(await sequencesOf(company)).toMatchObject([{ prefix: "SN" }]);
    expect(await sequencesOf(otherCompany)).toMatchObject([{ prefix: "SN" }]);

    expect(await update(`${company.prefix}-seq`, company.partId)).toBeOk({
      id: `${company.prefix}-seq`
    });
    expect(await sequencesOf(company)).toMatchObject([
      { itemId: company.partId, prefix: "NEW" }
    ]);
  });
});
