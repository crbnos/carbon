// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  type MappableChartAccount,
  selectRequiredMappingAccountIds,
  selectUnmappedRequiredAccounts
} from "./account-mapping";
import {
  DEFAULT_SYNC_CONFIG,
  isAccountingSyncEnabled,
  type LedgerProfile,
  metadataOnConnect,
  pendingOrganizationChange,
  syncEnabledOnConnect,
  syncSwitchBlockers,
  syncHoldDate,
  withFamilyStartDates,
  withGoLiveDate
} from "./models";

describe("isAccountingSyncEnabled", () => {
  it("is off only when the flag is explicitly false", () => {
    expect(isAccountingSyncEnabled({ settings: { syncEnabled: false } })).toBe(
      false
    );
    expect(isAccountingSyncEnabled({ settings: { syncEnabled: true } })).toBe(
      true
    );
  });

  it("treats a row that predates the switch as on", () => {
    expect(isAccountingSyncEnabled({ settings: { postingSync: {} } })).toBe(
      true
    );
    expect(isAccountingSyncEnabled({ credentials: {} })).toBe(true);
    expect(isAccountingSyncEnabled(null)).toBe(true);
  });
});

describe("syncEnabledOnConnect", () => {
  const live = (organization: Record<string, string>) => ({
    settings: { syncEnabled: true },
    credentials: { type: "oauth2", providerMetadata: organization }
  });

  it("starts a first connection off", () => {
    expect(syncEnabledOnConnect(null, "tenant-1")).toBe(false);
    expect(syncEnabledOnConnect(undefined, "realm-1")).toBe(false);
  });

  it("keeps a live integration on when it reconnects to the same organization", () => {
    expect(
      syncEnabledOnConnect(live({ tenantId: "tenant-1" }), "tenant-1")
    ).toBe(true);
    expect(syncEnabledOnConnect(live({ realmId: "realm-1" }), "realm-1")).toBe(
      true
    );
  });

  it("keeps a legacy row (no flag, id on credentials) on for the same organization", () => {
    expect(
      syncEnabledOnConnect(
        { credentials: { tenantId: "tenant-1" } },
        "tenant-1"
      )
    ).toBe(true);
  });

  it("starts off when the organization changes", () => {
    expect(
      syncEnabledOnConnect(live({ tenantId: "tenant-1" }), "tenant-2")
    ).toBe(false);
  });

  it("keeps a switched-off integration off on reconnect", () => {
    expect(
      syncEnabledOnConnect(
        {
          settings: { syncEnabled: false },
          credentials: { providerMetadata: { tenantId: "tenant-1" } }
        },
        "tenant-1"
      )
    ).toBe(false);
  });
});

describe("required account mapping", () => {
  const chart: MappableChartAccount[] = [
    {
      id: "sales",
      number: "4000",
      name: "Sales",
      class: "Revenue",
      accountType: null
    },
    {
      id: "rent",
      number: "6100",
      name: "Rent",
      class: "Expense",
      accountType: null
    },
    {
      id: "travel",
      number: "6200",
      name: "Travel",
      class: "Expense",
      accountType: null
    },
    {
      id: "cash",
      number: "1000",
      name: "Cash",
      class: "Asset",
      accountType: null
    }
  ];

  it("requires every posting-default account plus every Expense account", () => {
    expect(
      selectRequiredMappingAccountIds(["sales", "rent"], chart).sort()
    ).toEqual(["rent", "sales", "travel"]);
  });

  it("lists required accounts that are not mapped, ignoring optional ones", () => {
    expect(
      selectUnmappedRequiredAccounts({
        accountDefaultIds: ["sales"],
        chart,
        mappedAccountIds: new Set(["rent", "cash"])
      })
    ).toEqual([
      { id: "sales", number: "4000", name: "Sales" },
      { id: "travel", number: "6200", name: "Travel" }
    ]);
  });

  it("is empty once every required account is mapped", () => {
    expect(
      selectUnmappedRequiredAccounts({
        accountDefaultIds: ["sales"],
        chart,
        mappedAccountIds: new Set(["sales", "rent", "travel"])
      })
    ).toEqual([]);
  });

  it("ignores a posting default that is not an active leaf account", () => {
    expect(
      selectUnmappedRequiredAccounts({
        accountDefaultIds: ["inactive-account"],
        chart: [],
        mappedAccountIds: new Set()
      })
    ).toEqual([]);
  });
});

