// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { mountChangesToPush } from "./mount-publish";

const AT = "2026-06-01T10:00:00.000Z";

const change = (
  companyId: string,
  table: string,
  old: Record<string, unknown> | null,
  next: Record<string, unknown>
) => ({
  companyId,
  event: old
    ? {
        table,
        operation: "UPDATE" as const,
        recordId: String(next.id),
        old,
        new: next,
        timestamp: AT
      }
    : {
        table,
        operation: "INSERT" as const,
        recordId: String(next.id),
        old: null,
        new: next,
        timestamp: AT
      }
});

const customer = { id: "c1", readableId: "C-1", name: "Acme", website: null };

describe("mountChangesToPush", () => {
  // A bulk import queues one change per row; Mount needs one push per
  // company and entity type, whatever the batch holds.
  it("asks once per company and entity type", () => {
    expect(
      mountChangesToPush([
        change("a", "customer", null, customer),
        change("a", "customer", null, { ...customer, id: "c2" }),
        change("a", "customerTax", { taxId: null }, { taxId: "1" }),
        change("a", "supplier", null, customer),
        change("b", "customer", null, customer)
      ])
    ).toEqual([
      { companyId: "a", entityType: "customer" },
      { companyId: "a", entityType: "supplier" },
      { companyId: "b", entityType: "customer" }
    ]);
  });

  it("asks for nothing when no change reaches a field Mount receives", () => {
    expect(
      mountChangesToPush([
        change("a", "customer", customer, { ...customer, embedding: "[1]" })
      ])
    ).toEqual([]);
  });
});
