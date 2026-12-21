// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { runInRequestContext } from "@carbon/logger/context.server";
import { sql } from "kysely";
import { RouterContextProvider } from "react-router";
import { describe, expect, it } from "vitest";
import { getDatabaseClient } from "./database.server";

const db = getDatabaseClient();
const form = <T>(compile: () => T, path = "/x/part/item/inventory.data") =>
  runInRequestContext(new RouterContextProvider(), compile, {
    request: new Request(`https://erp.test${path}`, {
      method: "POST",
      body: new URLSearchParams({ "custom-grade": "A" })
    })
  });
const update = () =>
  db.updateTable("pickMethod").where("companyId", "=", "company");

describe("ERP custom field updates", () => {
  it("merges form values with the target row while keeping the tenant predicate and returning clause", () => {
    const query = form(() =>
      update()
        .set({ customFields: { grade: "A" }, updatedBy: "editor" })
        .returning("itemId")
        .compile()
    );
    expect(query.sql).toBe(
      'update "pickMethod" set "customFields" = util.merge_custom_fields("customFields"::jsonb, $1::jsonb), "updatedBy" = $2 where "companyId" = $3 returning "itemId"'
    );
    expect(query.parameters).toEqual(['{"grade":"A"}', "editor", "company"]);
  });

  it("also merges encoded objects passed to the two-argument set", () => {
    const query = form(() =>
      update().set("customFields", '{"grade":""}').compile()
    );
    expect(query.sql).toContain("util.merge_custom_fields");
    expect(query.parameters).toEqual(['{"grade":""}', "company"]);
  });

  it("omits empty patches and still produces a valid update when no other columns are set", () => {
    const other = form(() =>
      update().set({ updatedBy: "editor", customFields: {} }).compile()
    );
    expect(other.sql).not.toContain("customFields");
    expect(other.parameters).toEqual(["editor", "company"]);
    const only = form(() => update().set({ customFields: "{}" }).compile());
    expect(only.sql).toContain('set "customFields" = "customFields"');
    expect(only.parameters).toEqual(["company"]);
  });

  it("preserves explicit non-object values and SQL expressions", () => {
    for (const value of [null, 0, false, ["A"], "[]", "null", "{invalid"]) {
      const query = form(() => update().set({ customFields: value }).compile());
      expect(query.sql).toContain('set "customFields" = $1');
      expect(query.parameters).toEqual([value, "company"]);
    }
    const raw = form(() =>
      update()
        .set({ customFields: sql<string>`'{}'::jsonb` })
        .compile()
    );
    expect(raw.sql).toContain("\"customFields\" = '{}'::jsonb");
  });

  it("qualifies the target when the update joins another table with custom fields", () => {
    const query = form(() =>
      db
        .updateTable("pickMethod as target")
        .from("item")
        .set({ customFields: { grade: "A" } })
        .whereRef("item.id", "=", "target.itemId")
        .whereRef("item.companyId", "=", "target.companyId")
        .where("target.companyId", "=", "company")
        .compile()
    );
    expect(query.sql).toContain(
      'util.merge_custom_fields("target"."customFields"::jsonb'
    );
    expect(query.parameters).toEqual(['{"grade":"A"}', "company"]);
  });

  it("leaves insert and conflict replacement untouched", () => {
    const customFields = { grade: "A" };
    const query = form(() =>
      db
        .insertInto("pickMethod")
        .values({
          itemId: "item",
          locationId: "location",
          companyId: "company",
          createdBy: "editor",
          customFields
        })
        .onConflict((oc) =>
          oc.columns(["itemId", "locationId"]).doUpdateSet({ customFields })
        )
        .compile()
    );
    expect(query.sql).not.toContain("merge_custom_fields");
    expect(query.parameters.slice(-2)).toEqual([customFields, customFields]);
  });

  it("uses the request at compile time so APIs and background work retain replacement semantics", () => {
    const compile = () =>
      update()
        .set({ customFields: { grade: "A" } })
        .compile();
    const api = runInRequestContext(new RouterContextProvider(), compile, {
      request: new Request("https://erp.test/api/pickMethod", {
        method: "PATCH",
        headers: { "content-type": "application/json" }
      })
    });
    expect(api.sql).toContain('set "customFields" = $1');
    expect(form(compile).sql).toContain("merge_custom_fields");
    expect(form(compile, "/x/settings/custom-fields.data").sql).toBe(api.sql);
    expect(compile().sql).toBe(api.sql);
  });
});
