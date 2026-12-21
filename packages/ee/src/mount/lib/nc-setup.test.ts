// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  describeDisposition,
  findProductionOrderLink,
  MOUNT_NC_DISPOSITION_VALUES,
  missingDispositionValues,
  suggestDispositionAction,
  suggestFields,
  suggestSeverity,
  suggestStatusMatch,
  suggestTypes,
  unsentCompanyFields
} from "./nc-setup";
import type { MountIssueField } from "./nc-types";

function field(
  overrides: Partial<MountIssueField> &
    Pick<MountIssueField, "id" | "title" | "valueType">
): MountIssueField {
  return { definitionId: "def_nc", enabled: true, ...overrides };
}

// The shape of Mount's standard NC template, read from a test tenant.
const template: MountIssueField[] = [
  field({
    id: "f_sev",
    title: "Severity",
    valueType: "enumSelector",
    enumDefinitionId: "enum_sev"
  }),
  field({
    id: "f_parts",
    title: "Parts",
    valueType: "multiSelector",
    selectorOptions: { type: "object", definitionId: "def_parts" }
  }),
  field({
    id: "f_cust",
    title: "Customer",
    valueType: "multiSelector",
    selectorOptions: { type: "company" }
  }),
  field({ id: "f_qty", title: "Quantity", valueType: "number" }),
  field({
    id: "f_serials",
    title: "Serial and batch numbers",
    valueType: "string"
  }),
  field({
    id: "f_disp",
    title: "Carbon closure disposition",
    valueType: "enumSelector",
    enumDefinitionId: "enum_disp"
  }),
  field({ id: "f_comment", title: "Closing comment", valueType: "text" }),
  field({
    id: "f_root",
    title: "Root cause category",
    valueType: "enumSelector"
  }),
  field({
    id: "f_tasks",
    title: "Tasks",
    valueType: "multiSelector",
    selectorOptions: { type: "issue" }
  })
];

describe("suggestFields", () => {
  it("matches each Carbon field on the standard template", () => {
    expect(suggestFields(template, "def_parts")).toEqual({
      severity: "f_sev",
      parts: "f_parts",
      customer: "f_cust",
      supplier: null,
      quantity: "f_qty",
      serials: "f_serials",
      closureDisposition: "f_disp",
      closingComment: "f_comment"
    });
  });

  it("leaves a field unmatched when two candidates could fill it", () => {
    const twoQuantities = [
      ...template,
      field({ id: "f_qty2", title: "Quantity rejected", valueType: "number" })
    ];
    expect(suggestFields(twoQuantities, "def_parts").quantity).toBeNull();
  });

  it("ignores disabled fields", () => {
    const disabled = template.map((f) =>
      f.id === "f_qty" ? { ...f, enabled: false } : f
    );
    expect(suggestFields(disabled, "def_parts").quantity).toBeNull();
  });

  it("matches parts by the part definition, not the title", () => {
    const renamed = template.map((f) =>
      f.id === "f_parts" ? { ...f, title: "Affected items" } : f
    );
    expect(suggestFields(renamed, "def_parts").parts).toBe("f_parts");
    expect(suggestFields(template, "def_other").parts).toBeNull();
  });
});

describe("unsentCompanyFields", () => {
  // Mount allows one company link per template, so setup must say which side
  // stays in Carbon.
  it.each([
    [{ customer: "f_cust", supplier: null }, ["supplier"]],
    [{ customer: null, supplier: "f_supp" }, ["customer"]],
    [{ customer: "f_cust", supplier: "f_supp" }, []],
    [{ customer: null, supplier: null }, ["customer", "supplier"]]
  ] as const)("a template with %o does not send %o", (fields, unsent) => {
    expect(unsentCompanyFields(fields)).toEqual(unsent);
  });
});

describe("suggestStatusMatch", () => {
  it.each([
    [{ title: "New", systemStatus: "draft" }, "open"],
    [{ title: "Need review", systemStatus: "draft" }, "open"],
    [{ title: "Closed", systemStatus: "published" }, "closed"],
    [{ title: "Archived", systemStatus: "archived" }, "rejected"],
    [{ title: "Rejected", systemStatus: "draft" }, "rejected"]
  ] as const)("reads %o as %s", (status, match) => {
    expect(suggestStatusMatch(status)).toBe(match);
  });
});

