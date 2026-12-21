// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { PostgrestFilterBuilder } from "@supabase/postgrest-js";
import type { InferOk } from "better-result";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  allPages,
  type DatabaseClient,
  type DatabaseError,
  Result,
  type RowOf,
  type SelectError,
  toDatabaseError
} from "./index.ts";

// What a query gives back from a real PostgREST is in
// tests/integration/platform/postgrest.test.ts. Here only types are read: the
// queries below are built in functions never called.
declare const db: DatabaseClient;

type ValueOf<Q> = InferOk<Awaited<Q>>;

describe("result types", () => {
  it("types each kind of query's value", () => {
    expectTypeOf<ValueOf<ReturnType<typeof list>>>().toEqualTypeOf<
      { id: string; name: string }[]
    >();
    function list() {
      return db.from("unitOfMeasure").select("id, name").order("name");
    }

    expectTypeOf<ValueOf<ReturnType<typeof one>>>().toEqualTypeOf<{
      id: string;
      name: string;
    }>();
    function one() {
      return db
        .from("unitOfMeasure")
        .select("id, name")
        .eq("id", "u1")
        .single();
    }

    expectTypeOf<ValueOf<ReturnType<typeof maybe>>>().toEqualTypeOf<{
      id: string;
    } | null>();
    function maybe() {
      return db.from("unitOfMeasure").select("id").eq("id", "u1").maybeSingle();
    }

    expectTypeOf<ValueOf<ReturnType<typeof counted>>>().toEqualTypeOf<{
      rows: { id: string }[];
      count: number;
    }>();
    function counted() {
      return db
        .from("unitOfMeasure")
        .select("id", { count: "exact" })
        .range(0, 24);
    }

    expectTypeOf<ValueOf<ReturnType<typeof head>>>().toEqualTypeOf<number>();
    function head() {
      return db
        .from("unitOfMeasure")
        .select("id", { count: "exact", head: true });
    }

    expectTypeOf<ValueOf<ReturnType<typeof call>>>().toEqualTypeOf<
      { count: number; tableName: string }[]
    >();
    function call() {
      return db.rpc("get_unit_of_measure_usage", { p_id: "u1" });
    }

    expectTypeOf<ValueOf<ReturnType<typeof insert>>>().toEqualTypeOf<null>();
    function insert() {
      return db
        .from("unitOfMeasure")
        .insert({ code: "EA", name: "Each", companyId: "c1", createdBy: "u1" });
    }

    expectTypeOf<ValueOf<ReturnType<typeof update>>>().toEqualTypeOf<{
      id: string;
    }>();
    function update() {
      return db
        .from("unitOfMeasure")
        .update({ name: "Each" })
        .eq("id", "u1")
        .select("id")
        .single();
    }
  });
});

describe("allPages", () => {
  // A table of `total` rows that answers the range it is asked for.
  const table = (total: number, failOnPage?: number) => {
    const asked: number[] = [];
    const fetchPage = async (
      from: number,
      to: number
    ): Promise<Result<unknown[], DatabaseError>> => {
      asked.push(from);
      if (from / 1000 === failOnPage) {
        return Result.err(
          toDatabaseError(
            {
              code: "57014",
              message: "canceling statement due to statement timeout"
            },
            { from: "postgrest", status: 500 }
          )
        );
      }
      const count = Math.max(0, Math.min(to - from + 1, total - from));
      return Result.ok(
        Array.from({ length: count }, (_, i) => ({ id: `u${from + i}` }))
      );
    };
    return { fetchPage, asked };
  };

  it("reads every row, a page of 1000 at a time, until a short page", async () => {
    const { fetchPage, asked } = table(2500);

    const result = await allPages(fetchPage);

    expect(result.isOk() && result.value.length).toBe(2500);
    expect(result.isOk() && result.value[2499]).toEqual({ id: "u2499" });
    expect(asked).toEqual([0, 1000, 2000]);
  });

  it("gives the error of the page that failed, and none of the rows", async () => {
    const { fetchPage, asked } = table(2500, 1);

    const result = await allPages(fetchPage);

    expect(result.isErr() && result.error.code).toBe("57014");
    expect(asked).toEqual([0, 1000]);
  });

  it("stops at 1000 pages when the server ignores the range", async () => {
    const page = Array.from({ length: 1000 }, (_, i) => ({ id: `u${i}` }));
    let asked = 0;

    const result = await allPages(
      async (): Promise<Result<unknown[], DatabaseError>> => {
        asked++;
        return Result.ok(page);
      }
    );

    expect(result.isErr() && result.error.code).toBe("CARBON_TOO_MANY_PAGES");
    expect(asked).toBe(1000);
  });

  it("is only offered on a list", () => {
    expectTypeOf<ReturnType<typeof single>["all"]>().returns.toBeNever();
    function single() {
      return db.from("unitOfMeasure").select("id").single();
    }
  });
});

