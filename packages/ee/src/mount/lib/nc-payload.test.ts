// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  buildCreateBody,
  buildOwnedFields,
  type CarbonNcForMount,
  decideMountNcUpdate,
  findCarbonsMountNc,
  hashOwnedFields,
  richTextToPlain,
  toCarbonNcForMount,
  toMountRichText
} from "./nc-payload";
import type { MountNcConfig, MountNcProblem } from "./nc-types";
import {
  planMountNcSweep,
  readCompleteAfterMinutes,
  readMountNcActivity,
  readMountNcConfig,
  mountNcSwitchRefusal
} from "./nc-types";

const config: MountNcConfig = {
  version: 1,
  definitionId: "def_nc",
  configuredAt: "2026-12-18T10:00:00.000Z",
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
});

describe("decideMountNcUpdate", () => {
  const NOW = "2026-12-18T10:00:00.000Z";
  const sent = hashOwnedFields(buildOwnedFields(nc, config));
  const update = (
    changed: Partial<CarbonNcForMount>,
    rest: { leftOff?: string[]; problem?: MountNcProblem | null } = {}
  ) =>
    decideMountNcUpdate({
      owned: buildOwnedFields({ ...nc, ...changed }, config),
      sent,
      leftOff: rest.leftOff ?? [],
      problem: rest.problem ?? null,
      now: NOW
    });

  // A Mount user may have edited the other fields since; they are left alone.
  it("sends only the fields that changed in Carbon since the last send", () => {
    const decision = update({ quantity: 3 });
    expect(decision.send && decision.patch).toEqual({ f_qty: 3 });
    // Once sent, the same values send nothing.
    expect(
      decideMountNcUpdate({
        owned: buildOwnedFields({ ...nc, quantity: 3 }, config),
        sent: decision.send ? decision.sent : null,
        leftOff: [],
        problem: null,
        now: NOW
      })
    ).toEqual({ send: false });
  });

  it("sends nothing when the same values come in another order", () => {
    expect(
      update({ partIds: ["part_a", "part_b"], unitNumbers: ["SN-1", "SN-2"] })
    ).toEqual({ send: false });
  });

  it("never sends a field Carbon left off, so a value set in Mount stays", () => {
    const decision = update(
      { quantity: 3, partIds: ["part_a"] },
      { leftOff: ["f_parts"] }
    );
    expect(decision.send && decision.patch).toEqual({ f_qty: 3 });
    expect(decision.send && decision.sent.f_parts).toBe(sent.f_parts);
  });

  it.each([
    ["refused by Mount", { final: true, retryAt: null }],
    [
      "not yet due for a retry",
      { final: false, retryAt: "2026-12-18T10:05:00.000Z" }
    ]
  ])("waits on an update %s", (_case, problem) => {
    expect(
      update(
        { quantity: 3 },
        {
          problem: {
            reason: "Bad request",
            firstAt: NOW,
            at: NOW,
            attempts: 1,
            ...problem
          }
        }
      )
    ).toEqual({ send: false });
  });

  it("clears a due retry's problem when nothing is left to send", () => {
    expect(
      update(
        {},
        {
          problem: {
            reason: "Timeout",
            firstAt: NOW,
            at: NOW,
            attempts: 1,
            retryAt: "2026-12-18T09:59:00.000Z",
            final: false
          }
        }
      )
    ).toEqual({ send: true, patch: {}, sent });
  });
});

describe("findCarbonsMountNc", () => {
  const url = "https://erp.example/x/issue/nc_1";
  const mountNc = (id: string, link: string) => ({
    id,
    identifier: "NCR000123",
    description: toMountRichText(["Burr.", `Open in Carbon: ${link}`])
  });

  it("adopts only the NC whose description links back to this NC", () => {
    const ours = mountNc("mnc_ours", url);
    const other = mountNc("mnc_other", "https://sandbox.example/x/issue/nc_1");
    expect(findCarbonsMountNc([other, ours], url)).toBe(ours);
    expect(findCarbonsMountNc([other], url)).toBeNull();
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

  it("refuses to turn the switch on before Set up NCs stored its matches", () => {
    expect(mountNcSwitchRefusal({ ncSync: false }, true)).toMatch(
      /Run Set up NCs/
    );
    expect(mountNcSwitchRefusal({ nc: { version: 2 } }, true)).toMatch(
      /Run Set up NCs/
    );
    expect(mountNcSwitchRefusal({ nc: config }, true)).toBeNull();
  });

  it("reads the last run's failure only when it names a message and a time", () => {
    const at = "2026-12-18T11:40:00.000Z";
    expect(
      readMountNcActivity({ ncRunError: { message: "Mount answered 401", at } })
        .runError
    ).toEqual({ message: "Mount answered 401", at });
    expect(readMountNcActivity({}).runError).toBeNull();
    expect(
      readMountNcActivity({ ncRunError: { message: "Mount answered 401" } })
        .runError
    ).toBeNull();
    expect(readMountNcActivity({ ncRunError: "failed" }).runError).toBeNull();
  });

  it("runs the loop where it is on and forgets its start where it is off", () => {
    const on = {
      ncSync: true,
      nc: config,
      ncStartedAt: "2026-12-01T00:00:00Z"
    };
    expect(
      planMountNcSweep([
        { companyId: "on", active: true, metadata: on },
        {
          companyId: "switchedOff",
          active: true,
          metadata: { ...on, ncSync: false }
        },
        { companyId: "uninstalled", active: false, metadata: on },
        { companyId: "neverOn", active: true, metadata: { ncSync: false } }
      ])
    ).toEqual({ run: ["on"], forgetStart: ["switchedOff", "uninstalled"] });
  });

  it("clamps the wait setting", () => {
    expect(readCompleteAfterMinutes({})).toBe(60);
    expect(readCompleteAfterMinutes({ ncCompleteAfterMinutes: -5 })).toBe(60);
    expect(readCompleteAfterMinutes({ ncCompleteAfterMinutes: "abc" })).toBe(
      60
    );
    expect(readCompleteAfterMinutes({ ncCompleteAfterMinutes: "" })).toBe(60);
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
