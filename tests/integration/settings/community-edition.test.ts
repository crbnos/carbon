// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"community","CONTROLLED_ENVIRONMENT":"false","STRIPE_SECRET_KEY":""}

// What the settings operations of the commercial features and of billing do on
// the community edition, with no Stripe and no Storage: they refuse, and
// change nothing.

import { clientRefusingWritesTo } from "@tests/helpers/callers";
import { type Company, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import * as settings from "~/modules/settings/settings.server";

describe("audit logging", () => {
  const AUDIT = { "settings.auditLogs": "all" } as const;
  const enabledOf = async (company: Company) =>
    (
      await company.db
        .selectFrom("company")
        .select("auditLogEnabled")
        .where("id", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).auditLogEnabled;

  test("is a Business plan feature, so it is not turned on", async ({
    as,
    company
  }) => {
    const result = await settings.enableCompanyAuditLog(as.employee(AUDIT), {});

    expect(result).toBeRefused({
      category: "entitlement",
      message: "Upgrade to Business to enable audit logging"
    });
    expect(await enabledOf(company)).toBe(false);
  });

  test("is turned off, and stays on when the company cannot be written", async ({
    as,
    company
  }) => {
    await seedBatch(company, (trx) =>
      trx
        .updateTable("company")
        .set({ auditLogEnabled: true })
        .where("id", "=", company.companyId)
        .execute()
    );

    const refused = await settings.disableCompanyAuditLog(
      as.employee(AUDIT, { caller: clientRefusingWritesTo("company") }),
      {}
    );
    expect(refused).toBeRefused({
      category: "internal",
      message: "Failed to disable audit logging"
    });
    expect(await enabledOf(company)).toBe(true);

    expect(
      await settings.disableCompanyAuditLog(as.employee(AUDIT), {})
    ).toBeOk({ auditLogEnabled: false });
    expect(await enabledOf(company)).toBe(false);
  });

  test("gives no download link for another company's archive", async ({
    as,
    otherCompany
  }) => {
    const archive = await otherCompany.db
      .insertInto("auditLogArchive")
      .values({
        companyId: otherCompany.companyId,
        archivePath: `${otherCompany.companyId}/audit/2026-11.jsonl.gz`,
        startDate: "2026-11-01",
        endDate: "2026-11-30",
        rowCount: 1
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    const result = await settings.getAuditArchiveDownloadUrl(
      as.employee(AUDIT),
      { archiveId: archive.id }
    );

    expect(result).toBeRefused({
      category: "internal",
      message: "Failed to generate download URL"
    });
  });
});

describe("an OEE device", () => {
  test("is not unmapped without the commercial plan", async ({ as }) => {
    const result = await settings.saveOeeDeviceMapping(
      as.employee({ "settings.integrations": "all" }),
      {
        integrationId: "sense",
        externalDeviceId: "press-1",
        deviceName: "Press 1"
      }
    );

    expect(result).toBeRefused({
      category: "entitlement",
      message:
        "Failed to save device mapping: INTEGRATIONS requires an upgraded plan"
    });
  });
});

describe("the billing portal", () => {
  const BILLING = { "settings.billing": "all" } as const;

  test("is the company owner's alone", async ({ as }) => {
    const result = await settings.getBillingPortalUrl(as.employee(BILLING), {});

    expect(result).toBeRefused({
      category: "forbidden",
      message: "Only the company owner can manage the subscription"
    });
  });

  test("does not open for the owner while Stripe is not set up", async ({
    as,
    company
  }) => {
    const owner = `${company.prefix}-owner`;
    await seedBatch(company, async (trx) => {
      await trx
        .insertInto("user")
        .values({
          id: owner,
          email: `${owner}@acme.com`,
          firstName: "Olive",
          lastName: "Owner"
        })
        .execute();
      await trx
        .updateTable("companyGroup")
        .set({ ownerId: owner })
        .where("id", "=", company.groupId)
        .execute();
    });

    const result = await settings.getBillingPortalUrl(
      as.employee(BILLING, { userId: owner }),
      {}
    );

    expect(result).toBeRefused({
      category: "internal",
      message: "Failed to access billing portal"
    });
  });
});
