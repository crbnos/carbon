// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createClient } from "@supabase/supabase-js";
import type { InferOk, Result } from "better-result";
import { describe, expect, expectTypeOf, it } from "vitest";
import { NOT_APPLIED_CODE, NOT_APPLIED_TEXT } from "../error-reason.ts";
import type { Database } from "../types.ts";
import {
  type DatabaseClient,
  DatabaseError,
  database,
  type QueryValue,
  type RowOf,
  type SelectError
} from "./index.ts";

type Reply = {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
};

type Sent = { method: string; url: URL; headers: Headers; body: unknown };

/**
 * A `DatabaseClient` over a fake PostgREST that answers `reply` (or fails the
 * request, like a dropped connection) and records what it was sent.
 */
function postgrest(
  answer: Reply | "network failure" | ((url: URL) => Reply) = { body: [] }
) {
  const sent: Sent[] = [];
  const client = createClient<Database>("http://postgrest.test", "key", {
    auth: { persistSession: false, autoRefreshToken: false },
    // A GET that fails would otherwise be retried with a backoff of seconds.
    db: { retry: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        sent.push({
          method: init?.method ?? "GET",
          url,
          headers: new Headers(init?.headers),
          body: init?.body ? JSON.parse(String(init.body)) : undefined
        });
        if (answer === "network failure") throw new TypeError("fetch failed");
        const reply = typeof answer === "function" ? answer(url) : answer;
        return new Response(
          reply.body === undefined ? null : JSON.stringify(reply.body),
          {
            status: reply.status ?? 200,
            headers: { "content-type": "application/json", ...reply.headers }
          }
        );
      }
    }
  });
  return { db: database(client), sent };
}

const params = (sent: Sent) =>
  [...sent.url.searchParams].map(([key, value]) => `${key}=${value}`);

type ValueOf<Q> = InferOk<Awaited<Q>>;

describe("reads", () => {
  it("gives the rows, typed from the select string", async () => {
    const rows = [{ id: "u1", name: "Each" }];
    const { db, sent } = postgrest({ body: rows });

    const result = await db
      .from("unitOfMeasure")
      .select("id, name")
      .eq("companyId", "c1")
      .order("name");

    expectTypeOf(result).toEqualTypeOf<
      Result<{ id: string; name: string }[], DatabaseError>
    >();
    expect(result.isOk() && result.value).toEqual(rows);
    expect(params(sent[0]!)).toEqual([
      "select=id,name",
      "companyId=eq.c1",
      "order=name.asc"
    ]);
  });

  it("applies a filter added without reassigning the query", async () => {
    const { db, sent } = postgrest();
    const query = db.from("unitOfMeasure").select("id");
    query.eq("active", true);
    await query;
    expect(params(sent[0]!)).toContain("active=eq.true");
  });

  it("gives the one row of .single(), and notFound when there is none", async () => {
    const row = { id: "u1", name: "Each" };
    const found = await postgrest({ body: row })
      .db.from("unitOfMeasure")
      .select("id, name")
      .eq("id", "u1")
      .single();
    expectTypeOf(found).toEqualTypeOf<
      Result<{ id: string; name: string }, DatabaseError>
    >();
    expect(found.isOk() && found.value).toEqual(row);

    const missing = await postgrest({
      status: 406,
      body: {
        code: "PGRST116",
        details: "The result contains 0 rows",
        hint: null,
        message: "JSON object requested, multiple (or no) rows returned"
      }
    })
      .db.from("unitOfMeasure")
      .select("id")
      .eq("id", "gone")
      .single();
    expect(missing.isErr() && missing.error.reason?.code).toBe("notFound");
  });

  it("gives null from .maybeSingle() when there is no row", async () => {
    const result = await postgrest({ body: [] })
      .db.from("unitOfMeasure")
      .select("id")
      .eq("id", "gone")
      .maybeSingle();
    expectTypeOf(result).toEqualTypeOf<
      Result<{ id: string } | null, DatabaseError>
    >();
    expect(result.isOk() && result.value).toBeNull();
  });

  it("gives the rows and the total when the select asks for a count", async () => {
    const { db, sent } = postgrest({
      body: [{ id: "u1" }],
      headers: { "content-range": "0-0/42" }
    });
    const page = await db
      .from("unitOfMeasure")
      .select("id", { count: "exact" })
      .range(0, 24);
    expectTypeOf(page).toEqualTypeOf<
      Result<{ rows: { id: string }[]; count: number }, DatabaseError>
    >();
    expect(page.isOk() && page.value).toEqual({
      rows: [{ id: "u1" }],
      count: 42
    });
    expect(sent[0]!.headers.get("prefer")).toContain("count=exact");
  });

  it("gives the total alone for a head count", async () => {
    const { db, sent } = postgrest({
      headers: { "content-range": "*/7" }
    });
    const total = await db
      .from("unitOfMeasure")
      .select("id", { count: "exact", head: true })
      .eq("companyId", "c1");
    expectTypeOf(total).toEqualTypeOf<Result<number, DatabaseError>>();
    expect(total.isOk() && total.value).toBe(7);
    expect(sent[0]!.method).toBe("HEAD");
  });

  it("calls a function and types what it returns", async () => {
    const usage = [{ tableName: "item", count: 3 }];
    const { db, sent } = postgrest({ body: usage });
    const result = await db.rpc("get_unit_of_measure_usage", { p_id: "u1" });
    expectTypeOf(result).toEqualTypeOf<
      Result<{ count: number; tableName: string }[], DatabaseError>
    >();
    expect(result.isOk() && result.value).toEqual(usage);
    expect(sent[0]!.url.pathname).toBe(
      "/rest/v1/rpc/get_unit_of_measure_usage"
    );
  });
});

