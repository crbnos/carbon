// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { asCarbonOwnedSettings } from "../../sync/delegation";
import {
  buildAccountMappingMetadata,
  collectAccountDefaultAccountIds,
  enabledPostingUses,
  getAccountMappingDisplayMetadata,
  proposeAccountMatchesByCode,
  proposeAccountMatchesByType
} from "./account-mapping";
import type { PostingSyncFamily } from "./go-live-hold";
import {
  type JournalEntrySourceType,
  PostingSyncSettingsSchema
} from "./models";
import type { PostingSyncSettings } from "./posting";

function uses(
  families: Partial<PostingSyncSettings["families"]>,
  options: {
    optIn?: JournalEntrySourceType[];
    adjustedFamilies?: PostingSyncFamily[];
  } = {}
) {
  return enabledPostingUses({
    ...asCarbonOwnedSettings(
      PostingSyncSettingsSchema.parse({
        families,
        sourceTypes: Object.fromEntries(
          (options.optIn ?? []).map((sourceType) => [
            sourceType,
            { enabled: true, granularity: "individual" }
          ])
        )
      })
    ),
    ...(options.adjustedFamilies
      ? { adjustedFamilies: options.adjustedFamilies }
      : {})
  });
}

describe("collectAccountDefaultAccountIds", () => {
  const defaults = {
    companyId: "company-1",
    updatedBy: "user-1",
    receivablesAccount: "acc-ar",
    taxReceivedAccount: "acc-sales-tax",
    payablesAccount: "acc-ap",
    leaseLiabilityAccount: "acc-lease",
    rightOfUseAssetAccount: "acc-rou",
    goodsReceivedNotInvoicedAccount: "acc-grni",
    deferredTaxExpenseAccountId: "acc-deferred-tax",
    overheadVarianceAccount: "acc-never-posted",
    intercompanyReceivablesAccount: null,
    scrapAccount: ""
  };
  const always = ["acc-grni", "acc-deferred-tax"];

  it.each([
    {
      name: "an untouched connection",
      uses: uses({}),
      expected: ["acc-ar", "acc-sales-tax", "acc-ap", "acc-lease", ...always]
    },
    {
      name: "receivables off",
      uses: uses({ ar: "none" }),
      expected: ["acc-ap", "acc-lease", ...always]
    },
    {
      name: "receivables off with customer credits on",
      uses: uses({ ar: "none", ap: "none", creditMemo: "journals" }),
      expected: ["acc-ar", "acc-sales-tax", ...always]
    },
    {
      name: "bills posted by another system that sends the difference",
      uses: uses({ ar: "none", ap: "none" }, { adjustedFamilies: ["ap"] }),
      expected: ["acc-ap", "acc-lease", ...always]
    },
    {
      name: "both families off and lease journals turned on",
      uses: uses({ ar: "none", ap: "none" }, { optIn: ["Lease"] }),
      expected: ["acc-lease", "acc-rou", ...always]
    }
  ])("needs what $name can post", ({ uses, expected }) => {
    expect(collectAccountDefaultAccountIds(defaults, uses).sort()).toEqual(
      expected.sort()
    );
  });

  it("handles a company with no defaults", () => {
    expect(collectAccountDefaultAccountIds(null, uses({}))).toEqual([]);
  });
});

describe("buildAccountMappingMetadata", () => {
  it("shapes provided fields into metadata", () => {
    expect(
      buildAccountMappingMetadata({
        externalCode: "200",
        externalName: "Sales"
      })
    ).toEqual({ externalCode: "200", externalName: "Sales" });
    expect(buildAccountMappingMetadata({ externalCode: "200" })).toEqual({
      externalCode: "200"
    });
    expect(buildAccountMappingMetadata({ externalName: "Sales" })).toEqual({
      externalName: "Sales"
    });
  });

  it("returns undefined when neither field is provided", () => {
    expect(buildAccountMappingMetadata({})).toBeUndefined();
    expect(
      buildAccountMappingMetadata({ externalCode: undefined })
    ).toBeUndefined();
  });
});

describe("getAccountMappingDisplayMetadata", () => {
  it("round-trips metadata written by buildAccountMappingMetadata", () => {
    const metadata = buildAccountMappingMetadata({
      externalCode: "200",
      externalName: "Sales"
    });

    expect(getAccountMappingDisplayMetadata(metadata)).toEqual({
      externalCode: "200",
      externalName: "Sales"
    });
  });

  it("returns nulls for missing or malformed metadata", () => {
    expect(getAccountMappingDisplayMetadata(null)).toEqual({
      externalCode: null,
      externalName: null
    });
    expect(getAccountMappingDisplayMetadata(undefined)).toEqual({
      externalCode: null,
      externalName: null
    });
    expect(getAccountMappingDisplayMetadata("garbage")).toEqual({
      externalCode: null,
      externalName: null
    });
    expect(getAccountMappingDisplayMetadata([1, 2])).toEqual({
      externalCode: null,
      externalName: null
    });
    expect(
      getAccountMappingDisplayMetadata({ externalCode: 200, externalName: {} })
    ).toEqual({ externalCode: null, externalName: null });
  });
});

