// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  classify,
  type DatabaseErrorKind,
  DatabaseError,
  NOT_APPLIED_CODE,
  reasonText,
  toDatabaseError
} from "./database-error";

// Shapes copied from what PostgREST and node-postgres return.
const duplicateId = {
  code: "23505",
  message: 'duplicate key value violates unique constraint "jobOperation_pkey"',
  details: 'Key (id, "companyId")=(abc, c1) already exists.'
};
const missingProcedure = {
  code: "23503",
  message:
    'insert or update on table "jobOperation" violates foreign key constraint "jobOperation_procedureId_fkey"',
  details: 'Key ("procedureId")=(p1) is not present in table "procedure".'
};

function textOf(error: unknown): string | null {
  const reason = classify(error)?.reason;
  return reason ? reasonText(reason) : null;
}

const reasonOf = (error: unknown) => classify(error)?.reason ?? null;

describe("reasonText of a database refusal", () => {
  it("names the duplicate key, without the company or the value", () => {
    expect(textOf(duplicateId)).toBe('A record with this "id" already exists.');
    expect(textOf({ code: "23505" })).toBe(
      "A record with these values already exists."
    );
  });

  it("names the reference that matches nothing", () => {
    expect(textOf(missingProcedure)).toBe(
      '"procedureId" does not match an existing "procedure".'
    );
    expect(textOf({ code: "23503" })).toBe(
      "A referenced record does not exist."
    );
  });

  it("says what still uses a record that cannot be deleted", () => {
    expect(
      textOf({
        code: "23503",
        detail: 'Key (id)=(x) is still referenced from table "jobMaterial".'
      })
    ).toBe('It is still used by a "jobMaterial" record; remove that first.');
    // Without the detail, the message names the table too.
    expect(
      textOf({
        code: "23503",
        message:
          'update or delete on table "item" violates foreign key constraint "jobMaterial_itemId_fkey" on table "jobMaterial"'
      })
    ).toBe('It is still used by a "jobMaterial" record; remove that first.');
  });

  it("keeps a trigger's own text when it raised a constraint code", () => {
    // Row-level security hides the detail, so the stock sentence would be a guess.
    const inUse = {
      code: "23503",
      message:
        'Cannot delete unit of measure "KG" because it is in use: jobMaterial (2)',
      details: null
    };
    expect(reasonOf(inUse)).toEqual({
      code: "raw",
      values: { text: inUse.message }
    });
  });

  it("names a missing required column, from PostgREST or node-postgres", () => {
    const message =
      'null value in column "processId" of relation "jobOperation" violates not-null constraint';
    expect(textOf({ code: "23502", message })).toBe('"processId" is required.');
    expect(textOf({ code: "23502", message, column: "processId" })).toBe(
      '"processId" is required.'
    );
    expect(textOf({ code: "23502" })).toBe("A required field was missing.");
  });

  it("names the check constraint", () => {
    expect(
      textOf({
        code: "23514",
        message:
          'new row for relation "x" violates check constraint "x_qty_check"'
      })
    ).toBe('The values break the rule "x_qty_check".');
    expect(textOf({ code: "23514" })).toBe(
      "The values break a rule on this record."
    );
  });

  it("passes a bad value's own message through", () => {
    expect(
      textOf({
        code: "22P02",
        message: 'invalid input value for enum "factor": "Hours"'
      })
    ).toBe('Invalid input value for enum "factor": "Hours".');
    expect(textOf({ code: "22001" })).toBe("A value is not valid.");
  });

  it("maps permission and not-found", () => {
    expect(textOf({ code: "42501" })).toBe(
      "You do not have permission to do this"
    );
    expect(textOf({ code: "PGRST116" })).toBe("No matching record was found.");
  });

  it("finds a driver error wrapped one cause deep", () => {
    expect(reasonOf(new Error("wrapped", { cause: duplicateId }))?.code).toBe(
      "duplicate"
    );
  });

  it("leaves failures the caller cannot fix alone", () => {
    expect(reasonOf({ code: "08006", message: "connection" })).toBe(null);
    expect(reasonOf(new Error("boom"))).toBe(null);
    expect(reasonOf(null)).toBe(null);
  });
});

