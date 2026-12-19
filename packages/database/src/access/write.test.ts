// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  accessVersion,
  accessVersionExtra,
  changesAdmin,
  LAST_ADMIN_MESSAGE,
  lastAdminRefusal
} from "./write";

const rows = [
  { module: "sales", page: "sales.quotes", level: "Edit" },
  { module: "sales", page: null, level: "View" },
  { module: "accounting", page: null, level: "None" }
];

describe("accessVersion", () => {
  it("is the same for the same rows in a different order", () => {
    expect(accessVersion([...rows].reverse(), "et_1")).toBe(
      accessVersion(rows, "et_1")
    );
  });

  it("changes when a level changes", () => {
    const changed = rows.map((row, i) =>
      i === 0 ? { ...row, level: "View" } : row
    );
    expect(accessVersion(changed, "et_1")).not.toBe(
      accessVersion(rows, "et_1")
    );
  });

  it("is stable and non-empty for no rows", () => {
    const version = accessVersion([], null);
    expect(version).toMatch(/^[0-9a-f]{8}$/);
    expect(accessVersion([], null)).toBe(version);
  });

  it("changes when extra changes", () => {
    expect(accessVersion(rows, "et_1")).not.toBe(accessVersion(rows, "et_2"));
    expect(accessVersion(rows, null)).not.toBe(accessVersion(rows, "et_1"));
  });

  it("ignores row fields other than module, page and level", () => {
    const withExtraField = rows.map((row) => ({ ...row, convertedFrom: null }));
    expect(accessVersion(withExtraField, "et_1")).toBe(
      accessVersion(rows, "et_1")
    );
  });
});

describe("lastAdminRefusal", () => {
  it("refuses removing the only active Admin", () => {
    expect(lastAdminRefusal(["usr_a"], "usr_a")).toBe(LAST_ADMIN_MESSAGE);
  });

  it("allows removing an Admin while another stays active", () => {
    expect(lastAdminRefusal(["usr_a", "usr_b"], "usr_a")).toBeNull();
  });

  // An inactive Admin is not in the locked list, so the one active Admin stays.
  it("allows removing an Admin who is not among the active ones", () => {
    expect(lastAdminRefusal(["usr_b"], "usr_a")).toBeNull();
  });

  it("allows it when the company has no active Admin to keep", () => {
    expect(lastAdminRefusal([], "usr_a")).toBeNull();
  });
});

// Only these moves take the Admin lock: every other person save runs without waiting on it.
describe("changesAdmin", () => {
  it.each([
    ["moves onto Admin", "et_staff", "et_admin"],
    ["moves off Admin", "et_admin", "et_staff"],
    ["removes an Admin", "et_admin", null]
  ])("is true when a person %s", (_, from, to) => {
    expect(changesAdmin("et_admin", from, to)).toBe(true);
  });

  it.each([
    ["keeps their type", "et_admin", "et_admin"],
    ["moves between other types", "et_staff", "et_sales"],
    ["is removed off another type", "et_staff", null],
    ["is removed with no type", null, null]
  ])("is false when a person %s", (_, from, to) => {
    expect(changesAdmin("et_admin", from, to)).toBe(false);
  });

  it("is false in a company with no Admin type", () => {
    expect(changesAdmin(null, "et_staff", null)).toBe(false);
  });
});

// The version must count what the editor shows beside the grants, or a client gets a conflict every time.
describe("accessVersionExtra", () => {
  const row = { employeeTypeId: "et_1", name: "Sales" };

  it("is a person's employee type", () => {
    expect(accessVersionExtra({ userId: "usr_1" }, row)).toBe("et_1");
  });

  it("is a role's name", () => {
    expect(accessVersionExtra({ employeeTypeId: "et_1" }, row)).toBe("Sales");
  });

  it("is nothing for an API key", () => {
    expect(accessVersionExtra({ apiKeyId: "key_1" }, row)).toBeNull();
  });
});
