// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import cases from "./cases.json";
import {
  ACTION_LEVEL,
  type Action,
  actionsGained,
  higherLevel,
  lowerLevel,
  parsePermissionKey,
  permissionKey
} from "./levels";
import { Permissions } from "./permissions";
import { pagesOf } from "./registry";
import {
  accessHolders,
  anyOf,
  claimKeys,
  claimsFor,
  claimsFromJson,
  expandClaims,
  type Grant,
  holdsGate,
  isAdminType,
  isLegacyClaims,
  landingOf,
  legacyGrants,
  levelOf,
  type PageGate,
  widenReads
} from "./resolve";

/** A gate on one page at the lowest level that holds `action`. */
const at = (page: string, action: Action): PageGate =>
  ({ [page]: ACTION_LEVEL[action] }) as PageGate;

// A case's grants and Admin type are in company "A" unless they name another,
// and it asks about "A" unless `askCompany` names another. get_claims hands the
// resolver one company's grants and its own Admin flag; this is that filter.
// `expected` is the level after the page's maxLevel; `granted`, when a case
// has it, the level before.
type Case = (typeof cases)[number] & {
  adminCompany?: string;
  askCompany?: string;
  granted?: string;
  grants: (Grant & { company?: string })[];
};

const subjectOf = (c: Case) => {
  const asked = c.askCompany ?? "A";
  return {
    grants: c.grants.filter((g) => (g.company ?? "A") === asked),
    admin: c.admin && (c.adminCompany ?? "A") === asked
  };
};

describe("levelOf", () => {
  it.each(cases as Case[])("$name", (c) => {
    const of = levelOf(subjectOf(c), c.pageId);
    expect(of.level).toBe(c.expected);
    expect(of.granted).toBe(c.granted ?? c.expected);
    expect(of.clamped).toBe(c.granted !== undefined);
  });

  it("names what decided the level", () => {
    const g = (
      subject: Grant["subject"],
      page: string | null,
      level: Grant["level"]
    ): Grant => ({ subject, module: "Inventory", page, level });
    const source = (grants: Grant[], admin = false) =>
      levelOf({ admin, grants }, "inventory.receipts").source;
    expect(source([], true)).toBe("admin");
    expect(source([g("role", null, "View")])).toBe("role-module");
    expect(source([g("role", "inventory.receipts", "View")])).toBe("role-page");
    expect(source([g("person", null, "None"), g("role", null, "Full")])).toBe(
      "person-module"
    );
    expect(source([g("person", "inventory.receipts", "Edit")])).toBe(
      "person-page"
    );
    expect(source([g("key", null, "View")])).toBe("key-module");
    expect(source([g("key", "inventory.receipts", "View")])).toBe("key-page");
    expect(source([])).toBe("none");
  });

  it("matches a module grant by its enum label only", () => {
    const items: Grant = {
      subject: "role",
      module: "Items",
      page: null,
      level: "Full"
    };
    expect(levelOf({ grants: [items] }, "parts.parts").level).toBe("None");
  });
});

describe("lowerLevel and higherLevel", () => {
  it("pick the lower and the higher of two levels", () => {
    expect(lowerLevel("View", "Full")).toBe("View");
    expect(higherLevel("View", "Full")).toBe("Full");
    expect(higherLevel("Edit", "None")).toBe("Edit");
    expect(lowerLevel("Edit", "Edit")).toBe("Edit");
  });
});

describe("holdsGate forms", () => {
  it("passes {} and an entry with no level, and refuses no claims", () => {
    expect(holdsGate({}, {}, "c1")).toBe(true);
    expect(holdsGate({}, { "inventory.receipts": undefined }, "c1")).toBe(true);
    expect(holdsGate(null, {}, "c1")).toBe(false);
    expect(holdsGate(undefined, { "inventory.receipts": "View" }, "c1")).toBe(
      false
    );
  });
});

