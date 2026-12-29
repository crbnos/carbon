// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { round } from "@carbon/database/precision";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildRequestBillLines,
  encodeRampDefaultCoding,
  listRampDefaultCodingOptions,
  rampDefaultCodingChoices,
  RAMP_BILL_CODING_OFF,
  RAMP_DEPOSITS_APPLIED_MEMO,
  RAMP_GL_ACCOUNT_FIELD_ID,
  RampClient,
  type RampInvoiceCoding,
  readRampBillCoding
} from "../index";

// The other system's ids, as Carbon's mappings for it hold them.
const pushed = {
  pushedAccountIds: new Map([
    ["payables", "ext-2000"],
    ["clearing", "ext-2100"],
    ["prepayments", "ext-1400"],
    ["freight", "ext-5100"]
  ]),
  pushedCostCenterIds: new Map<string, string>(),
  pushedProjectIds: new Map<string, string>()
};

const manufacturing = {
  field_external_id: "dept-field",
  field_option_external_id: "dept-manufacturing"
};

const account = (id: string) => ({
  field_external_id: RAMP_GL_ACCOUNT_FIELD_ID,
  field_option_external_id: id
});

const line = (accountId: string, amount: number, memo?: string) => ({
  memo,
  amount,
  accountId,
  costCenterId: null,
  projectId: null
});

describe("readRampBillCoding", () => {
  const stored = {
    codeBillsFromInvoice: "true",
    billDefaultCoding: encodeRampDefaultCoding(manufacturing)
  };

  it("reads both settings of a push-only install", () => {
    expect(readRampBillCoding({ syncMode: "push-only", ...stored })).toEqual({
      fromInvoice: true,
      defaults: [manufacturing]
    });
  });

  // Carbon books the payable itself there: its bill must stay a payables line.
  it.each([
    ["a provider install", { syncMode: "provider", ...stored }],
    ["an install that predates modes", stored]
  ])("is off for %s, whatever it stored", (_, metadata) => {
    expect(readRampBillCoding(metadata)).toEqual(RAMP_BILL_CODING_OFF);
  });

  it("is off for a push-only install that stored nothing", () => {
    expect(readRampBillCoding({ syncMode: "push-only" })).toEqual(
      RAMP_BILL_CODING_OFF
    );
  });

  it.each([
    ["blank", ""],
    ["not JSON", "dept-field:dept-manufacturing"],
    ["one part", JSON.stringify(["dept-field"])],
    ["an empty option", JSON.stringify(["dept-field", ""])]
  ])("sends no default for a %s value", (_, billDefaultCoding) => {
    expect(
      readRampBillCoding({
        syncMode: "push-only",
        codeBillsFromInvoice: "false",
        billDefaultCoding
      })
    ).toEqual(RAMP_BILL_CODING_OFF);
  });
});