describe("the postgrest-js builder", () => {
  // Every method this layer offers forwards to postgrest-js under the same
  // name: an upgrade that renames or drops one fails here, not in a request.
  it.each([
    "eq",
    "neq",
    "gt",
    "gte",
    "lt",
    "lte",
    "like",
    "ilike",
    "is",
    "in",
    "contains",
    "overlaps",
    "match",
    "not",
    "filter",
    "or",
    "order",
    "limit",
    "range",
    "single",
    "maybeSingle",
    "select"
  ])("still has %s", (method) => {
    const builder = PostgrestFilterBuilder.prototype as unknown as Record<
      string,
      unknown
    >;
    expect(builder[method]).toBeInstanceOf(Function);
  });
});

describe("select types", () => {
  it("types embeds through foreign keys, both ways", () => {
    expectTypeOf<ValueOf<ReturnType<typeof forwardRequired>>>().toEqualTypeOf<
      {
        id: string;
        purchasingRfq: { status: RowOf<"purchasingRfq">["status"] };
      }[]
    >();
    function forwardRequired() {
      return db
        .from("purchasingRfqSupplier")
        .select("id, purchasingRfq(status)");
    }

    expectTypeOf<ValueOf<ReturnType<typeof nullableAndInner>>>().toEqualTypeOf<
      {
        memoId: string | null;
        appliedViaPayment: { status: RowOf<"payment">["status"] } | null;
        memo: { status: RowOf<"memo">["status"] };
      }[]
    >();
    function nullableAndInner() {
      return db
        .from("invoiceSettlement")
        .select(
          "memoId, appliedViaPayment:payment!invoiceSettlement_appliedViaPaymentId_fkey(status), memo:memo!invoiceSettlement_memoId_fkey!inner(status)"
        );
    }

    expectTypeOf<ValueOf<ReturnType<typeof incoming>>>().toEqualTypeOf<
      { id: string; purchasingRfqSupplier: { id: string }[] }[]
    >();
    function incoming() {
      return db.from("purchasingRfq").select("id, purchasingRfqSupplier(id)");
    }

    expectTypeOf<ValueOf<ReturnType<typeof nested>>>().toEqualTypeOf<
      {
        id: string;
        jobOperationStepRecord: {
          jobOperationStep: {
            operationId: string;
            jobOperation: { jobId: string };
          };
        };
      }[]
    >();
    function nested() {
      return db.from("jobOperationStepRecordFile").select(
        `id,
           jobOperationStepRecord!inner(jobOperationStep!inner(operationId, jobOperation!inner(jobId)))`
      );
    }

    expectTypeOf<ValueOf<ReturnType<typeof spread>>>().toEqualTypeOf<
      { id: string; status: RowOf<"purchasingRfq">["status"] }[]
    >();
    function spread() {
      return db
        .from("purchasingRfqSupplier")
        .select("id, ...purchasingRfq(status)");
    }
  });

  it("puts a SelectError where the select string asks for what is not there", () => {
    expectTypeOf<ValueOf<ReturnType<typeof unknownColumn>>>().toEqualTypeOf<
      { nope: SelectError<'no column "nope" on "unitOfMeasure"'> }[]
    >();
    function unknownColumn() {
      return db.from("unitOfMeasure").select("nope");
    }

    expectTypeOf<ValueOf<ReturnType<typeof ambiguous>>>().toEqualTypeOf<
      {
        id: string;
        user: SelectError<'"user" is ambiguous from "unitOfMeasure": add a !hint'>;
      }[]
    >();
    function ambiguous() {
      return db.from("unitOfMeasure").select("id, user(id)");
    }
  });

  it("takes only the row's columns in a filter", () => {
    expectTypeOf(filters).toBeFunction();
    function filters() {
      const query = db.from("unitOfMeasure").select("id");
      // @ts-expect-error not a column of unitOfMeasure
      query.eq("notAColumn", "x");
      // @ts-expect-error active is a boolean
      query.eq("active", "yes");
      // A dotted path filters on an embed's column.
      query.eq("company.name", "Carbon");
    }
  });
});