describe("metadataOnConnect", () => {
  const stored = {
    syncConfig: { entities: { item: { enabled: false } } },
    settings: {
      syncEnabled: true,
      pullCursor: "2026-11-23T08:49:05.590Z",
      postingSync: { families: { ar: "documents", ap: "documents" } }
    },
    credentials: {
      type: "oauth2",
      providerMetadata: { tenantId: "tenant-1" }
    }
  };
  const credentials = {
    type: "oauth2",
    accessToken: "new",
    providerMetadata: { tenantId: "tenant-1" }
  };

  it("keeps every setting and swaps only the credentials on a same-organization reconnect", () => {
    expect(metadataOnConnect(stored, "tenant-1", credentials)).toEqual({
      syncConfig: stored.syncConfig,
      settings: {
        ...stored.settings,
        syncEnabled: true,
        linkedOrganizationId: "tenant-1"
      },
      credentials
    });
  });

  // The old organization's links name ids that exist in the new one too
  // (ledgers reuse id sequences), so they stay attached to the old one and
  // the change waits for a person to clear them.
  it("starts a new organization from the defaults with sync off, its links still the old organization's", () => {
    const connected = metadataOnConnect(stored, "tenant-2", {
      ...credentials,
      providerMetadata: { tenantId: "tenant-2" }
    });
    expect(connected).toEqual({
      syncConfig: DEFAULT_SYNC_CONFIG,
      settings: { syncEnabled: false, linkedOrganizationId: "tenant-1" },
      credentials: {
        ...credentials,
        providerMetadata: { tenantId: "tenant-2" }
      }
    });
    expect(pendingOrganizationChange(connected)).toEqual({
      linked: "tenant-1",
      connected: "tenant-2"
    });
  });

  it("links a company with no links to the organization it connects", () => {
    const connected = metadataOnConnect(
      stored,
      "tenant-2",
      { ...credentials, providerMetadata: { tenantId: "tenant-2" } },
      { hasLinks: false }
    );
    expect(pendingOrganizationChange(connected)).toBeNull();
    expect(connected.settings).toEqual({
      syncEnabled: false,
      linkedOrganizationId: "tenant-2"
    });
  });

  it("ends a pending change when the organization the links belong to is connected again", () => {
    const switched = metadataOnConnect(stored, "tenant-2", {
      ...credentials,
      providerMetadata: { tenantId: "tenant-2" }
    });
    const back = metadataOnConnect(switched, "tenant-1", credentials);
    expect(pendingOrganizationChange(back)).toBeNull();
  });

  it("starts a first connection from the defaults with sync off", () => {
    expect(metadataOnConnect(null, "tenant-1", credentials)).toEqual({
      syncConfig: DEFAULT_SYNC_CONFIG,
      settings: { syncEnabled: false, linkedOrganizationId: "tenant-1" },
      credentials
    });
  });

  it("stores the ledger profile read at connect", () => {
    const ledgerProfile: LedgerProfile = {
      homeCurrency: "USD",
      multiCurrency: false,
      salesTax: "classic",
      checkedAt: "2026-12-07T08:00:00.000Z"
    };
    expect(
      metadataOnConnect(null, "tenant-1", credentials, { ledgerProfile })
        .settings
    ).toEqual({
      syncEnabled: false,
      linkedOrganizationId: "tenant-1",
      ledgerProfile
    });
  });
});

