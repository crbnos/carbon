// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Kysely } from "kysely";
import { describe, expectTypeOf, it } from "vitest";
import type { KyselyDatabase } from "./client";

// `patches/kysely@0.28.17.patch` stops Kysely checking an aliased table
// against every table name, which made the ERP typecheck a third slower. A
// misspelled table is then refused one call later, on the `never` it gives.
declare const db: Kysely<KyselyDatabase>;

describe("kysely table names", () => {
  it("an aliased table reads its own row type", () => {
    const query = () =>
      db.selectFrom("item as i").select(["i.id", "i.readableId"]).execute();
    expectTypeOf<Awaited<ReturnType<typeof query>>>().toEqualTypeOf<
      { id: string; readableId: string }[]
    >();
  });

  it("a misspelled table gives a query of type never", () => {
    const select = () => db.selectFrom("itme as i");
    const join = () =>
      db.selectFrom("item").innerJoin("jbo as j", "j.id", "item.id");
    expectTypeOf<ReturnType<typeof select>>().toBeNever();
    expectTypeOf<ReturnType<typeof join>>().toBeNever();
  });

  it("so the next call on it is a type error", () => {
    // @ts-expect-error: there is no table "itme"
    const query = () => db.selectFrom("itme as i").select("i.id");
    expectTypeOf(query).toBeFunction();
  });
});
