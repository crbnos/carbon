// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A sandbox company holds a copy of live customers. Its mail must reach only
// its own people and the addresses it allowed.

import { sendCompanyEmail } from "@packages/jobs/src/email/company-email";
import { filterOutbound } from "@packages/jobs/src/email/outbound";
import { type Company, seed } from "@tests/helpers/company";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";

/** An employee, a pending employee invite and a customer portal user. */
async function people(f: Company) {
  const employee = `${f.prefix}-employee@example.com`;
  // Stored as typed: mail matches an address whatever its case.
  const invited = `${f.prefix}-Invited@Example.com`;
  const portal = `${f.prefix}-portal@example.com`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("user")
      .values([
        { id: `${f.prefix}-employee`, email: employee },
        { id: `${f.prefix}-portal`, email: portal }
      ])
      .execute();
    await trx
      .insertInto("userToCompany")
      .values([
        {
          userId: `${f.prefix}-employee`,
          companyId: f.companyId,
          role: "employee"
        },
        {
          userId: `${f.prefix}-portal`,
          companyId: f.companyId,
          role: "customer"
        }
      ])
      .execute();
    await trx
      .insertInto("invite")
      .values({
        code: `${f.prefix}-invite`,
        companyId: f.companyId,
        createdBy: "system",
        email: invited,
        permissions: {},
        role: "employee"
      })
      .execute();
    await trx
      .updateTable("company")
      .set({ isSandbox: true, sandboxRecipients: ["@allowed.example.com"] })
      .where("id", "=", f.companyId)
      .execute();
  });
  return { employee, invited, portal };
}

test("a sandbox keeps its employees, pending employee invites (in any case) and allowlist, and removes everyone else", async ({
  company
}) => {
  const { employee, invited, portal } = await people(company);
  const decision = await filterOutbound(
    getTestServiceRoleClient(),
    company.companyId,
    {
      to: [employee, "buyer@customer.example.com"],
      cc: [invited.toLowerCase(), "qa@allowed.example.com"],
      bcc: [portal]
    }
  );
  expect(decision).toEqual({
    sandbox: true,
    kept: {
      to: [employee],
      cc: [invited.toLowerCase(), "qa@allowed.example.com"],
      bcc: []
    },
    removed: ["buyer@customer.example.com", portal]
  });
});

test("a live company's recipients pass unchanged", async ({ company }) => {
  expect(
    await filterOutbound(getTestServiceRoleClient(), company.companyId, {
      to: ["buyer@customer.example.com"],
      cc: [],
      bcc: []
    })
  ).toEqual({ sandbox: false });
});

test("a sandbox sends nothing when every recipient is outside it", async ({
  company
}) => {
  await people(company);
  const sent = await sendCompanyEmail(
    getTestServiceRoleClient(),
    company.companyId,
    {
      to: ["buyer@customer.example.com"],
      subject: "Invoice INV-1",
      text: "Your invoice"
    }
  );
  expect(sent).toEqual({
    data: null,
    error: null,
    sandbox: { deliveredTo: [], removed: ["buyer@customer.example.com"] }
  });
});