describe("proposeAccountMatchesByCode", () => {
  const accounts = [
    { id: "acc-1", number: "1210", name: "Inventory" },
    { id: "acc-2", number: "4010", name: "Sales" },
    { id: "acc-3", number: "5010", name: "Cost of Goods Sold - Direct" }
  ];

  it("skips Carbon accounts sharing a duplicate number", () => {
    const proposals = proposeAccountMatchesByCode({
      accounts: [
        { id: "acc-1", number: "1210", name: "Inventory A" },
        { id: "acc-2", number: "1210", name: "Inventory B" },
        { id: "acc-3", number: "4010", name: "Sales" }
      ],
      providerAccounts: [
        { id: "xero-1", code: "1210", name: "Inventory" },
        { id: "xero-2", code: "4010", name: "Sales" }
      ]
    });

    expect(proposals.map((p) => p.accountId)).toEqual(["acc-3"]);
  });

  it("skips provider codes offered by more than one provider account", () => {
    const proposals = proposeAccountMatchesByCode({
      accounts,
      providerAccounts: [
        { id: "xero-1", code: "1210", name: "Inventory A" },
        { id: "xero-2", code: "1210", name: "Inventory B" },
        { id: "xero-3", code: "4010", name: "Sales" }
      ]
    });

    expect(proposals.map((p) => p.externalId)).toEqual(["xero-3"]);
  });

  it("skips already-mapped accounts and already-used provider accounts", () => {
    const proposals = proposeAccountMatchesByCode({
      accounts,
      providerAccounts: [
        { id: "xero-1", code: "1210", name: "Inventory" },
        { id: "xero-2", code: "4010", name: "Sales" },
        { id: "xero-3", code: "5010", name: "COGS" }
      ],
      mappedAccountIds: ["acc-1"],
      mappedExternalIds: ["xero-2"]
    });

    expect(proposals.map((p) => p.accountId)).toEqual(["acc-3"]);
  });

  it("skips unnumbered accounts and uncoded provider accounts", () => {
    const proposals = proposeAccountMatchesByCode({
      accounts: [
        { id: "acc-1", number: null, name: "Group Header" },
        { id: "acc-2", number: "4010", name: "Sales" }
      ],
      providerAccounts: [
        { id: "xero-1", code: null, name: "Uncoded" },
        { id: "xero-2", name: "No code at all" },
        { id: "xero-3", code: "4010", name: "Sales" }
      ]
    });

    expect(proposals).toEqual([
      {
        accountId: "acc-2",
        accountNumber: "4010",
        accountName: "Sales",
        externalId: "xero-3",
        externalCode: "4010",
        externalName: "Sales"
      }
    ]);
  });
});

describe("proposeAccountMatchesByType", () => {
  const account = (id: string, accountType: string | null) => ({
    id,
    number: null,
    name: id,
    accountType
  });
  const provider = (id: string, accountType?: string) => ({
    id,
    code: id,
    name: id,
    accountType
  });

  it("offers the provider's only account of a type, and guesses nothing else", () => {
    const proposals = proposeAccountMatchesByType({
      accounts: [
        account("receivables", "Accounts Receivable"),
        account("cogs", "Cost of Goods Sold"),
        account("freight", "Cost of Goods Sold"),
        account("rent", "Expense"),
        account("prepaid", "Other Current Asset"),
        account("untyped", null)
      ],
      providerAccounts: [
        provider("84", "Accounts Receivable"),
        provider("80", "Cost of Goods Sold"),
        provider("7", "Expense"),
        provider("8", "Expense"),
        provider("9", "Expense"),
        provider("81", "Other Current Asset"),
        provider("99")
      ]
    });

    expect(
      proposals.map(({ accountId, externalId }) => [accountId, externalId])
    ).toEqual([
      ["receivables", "84"],
      ["cogs", "80"],
      ["freight", "80"]
    ]);
  });

  // A provider id is not an account number: stored as the code, it would
  // show beside the name and read as a number the account never had.
  it("proposes no code for a provider account without one", () => {
    const proposals = proposeAccountMatchesByType({
      accounts: [account("receivables", "Accounts Receivable")],
      providerAccounts: [
        {
          id: "84",
          code: null,
          name: "Accounts Receivable (A/R)",
          accountType: "Accounts Receivable"
        }
      ]
    });

    expect(proposals).toEqual([
      {
        accountId: "receivables",
        accountNumber: null,
        accountName: "receivables",
        externalId: "84",
        externalCode: "",
        externalName: "Accounts Receivable (A/R)"
      }
    ]);
  });
});
