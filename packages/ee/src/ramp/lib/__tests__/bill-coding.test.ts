// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildRequestBillLines,
  encodeRampDefaultCoding,
  listRampDefaultCodingOptions,
  RAMP_BILL_CODING_OFF,
  RAMP_GL_ACCOUNT_FIELD_ID,
  RampClient,
  readRampBillCoding
} from "../index";

// The other system's ids, as Carbon's mappings for it hold them.
const pushed = {
  pushedAccountIds: new Map([
    ["payables", "ext-2000"],
    ["clearing", "ext-2100"],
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
  it("codes a request without its invoice's lines to the account it names", () => {
    expect(
      buildRequestBillLines({
        request: {
          amount: 400,
          description: "first half",
          accountId: "payables"
        },
        invoiceLines: null,
        pushed,
        defaults: [manufacturing]
      })
    ).toEqual([
      {
        memo: "first half",
        amount: 400,
        accounting_field_selections: [account("ext-2000"), manufacturing]
      }
    ]);
  });

  it("books a request's share of each invoice line, coded to that line's account", () => {
    // Invoice of 1,000: 900 received stock (clearing) and 100 freight.
    // A request for 400 is 40% of it: 360 and 40.
    expect(
      buildRequestBillLines({
        request: { amount: 400, description: null, accountId: "payables" },
        invoiceLines: {
          decimalPlaces: 2,
          lines: [line("clearing", 900, "Bracket"), line("freight", 100)]
        },
        pushed,
        defaults: [manufacturing]
      })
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

  it("adds up to the request to the cent", () => {
    // 100 of 1,000 is 33.333 + 33.333 + 33.334: the cent left over goes to
    // the line with the largest remainder.
    const lines = buildRequestBillLines({
      request: { amount: 100, description: null, accountId: "payables" },
      invoiceLines: {
        decimalPlaces: 2,
        lines: [
          line("clearing", 333.33),
          line("clearing", 333.33),
          line("clearing", 333.34)
        ]
      },
      pushed,
      defaults: []
    });
    expect(lines.map((l) => l.amount)).toEqual([33.33, 33.33, 33.34]);
  });

  it("drops a line whose share rounds to nothing", () => {
    const lines = buildRequestBillLines({
      request: { amount: 1, description: null, accountId: "payables" },
      invoiceLines: {
        decimalPlaces: 2,
        lines: [line("clearing", 1000), line("freight", 0.01)]
      },
      pushed,
      defaults: []
    });
    expect(lines).toEqual([
      {
        memo: undefined,
        amount: 1,
        accounting_field_selections: [account("ext-2100")]
      }
    ]);
  });

  it("leaves a field a line already selects to the line", () => {
    const sameField = {
      field_external_id: RAMP_GL_ACCOUNT_FIELD_ID,
      field_option_external_id: "ext-9999"
    };
    const [only] = buildRequestBillLines({
      request: { amount: 10, description: null, accountId: "payables" },
      invoiceLines: null,
      pushed,
      defaults: [sameField]
    });
    expect(only?.accounting_field_selections).toEqual([account("ext-2000")]);
  });

  it("refuses an invoice whose journal has no lines", () => {
    expect(() =>
      buildRequestBillLines({
        request: { amount: 10, description: null, accountId: "payables" },
        invoiceLines: { decimalPlaces: 2, lines: [] },
        pushed,
        defaults: []
      })
    ).toThrow("no lines");
  });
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

  it("offers each visible value of the other system's single-choice fields", async () => {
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
        }
      ],
      {
        "r-dept": [
          { id: "mfg", value: "Manufacturing" },
          { id: "ga", value: "G&A" },
          { id: "gone", value: "Retired", visibility: "HIDDEN" }
        ],
        "r-old": [{ id: "x", value: "X" }]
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