describe("widenReads", () => {
  // The pages a View on any one Inventory page widens to: its own module.
  const inventory = Permissions.some(
    Permissions.Inventory.Quantities.View,
    Permissions.Inventory.Movements.View,
    Permissions.Inventory.InventoryCount.View,
    Permissions.Inventory.Kanbans.View,
    Permissions.Inventory.Receipts.View,
    Permissions.Inventory.Shipments.View,
    Permissions.Inventory.PickingLists.View,
    Permissions.Inventory.StockTransfers.View,
    Permissions.Inventory.WarehouseTransfers.View,
    Permissions.Inventory.TrackedEntities.View,
    Permissions.Inventory.Traceability.View,
    Permissions.Inventory.StorageUnits.View,
    Permissions.Inventory.StorageTypes.View,
    Permissions.Inventory.StorageRules.View,
    Permissions.Inventory.ShippingMethods.View
  );
  // The item pages are all Parts pages, so each widens to the Parts module:
  // the pages whose View RLS admits for an item row.

  it("widens View on one page to the pages that read what it owns", () => {
    expect(widenReads({ "inventory.receipts": "View" })).toEqual({
      anyOf: inventory
    });
    // Receipts and Purchase Invoices list purchaseOrder in `readers`.
    const order = widenReads({ "purchasing.purchaseOrders": "View" });
    expect(order).toEqual({
      anyOf: anyOf(
        [
          ...pagesOf("purchasing"),
          "inventory.receipts",
          "invoicing.purchaseInvoices"
        ],
        "View"
      )
    });
  });

  it("leaves a write, two pages and an unknown page as written", () => {
    const edit = { "inventory.receipts": "Edit" } as const;
    expect(widenReads(edit)).toBe(edit);
    const two = {
      "inventory.receipts": "View",
      "inventory.shipments": "View"
    } as const;
    expect(widenReads(two)).toBe(two);
    const unknown = { "inventory.nowhere": "View" } as never;
    expect(widenReads(unknown)).toBe(unknown);
  });

  it("lists each widened page once", () => {
    const widened = widenReads({
      anyOf: [
        { "inventory.receipts": "View" },
        { "inventory.shipments": "View" }
      ]
    }) as { anyOf: Record<string, string>[] };
    const ids = widened.anyOf.flatMap((gate) => Object.keys(gate));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => id === "inventory.receipts")).toHaveLength(1);
    // Shipments are also read from a sales order.
    expect(ids).toContain("sales.salesOrders");
  });

  it.each([
    // Timecards reads its table privately (`privateReads`).
    ["people.employees", "people.timecards", "people.holidays"],
    // Journal Entries is exact in service reads only (`exactReads`).
    [
      "accounting.paymentTerms",
      "accounting.journalEntries",
      "accounting.chartOfAccounts"
    ]
  ] as const)(
    "leaves a gate that names %s and the exact page %s exact, whole",
    (other, exact, sibling) => {
      // Widening the other entry would open the exact page's records to any page of its module.
      const gate = { anyOf: [{ [other]: "View" }, { [exact]: "View" }] };
      const view = { view: ["c1"], create: [], update: [], delete: [] };
      expect(widenReads(gate)).toBe(gate);
      expect(holdsGate({ [sibling]: view }, widenReads(gate), "c1")).toBe(
        false
      );
    }
  );
});

describe("landingOf", () => {
  const view = { view: ["c1"], create: [], update: [], delete: [] };

  it("returns the page's first path", () => {
    expect(
      landingOf("service", { "service.customerAssets": view }, "c1")
    ).toEqual({
      page: "service.customerAssets",
      path: "/x/service-jobs/assets"
    });
  });
});

describe("claimKeys", () => {
  it("flattens expanded claims, leaving out empty actions", () => {
    expect(
      claimKeys({
        "sales.quotes": {
          view: ["c1"],
          create: [],
          update: ["c1"],
          delete: []
        },
        "parts.parts": { view: [], create: [], update: [], delete: [] }
      })
    ).toEqual({
      "sales.quotes_view": ["c1"],
      "sales.quotes_update": ["c1"]
    });
  });
});

describe("accessHolders", () => {
  const sales = (level: "View" | "Edit" | "None") => ({
    subject: "role" as const,
    module: "Sales",
    page: null,
    level
  });
  it("keeps subjects at or above the level, with the deciding grant", () => {
    const holders = accessHolders(
      [
        { id: "viewer", admin: false, grants: [sales("View")] },
        { id: "editor", admin: false, grants: [sales("Edit")] },
        { id: "admin", admin: true, grants: [sales("None")] },
        { id: "nobody", admin: false, grants: [] },
        {
          // A page grant beats the module grant of the same subject.
          id: "quoter",
          admin: false,
          grants: [sales("View"), { ...sales("Edit"), page: "sales.quotes" }]
        },
        {
          id: "orders",
          admin: false,
          grants: [
            sales("View"),
            { ...sales("Edit"), page: "sales.salesOrders" }
          ]
        }
      ],
      "sales.quotes",
      "Edit"
    );
    expect(holders.map((h) => [h.id, h.level, h.grant?.page ?? null])).toEqual([
      ["editor", "Edit", null],
      ["admin", "Full", null],
      ["quoter", "Edit", "sales.quotes"]
    ]);
  });
});

