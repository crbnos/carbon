// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { DEFAULT_TEMPLATES } from "../defaults";
import type { DocumentBlock, DocumentTemplate } from "../schema";
import { unknownVariables, validateTemplateText } from "./validate";

const po = DEFAULT_TEMPLATES.purchaseOrder;

function template(
  extraBlocks: DocumentBlock[],
  settings: Partial<DocumentTemplate["settings"]> = {}
) {
  return {
    documentType: po.documentType,
    blocks: [...po.blocks, ...extraBlocks],
    settings: { ...po.settings, ...settings }
  };
}

const field = (value: string): DocumentBlock => ({
  id: "f1",
  type: "field",
  visible: true,
  value
});

describe("validateTemplateText", () => {
  const withWords = (blockType: string, text: Record<string, string>) => ({
    ...template([]),
    blocks: po.blocks.map((block) =>
      block.type === blockType ? { ...block, text } : block
    )
  });

  it("refuses a change to an amount or a quantity, not to other values", () => {
    const changed = (rows: Record<string, string>) =>
      validateTemplateText(
        template([], { valueEdits: { rows: { "line:a": rows } } })
      );
    expect(changed({ "line.unitPrice": "1.00" })).toMatchObject([
      { code: "valueLocked", token: "line.unitPrice" }
    ]);
    expect(changed({ "line.quantity": "9" })).toMatchObject([
      { code: "valueLocked", token: "line.quantity" }
    ]);
    expect(changed({ "line.details": "Smallsat Bus Loaner" })).toEqual([]);
    expect(
      validateTemplateText(
        template([], { valueEdits: { document: { "order.total": "1.00" } } })
      )
    ).toMatchObject([{ code: "valueLocked", token: "order.total" }]);
  });

  it("refuses a number typed against a figure, which would change what it says", () => {
    for (const qtyCell of [
      "1{line.quantity}",
      "{line.quantity}0",
      "1.{line.quantity}",
      "{line.quantity},5",
      "{line.quantity}{line.quantity}",
      "{line.number}{line.quantity}",
      "{line.quantity} 000",
      "{line.quantity}.     000",
      "1 {line.quantity}",
      "1.,{line.quantity}",
      "١{line.quantity}",
      "½{line.quantity}",
      "1\u200B{line.quantity}",
      "{line.number} {line.quantity}",
      "{line.quantity} {line.quantity}",
      "1 {line.details} {line.quantity}",
      "1-{line.quantity}",
      "-{line.quantity}",
      "({line.quantity})",
      "{line.quantity}k"
    ]) {
      expect(
        validateTemplateText(withWords("lineItems", { qtyCell })),
        qtyCell
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: "amountChanged",
            token: "line.quantity"
          })
        ])
      );
    }
    expect(
      validateTemplateText(
        withWords("lineItems", { qtyCell: "x {line.quantity} pcs" })
      )
    ).toEqual([]);
    expect(
      validateTemplateText(
        withWords("lineItems", { qtyCell: "{line.quantity} of 5" })
      )
    ).toEqual([]);
    expect(
      validateTemplateText(
        withWords("lineItems", { qtyCell: "{line.quantity}{line.unit}" })
      )
    ).toEqual([]);
  });

  it("refuses a number against a figure in a block's own fields", () => {
    const rows = (value: string) => ({
      documentType: "salesOrder" as const,
      blocks: [
        {
          id: "kv",
          type: "keyValue" as const,
          visible: true,
          rows: [{ label: "Total", value }]
        }
      ],
      settings: {}
    });
    expect(validateTemplateText(rows("1{order.total}") as never)).toMatchObject(
      [{ code: "amountChanged", blockId: "kv", field: "rows.0.value" }]
    );
    expect(validateTemplateText(rows("Total {order.total}") as never)).toEqual(
      []
    );
  });

  it("refuses a typed number in place of a quantity, in a block or the document's texts", () => {
    expect(
      validateTemplateText(withWords("lineItems", { qtyCell: "999999" }))
    ).toMatchObject([
      { code: "amountRemoved", field: "qtyCell", token: "line.quantity" }
    ]);
    const traveler = DEFAULT_TEMPLATES.jobTraveler;
    expect(
      validateTemplateText({
        documentType: traveler.documentType,
        blocks: traveler.blocks,
        settings: {
          ...traveler.settings,
          text: { materialsQuantityCell: "999999" }
        }
      })
    ).toMatchObject([
      {
        blockId: "document",
        code: "amountRemoved",
        field: "materialsQuantityCell"
      }
    ]);
  });

  it("takes a table row's variable only in a text printed per row", () => {
    const withText = (blockType: string, text: Record<string, string>) => ({
      ...template([]),
      blocks: po.blocks.map((block) =>
        block.type === blockType ? { ...block, text } : block
      )
    });
    expect(
      validateTemplateText(
        withText("lineItems", { qtyCell: "{line.quantity} {line.unit}" })
      )
    ).toEqual([]);
    expect(
      validateTemplateText(withText("parties", { date: "{line.quantity}" }))
    ).toMatchObject([{ code: "unknownVariable", token: "line.quantity" }]);
  });

  describe("item custom fields", () => {
    const slip = DEFAULT_TEMPLATES.packingSlip;
    const slipWith = (text: Record<string, string>) => ({
      documentType: slip.documentType,
      blocks: slip.blocks.map((block) =>
        block.type === "lineItems" ? { ...block, text } : block
      ),
      settings: slip.settings
    });
    const offered = { customFieldIds: new Set(["cf1"]) };

    it("refuses {line.custom.<unknown id>} when the offered list lacks it", () => {
      expect(
        validateTemplateText(
          slipWith({ descriptionCell: "{line.custom.cf2}" }),
          offered
        )
      ).toMatchObject([{ code: "unknownVariable", token: "line.custom.cf2" }]);
    });

    it("accepts an offered id", () => {
      expect(
        validateTemplateText(
          slipWith({ descriptionCell: "{line.custom.cf1}" }),
          offered
        )
      ).toEqual([]);
    });

    it("accepts a well-formed id when no list is offered", () => {
      expect(
        validateTemplateText(slipWith({ descriptionCell: "{line.custom.cf2}" }))
      ).toEqual([]);
    });

    // Field ids are base58 from `id()`, with capitals; older ones are `cf_…`.
    it.each(["VCE7bU3N3hmDy3QSZF1hs8", "cf_2kQ9xLmPq"])(
      "accepts a real field id (%s) the company offers",
      (id) => {
        expect(
          validateTemplateText(
            slipWith({ descriptionCell: `{line.custom.${id}}` }),
            { customFieldIds: new Set([id]) }
          )
        ).toEqual([]);
        expect(
          validateTemplateText(
            slipWith({ descriptionCell: `{line.custom.${id}}` })
          )
        ).toEqual([]);
      }
    );

    it("takes {line.custom.*} only in a packing slip line, {item.custom.*} only on a label", () => {
      expect(
        validateTemplateText(template([field("{line.custom.cf1}")]), offered)
      ).toMatchObject([{ code: "unknownVariable" }]);
      expect(
        validateTemplateText(
          slipWith({ descriptionCell: "{item.custom.cf1}" }),
          offered
        )
      ).toMatchObject([{ code: "unknownVariable" }]);
      const label = DEFAULT_TEMPLATES.trackingLabel;
      expect(
        validateTemplateText(
          {
            documentType: label.documentType,
            blocks: [...label.blocks, field("{item.custom.cf1}")],
            settings: label.settings
          },
          offered
        )
      ).toEqual([]);
    });
  });

  it("refuses a variable the document type does not offer", () => {
    expect(validateTemplateText(template([field("{order.totl}")]))).toEqual([
      {
        blockId: "f1",
        field: "value",
        code: "unknownVariable",
        token: "order.totl",
        message: "Field › Value: unknown variable {order.totl}"
      }
    ]);
  });

  it("refuses a text key the catalog does not have", () => {
    const block = { ...field("x"), text: { madeUp: "Hi" } };
    expect(validateTemplateText(template([block]))).toEqual([
      {
        blockId: "f1",
        field: "madeUp",
        code: "unknownText",
        message: "Field › madeUp: unknown text"
      }
    ]);
  });

  it("refuses hiding a key the block cannot hide", () => {
    const block = { ...field("x"), hidden: ["madeUp"] };
    expect(
      validateTemplateText(template([block])).map((p) => p.message)
    ).toEqual(["Field › madeUp: cannot be hidden"]);
  });

  it("accepts a changed text and a hidden field from the catalog", () => {
    const parties = po.blocks.find((b) => b.type === "parties")!;
    const changed = {
      ...parties,
      text: { supplierTaxId: "GST No.:" },
      hidden: ["supplierEori"]
    };
    expect(
      validateTemplateText({
        ...template([]),
        blocks: po.blocks.map((b) => (b.id === parties.id ? changed : b))
      })
    ).toEqual([]);
  });
});

describe("unknownVariables", () => {
  it("lists only the variables the list does not offer", () => {
    expect(
      unknownVariables("{company.name} {company.nope}", ["company.name"])
    ).toEqual(["company.nope"]);
  });
});
