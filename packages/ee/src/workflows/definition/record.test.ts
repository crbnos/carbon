// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  canAssign,
  describeType,
  literalValueMatchesType,
  operatorsForType,
  rendersAsText,
  t,
  typesEqual
} from "./types";

/** The shape an integration step produces: an object, with an object inside it. */
const EVENT = t.record({
  summary: t.string,
  startDateTime: t.date,
  organizer: t.record({ email: t.string })
});

describe("record types", () => {
  describe("typesEqual", () => {
    // The bug this file exists for: the old `a.of.of === b.of.of` shorthand read
    // `undefined === undefined` for records, so ANY two record lists compared equal.
    it("distinguishes two record lists with different fields", () => {
      const events = t.list({ kind: "record", fields: { summary: t.string } });
      const people = t.list({ kind: "record", fields: { email: t.string } });
      expect(typesEqual(events, people)).toBe(false);
    });

    it("distinguishes a subset from a superset", () => {
      const few = t.record({ summary: t.string });
      const many = t.record({ summary: t.string, extra: t.string });
      expect(typesEqual(few, many)).toBe(false);
      expect(typesEqual(many, few)).toBe(false);
    });

    // Same key count, same key names, one type different — the case a length-only
    // or key-name-only comparison would wave through.
    it("does not confuse a record with an entity of the same shape", () => {
      expect(typesEqual(t.record({ email: t.string }), t.entity("user"))).toBe(
        false
      );
    });
  });

  describe("assignability", () => {
    // Batching lets a list fill a scalar slot; a record IS a scalar, so a list of
    // them must still satisfy that relaxation.
    it("lets a list of records fill a single record input when batching", () => {
      const list = t.list({ kind: "record", fields: { summary: t.string } });
      const one = t.record({ summary: t.string });
      expect(canAssign(list, one, { batching: true })).toBe(true);
      expect(canAssign(list, one)).toBe(false);
    });
  });

  describe("records are not literals, text, or comparable", () => {
    it("refuses a list-of-records literal", () => {
      const list = t.list({ kind: "record", fields: { summary: t.string } });
      expect(literalValueMatchesType(list, [{ summary: "Standup" }])).toBe(
        false
      );
    });

    // rendersAsText false is what keeps a record out of every template.
    it("has no reading inside a sentence", () => {
      expect(rendersAsText(EVENT)).toBe(false);
      expect(
        rendersAsText(t.list({ kind: "record", fields: { a: t.string } }))
      ).toBe(false);
    });

    // No operator means the builder offers no way to put one in a condition.
    it("offers no operators, including on a list of records", () => {
      expect(operatorsForType(EVENT)).toEqual([]);
      expect(
        operatorsForType(t.list({ kind: "record", fields: { a: t.string } }))
      ).toEqual([]);
    });

    it("still offers contains on a list of primitives", () => {
      expect(operatorsForType(t.list(t.string as never))).toContain("contains");
    });
  });

  describe("describeType", () => {
    it("names records without leaking 'undefined'", () => {
      expect(describeType(EVENT)).toBe("an object");
      expect(
        describeType(t.list({ kind: "record", fields: { a: t.string } }))
      ).toBe("a list of objects");
    });
  });
});