describe(".all()", () => {
  // A PostgREST that holds `total` rows and answers the range it is asked for.
  const table = (total: number, failOnPage?: number) => (url: URL) => {
    const offset = Number(url.searchParams.get("offset"));
    const limit = Number(url.searchParams.get("limit"));
    if (failOnPage !== undefined && offset / 1000 === failOnPage) {
      return {
        status: 500,
        body: {
          code: "57014",
          message: "canceling statement due to statement timeout"
        }
      };
    }
    const count = Math.max(0, Math.min(limit, total - offset));
    return {
      body: Array.from({ length: count }, (_, i) => ({ id: `u${offset + i}` }))
    };
  };

  it("reads every row, a page of 1000 at a time, until a short page", async () => {
    const { db, sent } = postgrest(table(2500));

    const result = await db
      .from("unitOfMeasure")
      .select("id")
      .eq("companyId", "c1")
      .order("id")
      .all();

    expectTypeOf(result).toEqualTypeOf<
      Result<{ id: string }[], DatabaseError>
    >();
    expect(result.isOk() && result.value.length).toBe(2500);
    expect(result.isOk() && result.value[2499]).toEqual({ id: "u2499" });
    expect(sent.map((s) => s.url.searchParams.get("offset"))).toEqual([
      "0",
      "1000",
      "2000"
    ]);
    expect(params(sent[2]!)).toContain("companyId=eq.c1");
  });

  it("gives the error of the page that failed, and none of the rows", async () => {
    const { db, sent } = postgrest(table(2500, 1));

    const result = await db.from("unitOfMeasure").select("id").all();

    expect(result.isErr() && result.error.code).toBe("57014");
    expect(sent).toHaveLength(2);
  });

  // Every page is full, or paging would stop: a million rows go through the
  // client, which takes about 6 s on a CI runner.
  it(
    "stops at 1000 pages when the server ignores the range",
    { timeout: 30_000 },
    async () => {
      const page = Array.from({ length: 1000 }, (_, i) => ({ id: `u${i}` }));
      const { db, sent } = postgrest({ body: page });

      const result = await db.from("unitOfMeasure").select("id").all();

      expect(result.isErr() && result.error.code).toBe("CARBON_TOO_MANY_PAGES");
      expect(sent).toHaveLength(1000);
    }
  );

  it("is only offered on a list", () => {
    const { db } = postgrest();
    expectTypeOf(
      db.from("unitOfMeasure").select("id").single().all
    ).returns.toBeNever();
  });
});

