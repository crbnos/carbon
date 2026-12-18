// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The purchase orders Ramp's hourly sweep looks at, through PostgREST as the
// service role. Invoices are not swept: they reach Ramp through their payment
// requests, selected by status in the ramp-payment-requests step.
import type { KyselyDatabase } from "@carbon/database/client";
import { loadRampOutboundCandidates } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-outbound";
import { type Company, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { type Insertable, sql } from "kysely";

type Order = Insertable<KyselyDatabase["purchaseOrder"]>;
type Invoice = Insertable<KyselyDatabase["purchaseInvoice"]>;

const TODAY = "2026-09-28";
const RECENT = "2026-09-22";
const OLD = "2026-09-20";

const pushed = {
  enabled: true,
  direction: "push-to-accounting" as const,
  owner: "carbon" as const
};

/** The same documents in `f`'s company: released and not, recent and old. */
async function documents(company: Company) {
  const by = { companyId: company.companyId, createdBy: USER };
  const order = (
    name: string,
    status: Order["status"],
    updatedAt: string
  ): Order => ({
    id: `${company.prefix}-${name}`,
    purchaseOrderId: name,
    supplierId: company.supplierId,
    supplierInteractionId: "x",
    status,
    updatedAt: `${updatedAt}T12:00:00Z`,
    ...by
  });
  const invoice = (
    name: string,
    status: Invoice["status"],
    postingDate: string
  ): Invoice => ({
    id: `${company.prefix}-${name}`,
    invoiceId: name,
    supplierId: company.supplierId,
    currencyCode: "USD",
    supplierInteractionId: "x",
    status,
    postingDate,
    ...by
  });
  await seed(company, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("purchaseOrder")
      .values([
        order("po-released", "To Receive", RECENT),
        order("po-closed", "Closed", RECENT),
        order("po-old", "To Receive", OLD),
        ...(
          [
            "Draft",
            "Needs Approval",
            "To Review",
            "Rejected",
            "Planned"
          ] as const
        ).map((status) => order(`po-${status}`, status, RECENT))
      ])
      .execute();
    await trx
      .insertInto("purchaseInvoice")
      .values([
        invoice("pi-open", "Open", RECENT),
        invoice("pi-paid", "Paid", RECENT),
        invoice("pi-old", "Open", OLD),
        invoice("pi-draft", "Draft", RECENT)
      ])
      .execute();
  });
}

test("finds our released orders of the last week, never invoices, and nothing of another's", async ({
  client,
  company,
  otherCompany
}) => {
  await documents(company);
  await documents(otherCompany);
  const sweep = async (syncFromDate?: string) => {
    const { refs } = await loadRampOutboundCandidates({
      client: client,
      companyId: company.companyId,
      provider: {
        getSyncConfig: (() => ({ ...pushed, syncFromDate })) as never
      },
      todayIso: TODAY
    });
    return refs.map(({ entityType, entityId }) => [
      entityType,
      entityId.slice(company.prefix.length + 1)
    ]);
  };

  expect(await sweep()).toEqual([
    ["purchaseOrder", "po-closed"],
    ["purchaseOrder", "po-released"]
  ]);
  // The company's own start of the sync narrows the week.
  expect(await sweep("2026-09-25")).toEqual([]);
});

// The provider's own toggle, read before a single row.
test.for([
  ["off", { ...pushed, enabled: false }],
  ["pulled", { ...pushed, direction: "pull-from-accounting" }],
  ["unset", undefined]
] as const)(
  "finds nothing, and says why, when pushing orders is %s",
  async ([, config], { client, company }) => {
    await documents(company);
    expect(
      await loadRampOutboundCandidates({
        client,
        companyId: company.companyId,
        provider: { getSyncConfig: (() => config) as never },
        todayIso: TODAY
      })
    ).toEqual({
      refs: [],
      scanned: { purchaseOrders: 0 },
      skippedReasons: ["purchase orders: push disabled"]
    });
  }
);
