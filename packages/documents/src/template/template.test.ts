// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { BLOCK_META, isBuiltInBlock } from "./blockMeta";
import {
  getDefaultTemplate,
  keepSummaryWithLineItems,
  resolveTemplate
} from "./defaults";
import { interpolateContent } from "./merge";
import { documentTemplateSchema } from "./schema";

const DEFAULT_INVOICE = getDefaultTemplate("salesInvoice");

describe("isBuiltInBlock", () => {
  it.each([
    ["header", true],
    ["lineItems", true],
    ["richText", false],
    ["shared", false]
  ] as const)("counts %s as built in: %s", (type, builtIn) => {
    expect(isBuiltInBlock(type)).toBe(builtIn);
  });

  // A built-in block is bound to the record's data, so the user cannot add one.
  it("offers no built-in block in the Add block menu", () => {
    const addableBuiltIns = (
      Object.keys(BLOCK_META) as (keyof typeof BLOCK_META)[]
    ).filter((type) => isBuiltInBlock(type) && BLOCK_META[type].addable);
    expect(addableBuiltIns).toEqual([]);
  });
});

describe("resolveTemplate", () => {
  it("prints a block the editor cannot hide, even when a stored template hides or drops it", () => {
    const record = getDefaultTemplate("productionRecord");
    const stored = record.blocks
      .filter((block) => block.type !== "recordSignOff")
      .map((block) =>
        block.type === "recordIdentification" || block.type === "recordScrap"
          ? { ...block, visible: false }
          : block
      );
    const visibility = Object.fromEntries(
      resolveTemplate("productionRecord", { blocks: stored }).blocks.map(
        (block) => [block.type, block.visible]
      )
    );
    expect(visibility).toMatchObject({
      recordIdentification: true,
      recordSignOff: true,
      recordScrap: false
    });
  });

  // The Superseded notice is in Identification: it must sit under the heading.
  it("falls back to the default template when nothing is stored", () => {
    expect(resolveTemplate("salesInvoice", undefined)).toEqual(DEFAULT_INVOICE);
    expect(resolveTemplate("salesInvoice", { blocks: [] })).toEqual(
      DEFAULT_INVOICE
    );
  });

  it("preserves stored block order and visibility", () => {
    const stored = [
      { id: "lineItems", type: "lineItems" as const, visible: true },
      { id: "summary", type: "summary" as const, visible: true },
      { id: "header", type: "header" as const, visible: false },
      { id: "parties", type: "parties" as const, visible: true },
      { id: "notes", type: "notes" as const, visible: true },
      { id: "terms", type: "terms" as const, visible: true }
    ];
    const { blocks } = resolveTemplate("salesInvoice", { blocks: stored });
    expect(blocks.map((b) => b.type)).toEqual([
      "lineItems",
      "summary",
      "header",
      "parties",
      "notes",
      "terms",
      // watermark is a built-in not in the stored set, appended hidden
      "watermark"
    ]);
    expect(blocks.find((b) => b.type === "header")?.visible).toBe(false);
    expect(blocks.find((b) => b.type === "watermark")?.visible).toBe(false);
  });

  it("appends the approval block visible to a stored purchase order", () => {
    const stored = [
      { id: "lineItems", type: "lineItems" as const, visible: true },
      { id: "summary", type: "summary" as const, visible: true }
    ];
    const { blocks } = resolveTemplate("purchaseOrder", { blocks: stored });
    expect(blocks.at(-1)).toEqual({
      id: "approval",
      type: "approval",
      visible: true
    });
    expect(blocks.find((b) => b.type === "header")?.visible).toBe(false);
  });
});

describe("document settings", () => {
  it("merges a partial stored settings over defaults", () => {
    const { settings } = resolveTemplate("salesInvoice", {
      blocks: [{ id: "summary", type: "summary", visible: true }],
      settings: { showPageNumbers: false }
    });
    expect(settings).toEqual({
      fontFamily: "Inter",
      showPageNumbers: false,
      pageNumberFormat: "pageOfTotal",
      showRegistrationLine: true
    });
  });
});

describe("block text overrides", () => {
  it("keeps the document texts in settings", () => {
    const parsed = documentTemplateSchema.parse({
      ...DEFAULT_INVOICE,
      settings: {
        ...DEFAULT_INVOICE.settings,
        text: { page: "Seite" }
      }
    });
    expect(parsed.settings.text).toEqual({ page: "Seite" });
  });
});

describe("interpolateContent", () => {
  const paragraph = (text: string) => ({
    type: "paragraph",
    content: [{ type: "text", text }]
  });
  const doc = (...content: object[]) => ({ type: "doc", content });
  const approvalLine = paragraph(
    "Approved by {order.approvedBy} on {order.approvedDate}"
  );

  it("fills merge fields", () => {
    expect(
      interpolateContent(doc(approvalLine), {
        "order.approvedBy": "Jordan Lee",
        "order.approvedDate": "Jun 2, 2026"
      })
    ).toEqual(doc(paragraph("Approved by Jordan Lee on Jun 2, 2026")));
  });

  it("leaves out a paragraph whose merge fields are all empty", () => {
    expect(
      interpolateContent(doc(approvalLine, paragraph("Thank you")), {
        "order.approvedBy": "",
        "order.approvedDate": ""
      })
    ).toEqual(doc(paragraph("Thank you")));
  });

  it("leaves out a list whose items all came out empty", () => {
    const list = {
      type: "bulletList",
      content: [{ type: "listItem", content: [approvalLine] }]
    };
    expect(interpolateContent(doc(list), {})).toEqual(doc());
  });
});

describe("keepSummaryWithLineItems", () => {
  const order = (types: string[]) =>
    keepSummaryWithLineItems(types.map((type) => ({ type }))).map(
      (block) => block.type
    );

  it("leaves a block above the table and a document without both alone", () => {
    expect(order(["richText", "lineItems", "summary"])).toEqual([
      "richText",
      "lineItems",
      "summary"
    ]);
    expect(order(["lineItems", "terms"])).toEqual(["lineItems", "terms"]);
    expect(order(["summary", "terms"])).toEqual(["summary", "terms"]);
  });
});
