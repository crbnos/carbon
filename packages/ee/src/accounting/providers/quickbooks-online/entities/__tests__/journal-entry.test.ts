// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  DEFAULT_POSTING_SYNC_SETTINGS,
  isJournalEntrySyncFailure,
  JournalEntrySyncError,
  type PostingSyncSettings
} from "../../../../core/posting";
import type { Accounting } from "../../../../core/types";
import { AccountingApiError } from "../../../../core/utils";
import type { Qbo } from "../../models";
import {
  extractQboErrorDetails,
  isQboAccountPeriodClosedError,
  QBO_FAULT_CODES
} from "../../provider";
import {
  getQboLockDate,
  mapJournalEntryToQboJournalEntry,
  toQboPeriodClosedError
} from "../journal-entry";
import { QBO_DOC_NUMBER_MAX_LENGTH } from "../shared";

// 3-line balanced fixture: Dr Inventory 150.00, Dr Freight 25.50,
// Cr GRNI accrual 175.50 (Carbon signed amounts: positive = debit)
const makeJournal = (
  overrides?: Partial<Accounting.JournalEntry>
): Accounting.JournalEntry => ({
  id: "je_123",
  companyId: "company-1",
  journalEntryId: "JE000042",
  description: "Receipt posting",
  postingDate: "2026-07-01",
  status: "Posted",
  sourceType: "Purchase Receipt",
  reversalOfId: null,
  reversedById: null,
  reversal: false,
  lines: [
    {
      id: "line-1",
      accountId: "acc-inventory",
      amount: 150,
      description: "Inventory"
    },
    { id: "line-2", accountId: "acc-freight", amount: 25.5, description: null },
    {
      id: "line-3",
      accountId: "acc-accrual",
      amount: -175.5,
      description: "GRNI accrual"
    }
  ],
  updatedAt: "2026-07-01T12:00:00.000Z",
  ...overrides
});

// Carbon account.id -> QBO AccountRef (mapping externalId = QBO Account.Id)
const ACCOUNT_REFS: ReadonlyMap<string, Qbo.Ref> = new Map([
  ["acc-inventory", { value: "84", name: "Inventory Asset" }],
  ["acc-freight", { value: "85", name: "Freight & Delivery" }],
  ["acc-accrual", { value: "86", name: "GRNI Accrual" }]
]);

// The shared pre-flight consumes account "codes"; for QBO that role is
// played by the account Id (the ref value) — same derivation as mapToRemote

const makeSettings = (
  overrides?: Partial<PostingSyncSettings>
): PostingSyncSettings => ({
  ...DEFAULT_POSTING_SYNC_SETTINGS,
  enabled: true,
  ...overrides
});

function makeQboFaultError(code: string, message: string): AccountingApiError {
  const details = extractQboErrorDetails(400, "Bad Request", {
    Fault: {
      Error: [{ Message: message, Detail: `${message}.`, code, element: "" }],
      type: "ValidationFault"
    }
  });
  return new AccountingApiError("quickbooks", "create journal entry", details);
}

