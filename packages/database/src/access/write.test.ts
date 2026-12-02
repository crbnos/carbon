// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { accessVersion, LAST_ADMIN_MESSAGE, lastAdminRefusal } from "./write";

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
