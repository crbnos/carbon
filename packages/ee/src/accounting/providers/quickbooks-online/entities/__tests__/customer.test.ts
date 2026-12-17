// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it, vi } from "vitest";
import {
  isJournalEntrySyncFailure,
  JournalEntrySyncError
} from "../../../../core/posting";
import type { Accounting } from "../../../../core/types";
import { AccountingApiError } from "../../../../core/utils";
import type { Qbo } from "../../models";
import { extractQboErrorDetails, QBO_FAULT_CODES } from "../../provider";
import {
  assertQboKeepsInactive,
  inactivePartyCreateSkip,
  mapContactToQboContact,
  mapQboContactToLocal
} from "../party";
import { pickPartyByName } from "../party-match";
import {
  QBO_NAME_MAX_LENGTH,
  toQboNameExistsError,
  updateWithSyncTokenRetry
} from "../shared";

const makeContact = (
  overrides?: Partial<Accounting.Contact>
): Accounting.Contact => ({
  id: "cust-1",
  name: "Acme Manufacturing",
  firstName: "Jane",
  lastName: "Doe",
  companyId: "company-1",
  email: "jane@acme.example",
  website: null,
  taxId: null,
  currencyCode: "USD",
  balance: null,
  creditLimit: null,
  paymentTerms: null,
  updatedAt: "2026-07-01T12:00:00.000Z",
  workPhone: "555-0100",
  mobilePhone: "555-0101",
  fax: null,
  homePhone: null,
  isVendor: false,
  isCustomer: true,
  addresses: [
    {
      label: "HQ",
      type: null,
      line1: "1 Factory Way",
      line2: "Suite 2",
      city: "Cleveland",
      country: "US",
      region: "OH",
      postalCode: "44101"
    }
  ],
  raw: {},
  ...overrides
});

function makeQboFaultError(code: string, message: string): AccountingApiError {
  const details = extractQboErrorDetails(400, "Bad Request", {
    Fault: {
      Error: [{ Message: message, Detail: `${message}.`, code, element: "" }],
      type: "ValidationFault"
    }
  });
  return new AccountingApiError("quickbooks", "create customer", details);
}

