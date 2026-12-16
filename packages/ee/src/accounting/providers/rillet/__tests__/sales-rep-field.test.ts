// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import type { Rillet } from "../models";
import {
  checkSalesRepField,
  describeSalesRepFieldBlock,
  type RilletSalesRepFieldSelection,
  readSalesRepFieldSelection,
  resolveSalesRepField,
  rilletConnectionScope,
  type SalesRepLineCapture
} from "../sales-rep-field";

const SANDBOX = { environment: "sandbox" as const, subsidiaryId: null };

function field(
  values: Array<Partial<Rillet.FieldValue> & { name: string }>,
  settings: Record<string, unknown> = {
    REVENUE: { mandatory: false, display: "STANDALONE" },
    EXPENSES: { mandatory: false, display: "STANDALONE" }
  },
  id = "field-rep"
): Rillet.Field {
  return {
    id,
    name: "Sales Rep",
    settings,
    values: values.map((value, index) => ({
      id: value.id ?? `value-${index}`,
      name: value.name,
      deactivated: value.deactivated ?? false
    }))
  };
}

const selection: RilletSalesRepFieldSelection = {
  fieldId: "field-rep",
  fieldName: "Sales Rep",
  connection: SANDBOX,
  selectedBy: "user-finance",
  selectedAt: "2026-12-09T00:00:00.000Z"
};

const AT = "2026-12-09T10:00:00.000Z";
const avery: SalesRepLineCapture = {
  lineId: "line-avery",
  salesPersonId: "user-avery",
  salesPersonName: "Avery Sandbox",
  salesPersonCapturedAt: AT
};
const blank: SalesRepLineCapture = {
  lineId: "line-blank",
  salesPersonId: null,
  salesPersonName: null,
  salesPersonCapturedAt: AT
};
const legacy: SalesRepLineCapture = {
  lineId: "line-legacy",
  salesPersonId: null,
  salesPersonName: null,
  salesPersonCapturedAt: null
};

describe("readSalesRepFieldSelection", () => {
  it("is null when the company has not opted in", () => {
    expect(readSalesRepFieldSelection(undefined)).toBeNull();
    expect(readSalesRepFieldSelection({ postingSync: {} })).toBeNull();
  });

  it("keeps a broken opt-in visible as invalid rather than dropping it", () => {
    expect(readSalesRepFieldSelection({ salesRepField: { fieldId: 3 } })).toBe(
      "invalid"
    );
  });

  it("reads a stored selection", () => {
    expect(readSalesRepFieldSelection({ salesRepField: selection })).toEqual(
      selection
    );
  });
});

describe("rilletConnectionScope", () => {
  it("names the environment and subsidiary of the stored API key", () => {
    expect(
      rilletConnectionScope({
        type: "apiKey",
        apiKey: "k",
        environment: "sandbox",
        providerMetadata: { subsidiaryId: "sub-1" }
      })
    ).toEqual({ environment: "sandbox", subsidiaryId: "sub-1" });
    expect(rilletConnectionScope(undefined)).toEqual({
      environment: "production",
      subsidiaryId: null
    });
  });
});

describe("checkSalesRepField", () => {
  it("accepts a single-value pick list on revenue", () => {
    expect(checkSalesRepField(field([]))).toEqual([]);
  });

  it("refuses a missing field, an expense-only field and a free tag", () => {
    expect(checkSalesRepField(undefined)).toEqual(["FIELD_MISSING"]);
    expect(
      checkSalesRepField(
        field([], { EXPENSES: { mandatory: false, display: "STANDALONE" } })
      )
    ).toEqual(["FIELD_NOT_REVENUE"]);
    expect(
      checkSalesRepField(
        field([], { REVENUE: { mandatory: false, display: "FREE_TAG" } })
      )
    ).toEqual(["FIELD_NOT_PICK_LIST"]);
  });
});

