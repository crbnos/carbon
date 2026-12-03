// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { defineMachine } from "./machine";

const order = defineMachine({
  table: "salesOrder",
  column: "status",
  noun: "sales order",
  states: ["Draft", "To Ship", "Completed", "Cancelled"],
  initial: ["Draft"],
  moves: {
    Draft: ["To Ship", "Cancelled"],
    "To Ship": ["Completed", "Cancelled"],
    Completed: [],
    Cancelled: []
  },
  sets: { locked: ["Completed", "Cancelled"] }
});

describe("defineMachine", () => {
  it("allows a declared move and staying put, and refuses any other move", () => {
    expect(order.can("Draft", "To Ship")).toBe(true);
    expect(order.can("To Ship", "To Ship")).toBe(true);
    expect(order.can("Cancelled", "To Ship")).toBe(false);
  });

  it("gives a write's predicate every state that may move to the target", () => {
    expect(order.from("Cancelled")).toEqual(["Draft", "To Ship", "Cancelled"]);
    expect(order.from("Draft")).toEqual(["Draft"]);
  });

  it("narrows the predicate to an operation's own from-states, and throws on one the machine refuses", () => {
    expect(order.from("Cancelled", ["Draft"])).toEqual(["Draft"]);
    expect(() => order.from("Completed", ["Draft", "Cancelled"])).toThrow(
      "salesOrder.status: Draft or Cancelled cannot move to Completed."
    );
  });

  it("names where a refused row can go, or that it is final, with the article its state takes", () => {
    expect(order.refusal("Draft", "Completed")).toBe(
      "A Draft sales order cannot move to Completed. It can move to To Ship or Cancelled."
    );
    expect(order.refusal("Cancelled", "To Ship")).toBe(
      "A Cancelled sales order is final: it cannot move to To Ship."
    );
    const job = defineMachine({
      table: "job",
      column: "status",
      noun: "job",
      states: ["Open", "Archived"],
      initial: ["Open"],
      moves: { Open: ["Archived"], Archived: [] }
    });
    expect(job.refusal("Archived", "Open")).toBe(
      "An Archived job is final: it cannot move to Open."
    );
  });

  it("answers a named set", () => {
    expect(order.is("locked", "Completed")).toBe(true);
    expect(order.is("locked", "Draft")).toBe(false);
  });

  it("refuses a declaration that names a state the column does not have", () => {
    expect(() =>
      defineMachine({
        table: "salesOrder",
        column: "status",
        noun: "sales order",
        states: ["Draft"],
        initial: ["Draft"],
        moves: { Draft: ["Shipped" as "Draft"] }
      })
    ).toThrow("salesOrder.status: Shipped is not a state of this column");
  });
});
