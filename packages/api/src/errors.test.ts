// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { toDatabaseError } from "@carbon/database/database-error";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  failedOnServer,
  InvalidInputError,
  ServerFnError,
  toServerFnError
} from "./errors";

const toError = (err: unknown) => toServerFnError("test", err);

describe("toServerFnError", () => {
  it("surfaces an authored message at the default status", () => {
    const error = toError(new Error("Tracked entity not found"));
    expect(error.message).toBe("Tracked entity not found");
    expect(error.status).toBe(500);
  });

  it("hides a node-postgres error's text", () => {
    const error = toError(
      Object.assign(
        new Error('duplicate key value violates "receiptLine_pkey"'),
        {
          code: "23505",
          severity: "ERROR"
        }
      )
    );
    expect(error.message).toBe("");
  });

  it("surfaces a message raised by our own SQL", () => {
    const message =
      "Job J000343 has 6 serial unit(s) left to receive, fewer than the 15 being completed";
    const error = toServerFnError(
      "test",
      Object.assign(new Error(message), { code: "P0001", severity: "ERROR" }),
      400
    );
    expect(error.message).toBe(message);
    expect(error.status).toBe(400);
  });

  it("hides a PostgREST error's text", () => {
    const error = toError({
      code: "42501",
      details: null,
      hint: null,
      message: "permission denied for table x"
    });
    expect(error.message).toBe("");
  });

  it("turns a zod error into a 400 naming the fields", () => {
    const parsed = z.object({ qty: z.number() }).safeParse({ qty: "a" });
    const error = toError(parsed.error);
    expect(error).toBeInstanceOf(InvalidInputError);
    expect(error.message).toMatch(/^Invalid input — qty: /);
  });

  it("keeps a thrown error's own HTTP status", () => {
    const error = toError(
      Object.assign(new Error("Location not found"), { status: 404 })
    );
    expect(error.status).toBe(404);
  });

  it("withholds a programming error's message", () => {
    for (const thrown of [
      new TypeError("Cannot read properties of undefined (reading 'id')"),
      new ReferenceError("row is not defined"),
      new RangeError("Invalid array length"),
      new SyntaxError("Unexpected token")
    ]) {
      const error = toError(thrown);
      expect(error.message).toBe("");
      expect(error.status).toBe(500);
    }
  });

  it("says the database is unavailable, as a 503 whatever the default", () => {
    const connectionRefused = Object.assign(
      new Error("connect ECONNREFUSED 10.0.0.5:5432"),
      { code: "ECONNREFUSED", errno: -111, syscall: "connect" }
    );
    const noResult = Object.assign(new Error("no result"), { node: {} });
    for (const thrown of [
      // The driver's network failure is the database's.
      toDatabaseError(connectionRefused, { from: "pg" }),
      new Error("timeout exceeded when trying to connect"),
      new Error("Connection terminated unexpectedly"),
      Object.assign(new Error("sorry, too many clients already"), {
        code: "53300",
        severity: "FATAL"
      })
    ]) {
      const error = toServerFnError("test", thrown, 400);
      expect(error).toMatchObject({
        message:
          "The database is not available right now. Try again in a moment.",
        status: 503
      });
    }
    // Another service's network failure, or a `…OrThrow` read our code
    // expected to find a row: a bare 500, its text for the log.
    for (const thrown of [
      connectionRefused,
      new AggregateError([connectionRefused], ""),
      new TypeError("fetch failed", { cause: connectionRefused }),
      noResult
    ]) {
      expect(toServerFnError("test", thrown, 400)).toMatchObject({
        message: "",
        status: 500
      });
    }
    expect(
      toServerFnError("test", new Error("Not enough stock"), 400)
    ).toMatchObject({
      message: "Not enough stock",
      status: 400
    });
  });

  it("withholds the message of a thrown 5xx, keeping its status and body", () => {
    const thrown = new ServerFnError("Journal out of balance by 0.02", 500, {
      journalId: "j1"
    });
    const error = toError(thrown);
    expect(error).toMatchObject({ message: "", status: 500 });
    expect(error.body).toEqual({ journalId: "j1" });
    expect(
      toError(Object.assign(new Error("Upstream down"), { status: 503 }))
    ).toMatchObject({ message: "", status: 503 });
  });

  it("passes a ServerFnError through with its body", () => {
    const thrown = new InvalidInputError("Some lines are invalid", {
      invalidLineIds: ["l1"]
    });
    expect(toError(thrown)).toBe(thrown);
    expect(thrown).toBeInstanceOf(ServerFnError);
    expect(thrown.body).toEqual({ invalidLineIds: ["l1"] });
  });
});

describe("toServerFnError, for the DatabaseError a Kysely query throws", () => {
  const pgError = (message: string, fields: Record<string, string>) =>
    Object.assign(new Error(message), { severity: "ERROR", ...fields });

  it.each([
    [
      "a duplicate",
      pgError('duplicate key value violates "receiptLine_pkey"', {
        code: "23505"
      })
    ],
    [
      "a message raised by our own SQL",
      pgError("Close the period first", { code: "P0001" })
    ],
    [
      "too many clients",
      Object.assign(new Error("sorry, too many clients already"), {
        code: "53300",
        severity: "FATAL"
      })
    ],
    ["a lost connection", new Error("Connection terminated unexpectedly")]
  ])("answers %s as for the driver's own error", (_, driverError) => {
    const wrapped = toServerFnError("test", toDatabaseError(driverError), 400);
    const raw = toServerFnError("test", driverError, 400);
    expect({ message: wrapped.message, status: wrapped.status }).toEqual({
      message: raw.message,
      status: raw.status
    });
  });
});

describe("failedOnServer", () => {
  const deadlock = toDatabaseError(
    Object.assign(new Error("deadlock detected"), {
      code: "40P01",
      severity: "ERROR"
    }),
    { from: "pg" }
  );

  it("failedOnServer counts contention as the server's although it answers 409", () => {
    const error = toError(deadlock);
    expect(error.status).toBe(409);
    expect(failedOnServer(error, deadlock)).toBe(true);
  });

  it("failedOnServer leaves a refusal the caller caused out", () => {
    expect(
      failedOnServer(new ServerFnError("Not yours", 403), new Error("x"))
    ).toBe(false);
    expect(failedOnServer(new ServerFnError("", 500), new Error("x"))).toBe(
      true
    );
  });
});