describe("resolveSalesRepField", () => {
  it("does nothing for a company that has not opted in", () => {
    expect(
      resolveSalesRepField({
        selection: null,
        connection: SANDBOX,
        fields: null,
        lines: [avery]
      })
    ).toEqual({ status: "not-configured" });
  });

  it("sends the chosen field and the rep's one active value; blank and uncaptured lines send none", () => {
    const resolution = resolveSalesRepField({
      selection,
      connection: SANDBOX,
      fields: [
        field([{ id: "v-avery", name: "Avery Sandbox" }]),
        // A competing field with the same value name is never used.
        field([{ id: "v-other", name: "Avery Sandbox" }], undefined, "field-x")
      ],
      lines: [avery, blank, legacy]
    });
    expect(resolution.status).toBe("ready");
    if (resolution.status !== "ready") return;
    expect(Object.fromEntries(resolution.refsByLineId)).toEqual({
      "line-avery": { field_id: "field-rep", field_value_id: "v-avery" },
      "line-blank": null,
      "line-legacy": null
    });
    expect(resolution.lines.map((line) => line.state)).toEqual([
      "matched",
      "blank",
      "uncaptured"
    ]);
  });

  it("matches the name Rillet stores, ignoring case and surrounding spaces", () => {
    const resolution = resolveSalesRepField({
      selection,
      connection: SANDBOX,
      fields: [field([{ id: "v-avery", name: " avery  sandbox" }])],
      lines: [avery]
    });
    expect(
      resolution.status === "ready" && resolution.refsByLineId.get("line-avery")
    ).toEqual({ field_id: "field-rep", field_value_id: "v-avery" });
  });

  it("skips a deactivated duplicate when one active value remains", () => {
    const resolution = resolveSalesRepField({
      selection,
      connection: SANDBOX,
      fields: [
        field([
          { id: "v-old", name: "Avery Sandbox", deactivated: true },
          { id: "v-new", name: "Avery Sandbox" }
        ])
      ],
      lines: [avery]
    });
    expect(
      resolution.status === "ready" &&
        resolution.refsByLineId.get("line-avery")?.field_value_id
    ).toBe("v-new");
  });

  it.each([
    ["VALUE_MISSING", []],
    ["VALUE_INACTIVE", [{ name: "Avery Sandbox", deactivated: true }]],
    ["VALUE_AMBIGUOUS", [{ name: "Avery Sandbox" }, { name: "AVERY SANDBOX" }]]
  ] as const)("holds the whole invoice on %s", (issue, values) => {
    const resolution = resolveSalesRepField({
      selection,
      connection: SANDBOX,
      fields: [field([...values])],
      lines: [avery, blank]
    });
    expect(resolution.status).toBe("blocked");
    if (resolution.status !== "blocked") return;
    expect(resolution.issues).toEqual([]);
    expect(
      resolution.lines.find((line) => line.lineId === "line-avery")
    ).toMatchObject({ state: "unresolved", issue });
    expect(describeSalesRepFieldBlock(resolution)).toContain("Avery Sandbox");
  });

  it("holds a rep captured without a name", () => {
    const resolution = resolveSalesRepField({
      selection,
      connection: SANDBOX,
      fields: [field([{ name: "Avery Sandbox" }])],
      lines: [{ ...avery, salesPersonName: null }]
    });
    expect(
      resolution.status === "blocked" && resolution.lines[0]
    ).toMatchObject({ issue: "REP_NAME_MISSING" });
  });

  it("holds blank and uncaptured lines when the field is mandatory", () => {
    const resolution = resolveSalesRepField({
      selection,
      connection: SANDBOX,
      fields: [
        field([{ name: "Avery Sandbox" }], {
          REVENUE: { mandatory: true, display: "STANDALONE" }
        })
      ],
      lines: [avery, blank, legacy]
    });
    expect(resolution.status).toBe("blocked");
    if (resolution.status !== "blocked") return;
    expect(
      resolution.lines.flatMap((line) =>
        line.state === "unresolved" ? [line.issue] : []
      )
    ).toEqual(["FIELD_REQUIRED", "FIELD_REQUIRED"]);
  });

  it.each([
    [
      "CONNECTION_CHANGED",
      { environment: "production" as const, subsidiaryId: null },
      [field([])]
    ],
    [
      "CONNECTION_CHANGED",
      { environment: "sandbox" as const, subsidiaryId: "sub-2" },
      [field([])]
    ],
    ["FIELDS_UNAVAILABLE", SANDBOX, null],
    ["FIELD_MISSING", SANDBOX, [field([], undefined, "field-other")]],
    [
      "FIELD_NOT_REVENUE",
      SANDBOX,
      [field([], { EXPENSES: { mandatory: false, display: "STANDALONE" } })]
    ]
  ] as const)("holds every line on %s", (issue, connection, fields) => {
    const resolution = resolveSalesRepField({
      selection,
      connection,
      fields: fields as Rillet.Field[] | null,
      lines: [avery]
    });
    expect(resolution).toMatchObject({ status: "blocked", issues: [issue] });
  });

  it("holds every line on a stored selection it cannot read", () => {
    expect(
      resolveSalesRepField({
        selection: "invalid",
        connection: SANDBOX,
        fields: [],
        lines: [avery]
      })
    ).toMatchObject({ status: "blocked", issues: ["SELECTION_INVALID"] });
  });
});
