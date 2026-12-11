// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { MAX_LIST_ITEMS } from "@carbon/ee/workflows";
import { describe, expect, it } from "vitest";
import { droppedItems, projectOutputs } from "./project";
import type { PieceOutputSchema } from "./types";

/** The `get_events` shape: a remapped list, with per-element remapped reads. */
const GET_EVENTS: PieceOutputSchema = {
  fields: [
    { key: "status", label: "Status Code", format: "number" },
    { key: "summary", label: "Calendar Summary", value: "body.summary" },
    {
      key: "items",
      label: "Events",
      value: "body.items",
      listItems: [
        { key: "summary", label: "Title" },
        {
          key: "startDateTime",
          label: "Start",
          value: "start.dateTime",
          format: "datetime"
        },
        {
          key: "organizerEmail",
          label: "Organizer",
          value: "organizer.email",
          format: "email"
        }
      ]
    }
  ]
};

/** What `run()` actually resolves to: the HTTP envelope, not a bare body. */
function response(items: unknown[]) {
  return { status: 200, body: { summary: "Machine shop", items } };
}

const ONE_EVENT = {
  summary: "Standup",
  start: { dateTime: "2026-08-31T09:00:00.000Z" },
  organizer: { email: "sam@example.com" }
};

function items(outputs: Record<string, unknown>) {
  return (outputs.items as { items: unknown[] }).items;
}

describe("projectOutputs", () => {
  // The condition node has no "is empty" operator on a list, so this number is the
  // only way an author can branch on "did anything come back?".
  it("reports how many returned items the list cap left out", () => {
    // 250 came back, the list keeps 100: a filter after it must be told 150 were cut.
    const outputs = projectOutputs(
      GET_EVENTS,
      response(Array.from({ length: 250 }, () => ONE_EVENT))
    );
    expect(items(outputs)).toHaveLength(100);
    expect(droppedItems(outputs)).toBe(150);
  });

  it("reports nothing left out when the list fits", () => {
    expect(
      droppedItems(projectOutputs(GET_EVENTS, response([ONE_EVENT])))
    ).toBe(0);
  });

  // The schema is the vendor's and nothing validates it — every one of these would
  // be a failed workflow step if projection insisted the response match.
  describe("when the response disagrees with the schema", () => {
    // Vendor JSON is checked by `typeof`, never coerced: `Boolean("false")` is
    // true and `String({})` is "[object Object]", both of which used to land here.
    it("nulls an object where text was declared, and keeps a numeric id", () => {
      const outputs = projectOutputs(
        {
          fields: [
            { key: "name", label: "Name" },
            { key: "id", label: "Id" }
          ]
        },
        { name: { first: "Sam" }, id: 1234 }
      );
      expect(outputs.name).toEqual({
        kind: "primitive",
        of: "null",
        value: null
      });
      expect(outputs.id).toEqual({
        kind: "primitive",
        of: "string",
        value: "1234"
      });
    });

    it("survives a response of an entirely unexpected shape", () => {
      for (const raw of [null, undefined, "text", 42, []]) {
        const outputs = projectOutputs(GET_EVENTS, raw);
        expect(outputs.count).toEqual({
          kind: "primitive",
          of: "number",
          value: 0
        });
        expect(items(outputs)).toEqual([]);
      }
    });
  });

  it("still reports a count when the action declares no schema", () => {
    expect(projectOutputs(undefined, { anything: true })).toEqual({
      count: { kind: "primitive", of: "number", value: 1 }
    });
  });

  it("sorts by the moment, and keeps all-day events ahead of the cap", () => {
    const many = [
      // 08:00 in Los Angeles is 15:00 UTC.
      { summary: "West", start: { dateTime: "2026-09-04T08:00:00-07:00" } },
      // 09:00 in India is 03:30 UTC, so it comes first despite reading later.
      { summary: "East", start: { dateTime: "2026-09-04T09:00:00+05:30" } },
      ...Array.from({ length: MAX_LIST_ITEMS }, () => ({
        summary: "Later",
        start: { dateTime: "2026-12-01T09:00:00Z" }
      })),
      { summary: "Holiday", start: { date: "2026-09-05" } }
    ];
    const outputs = projectOutputs(GET_EVENTS, response(many), {
      sortItemsBy: ["start.dateTime", "start.date"]
    });
    const titles = items(outputs).map(
      (row) =>
        (row as { fields: Record<string, { value: unknown }> }).fields.summary
          ?.value
    );
    expect(titles.slice(0, 4)).toEqual(["East", "West", "Holiday", "Later"]);
  });

  it("counts the biggest declared list, not whichever came first in the schema", () => {
    // An empty list declared ahead of the real one reported zero purely on key
    // order — the author's "did anything come back?" answered wrong.
    const schema: PieceOutputSchema = {
      fields: [
        {
          key: "warnings",
          label: "Warnings",
          listItems: [{ key: "m", label: "M" }]
        },
        { key: "items", label: "Events", listItems: [{ key: "m", label: "M" }] }
      ]
    };
    const outputs = projectOutputs(schema, {
      warnings: [],
      items: [{ m: "a" }, { m: "b" }]
    });
    expect(outputs.count).toEqual({
      kind: "primitive",
      of: "number",
      value: 2
    });
  });

  it("counts nothing when the response could not be shaped at all", () => {
    // The catch-all reported 1, so a projection failure read as "one item came
    // back" to every downstream step. A getter that throws is the only way to
    // reach it — reading a path itself degrades rather than raising.
    const hostile = {
      get body() {
        throw new Error("vendor sent something unreadable");
      }
    };
    const outputs = projectOutputs(GET_EVENTS, hostile);
    expect(outputs.count).toEqual({
      kind: "primitive",
      of: "number",
      value: 0
    });
  });
});
