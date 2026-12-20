// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { toDatabaseError } from "@carbon/database/database-error";
import { isServiceError } from "@carbon/database/refusal";
import { describe, expect, it } from "vitest";
import { createServiceContext } from "./service-fn.server";
import { paged, payload, run, unwrap } from "./service-tools.server";

const ctx = createServiceContext({
  actor: { type: "user", role: "employee", userId: "user-1", permissions: {} },
  company: { id: "company-1", groupId: "group-1" },
  caller: {} as never,
  system: () => ({}) as never,
  pg: () => ({}) as never,
  kv: () => ({}) as never
});

describe("payload", () => {
  it("gives an upsert both audit fields", () => {
    expect(payload(ctx, { name: "A" }).forUpsert()).toEqual({
      name: "A",
      companyId: "company-1",
      createdBy: "user-1",
      updatedBy: "user-1"
    });
  });

  it("gives a create createdBy only, and an update updatedBy only", () => {
    expect(payload(ctx, { updatedBy: "x" }).forCreate()).toEqual({
      companyId: "company-1",
      createdBy: "user-1"
    });
    expect(payload(ctx, { id: "r1", createdBy: "x" }).forUpdate()).toEqual({
      id: "r1",
      companyId: "company-1",
      updatedBy: "user-1"
    });
  });

  it("sets userId and companyGroupId only when asked, and leaves out companyId", () => {
    expect(payload(ctx, { userId: "target" }).build()).toEqual({
      userId: "target",
      companyId: "company-1"
    });
    expect(payload(ctx, {}).withUser().withGroup().build()).toEqual({
      userId: "user-1",
      companyId: "company-1",
      companyGroupId: "group-1"
    });
    expect(payload(ctx, { name: "A" }).withoutCompany().forCreate()).toEqual({
      name: "A",
      createdBy: "user-1"
    });
    expect(payload(ctx, { createdBy: "x" }).for("update")).toEqual({
      companyId: "company-1",
      updatedBy: "user-1"
    });
  });

  it("overwrites an identity key a caller put one level down or in a row", () => {
    const value = payload(ctx, {
      line: { companyId: "other", qty: 1 },
      rows: [{ companyId: "other", createdBy: "mallory" }]
    }).build();
    expect(value).toEqual({
      companyId: "company-1",
      line: { companyId: "company-1", qty: 1 },
      rows: [{ companyId: "company-1", createdBy: "user-1" }]
    });
  });
});

describe("unwrap and paged", () => {
  const category = (value: unknown) =>
    isServiceError(value) ? value.category : "value";

  it("returns the data, and a paged list with its count", () => {
    expect(unwrap(ctx, { data: [1], error: null })).toEqual([1]);
    expect(paged(ctx, { data: [1], count: 9, error: null })).toEqual({
      rows: [1],
      count: 9
    });
  });

  it("gives several results' data, or the first refusal", () => {
    expect(
      unwrap(ctx, { data: 1, error: null }, { data: "b", error: null })
    ).toEqual([1, "b"]);
    expect(
      category(
        unwrap(ctx, { data: 1, error: null }, { error: { code: "23503" } })
      )
    ).toBe("conflict");
  });
});

describe("run", () => {
  const refusal = async (thrown: unknown) => {
    const out = await run(ctx, "post-thing", async () => {
      throw thrown;
    });
    if (!isServiceError(out)) throw new Error("expected a refusal");
    return { category: out.category, message: out.message };
  };

  it("says the database is unavailable, and withholds another service's network failure", async () => {
    const refused = Object.assign(
      new Error("connect ECONNREFUSED 10.0.0.5:5432"),
      { code: "ECONNREFUSED", syscall: "connect" }
    );
    expect(await refusal(toDatabaseError(refused, { from: "pg" }))).toEqual({
      category: "unavailable",
      message: "The database is not available right now. Try again in a moment."
    });
    expect(await refusal(refused)).toEqual({
      category: "internal",
      message: "The operation could not be completed."
    });
  });
});