describe("closure dispositions", () => {
  it.each([
    ["Use as is", "useAsIs"],
    ["Rework", "rework"],
    ["Scrap, serial part", "scrapSerial"],
    ["Scrap, batch or non-serial part", "person"],
    ["Return to supplier", "person"],
    ["Mixed", "person"]
  ] as const)("suggests %s does %s", (title, action) => {
    expect(suggestDispositionAction(title)).toBe(action);
  });

  it("describes each value by what Carbon does with it", () => {
    expect(describeDisposition("Use as is")).toBe(
      "Carbon sets Use As Is on every part and completes the NC."
    );
    expect(describeDisposition("Something else")).toBe(
      "Carbon lists the NC under Ready to complete. A person sets each part."
    );
  });
});

describe("closure disposition values setup creates", () => {
  const titles = (values: { title: string }[]) =>
    values.map((value) => value.title);

  it("fills an empty list with every standard value", () => {
    expect(titles(missingDispositionValues([], false))).toEqual(
      MOUNT_NC_DISPOSITION_VALUES.map((value) => value.title)
    );
  });

  it("finishes Carbon's own list after a setup that failed part-way", () => {
    expect(
      missingDispositionValues(
        [{ title: "Use as is" }, { title: "Rework" }],
        true
      ).map((value) => [value.title, value.sort])
    ).toEqual([
      ["Scrap, serial part", 3],
      ["Scrap, batch or non-serial part", 4],
      ["Return to supplier", 5],
      ["Mixed", 6]
    ]);
  });

  it("leaves a list a person changed, and one that is not Carbon's", () => {
    expect(
      missingDispositionValues([{ title: "Accept" }, { title: "Rework" }], true)
    ).toEqual([]);
    expect(missingDispositionValues([{ title: "Use as is" }], false)).toEqual(
      []
    );
  });
});

describe("severity, types and the production order", () => {
  it("maps Carbon priorities to Mount's severities by name", () => {
    expect(
      suggestSeverity([
        { id: "v_minor", title: "Minor" },
        { id: "v_serious", title: "Serious" },
        { id: "v_critical", title: "Critical" },
        { id: "v_blocker", title: "Blocker" }
      ])
    ).toEqual({
      Low: "v_minor",
      Medium: "v_serious",
      High: "v_critical",
      Critical: "v_blocker"
    });
  });

  it("gives Critical the highest level of a three-level scale", () => {
    expect(
      suggestSeverity([
        { id: "v_critical", title: "Critical" },
        { id: "v_minor", title: "Minor" },
        { id: "v_serious", title: "Serious" }
      ])
    ).toEqual({
      Low: "v_minor",
      Medium: "v_serious",
      High: "v_critical",
      Critical: "v_critical"
    });
  });

  // Mount's standard template names them Product and Complaint.
  it.each([
    [
      "named for production and customers",
      [
        { id: "t_prod", title: "Production Non-conformity" },
        { id: "t_cust", title: "Customer Non-conformity" },
        { id: "t_audit", title: "Audit finding" }
      ],
      { production: "t_prod", customer: "t_cust" }
    ],
    [
      "of the standard template",
      [
        { id: "t_product", title: "Product" },
        { id: "t_quality", title: "Quality" },
        { id: "t_complaint", title: "Complaint" },
        { id: "t_privacy", title: "Privacy" }
      ],
      { production: "t_product", customer: "t_complaint" }
    ]
  ])(
    "picks the production and customer NC types %s",
    (_label, types, expected) => {
      expect(suggestTypes(types)).toEqual(expected);
    }
  );

  it("finds the production order field that lists the template's NCs", () => {
    expect(
      findProductionOrderLink(
        [
          {
            id: "of_other",
            definitionId: "def_po",
            title: "Tasks",
            valueType: "multiSelector",
            selectorOptions: { type: "issue", definitionId: "def_tasks" }
          },
          {
            id: "of_nc",
            definitionId: "def_po",
            title: "Incidents and nonconformities",
            valueType: "multiSelector",
            selectorOptions: { type: "issue", definitionId: "def_nc" }
          }
        ],
        "def_nc"
      )
    ).toEqual({ definitionId: "def_po", fieldId: "of_nc" });
  });
});
