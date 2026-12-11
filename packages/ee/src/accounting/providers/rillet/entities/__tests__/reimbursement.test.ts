// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import type { ReimbursementSource } from "../../../../core/reimbursement-source";
import { mapReimbursementToRilletReimbursement } from "../reimbursement";

const reimbursement = (
  overrides: Partial<ReimbursementSource> = {}
): ReimbursementSource => ({
  id: "reimb_1",
  companyId: "company-1",
  reimbursementId: "REIMB-2026-09-000001",
  employeeId: "emp_1",
  status: "Posted",
  integration: "ramp",
  reimbursementDate: "2026-09-18",
  postingDate: "2026-09-20",
  currencyCode: "USD",
  exchangeRate: 1,
  amount: 620,
  payableAccountId: "acct_employee_payable",
  reference: "Trip to Austin",
  notes: null,
  updatedAt: "2026-09-20T10:00:00.000Z",
  employee: {
    id: "emp_1",
    firstName: "Dana",
    lastName: "Okafor",
    email: "dana@example.com"
  },
  employeeVendorExternalId: "rillet-employee-vendor-uuid",
  baseCurrencyCode: "USD",
  decimalPlaces: 2,
  lines: [
    {
      id: "reimbl_1",
      accountId: "acct_travel",
      description: "Flights",
      amount: 500,
      sequence: 0,
      dimensions: [{ dimensionId: "dim_cc", valueId: "cc_eng" }]
    },
    {
      id: "reimbl_2",
      accountId: "acct_meals",
      description: "Meals",
      amount: 120,
      sequence: 1,
      dimensions: []
    }
  ],
  ...overrides
});

describe("mapReimbursementToRilletReimbursement", () => {
  it("builds one item per coded line, with the stored payable control account", () => {
    const payload = mapReimbursementToRilletReimbursement({
      reimbursement: reimbursement(),
      vendorRemoteId: "rillet-employee-vendor-uuid",
      accountCodesById: new Map([
        ["acct_travel", "6100"],
        ["acct_meals", "6200"],
        ["acct_employee_payable", "2180"]
      ]),
      subsidiaryId: "rillet-subsidiary-uuid",
      companyId: "company-1",
      dimensions: {
        fieldIdByDimensionId: new Map([["dim_cc", "rillet-field-uuid"]]),
        fieldValueIdsByValue: new Map([
          ["dim_cc:cc_eng", "rillet-field-value-uuid"]
        ])
      }
    });

    // Field names VERIFIED against Rillet's published OpenAPI
    // (docs.api.rillet.com/reference/create-a-reimbursement, 2026-09-23):
    // vendor_id, items[], reimbursement_date and payable_account_code are
    // REQUIRED; impact_date, subsidiary_id, external_references and
    // exchange_rate are optional. There is no `date`/`gl_impact_date` pair
    // here — that is the vendor-credit shape.
    expect(payload).toMatchObject({
      vendor_id: "rillet-employee-vendor-uuid",
      reimbursement_date: "2026-09-18",
      impact_date: "2026-09-20",
      payable_account_code: "2180",
      subsidiary_id: "rillet-subsidiary-uuid",
      items: [
        {
          account_code: "6100",
          amount: { amount: "500.00", currency: "USD" },
          description: "Flights",
          fields: [
            {
              field_id: "rillet-field-uuid",
              field_value_id: "rillet-field-value-uuid"
            }
          ]
        },
        {
          account_code: "6200",
          amount: { amount: "120.00", currency: "USD" },
          description: "Meals"
        }
      ]
    });
    expect(payload.external_references).toEqual([
      { type: "carbon", id: "reimb_1" },
      { type: "carbon-company", id: "company-1" }
    ]);
    // A line with no resolvable dimension ref sends no `fields` key at all.
    expect(payload.items[1]).not.toHaveProperty("fields");
    expect(payload).not.toHaveProperty("date");
    expect(payload).not.toHaveProperty("gl_impact_date");
  });
});

// ---------------------------------------------------------------------------
// Stranded employee vendor. The Rillet create and the `employeeVendor` mapping
// write are separate transactions; a crash between them leaves a vendor Carbon
// has no row for. Rillet does NOT enforce unique vendor names, so a retry
// raises nothing to adopt on (unlike QBO fault 6240) — it would silently make a
// SECOND vendor and split the employee's payables. The idempotency key only
// covers Rillet's 24 h replay window, so the durable recovery is a lookup on
// the company-qualified `carbon` external reference (the Xero syncer's
// `findEmployeeContactByName` role).
// ---------------------------------------------------------------------------
