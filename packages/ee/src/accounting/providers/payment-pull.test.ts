// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { fakeDatabase } from "../core/fake-database-test-fixture";
import { ProviderID } from "../core/models";
import { SyncFactory } from "../core/sync";
import type { ShouldSyncContext } from "../core/types";
// The barrels register each provider's payment syncer.
import "./index";

const providers = [
  {
    provider: ProviderID.RILLET,
    paid: { id: "pay-1", status: "SUCCESSFUL" },
    voided: { id: "pay-1", status: "FAILED" }
  },
  {
    provider: ProviderID.XERO,
    paid: { PaymentID: "pay-1", Status: "AUTHORISED" },
    voided: { PaymentID: "pay-1", Status: "DELETED" }
  },
  {
    provider: ProviderID.QUICKBOOKS,
    paid: { Id: "pay-1", TotalAmt: 500 },
    voided: { Id: "pay-1", TotalAmt: 0 }
  }
];
const families = [
  {
    family: "ar",
    entityId: "doc-1:pay-1",
    entityType: "invoice",
    otherType: "bill"
  },
  {
    family: "ap",
    entityId: "bill:doc-1:pay-1",
    entityType: "bill",
    otherType: "invoice"
  }
];

type Row = Record<string, unknown>;

/** Whether the payment pulls, and the reason it does not. */
async function pulls(args: {
  provider: ProviderID;
  entityId: string;
  remoteEntity: unknown;
  isFirstSync?: boolean;
  mapping: Row;
  integration?: Row;
}): Promise<boolean> {
  const syncer = SyncFactory.getSyncer({
    database: fakeDatabase({
      company: [{ id: "company-1", baseCurrencyCode: "USD" }],
      externalIntegrationMapping: [args.mapping],
      companyIntegration: args.integration ? [args.integration] : []
    }).database,
    companyId: "company-1",
    provider: { id: args.provider } as never,
    config: { enabled: true, direction: "two-way", owner: "accounting" },
    entityType: "payment"
  }) as unknown as {
    shouldSync(context: ShouldSyncContext<unknown, unknown>): Promise<unknown>;
  };
  const decision = await syncer.shouldSync({
    direction: "pull",
    entityId: args.entityId,
    remoteEntity: args.remoteEntity,
    isFirstSync: args.isFirstSync ?? true
  });
  return decision === true;
}

describe.each(
  providers.flatMap((provider) =>
    families.map((family) => ({ ...provider, ...family }))
  )
)(
  "pulling a $provider $family payment",
  ({ provider, paid, voided, family, entityId, entityType, otherType }) => {
    const mapping = {
      entityType,
      entityId: "carbon-document",
      externalId: "doc-1",
      integration: provider,
      companyId: "company-1"
    };
    const base = { provider, entityId, remoteEntity: paid, mapping };
    const mode = (families: Row, row: Row = {}) => ({
      id: provider,
      companyId: "company-1",
      metadata: { settings: { postingSync: { families } } },
      ...row
    });

    it("pulls one that settles a document of the company", async () => {
      expect(await pulls(base)).toBe(true);
    });

    // A provider's feed is the whole organization's: without its own mapping
    // the document is another Carbon company's, or was made at the provider.
    it.each<[string, Row]>([
      ["only another company maps", { companyId: "company-2" }],
      ["only another provider maps", { integration: "another" }],
      ["only another document type maps", { entityType: otherType }],
      ["is another one", { externalId: "doc-2" }]
    ])("skips one whose document %s", async (_, row) => {
      expect(await pulls({ ...base, mapping: { ...mapping, ...row } })).toBe(
        false
      );
    });

    it.each(["journals", "none"])(
      "skips one while the family is in %s mode",
      async (value) => {
        expect(
          await pulls({ ...base, integration: mode({ [family]: value }) })
        ).toBe(false);
      }
    );

    it.each<[string, Row, Row]>([
      ["the other family", { [family === "ar" ? "ap" : "ar"]: "journals" }, {}],
      ["another company", { [family]: "journals" }, { companyId: "company-2" }],
      ["another provider", { [family]: "journals" }, { id: "another" }]
    ])("pulls one while only %s is in journals mode", async (_, modes, row) => {
      expect(await pulls({ ...base, integration: mode(modes, row) })).toBe(
        true
      );
    });

    it("skips a voided one never recorded here, and pulls the void of a recorded one", async () => {
      expect(await pulls({ ...base, remoteEntity: voided })).toBe(false);
      expect(
        await pulls({ ...base, remoteEntity: voided, isFirstSync: false })
      ).toBe(true);
    });
  }
);

// A Rillet payment carries no rate, so one in another currency would be booked
// at 1.
it.each([
  ["EUR", false],
  ["USD", true],
  [undefined, true]
])(
  "a Rillet payment in %s pulls on a USD company: %s",
  async (currency, expected) => {
    expect(
      await pulls({
        provider: ProviderID.RILLET,
        entityId: "doc-1:pay-1",
        remoteEntity: {
          id: "pay-1",
          status: "SUCCESSFUL",
          ...(currency ? { amount: { amount: "125.00", currency } } : {})
        },
        mapping: {
          entityType: "invoice",
          entityId: "carbon-document",
          externalId: "doc-1",
          integration: ProviderID.RILLET,
          companyId: "company-1"
        }
      })
    ).toBe(expected);
  }
);