describe("buildRequestBillLines", () => {
  /** An invoice to code from: no deposit, no earlier request. */
  const invoice = (
    lines: ReturnType<typeof line>[],
    overrides: Partial<RampInvoiceCoding> = {}
  ): RampInvoiceCoding => ({
    lines,
    decimalPlaces: 2,
    prepayment: { amount: 0, accountId: "prepayments" },
    requestedBefore: 0,
    ...overrides
  });

  it("codes a request without its invoice's lines to the account it names", () => {
    expect(
      buildRequestBillLines({
        request: {
          amount: 400,
          description: "first half",
          accountId: "payables"
        },
        invoice: null,
        pushed,
        defaults: [manufacturing]
      })
    ).toEqual({
      lineItems: [
        {
          memo: "first half",
          amount: 400,
          accounting_field_selections: [account("ext-2000"), manufacturing]
        }
      ],
      uncodedAccountIds: []
    });
  });

  it("books a request's share of each invoice line, coded to that line's account", () => {
    // Invoice of 1,000: 900 received stock (clearing) and 100 freight.
    // A request for 400 is 40% of it: 360 and 40.
    expect(
      buildRequestBillLines({
        request: { amount: 400, description: null, accountId: "payables" },
        invoice: invoice([
          line("clearing", 900, "Bracket"),
          line("freight", 100)
        ]),
        pushed,
        defaults: [manufacturing]
      }).lineItems
    ).toEqual([
      {
        memo: "Bracket",
        amount: 360,
        accounting_field_selections: [account("ext-2100"), manufacturing]
      },
      {
        memo: undefined,
        amount: 40,
        accounting_field_selections: [account("ext-5100"), manufacturing]
      }
    ]);
  });

  it("releases the deposits applied to the invoice from the prepayment account", () => {
    // Invoice of 1,000 with a 100 deposit applied: the request is for the 900
    // left. The other system booked the deposit as a prepayment, so the bill
    // clears the whole 900 + 100 and takes the 100 back off prepayments.
    expect(
      buildRequestBillLines({
        request: { amount: 900, description: null, accountId: "payables" },
        invoice: invoice([line("clearing", 900), line("freight", 100)], {
          prepayment: { amount: 100, accountId: "prepayments" }
        }),
        pushed,
        defaults: []
      }).lineItems
    ).toEqual([
      {
        memo: undefined,
        amount: 900,
        accounting_field_selections: [account("ext-2100")]
      },
      {
        memo: undefined,
        amount: 100,
        accounting_field_selections: [account("ext-5100")]
      },
      {
        memo: RAMP_DEPOSITS_APPLIED_MEMO,
        amount: -100,
        accounting_field_selections: [account("ext-1400")]
      }
    ]);
  });

  it("books exactly the invoice's lines across the requests that pay it", () => {
    // Invoice of 100 as 33.33 + 33.33 + 33.34, paid in four requests of 25.
    // Each request rounded alone books 8.33 + 8.33 + 8.34, which over four
    // requests is 33.32 + 33.32 + 33.36.
    const lines = [
      line("clearing", 33.33),
      line("freight", 33.33),
      line("payables", 33.34)
    ];
    const bills = [0, 25, 50, 75].map(
      (requestedBefore) =>
        buildRequestBillLines({
          request: { amount: 25, description: null, accountId: "payables" },
          invoice: invoice(lines, { requestedBefore }),
          pushed,
          defaults: []
        }).lineItems
    );
    for (const bill of bills) {
      expect(
        round(
          bill.reduce((sum, l) => sum + l.amount, 0),
          2
        )
      ).toBe(25);
    }
    const booked = (optionId: string) =>
      round(
        bills
          .flat()
          .filter(
            (l) =>
              l.accounting_field_selections[0]?.field_option_external_id ===
              optionId
          )
          .reduce((sum, l) => sum + l.amount, 0),
        2
      );
    expect([
      booked("ext-2100"),
      booked("ext-5100"),
      booked("ext-2000")
    ]).toEqual([33.33, 33.33, 33.34]);
  });

  it("adds up to the request to the cent", () => {
    // 100 of 1,000 is 33.333 + 33.333 + 33.334: the cent left over goes to
    // the line with the largest remainder.
    const { lineItems } = buildRequestBillLines({
      request: { amount: 100, description: null, accountId: "payables" },
      invoice: invoice([
        line("clearing", 333.33),
        line("clearing", 333.33),
        line("clearing", 333.34)
      ]),
      pushed,
      defaults: []
    });
    expect(lineItems.map((l) => l.amount)).toEqual([33.33, 33.33, 33.34]);
  });

  it("drops a line whose share rounds to nothing", () => {
    const { lineItems } = buildRequestBillLines({
      request: { amount: 1, description: null, accountId: "payables" },
      invoice: invoice([line("clearing", 1000), line("freight", 0.01)]),
      pushed,
      defaults: []
    });
    expect(lineItems).toEqual([
      {
        memo: undefined,
        amount: 1,
        accounting_field_selections: [account("ext-2100")]
      }
    ]);
  });

  it("names each account Ramp would receive uncoded", () => {
    // Ramp leaves a line uncoded when the other system has no such account,
    // and a deposit with no prepayment account set has no account at all.
    const bill = buildRequestBillLines({
      request: { amount: 900, description: null, accountId: "payables" },
      invoice: invoice(
        [line("clearing", 600), line("tooling", 300), line("tooling", 100)],
        { prepayment: { amount: 100, accountId: null } }
      ),
      pushed,
      defaults: []
    });
    expect(bill.uncodedAccountIds).toEqual(["tooling", null]);
    expect(bill.lineItems.map((l) => l.accounting_field_selections)).toEqual([
      [account("ext-2100")],
      [],
      [],
      []
    ]);
  });

  it("leaves a field a line already selects to the line", () => {
    const sameField = {
      field_external_id: RAMP_GL_ACCOUNT_FIELD_ID,
      field_option_external_id: "ext-9999"
    };
    const {
      lineItems: [only]
    } = buildRequestBillLines({
      request: { amount: 10, description: null, accountId: "payables" },
      invoice: null,
      pushed,
      defaults: [sameField]
    });
    expect(only?.accounting_field_selections).toEqual([account("ext-2000")]);
  });

  it("refuses an invoice whose journal has no lines", () => {
    expect(() =>
      buildRequestBillLines({
        request: { amount: 10, description: null, accountId: "payables" },
        invoice: invoice([]),
        pushed,
        defaults: []
      })
    ).toThrow("no lines");
  });
});