describe("mapContactToQboContact (to-remote fixture)", () => {
  it("maps name, email, phone and billing address onto the QBO payload", () => {
    const payload = mapContactToQboContact(makeContact(), "customer");

    expect(payload).toEqual({
      DisplayName: "Acme Manufacturing",
      PrimaryEmailAddr: { Address: "jane@acme.example" },
      PrimaryPhone: { FreeFormNumber: "555-0100" },
      BillAddr: {
        Line1: "1 Factory Way",
        Line2: "Suite 2",
        City: "Cleveland",
        CountrySubDivisionCode: "OH",
        Country: "US",
        PostalCode: "44101"
      },
      Active: true
    });
  });

  it("omits optional fields when the contact has no email/phone/address (vendor case)", () => {
    const payload = mapContactToQboContact(
      makeContact({
        email: undefined,
        workPhone: null,
        mobilePhone: null,
        homePhone: null,
        addresses: [],
        isCustomer: false,
        isVendor: true
      }),
      "vendor"
    );

    expect(payload.DisplayName).toBe("Acme Manufacturing");
    expect(payload.PrimaryEmailAddr).toBeUndefined();
    expect(payload.PrimaryPhone).toBeUndefined();
    expect(payload.BillAddr).toBeUndefined();
  });

  it("throws the structured NAME_TOO_LONG Warning past 100 characters — no silent truncation", () => {
    const longName = "x".repeat(QBO_NAME_MAX_LENGTH + 1);

    let thrown: unknown;
    try {
      mapContactToQboContact(makeContact({ name: longName }), "customer");
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(JournalEntrySyncError);
    const failure = (thrown as JournalEntrySyncError).failure;
    expect(failure.errorCode).toBe("NAME_TOO_LONG");
    expect(failure.warning).toBe(true);
    expect(failure.metadata?.maxLength).toBe(100);
    expect(isJournalEntrySyncFailure(failure)).toBe(true);
  });
});

describe("mapQboContactToLocal (to-local fixture)", () => {
  const remote: Qbo.Customer = {
    Id: "42",
    SyncToken: "3",
    DisplayName: "Acme Manufacturing",
    PrimaryEmailAddr: { Address: "ap@acme.example" },
    PrimaryPhone: { FreeFormNumber: "555-0100" },
    BillAddr: {
      Line1: "1 Factory Way",
      City: "Cleveland",
      CountrySubDivisionCode: "OH",
      Country: "US",
      PostalCode: "44101"
    },
    Active: true,
    MetaData: { LastUpdatedTime: "2026-07-01T13:07:59-07:00" }
  };

  it("maps DisplayName/email/phone/BillAddr back with customer flags", () => {
    const local = mapQboContactToLocal(remote, {
      isCustomer: true,
      isVendor: false
    });

    expect(local.name).toBe("Acme Manufacturing");
    expect(local.email).toBe("ap@acme.example");
    expect(local.workPhone).toBe("555-0100");
    expect(local.isCustomer).toBe(true);
    expect(local.isVendor).toBe(false);
    expect(local.addresses).toEqual([
      {
        label: null,
        type: "BILLING",
        line1: "1 Factory Way",
        line2: null,
        city: "Cleveland",
        region: "OH",
        country: "US",
        postalCode: "44101"
      }
    ]);
  });

  it("sets vendor flags for the vendor syncer and handles a bare contact", () => {
    const local = mapQboContactToLocal(
      { Id: "9", SyncToken: "0", DisplayName: "Bare Vendor" },
      { isCustomer: false, isVendor: true }
    );

    expect(local.name).toBe("Bare Vendor");
    expect(local.isVendor).toBe(true);
    expect(local.isCustomer).toBe(false);
    expect(local.email).toBeUndefined();
    expect(local.workPhone).toBeNull();
    expect(local.addresses).toEqual([]);
  });
});

describe("toQboNameExistsError (Duplicate Name Exists → NAME_EXISTS Warning)", () => {
  it("returns null for any other fault or error", () => {
    expect(
      toQboNameExistsError(makeQboFaultError("5010", "Stale Object Error"), {
        entityLabel: "customer",
        name: "Acme"
      })
    ).toBeNull();
    expect(
      toQboNameExistsError(new Error("boom"), {
        entityLabel: "customer",
        name: "Acme"
      })
    ).toBeNull();
  });
});

describe("updateWithSyncTokenRetry (stale SyncToken → ONE refetch-and-retry)", () => {
  it("refetches and retries exactly once on a stale-token fault (5010)", async () => {
    const tokens = ["1", "2"];
    const fetchCurrent = vi.fn(async () => ({ SyncToken: tokens.shift()! }));
    const update = vi
      .fn<(syncToken: string) => Promise<{ Id: string }>>()
      .mockRejectedValueOnce(
        makeQboFaultError(QBO_FAULT_CODES.STALE_OBJECT, "Stale Object Error")
      )
      .mockResolvedValueOnce({ Id: "42" });

    const result = await updateWithSyncTokenRetry({
      entityLabel: "customer",
      remoteId: "42",
      fetchCurrent,
      update
    });

    expect(result).toEqual({ Id: "42" });
    expect(fetchCurrent).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenNthCalledWith(1, "1", { SyncToken: "1" });
    expect(update).toHaveBeenNthCalledWith(2, "2", { SyncToken: "2" });
  });

  it("does not retry non-stale errors", async () => {
    const fault = makeQboFaultError(
      QBO_FAULT_CODES.DUPLICATE_NAME_EXISTS,
      "Duplicate Name Exists Error"
    );
    const fetchCurrent = vi.fn(async () => ({ SyncToken: "1" }));
    const update = vi.fn(async () => {
      throw fault;
    });

    await expect(
      updateWithSyncTokenRetry({
        entityLabel: "customer",
        remoteId: "42",
        fetchCurrent,
        update
      })
    ).rejects.toBe(fault);

    expect(fetchCurrent).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe("active state", () => {
  // An inactive Carbon customer stayed active in QuickBooks.
  it("sends a record inactive in Carbon as inactive", () => {
    expect(
      mapContactToQboContact(makeContact({ active: false }), "customer").Active
    ).toBe(false);
  });

  // A push reactivated a customer inactivated in QuickBooks and replaced its
  // "(deleted)" name with Carbon's.
  it("refuses to reactivate a record inactive in QuickBooks", () => {
    expect(() =>
      assertQboKeepsInactive({
        entityLabel: "customer",
        current: { Active: false, DisplayName: "Acme (deleted)" },
        payload: { Active: true }
      })
    ).toThrow(
      expect.objectContaining({
        failure: expect.objectContaining({ errorCode: "REMOTE_INACTIVE" })
      })
    );
  });

  it.each([
    ["active in QuickBooks", { Active: true }, { Active: true }],
    ["inactive in both", { Active: false }, { Active: false }]
  ])("updates a record %s", (_, current, payload) => {
    expect(() =>
      assertQboKeepsInactive({ entityLabel: "customer", current, payload })
    ).not.toThrow();
  });
});

describe("pickPartyByName", () => {
  // Import missed "barnett design" for QuickBooks' "Barnett Design" and
  // created a second Carbon customer.
  it("takes the one record whose name differs only by case or spacing", () => {
    expect(
      pickPartyByName("Barnett Design", [
        { id: "c1", name: "barnett  design " }
      ])
    ).toBe("c1");
  });

  it("prefers the exact name when several differ only by case", () => {
    expect(
      pickPartyByName("Barnett Design", [
        { id: "c1", name: "barnett design" },
        { id: "c2", name: "Barnett Design" }
      ])
    ).toBe("c2");
  });

  it("takes none when the loose match is ambiguous", () => {
    expect(
      pickPartyByName("Barnett Design", [
        { id: "c1", name: "barnett design" },
        { id: "c2", name: "BARNETT DESIGN" }
      ])
    ).toBeNull();
  });
});

describe("inactivePartyCreateSkip", () => {
  // Live: an inactive seeded supplier was created in QuickBooks only to be
  // inactivated there ("Legacy Harness Co (deleted-1)").
  it("creates nothing for a record inactive in Carbon and not linked", () => {
    expect(inactivePartyCreateSkip({ isFirstSync: true, active: false })).toBe(
      "Inactive in Carbon and not in QuickBooks Online: nothing to create"
    );
  });

  it.each([
    ["an active record", { isFirstSync: true, active: true }],
    ["a linked inactive record", { isFirstSync: false, active: false }]
  ])("sends %s", (_, args) => {
    expect(inactivePartyCreateSkip(args)).toBeNull();
  });
});
