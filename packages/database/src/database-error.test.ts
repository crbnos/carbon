// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  classify,
  describeReason,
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

  it("says a lost connection is temporary, and leaves a defect alone", () => {
    expect(reasonOf({ code: "08006", message: "connection" })).toEqual({
      code: "unavailable",
      values: {}
    });
    expect(reasonOf({ code: "42601", message: "syntax error" })).toBe(null);
    expect(reasonOf(new Error("boom"))).toBe(null);
    expect(reasonOf(null)).toBe(null);
  });
});

describe("classify", () => {
  const pgError = (code: string, message = "") =>
    Object.assign(new Error(message), { code, severity: "ERROR" });

  // One code of every class Postgres 17 defines (errcodes.txt), then every
  // code that means something other than its class, then PostgREST's.
  it.each<[string, DatabaseErrorKind]>([
    ["00000", "defect"],
    ["01000", "defect"],
    ["02000", "defect"],
    ["03000", "defect"],
    ["08006", "unavailable"],
    ["09000", "defect"],
    ["0A000", "defect"],
    ["0B000", "defect"],
    ["0F000", "defect"],
    ["0L000", "defect"],
    ["0P000", "defect"],
    ["0Z000", "defect"],
    ["20000", "defect"],
    ["21000", "defect"],
    ["22012", "badValue"],
    ["23000", "breaksRule"],
    ["24000", "defect"],
    ["25000", "defect"],
    ["26000", "defect"],
    ["27000", "defect"],
    ["28P01", "unavailable"],
    ["2B000", "defect"],
    ["2D000", "defect"],
    ["2F000", "defect"],
    ["34000", "defect"],
    ["38000", "defect"],
    ["39000", "defect"],
    ["3B000", "defect"],
    ["3D000", "unavailable"],
    ["3F000", "schemaMismatch"],
    ["40001", "contention"],
    ["42601", "defect"],
    ["44000", "defect"],
    ["53300", "unavailable"],
    ["54000", "defect"],
    ["55P02", "defect"],
    ["57014", "unavailable"],
    ["58030", "unavailable"],
    ["F0000", "unavailable"],
    ["HV000", "defect"],
    ["P0000", "defect"],
    ["XX000", "unavailable"],
    ["23001", "stillUsed"],
    ["23502", "required"],
    ["23505", "duplicate"],
    ["23514", "breaksRule"],
    ["23P01", "duplicate"],
    ["25006", "unavailable"],
    ["25P02", "aborted"],
    ["25P03", "unavailable"],
    ["25P04", "unavailable"],
    ["40002", "breaksRule"],
    ["40003", "unavailable"],
    ["40P01", "contention"],
    ["42501", "forbidden"],
    ["42703", "schemaMismatch"],
    ["42704", "schemaMismatch"],
    ["42883", "schemaMismatch"],
    ["42P01", "schemaMismatch"],
    ["55006", "contention"],
    ["55P03", "contention"],
    ["P0002", "notFound"],
    ["P0003", "defect"],
    ["P0004", "defect"],
    ["PGRST000", "unavailable"],
    ["PGRST001", "unavailable"],
    ["PGRST002", "unavailable"],
    ["PGRST003", "unavailable"],
    ["PGRST100", "defect"],
    ["PGRST103", "badValue"],
    ["PGRST116", "notFound"],
    ["PGRST124", "defect"],
    ["PGRST200", "schemaMismatch"],
    ["PGRST201", "defect"],
    ["PGRST202", "schemaMismatch"],
    ["PGRST203", "defect"],
    ["PGRST204", "schemaMismatch"],
    ["PGRST205", "schemaMismatch"],
    ["PGRST300", "unavailable"],
    ["PGRST301", "unauthenticated"],
    ["PGRST302", "unauthenticated"],
    ["PGRST303", "unauthenticated"],
    ["PGRSTX00", "unavailable"],
    [NOT_APPLIED_CODE, "notApplied"]
  ])("reads %s as %s", (code, kind) => {
    expect(classify(pgError(code))?.kind).toBe(kind);
    expect(classify({ code, message: "", details: "", hint: "" })?.kind).toBe(
      kind
    );
  });

  it.each<[string, unknown, DatabaseErrorKind | null]>([
    ["a reference to nothing", missingProcedure, "noMatch"],
    [
      "a row still referenced",
      {
        code: "23503",
        detail: 'Key (id)=(x) is still referenced from table "a".'
      },
      "stillUsed"
    ],
    ["a RAISE in our SQL", pgError("P0001", "Job is closed"), "raised"],
    ["a guard's RAISE", { code: "55000", message: "Locked" }, "raised"],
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
    ["a code written by hand", { code: "ERROR", message: "x" }, null],
    ["a fetch failure's code", { code: "ECONNREFUSED", message: "x" }, null],
    ["an exception", new Error("boom"), null],
    ["nothing", null, null]
  ])("reads %s", (_, error, kind) => {
    expect(classify(error)?.kind ?? null).toBe(kind);
  });

  it("reads a driver error one cause deep, past a wrapper's own code", () => {
    const wrapped = Object.assign(
      new Error("wrapped", { cause: pgError("23505") }),
      { code: "42000" }
    );
    expect(classify(wrapped)?.kind).toBe("duplicate");
  });

  it("names what still uses a row an ON DELETE RESTRICT key protects", () => {
    expect(
      classify({
        code: "23001",
        message:
          'update or delete on table "account" violates RESTRICT setting of foreign key constraint "journalLine_accountId_fkey" on table "journalLine"',
        details: 'Key (id)=(a1) is referenced from table "journalLine".'
      })
    ).toEqual({
      kind: "stillUsed",
      reason: { code: "stillUsed", values: { table: "journalLine" } },
      constraint: "journalLine_accountId_fkey"
    });
  });

  it("keeps a trigger's own text under every code it raises", () => {
    const text = "The Each (EA) unit of measure cannot be deleted";
    for (const [code, kind] of [
      ["23001", "stillUsed"],
      ["23503", "stillUsed"],
      ["23505", "duplicate"],
      ["23514", "breaksRule"],
      ["42501", "forbidden"],
      ["P0002", "notFound"]
    ] as const) {
      expect(classify({ code, message: text })).toEqual({
        kind,
        reason: { code: "raw", values: { text } }
      });
    }
  });

  it("names the constraint, for a caller that tells two keys apart", () => {
    const taken = pgError(
      "23505",
      'duplicate key value violates unique constraint "indirectPool_name_key"'
    );
    expect(classify(taken)?.constraint).toBe("indirectPool_name_key");
    expect(classify(toDatabaseError(taken))?.constraint).toBe(
      "indirectPool_name_key"
    );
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
    expect(
      toDatabaseError({ message: "<html>502</html>" }, { postgrest: true }).kind
    ).toBe("unavailable");
    const dropped = {
      message: "TypeError: fetch failed",
      details: "",
      hint: "",
      code: ""
    };
    expect(toDatabaseError(dropped, { postgrest: true })).toMatchObject({
      kind: "unavailable",
      reason: { code: "unavailable", values: {} },
      message: "The database is not available right now. Try again in a moment."
    });
    expect(toDatabaseError(new TypeError("x is undefined")).kind).toBe(
      "defect"
    );
  });
});

describe("a reason's message", () => {
  const duplicate = classify(duplicateId)!.reason!;

  it("gives its words and the values in them, nothing joined", () => {
    expect(describeReason(duplicate)).toEqual([
      "A record with this ",
      { name: "columns", value: '"id"' },
      " already exists."
    ]);
  });

  it("renders each value the caller's way", () => {
    expect(
      reasonText(duplicate, ({ name, value }) => `[${name}: ${value}]`)
    ).toBe('A record with this [columns: "id"] already exists.');
  });

  it("is read from the reason, not stored on the error", () => {
    const error = toDatabaseError({ ...duplicateId, hint: null });
    expect(Object.hasOwn(error, "message")).toBe(false);
    expect(error.message).toBe('A record with this "id" already exists.');
    expect(error.toJSON()).toMatchObject({
      message: 'A record with this "id" already exists.'
    });
    expect(toDatabaseError(new Error("boom")).message).toBe(
      "The database could not complete the request."
    );
  });
});
