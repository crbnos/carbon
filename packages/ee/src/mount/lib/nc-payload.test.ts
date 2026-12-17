// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  buildCreateBody,
  buildOwnedFields,
  type CarbonNcForMount,
  hashOwnedFields,
  richTextToPlain,
  toCarbonNcForMount
} from "./nc-payload";
import type { MountNcConfig } from "./nc-types";
import { readCompleteAfterMinutes, readMountNcConfig } from "./nc-types";

const config: MountNcConfig = {
  version: 1,
  definitionId: "def_nc",
  configuredAt: "2026-12-18T10:00:00.000Z",
  sendFrom: "2026-12-18T10:00:00.000Z",
  types: { production: "type_prod", customer: "type_cust" },
  statuses: [
    { id: "st_new", title: "New", match: "open", isDefault: true },
    { id: "st_closed", title: "Closed", match: "closed", isDefault: false }
  ],
  fields: {
    severity: "f_sev",
    parts: "f_parts",
    customer: "f_cust",
    supplier: null,
    quantity: "f_qty",
    serials: "f_serials",
    closureDisposition: "f_disp",
    closingComment: "f_comment"
  },
  severity: {
    Low: "sev_minor",
    Medium: "sev_serious",
    High: "sev_critical",
    Critical: null
  },
  dispositions: [],
  partDefinitionId: "def_parts",
  customerTypeId: null,
  supplierTypeId: null,
  productionOrder: null,
  warnings: []
};

const nc: CarbonNcForMount = {
  readableId: "NCR000123",
  name: "Scratched housing",
  details: "Deep scratch on the front face.",
  priority: "Medium",
  isCustomerComplaint: false,
  dueDate: "2026-12-31",
  quantity: 2,
  unitNumbers: ["SN-2", "SN-1", "SN-2"],
  partIds: ["part_b", "part_a"],
  customerIds: ["cust_1"],
  supplierIds: ["sup_1"],
  raisedLine: "Raised by Test User at operation Milling of J000042.",
  carbonUrl: "https://erp.example/x/issue/nc_1"
};

describe("buildOwnedFields", () => {
  it("sends only the fields setup matched, sorted, units once each", () => {
    expect(buildOwnedFields(nc, config)).toEqual({
      f_qty: 2,
      f_serials: "SN-1, SN-2",
      f_parts: ["part_a", "part_b"],
      f_cust: ["cust_1"]
    });
  });

  it("hashes the same values the same way whatever their order", () => {
    const shuffled = {
      ...nc,
      partIds: ["part_a", "part_b"],
      unitNumbers: ["SN-1", "SN-2"]
    };
    expect(hashOwnedFields(buildOwnedFields(shuffled, config))).toBe(
      hashOwnedFields(buildOwnedFields(nc, config))
    );
    expect(
      hashOwnedFields(buildOwnedFields({ ...nc, quantity: 3 }, config))
    ).not.toBe(hashOwnedFields(buildOwnedFields(nc, config)));
  });
});

describe("buildCreateBody", () => {
  it("keeps the Carbon number and sets type, status, severity and deadline", () => {
    const body = buildCreateBody(nc, config);
    expect(body).toMatchObject({
      identifier: "NCR000123",
      title: "Scratched housing",
      typeId: "type_prod",
      statusId: "st_new",
      deadline: "2026-12-31",
      f_sev: "sev_serious",
      f_qty: 2
    });
    expect(richTextToPlain(body.description)).toBe(
      [
        "Deep scratch on the front face.",
        "Raised by Test User at operation Milling of J000042.",
        "Open in Carbon: https://erp.example/x/issue/nc_1"
      ].join("\n")
    );
  });

  it("sends a customer complaint to the customer type", () => {
    expect(
      buildCreateBody({ ...nc, isCustomerComplaint: true }, config).typeId
    ).toBe("type_cust");
  });

  it("leaves out a severity setup has no value for", () => {
    expect(
      buildCreateBody({ ...nc, priority: "Critical" }, config)
    ).not.toHaveProperty("f_sev");
  });
});

describe("rich text", () => {
  it("reads a Carbon document and plain strings", () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Burr on " },
            { type: "text", text: "edge" }
          ]
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "item" }] }
              ]
            }
          ]
        }
      ]
    };
    expect(richTextToPlain(doc)).toBe("Burr on edge\nitem");
    expect(richTextToPlain("plain text")).toBe("plain text");
  });
});

describe("settings", () => {
  it("keeps the loop off for an install with no stored value", () => {
    expect(readMountNcConfig({ clientId: "x", tenant: "t" })).toEqual({
      enabled: false,
      config: null
    });
    expect(readMountNcConfig(null)).toEqual({ enabled: false, config: null });
  });

  it("keeps the loop off when the switch is on but setup never ran", () => {
    expect(readMountNcConfig({ ncSync: true }).enabled).toBe(false);
  });

  it("runs the loop only with the switch on and matches stored", () => {
    expect(readMountNcConfig({ ncSync: true, nc: config }).enabled).toBe(true);
    expect(readMountNcConfig({ ncSync: false, nc: config }).enabled).toBe(
      false
    );
  });

  it("clamps the wait setting", () => {
    expect(readCompleteAfterMinutes({})).toBe(60);
    expect(readCompleteAfterMinutes({ ncCompleteAfterMinutes: -5 })).toBe(60);
    expect(readCompleteAfterMinutes({ ncCompleteAfterMinutes: "abc" })).toBe(
      60
    );
    expect(readCompleteAfterMinutes({ ncCompleteAfterMinutes: "0" })).toBe(0);
    expect(readCompleteAfterMinutes({ ncCompleteAfterMinutes: 90 })).toBe(90);
  });
});

describe("toCarbonNcForMount", () => {
  const loaded = {
    readableId: "NCR000123",
    name: "Scratched housing",
    description: null,
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "From the editor." }]
        }
      ]
    },
    priority: "High" as const,
    typeName: "Customer Complaint",
    dueDate: null,
    quantity: 5,
    // A full name with no last name ends in a space.
    createdByName: "Test User ",
    items: [{ quantity: 2 }, { quantity: 1 }],
    unitNumbers: ["SN-1"],
    jobs: [{ readableId: "J000042", operation: "Milling" }]
  };
  const linked = { partIds: ["p1"], customerIds: [], supplierIds: [] };

  it("sums the parts' quantities and names who raised it and where", () => {
    expect(
      toCarbonNcForMount(loaded, linked, "https://erp.example/x/issue/nc_1")
    ).toMatchObject({
      details: "From the editor.",
      quantity: 3,
      isCustomerComplaint: true,
      raisedLine:
        "Raised in Carbon by Test User at operation Milling of job J000042."
    });
  });

  it("falls back to the NC's quantity when it has no parts", () => {
    expect(
      toCarbonNcForMount({ ...loaded, items: [], jobs: [] }, linked, "u")
    ).toMatchObject({
      quantity: 5,
      raisedLine: "Raised in Carbon by Test User."
    });
  });
});
