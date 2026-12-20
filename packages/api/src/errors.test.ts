// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { toDatabaseError } from "@carbon/database/database-error";
import { MoveRefusedError } from "@carbon/database/lifecycle";
import { InternalFailure, NotFoundRefusal } from "@carbon/database/refusal";
import { describe, expect, it } from "vitest";
import { engineRefusal, failedOnServer } from "./errors";

describe("engineRefusal", () => {
  it("shows an authored message as a validation refusal, logged at the default status", () => {
    expect(engineRefusal(new Error("Tracked entity not found"))).toMatchObject({
      error: { category: "validation", message: "Tracked entity not found" },
      status: 500
    });
    expect(engineRefusal(new Error("Not enough stock"), 400)).toMatchObject({
      error: { category: "validation", message: "Not enough stock" },
      status: 400
    });
  });

  it("gives back a refusal the engine threw as it is", () => {
    const thrown = new NotFoundRefusal({ message: "Receipt not found" });
    const { error, status } = engineRefusal(thrown);
    expect(error).toBe(thrown);
    expect(status).toBe(404);
  });

  it("takes the message off an internal failure the engine threw, keeping it as the cause", () => {
    const thrown = new InternalFailure({
      message: "Failed to create supplier part"
    });
    const { error, status } = engineRefusal(thrown);
    expect(error).toMatchObject({ category: "internal", message: "" });
    expect(error.cause).toBe(thrown);
    expect(status).toBe(500);
  });

  it("reads the status an error below the api package carries", () => {
    const refused = new MoveRefusedError("A Posted count cannot move to Draft");
    expect(engineRefusal(refused)).toMatchObject({
      error: {
        category: "rule",
        message: "A Posted count cannot move to Draft"
      },
      status: 422
    });
  });

  it("hides a node-postgres error's text, keeping it as the cause", () => {
    const thrown = Object.assign(
      new Error('duplicate key value violates "receiptLine_pkey"'),
      { code: "23505", severity: "ERROR" }
    );
    const { error } = engineRefusal(thrown);
    expect(error).toMatchObject({ category: "internal", message: "" });
    expect(error.cause).toBe(thrown);
  });

  it("withholds a programming error's message", () => {
    for (const thrown of [
      new TypeError("Cannot read properties of undefined (reading 'id')"),
      new ReferenceError("row is not defined"),
      new RangeError("Invalid array length"),
      new SyntaxError("Unexpected token")
    ]) {
      expect(engineRefusal(thrown, 400)).toMatchObject({
        error: { category: "internal", message: "" },
        status: 500
      });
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
      expect(engineRefusal(thrown, 400)).toMatchObject({
        error: {
          category: "unavailable",
          message:
            "The database is not available right now. Try again in a moment."
        },
        status: 503
      });
    }
    // Another service's network failure, or a `…OrThrow` read our code
    // expected to find a row: internal, its text for the log.
    for (const thrown of [
      connectionRefused,
      new AggregateError([connectionRefused], ""),
      new TypeError("fetch failed", { cause: connectionRefused }),
      noResult
    ]) {
      expect(engineRefusal(thrown, 400)).toMatchObject({
        error: { category: "internal", message: "" },
        status: 500
      });
    }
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

  it("counts contention as the server's although it answers 409", () => {
    const { status } = engineRefusal(deadlock);
    expect(status).toBe(409);
    expect(failedOnServer({ status }, deadlock)).toBe(true);
  });

  it("leaves a refusal the caller caused out", () => {
    expect(failedOnServer({ status: 403 }, new Error("x"))).toBe(false);
    expect(failedOnServer({ status: 500 }, new Error("x"))).toBe(true);
  });
});
