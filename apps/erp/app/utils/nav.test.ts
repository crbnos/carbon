// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { gateOfRoute, moduleOfMatches, urlOwners, visibleGroups } from "./nav";

describe("gateOfRoute", () => {
  it("shows an entry behind View on its page, its own gate, or nothing", () => {
    expect(gateOfRoute({ to: "/x/sales/quotes" })).toEqual({
      "sales.quotes": "View"
    });
    expect(
      gateOfRoute({
        to: "/x/projects/issue",
        gate: { "inventory.quantities": "Edit" }
      })
    ).toEqual({ "inventory.quantities": "Edit" });
    expect(gateOfRoute({ to: "/x/timesheet" })).toEqual({});
  });
});

describe("urlOwners", () => {
  const projects = { to: "/x/projects" };
  const approvals = { to: "/x/projects/approvals" };
  const reports = { to: "/x/projects/reports" };
  const siblings = [projects, approvals, reports];

  it("lights the entry of the page the URL belongs to, records included", () => {
    expect(urlOwners(siblings, "/x/project/p1/details").has(projects)).toBe(
      true
    );
    expect(urlOwners(siblings, "/x/projects/reports/x").has(projects)).toBe(
      false
    );
    expect(urlOwners(siblings, "/x/projects/reports/x").has(reports)).toBe(
      true
    );
    expect(urlOwners(siblings, "/x/projects/billing").has(approvals)).toBe(
      true
    );
  });

  it("prefers the sibling whose `to` the URL starts with, longest first", () => {
    const accounts = { to: "/x/users/employees" };
    const customers = { to: "/x/users/customers", page: undefined };
    const group = [accounts, customers];
    expect(urlOwners(group, "/x/users/customers").has(accounts)).toBe(false);
    expect(urlOwners(group, "/x/users/customers").has(customers)).toBe(true);
    expect(urlOwners(group, "/x/users/employees/u1").has(accounts)).toBe(true);
  });

  it("matches an entry with no page by its `to`", () => {
    const timesheet = { to: "/x/timesheet" };
    expect(urlOwners([timesheet], "/x/timesheet/review").has(timesheet)).toBe(
      true
    );
  });
});

describe("visibleGroups", () => {
  const permissions = (...pages: string[]) => ({
    has: (gate: object) =>
      Object.keys(gate).every((page) => pages.includes(page))
  });
  const groups = [
    {
      name: "Quoting",
      routes: [{ to: "/x/sales/quotes" }, { to: "/x/sales/rfqs" }]
    },
    { name: "Configure", routes: [{ to: "/x/sales/customer-statuses" }] }
  ];

  it("keeps the entries whose gate holds, and drops an empty group", () => {
    expect(visibleGroups(groups, permissions("sales.quotes"))).toEqual([
      { name: "Quoting", routes: [{ to: "/x/sales/quotes" }] }
    ]);
  });

  it("applies the extra rule", () => {
    expect(
      visibleGroups(
        groups,
        permissions("sales.quotes", "sales.statuses"),
        (route) => route.to !== "/x/sales/customer-statuses"
      )
    ).toEqual([{ name: "Quoting", routes: [{ to: "/x/sales/quotes" }] }]);
  });
});

describe("moduleOfMatches", () => {
  const x = { pathname: "/x" };
  const layout = (pathname: string, module: string) => ({
    pathname,
    handle: { module }
  });

  it("takes the module of the page the URL belongs to", () => {
    expect(
      moduleOfMatches([
        x,
        { pathname: "/x/service-job" },
        { pathname: "/x/service-job/SJ1" }
      ])
    ).toBe("service");
    expect(moduleOfMatches([x, { pathname: "/x/customer-asset/A1" }])).toBe(
      "service"
    );
    expect(moduleOfMatches([x, { pathname: "/x/sales-invoice/new" }])).toBe(
      "invoicing"
    );
  });

  it("keeps a record's tab in the record's module", () => {
    expect(
      moduleOfMatches([
        x,
        { pathname: "/x/customer" },
        { pathname: "/x/customer/C1" },
        { pathname: "/x/customer/C1/bank-accounts" }
      ])
    ).toBe("sales");
  });

  it("takes a module layout's handle before the page below it", () => {
    expect(
      moduleOfMatches([
        x,
        layout("/x/accounting", "accounting"),
        { pathname: "/x/accounting/activation" }
      ])
    ).toBe("accounting");
    expect(moduleOfMatches([x, layout("/x/sales", "sales")])).toBe("sales");
    expect(moduleOfMatches([x, layout("/x/credits", "invoicing")])).toBe(
      "invoicing"
    );
    expect(moduleOfMatches([x, { pathname: "/x/timesheet" }])).toBeUndefined();
  });
});