describe("mapJournalEntryToQboJournalEntry", () => {
  it("maps a 3-line journal to unsigned amounts with PostingType per Carbon sign (positive = debit)", () => {
    const payload = mapJournalEntryToQboJournalEntry({
      journal: makeJournal(),
      accountRefsById: ACCOUNT_REFS,
      pushDate: "2026-07-01"
    });

    expect(payload.DocNumber).toBe("JE000042");
    expect(payload.PrivateNote).toBe("Carbon JE000042 je_123");
    expect(payload.TxnDate).toBe("2026-07-01");
    expect(payload.Line).toEqual([
      {
        Amount: 150,
        DetailType: "JournalEntryLineDetail",
        Description: "Inventory",
        JournalEntryLineDetail: {
          PostingType: "Debit",
          AccountRef: { value: "84", name: "Inventory Asset" }
        }
      },
      {
        // Line without a description falls back to the journal description
        Amount: 25.5,
        DetailType: "JournalEntryLineDetail",
        Description: "Receipt posting",
        JournalEntryLineDetail: {
          PostingType: "Debit",
          AccountRef: { value: "85", name: "Freight & Delivery" }
        }
      },
      {
        Amount: 175.5,
        DetailType: "JournalEntryLineDetail",
        Description: "GRNI accrual",
        JournalEntryLineDetail: {
          PostingType: "Credit",
          AccountRef: { value: "86", name: "GRNI Accrual" }
        }
      }
    ]);
  });

  it("rounds every Amount to 2dp", () => {
    const payload = mapJournalEntryToQboJournalEntry({
      journal: makeJournal({
        lines: [
          {
            id: "line-1",
            accountId: "acc-inventory",
            amount: 10.567,
            description: null
          },
          {
            id: "line-2",
            accountId: "acc-accrual",
            amount: -10.567,
            description: null
          }
        ]
      }),
      accountRefsById: ACCOUNT_REFS,
      pushDate: "2026-07-01"
    });

    expect(payload.Line.map((line) => line.Amount)).toEqual([10.57, 10.57]);
  });

  it("flips every PostingType (amounts stay positive) and uses the reversal PrivateNote for reversal pushes", () => {
    const payload = mapJournalEntryToQboJournalEntry({
      journal: makeJournal({ status: "Reversed", reversal: true }),
      accountRefsById: ACCOUNT_REFS,
      pushDate: "2026-07-01"
    });

    expect(payload.PrivateNote).toBe("Carbon reversal of JE000042");
    expect(
      payload.Line.map((line) => line.JournalEntryLineDetail.PostingType)
    ).toEqual(["Credit", "Credit", "Debit"]);
    expect(payload.Line.map((line) => line.Amount)).toEqual([150, 25.5, 175.5]);
  });

  it("appends the original date to the PrivateNote when the push was re-dated", () => {
    const payload = mapJournalEntryToQboJournalEntry({
      journal: makeJournal(),
      accountRefsById: ACCOUNT_REFS,
      pushDate: "2026-07-02",
      redatedFromDate: "2026-07-01"
    });

    expect(payload.PrivateNote).toBe(
      "Carbon JE000042 je_123 | original date 2026-07-01"
    );
    expect(payload.TxnDate).toBe("2026-07-02");
  });

  it("keeps DocNumber at the 21-char boundary and omits it beyond (PrivateNote still carries the ids)", () => {
    const atCap = "X".repeat(QBO_DOC_NUMBER_MAX_LENGTH);
    const boundary = mapJournalEntryToQboJournalEntry({
      journal: makeJournal({ journalEntryId: atCap }),
      accountRefsById: ACCOUNT_REFS,
      pushDate: "2026-07-01"
    });
    expect(boundary.DocNumber).toBe(atCap);
    expect(boundary.PrivateNote).toBe(`Carbon ${atCap} je_123`);

    const overCap = "X".repeat(QBO_DOC_NUMBER_MAX_LENGTH + 1);
    const overflow = mapJournalEntryToQboJournalEntry({
      journal: makeJournal({ journalEntryId: overCap }),
      accountRefsById: ACCOUNT_REFS,
      pushDate: "2026-07-01"
    });
    expect(overflow.DocNumber).toBeUndefined();
    expect(overflow.PrivateNote).toBe(`Carbon ${overCap} je_123`);
  });

  it("throws the structured UNMAPPED_ACCOUNTS error when a line's account has no mapping", () => {
    let thrown: unknown;
    try {
      mapJournalEntryToQboJournalEntry({
        journal: makeJournal(),
        accountRefsById: new Map([
          ["acc-inventory", { value: "84" } satisfies Qbo.Ref]
        ]),
        pushDate: "2026-07-01"
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(JournalEntrySyncError);
    const failure = (thrown as JournalEntrySyncError).failure;
    expect(failure.errorCode).toBe("UNMAPPED_ACCOUNTS");
    expect(failure.warning).toBe(true);
    expect(failure.metadata?.unmappedAccountIds).toEqual(["acc-freight"]);
  });
});

// ── Dimension slots → ClassRef / DepartmentRef (Phase 2) ─────────────────────

describe("mapJournalEntryToQboJournalEntry — dimensions", () => {
  const LOCATION_DIM = "dim_loc";
  const COST_CENTER_DIM = "dim_cc";

  const dimensionedJournal = makeJournal({
    lines: [
      {
        id: "line-1",
        accountId: "acc-inventory",
        amount: 150,
        description: "Inventory",
        dimensions: [
          { dimensionId: LOCATION_DIM, valueId: "loc_atl" },
          { dimensionId: COST_CENTER_DIM, valueId: "cc_ops" }
        ]
      },
      {
        id: "line-2",
        accountId: "acc-accrual",
        amount: -150,
        description: null,
        dimensions: [{ dimensionId: LOCATION_DIM, valueId: "loc_bos" }]
      }
    ]
  });

  const slots = [
    { dimensionId: LOCATION_DIM, target: "class" },
    { dimensionId: COST_CENTER_DIM, target: "department" }
  ];

  it("attaches ClassRef and DepartmentRef from the value mappings (golden fixture)", () => {
    const payload = mapJournalEntryToQboJournalEntry({
      journal: dimensionedJournal,
      accountRefsById: ACCOUNT_REFS,
      pushDate: "2026-07-01",
      dimensions: {
        slots,
        refsByValue: new Map([
          ["dim_loc:loc_atl", { value: "300", name: "Atlanta" }],
          ["dim_loc:loc_bos", { value: "301", name: "Boston" }],
          ["dim_cc:cc_ops", { value: "500", name: "Operations" }]
        ])
      }
    });

    expect(payload.Line[0]?.JournalEntryLineDetail).toEqual({
      PostingType: "Debit",
      AccountRef: { value: "84", name: "Inventory Asset" },
      ClassRef: { value: "300", name: "Atlanta" },
      DepartmentRef: { value: "500", name: "Operations" }
    });
    expect(payload.Line[1]?.JournalEntryLineDetail).toEqual({
      PostingType: "Credit",
      AccountRef: { value: "86", name: "GRNI Accrual" },
      ClassRef: { value: "301", name: "Boston" }
    });
  });

  it("omits refs for unmapped values (drop path) and for unslotted dimensions", () => {
    const payload = mapJournalEntryToQboJournalEntry({
      journal: dimensionedJournal,
      accountRefsById: ACCOUNT_REFS,
      pushDate: "2026-07-01",
      dimensions: {
        slots: [{ dimensionId: LOCATION_DIM, target: "class" }],
        // Boston is unmapped → its line pushes without a ClassRef
        refsByValue: new Map([["dim_loc:loc_atl", { value: "300" }]])
      }
    });

    expect(payload.Line[0]?.JournalEntryLineDetail.ClassRef).toEqual({
      value: "300"
    });
    // cost-center dim is not slotted → never a DepartmentRef
    expect(
      payload.Line[0]?.JournalEntryLineDetail.DepartmentRef
    ).toBeUndefined();
    expect(payload.Line[1]?.JournalEntryLineDetail.ClassRef).toBeUndefined();
  });

  it("leaves lines untouched when no dimension args are passed (legacy callers)", () => {
    const payload = mapJournalEntryToQboJournalEntry({
      journal: dimensionedJournal,
      accountRefsById: ACCOUNT_REFS,
      pushDate: "2026-07-01"
    });

    expect(payload.Line[0]?.JournalEntryLineDetail.ClassRef).toBeUndefined();
    expect(
      payload.Line[0]?.JournalEntryLineDetail.DepartmentRef
    ).toBeUndefined();
  });
});

describe("getQboLockDate (closed-books source)", () => {
  it("returns ONLY the manual settings.lockDate, normalized to YYYY-MM-DD", () => {
    expect(getQboLockDate(makeSettings({ lockDate: "2026-06-30" }))).toBe(
      "2026-06-30"
    );
    expect(
      getQboLockDate(makeSettings({ lockDate: "2026-06-30T00:00:00.000Z" }))
    ).toBe("2026-06-30");
  });

  it("returns null when no manual lock date is stored (the QBO API cannot read the close date)", () => {
    expect(getQboLockDate(makeSettings())).toBeNull();
  });
});

describe("toQboPeriodClosedError (6210 backstop for a stale manual lock date)", () => {
  it("converts QBO's Account Period Closed fault into the structured PERIOD_LOCKED Warning", () => {
    const fault = makeQboFaultError(
      QBO_FAULT_CODES.ACCOUNT_PERIOD_CLOSED,
      "Account Period Closed"
    );
    expect(isQboAccountPeriodClosedError(fault)).toBe(true);

    const converted = toQboPeriodClosedError(fault, {
      journalLabel: "JE000042",
      txnDate: "2026-07-01"
    });

    expect(converted).toBeInstanceOf(JournalEntrySyncError);
    expect(converted?.failure.errorCode).toBe("PERIOD_LOCKED");
    expect(converted?.failure.warning).toBe(true);
    expect(converted?.failure.metadata).toEqual({
      txnDate: "2026-07-01",
      qboFaultCode: QBO_FAULT_CODES.ACCOUNT_PERIOD_CLOSED
    });
    // The drain records the envelope, not a flattened string
    expect(isJournalEntrySyncFailure(converted?.failure)).toBe(true);
    expect(converted?.message).toContain("PERIOD_LOCKED");
  });

  it("returns null for other QBO faults and non-API errors", () => {
    const duplicateName = makeQboFaultError(
      QBO_FAULT_CODES.DUPLICATE_NAME_EXISTS,
      "Duplicate Name Exists Error"
    );
    expect(isQboAccountPeriodClosedError(duplicateName)).toBe(false);
    expect(
      toQboPeriodClosedError(duplicateName, { journalLabel: "JE000042" })
    ).toBeNull();

    expect(
      toQboPeriodClosedError(new Error("network down"), {
        journalLabel: "JE000042"
      })
    ).toBeNull();
  });
});
