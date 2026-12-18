// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import type { ValueType } from "../definition/types";
import { isInternalColumn } from "./columns";

const text: ValueType = { kind: "primitive", of: "string" };
const record: ValueType = { kind: "entity", of: "customer" };

// A person cannot know a row's internal id, so the builder offers the number
// they see on screen instead.
describe("isInternalColumn", () => {
  it.each([
    ["the row's own id", "job", "id", text, undefined],
    ["another row's id held as text", "job", "customerId", text, ["jobId"]],
    ["a link to an internal row", "quote", "externalLinkId", text, ["quoteId"]]
  ])("hides %s", (_, entity, column, type, display) => {
    expect(isInternalColumn(entity, column, type, display)).toBe(true);
  });

  it.each([
    ["the record's own number", "job", "jobId", text, ["jobId"]],
    ["a readable id", "item", "readableId", text, ["readableId", "name"]],
    ["the number in display", "salesInvoice", "invoiceId", text, ["invoiceId"]],
    ["another record's number", "purchaseOrder", "jobReadableId", text, []],
    ["an id a person types in", "receipt", "externalDocumentId", text, []],
    ["a linked record", "job", "customerId", record, ["jobId"]]
  ])("shows %s", (_, entity, column, type, display) => {
    expect(isInternalColumn(entity, column, type, display)).toBe(false);
  });
});