describe("actionsGained", () => {
  it("lists what the round-up added to the old checkboxes", () => {
    expect(actionsGained("Edit", ["view", "update"])).toEqual(["create"]);
    expect(actionsGained("Full", ["delete"])).toEqual([
      "view",
      "create",
      "update"
    ]);
    expect(actionsGained("View", ["view"])).toEqual([]);
    expect(actionsGained("Edit", null)).toEqual([]);
  });
});

describe("claimsFromJson", () => {
  it("reads grants, admin and portal, and ignores the transitional old keys", () => {
    const json = {
      role: "employee",
      admin: false,
      grants: [{ subject: "role", module: "Sales", page: null, level: "View" }],
      portal: {},
      // What get_claims also emits for app versions from before pages.
      inventory_view: ["co1"],
      inventory_delete: ["co1"]
    };
    expect(isLegacyClaims(json)).toBe(false);
    const raw = claimsFromJson(json, "co1");
    expect(raw.grants).toEqual([
      { subject: "role", module: "Sales", page: null, level: "View" }
    ]);
    const expanded = expandClaims(raw, "co1");
    expect(holdsGate(expanded, at("inventory.receipts", "view"), "co1")).toBe(
      false
    );
    expect(holdsGate(expanded, at("sales.quotes", "view"), "co1")).toBe(true);
  });

  // A database that has not run the permission migrations yet.
  it("reads the old shape as module grants in the company", () => {
    const json = {
      role: "employee",
      inventory_view: ["co1", "co2"],
      inventory_update: ["co1"],
      sales_delete: ["co1"],
      parts_view: ["co2"],
      "not-a-key": ["co1"]
    };
    expect(isLegacyClaims(json)).toBe(true);
    const raw = claimsFromJson(json, "co1");
    expect(raw).toEqual({
      role: "employee",
      admin: false,
      grants: [
        // view + update → Edit, the conversion's round-up
        { subject: "person", module: "Inventory", page: null, level: "Edit" },
        { subject: "person", module: "Sales", page: null, level: "Full" }
      ],
      portal: {}
    });
    expect(claimsFromJson(json, "co2").grants).toEqual([
      { subject: "person", module: "Inventory", page: null, level: "View" },
      { subject: "person", module: "Parts", page: null, level: "View" }
    ]);
  });

  it("reads the old shape of a portal account as portal keys", () => {
    const raw = claimsFromJson(
      { role: "customer", sales_view: ["co1"], parts_view: ["co2"] },
      "co1"
    );
    expect(raw.grants).toEqual([]);
    expect(raw.portal).toEqual({ sales_view: ["co1"] });
  });

  it("leaves out an old module key with no pages", () => {
    expect(
      legacyGrants({ items_view: ["co1"], parts_view: ["co1"] }, "co1", "key")
    ).toEqual([{ subject: "key", module: "Parts", page: null, level: "View" }]);
  });
});

describe("claimsFor", () => {
  it("expands the grants into page permissions in the company", () => {
    const json = {
      role: "employee",
      admin: false,
      grants: [{ subject: "role", module: "Sales", page: null, level: "View" }],
      portal: {}
    };
    const claims = claimsFor(json, "co1");
    expect(claims.role).toBe("employee");
    expect(claims.admin).toBe(false);
    expect(claims.grants).toEqual([
      { subject: "role", module: "Sales", page: null, level: "View" }
    ]);
    expect(claims.permissions["sales.quotes"]).toEqual({
      view: ["co1"],
      create: [],
      update: [],
      delete: []
    });
    expect(claims.permissions["inventory.receipts"]?.view ?? []).toEqual([]);
  });
});

describe("isAdminType", () => {
  it("is the company's own Admin type only", () => {
    expect(isAdminType({ systemType: "Admin", companyId: "c1" }, "c1")).toBe(
      true
    );
    expect(isAdminType({ systemType: "Admin", companyId: "c2" }, "c1")).toBe(
      false
    );
    expect(isAdminType({ systemType: null, companyId: "c1" }, "c1")).toBe(
      false
    );
  });
});

describe("permissionKey", () => {
  it("formats and parses <subject>_<action>", () => {
    expect(permissionKey("inventory.receipts", "update")).toBe(
      "inventory.receipts_update"
    );
    expect(parsePermissionKey("inventory.receipts_update")).toEqual({
      subject: "inventory.receipts",
      action: "update"
    });
    expect(parsePermissionKey("customerPortal_view")).toEqual({
      subject: "customerPortal",
      action: "view"
    });
    expect(parsePermissionKey("inventory")).toBeNull();
    expect(parsePermissionKey("inventory_edit")).toBeNull();
    expect(parsePermissionKey("_view")).toBeNull();
  });
});