describe("rampDefaultCodingChoices", () => {
  const offered = [
    { value: '["dept","mfg"]', label: "Department: Manufacturing" }
  ];
  const gone = '["dept","old"]';

  it("offers Ramp's options as they are when the saved value is among them", () => {
    expect(rampDefaultCodingChoices(offered, '["dept","mfg"]', true)).toEqual(
      offered
    );
  });

  // Ramp refuses a whole bill that selects an option it does not know.
  it("keeps a saved value Ramp no longer offers, marked", () => {
    expect(rampDefaultCodingChoices(offered, gone, true)).toEqual([
      ...offered,
      { value: gone, label: "Not in Ramp: dept: old" }
    ]);
  });

  // A failed read says nothing about the value, and a save must not clear it.
  it("keeps the saved value unmarked when Ramp could not be read", () => {
    expect(rampDefaultCodingChoices([], gone, false)).toEqual([
      { value: gone, label: "dept: old" }
    ]);
  });

  it.each([undefined, "", "dept:mfg"])(
    "adds nothing for a saved value that names no option (%s)",
    (saved) => {
      expect(rampDefaultCodingChoices(offered, saved, true)).toEqual(offered);
    }
  );
});

describe("listRampDefaultCodingOptions", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Ramp's field and option listings, as its API pages them. */
  function stubRamp(
    fields: unknown[],
    optionsByField: Record<string, unknown[]>
  ) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        const url = new URL(String(input));
        const body = url.pathname.endsWith("/token")
          ? { access_token: "token", expires_in: 3600 }
          : url.pathname.endsWith("/accounting/fields")
            ? { data: fields, page: { next: null } }
            : {
                data: optionsByField[url.searchParams.get("field_id")!] ?? [],
                page: { next: null }
              };
        return new Response(JSON.stringify(body), { status: 200 });
      })
    );
    return new RampClient({
      type: "client_credentials",
      clientId: "ramp-client",
      clientSecret: "ramp-secret"
    });
  }

  it("offers each visible value of the other system's single-choice line fields", async () => {
    const ramp = stubRamp(
      [
        {
          id: "dept",
          ramp_id: "r-dept",
          name: "Department",
          input_type: "SINGLE_CHOICE"
        },
        {
          id: "billable",
          ramp_id: "r-bill",
          name: "Billable",
          input_type: "BOOLEAN"
        },
        {
          id: "old",
          ramp_id: "r-old",
          name: "Old",
          input_type: "SINGLE_CHOICE",
          is_active: false
        },
        // Set on the bill only: a line cannot carry it.
        {
          id: "terms",
          ramp_id: "r-terms",
          name: "Payment Term",
          input_type: "SINGLE_CHOICE",
          is_splittable: false
        }
      ],
      {
        "r-dept": [
          { id: "mfg", value: "Manufacturing" },
          { id: "ga", value: "G&A" },
          { id: "gone", value: "Retired", visibility: "HIDDEN" }
        ],
        "r-old": [{ id: "x", value: "X" }],
        "r-terms": [{ id: "net30", value: "Net 30" }]
      }
    );
    expect(await listRampDefaultCodingOptions(ramp)).toEqual([
      { value: JSON.stringify(["dept", "ga"]), label: "Department: G&A" },
      {
        value: JSON.stringify(["dept", "mfg"]),
        label: "Department: Manufacturing"
      }
    ]);
  });

  it("leaves out a field with more values than the picker shows", async () => {
    const many = Array.from({ length: 201 }, (_, i) => ({
      id: `c${i}`,
      value: `Customer ${i}`
    }));
    const ramp = stubRamp(
      [
        {
          id: "cust",
          ramp_id: "r-cust",
          name: "Customer",
          input_type: "SINGLE_CHOICE"
        }
      ],
      { "r-cust": many }
    );
    expect(await listRampDefaultCodingOptions(ramp)).toEqual([]);
  });
});