describe("classify", () => {
  const pgError = (code: string, message = "") =>
    Object.assign(new Error(message), { code, severity: "ERROR" });

  it.each<[string, unknown, DatabaseErrorKind | null]>([
    ["a duplicate", { code: "23505" }, "duplicate"],
    ["a reference to nothing", missingProcedure, "noMatch"],
    [
      "a row still referenced",
      {
        code: "23503",
        detail: 'Key (id)=(x) is still referenced from table "a".'
      },
      "stillUsed"
    ],
    ["a missing value", { code: "23502" }, "required"],
    ["a broken check", { code: "23514" }, "breaksRule"],
    ["a bad value", { code: "22P02" }, "badValue"],
    ["row-level security", { code: "42501" }, "forbidden"],
    ["a .single() with no row", { code: "PGRST116" }, "notFound"],
    ["a write that changed nothing", { code: NOT_APPLIED_CODE }, "notApplied"],
    ["a RAISE in our SQL", pgError("P0001", "Job is closed"), "raised"],
    [
      "a RAISE of a guard trigger",
      { code: "55000", message: "Locked" },
      "raised"
    ],
    ["a serialization failure", pgError("40001"), "contention"],
    ["a deadlock", pgError("40P01"), "contention"],
    ["a held lock", pgError("55P03"), "contention"],
    ["a lost connection", pgError("08006"), "unavailable"],
    ["a cancelled statement", pgError("57014"), "unavailable"],
    ["a full disk", pgError("53100"), "unavailable"],
    [
      "a refused connect",
      Object.assign(new Error("connect ECONNREFUSED"), { syscall: "connect" }),
      "unavailable"
    ],
    [
      "pg's own connection error",
      new Error("Connection terminated unexpectedly"),
      "unavailable"
    ],
    ["PostgREST without a database", { code: "PGRST001" }, "unavailable"],
    [
      "a function's no_data_found",
      { code: "P0002", message: "Gone" },
      "notFound"
    ],
    ["a missing column", pgError("42703"), "schemaMismatch"],
    [
      "a column PostgREST does not know",
      { code: "PGRST204" },
      "schemaMismatch"
    ],
    ["a missing table", pgError("42P01"), "schemaMismatch"],
    ["a statement in a failed transaction", pgError("25P02"), "aborted"],
    ["a division by zero", pgError("22012"), "defect"],
    ["a select PostgREST cannot parse", { code: "PGRST100" }, "defect"],
    ["a code written by hand", { code: "ERROR", message: "x" }, null],
    ["an exception", new Error("boom"), null],
    ["nothing", null, null]
  ])("reads %s", (_, error, kind) => {
    expect(classify(error)?.kind ?? null).toBe(kind);
  });

  it("reads a driver error one cause deep, past a wrapper's own code", () => {
    const wrapped = Object.assign(
      new Error("wrapped", { cause: pgError("23505") }),
      {
        code: "42000"
      }
    );
    expect(classify(wrapped)?.kind).toBe("duplicate");
  });

  it("reads a trigger's own 23503 text as a record still in use", () => {
    const inUse = {
      code: "23503",
      message: 'Unit "KG" is in use: jobMaterial (2)'
    };
    expect(classify(inUse)?.kind).toBe("stillUsed");
  });

  it("keeps a trigger's text under the kind of the code it raised", () => {
    const authored = { code: "23514", message: "Quantity must be positive" };
    expect(classify(authored)).toEqual({
      kind: "breaksRule",
      reason: { code: "raw", values: { text: authored.message } }
    });
  });
});

describe("toDatabaseError", () => {
  it("is the same DatabaseError for a PostgREST and a node-postgres duplicate", () => {
    const fromPostgrest = toDatabaseError(
      { ...duplicateId, hint: null },
      { postgrest: true }
    );
    const fromPg = toDatabaseError(
      Object.assign(new Error(duplicateId.message), {
        code: "23505",
        detail: duplicateId.details,
        severity: "ERROR"
      })
    );
    for (const error of [fromPostgrest, fromPg]) {
      expect(error).toBeInstanceOf(DatabaseError);
      expect(error).toMatchObject({
        kind: "duplicate",
        code: "23505",
        message: 'A record with this "id" already exists.'
      });
    }
  });

  it("makes a write's missing row notApplied, and a read's notFound", () => {
    expect(toDatabaseError({ code: "PGRST116" }, { write: true }).kind).toBe(
      "notApplied"
    );
    expect(toDatabaseError({ code: "PGRST116" }).kind).toBe("notFound");
  });

  it("makes a PostgREST answer without a code unavailable, and anything else unknown a defect", () => {
    const dropped = {
      message: "TypeError: fetch failed",
      details: "",
      hint: "",
      code: ""
    };
    expect(toDatabaseError(dropped, { postgrest: true })).toMatchObject({
      kind: "unavailable",
      reason: null,
      message: "The database could not complete the request."
    });
    expect(toDatabaseError(new TypeError("x is undefined")).kind).toBe(
      "defect"
    );
  });
});
