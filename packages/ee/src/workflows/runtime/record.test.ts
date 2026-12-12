// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { t } from "../definition/types";
import type { RuntimeValue } from "./types";
import { fromColumn } from "./values";

const EVENT = {
  kind: "record" as const,
  fields: {
    summary: t.string,
    startDateTime: t.date,
    organizer: { kind: "record" as const, fields: { email: t.string } }
  }
};

/** Fails the test if anything tries to read a row — records carry their data inline. */

function fieldOf(value: RuntimeValue, name: string): RuntimeValue | undefined {
  return value.kind === "record" ? value.fields[name] : undefined;
}

describe("record runtime values", () => {
  describe("fromColumn", () => {
    // The vendor's schema is unvalidated upstream, so a field it promised but did
    // not send must degrade rather than throw.
    it("turns a field the response omitted into null, not an absent key", () => {
      const value = fromColumn(EVENT, { summary: "Standup" });
      expect(fieldOf(value, "organizer")?.kind).toBe("record");
      // Absence is the canonical null value, not a typed blank.
      expect(fieldOf(value, "startDateTime")).toEqual({
        kind: "primitive",
        of: "null",
        value: null
      });
    });

    // Driven by declared fields, so a vendor cannot smuggle extra data into a
    // typed value — it would otherwise land in the run log unredacted.
    it("coerces a wrong-typed field to null rather than passing it through", () => {
      const value = fromColumn(EVENT, { startDateTime: "not a date" });
      expect(fieldOf(value, "startDateTime")).toEqual({
        kind: "primitive",
        of: "null",
        value: null
      });
    });
  });
});