describe("writes", () => {
  it("gives null for a write that reads nothing back", async () => {
    const { db, sent } = postgrest({ status: 201 });
    const result = await db
      .from("unitOfMeasure")
      .insert({ code: "EA", name: "Each", companyId: "c1", createdBy: "u1" });
    expectTypeOf(result).toEqualTypeOf<Result<null, DatabaseError>>();
    expect(result.isOk() && result.value).toBeNull();
    expect(sent[0]!.method).toBe("POST");
  });

  it("gives the changed row of a write read back with .single()", async () => {
    const result = await postgrest({ body: { id: "u1" } })
      .db.from("unitOfMeasure")
      .update({ name: "Each" })
      .eq("id", "u1")
      .select("id")
      .single();
    expectTypeOf(result).toEqualTypeOf<Result<{ id: string }, DatabaseError>>();
    expect(result.isOk() && result.value).toEqual({ id: "u1" });
  });

  it("refuses a write that changed no row as notApplied, as requireAffected did", async () => {
    const result = await postgrest({
      status: 406,
      body: {
        code: "PGRST116",
        details: "The result contains 0 rows",
        hint: null,
        message: "JSON object requested, multiple (or no) rows returned"
      }
    })
      .db.from("unitOfMeasure")
      .delete()
      .eq("id", "gone")
      .select("id")
      .single();
    expect(result.isErr()).toBe(true);
    if (result.isOk()) return;
    expect(result.error.reason?.code).toBe("notApplied");
    expect(result.error.message).toBe(NOT_APPLIED_TEXT);
    expect(result.error.cause.code).toBe(NOT_APPLIED_CODE);
  });
});

describe("failures", () => {
  const refuse = (body: Record<string, unknown>, status = 409) =>
    postgrest({ status, body })
      .db.from("unitOfMeasure")
      .insert({ code: "EA", name: "Each", companyId: "c1", createdBy: "u1" });

  it("names the columns of a duplicate", async () => {
    const result = await refuse({
      code: "23505",
      details: 'Key ("companyId", code)=(c1, EA) already exists.',
      hint: null,
      message:
        'duplicate key value violates unique constraint "unitOfMeasure_code_companyId_key"'
    });
    if (result.isOk()) throw new Error("expected a refusal");
    expect(DatabaseError.is(result.error)).toBe(true);
    expect(result.error.reason).toEqual({
      code: "duplicate",
      values: { columns: '"code"' }
    });
    expect(result.error.message).toBe(
      'A record with this "code" already exists.'
    );
    expect(result.error.code).toBe("23505");
  });

  it("names the rule of a check violation", async () => {
    const result = await refuse(
      {
        code: "23514",
        details: null,
        hint: null,
        message:
          'new row for relation "unitOfMeasure" violates check constraint "unitOfMeasure_code_check"'
      },
      400
    );
    expect(result.isErr() && result.error.reason).toEqual({
      code: "breaksRule",
      values: { constraint: "unitOfMeasure_code_check" }
    });
  });

  it("keeps the text a RAISE in our SQL wrote for the person", async () => {
    const text = "Job J000343 has 6 serial unit(s) left to receive";
    const result = await refuse(
      { code: "P0001", details: null, hint: null, message: text },
      400
    );
    expect(result.isErr() && result.error.reason).toEqual({
      code: "raw",
      values: { text }
    });
    expect(result.isErr() && result.error.message).toBe(text);
  });

  it("says the database is unavailable, and withholds the cause, when the request fails", async () => {
    const result = await postgrest("network failure")
      .db.from("unitOfMeasure")
      .select("id");
    if (result.isOk()) throw new Error("expected a failure");
    expect(result.error.kind).toBe("unavailable");
    expect(result.error.message).toBe(
      "The database is not available right now. Try again in a moment."
    );
    expect(result.error.cause.message).toContain("fetch failed");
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
    // Only the builder's shape is read: no request is sent.
    const client = createClient("http://postgrest.test", "key", {
      auth: { persistSession: false },
      global: { fetch: () => Promise.reject(new Error("no request expected")) }
    });
    const builder = client.from("t").select("*") as unknown as Record<
      string,
      unknown
    >;
    expect(typeof builder[method]).toBe("function");
  });
});

describe("select types", () => {
  // Built, never awaited: only their types are read.
  const { db } = postgrest();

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
    const query = db.from("unitOfMeasure").select("id");
    // @ts-expect-error not a column of unitOfMeasure
    query.eq("notAColumn", "x");
    // @ts-expect-error active is a boolean
    query.eq("active", "yes");
    // A dotted path filters on an embed's column.
    query.eq("company.name", "Carbon");
  });

  it("names a query function's value with QueryValue", () => {
    const getUnit = (database: DatabaseClient, id: string) =>
      database.from("unitOfMeasure").select("id, code").eq("id", id).single();
    expectTypeOf<QueryValue<typeof getUnit>>().toEqualTypeOf<{
      id: string;
      code: string;
    }>();
  });
});