describe("syncSwitchBlockers", () => {
  const connectedTo = (
    organizationId: string,
    settings: Record<string, unknown> = {}
  ) => ({
    settings,
    credentials: {
      type: "oauth2",
      providerMetadata: { realmId: organizationId }
    }
  });
  const profile = (homeCurrency: string | null): LedgerProfile => ({
    homeCurrency,
    multiCurrency: false,
    salesTax: "classic",
    checkedAt: "2026-12-07T08:00:00.000Z"
  });

  it("blocks sync while the links belong to another organization", () => {
    expect(
      syncSwitchBlockers({
        metadata: connectedTo("realm-b", { linkedOrganizationId: "realm-a" }),
        baseCurrency: "USD"
      })
    ).toEqual([
      { code: "ORGANIZATION_CHANGED", linked: "realm-a", connected: "realm-b" }
    ]);
  });

  // A USD company on a GBP ledger: every amount would be booked as pounds.
  it("blocks sync when the ledger's home currency is not the company's base currency", () => {
    expect(
      syncSwitchBlockers({
        metadata: connectedTo("realm-c", { ledgerProfile: profile("GBP") }),
        baseCurrency: "USD"
      })
    ).toEqual([
      {
        code: "HOME_CURRENCY_MISMATCH",
        ledgerCurrency: "GBP",
        companyCurrency: "USD"
      }
    ]);
  });

  it("has nothing to say about a matching currency, an unread profile or a row from before the links were stored", () => {
    expect(
      syncSwitchBlockers({
        metadata: connectedTo("realm-a", { ledgerProfile: profile("usd") }),
        baseCurrency: "USD"
      })
    ).toEqual([]);
    expect(
      syncSwitchBlockers({
        metadata: connectedTo("realm-a", { ledgerProfile: profile(null) }),
        baseCurrency: "USD"
      })
    ).toEqual([]);
    expect(
      syncSwitchBlockers({
        metadata: connectedTo("realm-a"),
        baseCurrency: "USD"
      })
    ).toEqual([]);
  });
});

describe("withGoLiveDate", () => {
  // Turning sync on with no go-live date let automatic sync push documents
  // the ledger already held.
  it("sets the go-live date to the day sync is first turned on", () => {
    expect(withGoLiveDate({ syncEnabled: true }, "2026-12-07")).toEqual({
      syncEnabled: true,
      postingSync: { syncFromDate: "2026-12-07" }
    });
  });

  it("keeps a go-live date already set, and the other posting settings", () => {
    const settings = {
      postingSync: { syncFromDate: "2026-11-01", periodLockPolicy: "park" }
    };
    expect(withGoLiveDate(settings, "2026-12-07")).toEqual(settings);
  });
});

// Live: a credit memo posted while its family was off, and booked by hand,
// was sent to QuickBooks as soon as the family was turned on.
describe("withFamilyStartDates", () => {
  const off = {
    ar: "documents",
    ap: "documents",
    creditMemo: "none",
    supplierCredit: "none"
  };

  it("starts a family on the day it is turned on", () => {
    expect(
      withFamilyStartDates({
        previous: off,
        next: { ...off, creditMemo: "documents" },
        starts: {},
        today: "2026-12-07"
      })
    ).toEqual({ creditMemo: "2026-12-07" });
  });

  it("restarts a family switched between journals and documents", () => {
    expect(
      withFamilyStartDates({
        previous: off,
        next: { ...off, ar: "journals" },
        starts: { ar: "2026-11-02" },
        today: "2026-12-07"
      })
    ).toEqual({ ar: "2026-12-07" });
  });

  it("keeps the start of a family turned off or left as it was", () => {
    expect(
      withFamilyStartDates({
        previous: { ...off, creditMemo: "documents" },
        next: off,
        starts: { creditMemo: "2026-11-02" },
        today: "2026-12-07"
      })
    ).toEqual({ creditMemo: "2026-11-02" });
  });
});

describe("syncHoldDate", () => {
  it.each([
    ["the later family start", "creditMemo", "2026-12-07"],
    ["the go-live date for a family that never changed", "ap", "2026-11-01"],
    ["the go-live date for a document of no family", null, "2026-11-01"]
  ] as const)("holds by %s", (_, family, date) => {
    expect(
      syncHoldDate(
        {
          syncFromDate: "2026-11-01",
          familyStartDates: { creditMemo: "2026-12-07", ar: "2026-10-01" }
        },
        family
      )
    ).toBe(date);
  });

  it("holds nothing when neither date is set", () => {
    expect(syncHoldDate({}, "ar")).toBeNull();
  });
});
