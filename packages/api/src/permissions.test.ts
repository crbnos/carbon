// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { holdsGate, Permissions } from "@carbon/database/access";
import { ForbiddenError, NotFoundError, ValidationError } from "@carbon/errors";
import { describe, expect, it } from "vitest";
import {
  anyOfRule,
  type PermissionRule,
  readGate,
  requirementOfRows,
  resolvePermissions,
  rowRule
} from "./permissions";

describe("resolvePermissions", () => {
  const rule: PermissionRule<{ type: "post" | "void" }> = {
    by: "type",
    rules: {
      post: Permissions.Invoicing.Payments.Edit,
      void: Permissions.Invoicing.Payments.Full
    }
  };
  const refusal = (input: unknown) => {
    try {
      resolvePermissions(rule, input as { type: "post" });
    } catch (err) {
      return err;
    }
    throw new Error("expected a refusal");
  };

  it("refuses an inherited key as invalid input naming the field", () => {
    const err = refusal({ type: "constructor" });
    expect(err).toBeInstanceOf(ValidationError);
    expect(err).toMatchObject({
      status: 400,
      message: "Invalid input — type: expected one of post, void"
    });
  });
});

describe("rowRule and anyOfRule", () => {
  it("take a child table's path from the registry", () => {
    expect(
      rowRule("item", "Edit", { id: "id", from: "methodOperationStep" }).row
        .path
    ).toEqual([
      ["operationId", "methodOperation"],
      ["makeMethodId", "makeMethod"],
      ["itemId", "item"]
    ]);
    expect(() =>
      rowRule("item", "Edit", { id: "id", from: "salesOrderLine" })
    ).toThrow("must end at item, not salesOrderLine");
  });
});

describe("a row rule", () => {
  const rule = rowRule("item", "Edit", { id: "itemId" });
  const memo = rowRule("memo", "Edit", { id: "memoId" });

  it("names the ids in its field: one, or a list without repeats", () => {
    expect(resolvePermissions(rule, { itemId: "i1" })).toEqual({
      row: rule.row,
      ids: ["i1"]
    });
    const list = rowRule("item", "View", { id: "ids" });
    expect(resolvePermissions(list, { ids: ["i1", "i2", "i1"] })).toEqual({
      row: list.row,
      ids: ["i1", "i2"]
    });
  });

  it("refuses an empty list, or a field with no id, as invalid input", () => {
    const list = rowRule("item", "View", { id: "ids" });
    const invalid = (input: unknown) => () =>
      resolvePermissions(list, input as { ids: string[] });
    expect(invalid({ ids: [] })).toThrow(ValidationError);
    expect(invalid({ ids: [] })).toThrow(
      "Invalid input — ids: expected an id or a list of ids"
    );
    expect(invalid({})).toThrow(ValidationError);
    expect(invalid({ ids: [1] })).toThrow(ValidationError);
  });

  it("matches a case without a value when its column is set", () => {
    expect(
      requirementOfRows({ row: memo.row, ids: ["m1"] }, [
        { id: "m1", supplierId: null, customerId: "c1" }
      ])
    ).toEqual(Permissions.Invoicing.CreditMemos.Edit);
    expect(
      requirementOfRows({ row: memo.row, ids: ["m2"] }, [
        { id: "m2", supplierId: "s1", customerId: null }
      ])
    ).toEqual(Permissions.Invoicing.SupplierCredits.Edit);
  });

  it("refuses an id with no row as not found", () => {
    expect(() =>
      requirementOfRows({ row: rule.row, ids: ["i1", "i2"] }, [
        { id: "i1", type: "Part" }
      ])
    ).toThrow(NotFoundError);
    expect(() =>
      requirementOfRows({ row: rule.row, ids: ["i1", "i2"] }, [
        { id: "i1", type: "Part" }
      ])
    ).toThrow("item i2 was not found");
  });

  it("refuses a row no case matches: a Fixture has no page", () => {
    expect(() =>
      requirementOfRows({ row: rule.row, ids: ["i1"] }, [
        { id: "i1", type: "Fixture" }
      ])
    ).toThrow(ForbiddenError);
  });
});

describe("readGate", () => {
  const claimsFor = (page: string, action: "view" | "create" | "update") => ({
    [page]: {
      view: ["c1"],
      create: action === "view" ? [] : ["c1"],
      update: action === "update" ? ["c1"] : [],
      delete: []
    }
  });

  it("widens each value of a keyed rule, and each page of a list", () => {
    const keyed = readGate({
      by: "side",
      rules: {
        a: Permissions.Users.EmployeeTypes.View,
        b: Permissions.Users.Accounts.Edit
      }
    });
    expect(
      holdsGate(
        claimsFor("users.accounts", "view"),
        resolvePermissions(keyed as never, { side: "a" }) as never,
        "c1"
      )
    ).toBe(true);
    expect(resolvePermissions(keyed as never, { side: "b" })).toEqual(
      Permissions.Users.Accounts.Edit
    );
    // View on any Parts page reads an item row, as RLS admits.
    const list = anyOfRule("item", "View");
    const units = claimsFor("parts.units", "view");
    expect(holdsGate(units, list as never, "c1")).toBe(false);
    expect(holdsGate(units, readGate(list) as never, "c1")).toBe(true);
  });
});
