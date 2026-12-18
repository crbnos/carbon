// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  DEFAULT_DOCUMENT_FORMATS,
  type DocumentFormats,
  type FormatOverrides,
  withFormatOverrides
} from "../utils/formats";
import { BLOCK_META } from "./blockMeta";
import { resolveTemplate } from "./defaults";
import {
  applyDocumentEdit,
  DOCUMENT_EDIT_TYPES,
  type DocumentEdit,
  diffDocumentEdit,
  documentEditSchema,
  documentEditTemplateType,
  editLockedTokens,
  editToPrint,
  isEmptyDocumentEdit,
  isFigureProblem,
  printedNotes,
  validateDocumentEdit,
  withoutLockedValues
} from "./edit";
import {
  type DocumentBlock,
  type DocumentTemplate,
  toDocumentTemplate
} from "./schema";

/** The company template: "Supplier" renamed, "EORI:" hidden. */
function companyTemplate(): DocumentTemplate {
  const template = resolveTemplate("purchaseOrder", null);
  return {
    ...template,
    blocks: template.blocks.map((block) =>
      block.id === "parties"
        ? { ...block, text: { supplier: "Vendor" }, hidden: ["supplierEori"] }
        : block
    )
  };
}

const block = (template: DocumentTemplate, id: string) =>
  template.blocks.find((b) => b.id === id);

describe("applyDocumentEdit", () => {
  it("hides a block, changes the hidden list and sets the document title", () => {
    const printed = applyDocumentEdit(companyTemplate(), {
      blocks: {
        notes: { visible: false },
        parties: { hide: ["supplierVat"], show: ["supplierEori"] }
      },
      settings: { text: { title: "Purchase Order (copy)" } }
    });
    expect(block(printed, "notes")?.visible).toBe(false);
    expect(block(printed, "parties")?.hidden).toEqual(["supplierVat"]);
    expect(printed.settings.text).toEqual({ title: "Purchase Order (copy)" });
  });

  it("follows what the template hides later, keeping the document's own", () => {
    const base = companyTemplate();
    const edit = diffDocumentEdit("purchaseOrder", base, {
      ...base,
      blocks: base.blocks.map((b) =>
        b.id === "parties"
          ? { ...b, hidden: ["supplierEori", "supplierVat"] }
          : b
      )
    });
    const later = {
      ...base,
      blocks: base.blocks.map((b) =>
        b.id === "parties" ? { ...b, hidden: ["supplierEori", "date"] } : b
      )
    };
    expect(block(applyDocumentEdit(later, edit), "parties")?.hidden).toEqual([
      "supplierEori",
      "date",
      "supplierVat"
    ]);
  });

  it("returns the template unchanged without an edit", () => {
    const template = companyTemplate();
    expect(applyDocumentEdit(template, null)).toBe(template);
  });

  // Edits saved before sections could be added or moved carry no order, no
  // added blocks and no header parts: they must print as they always did.
  it.each(
    DOCUMENT_EDIT_TYPES.filter(
      (type) => type !== "productionRecord" && type !== "rentalAgreementInvoice"
    )
  )(
    "prints a %s edit saved without a layout in the template's order, changing only what it hid",
    (type) => {
      const template = resolveTemplate(documentEditTemplateType(type), null);
      const hidden = template.blocks.find(
        (b) => b.type !== "header" && BLOCK_META[b.type].hideable && b.visible
      )!;
      const printed = applyDocumentEdit(template, {
        blocks: { [hidden.id]: { visible: false } },
        settings: { text: { title: "Copy" } }
      });

      expect(ids(printed.blocks)).toEqual(ids(template.blocks));
      expect(printed.blocks.filter((b) => b.id !== hidden.id)).toEqual(
        template.blocks.filter((b) => b.id !== hidden.id)
      );
      expect(block(printed, hidden.id)).toMatchObject({
        ...hidden,
        visible: false
      });
      expect(printed.settings.headerOptions).toBeUndefined();
    }
  );
});

describe("documentEditTemplateType", () => {
  it("prints a rental agreement's invoice edit with the sales invoice template", () => {
    expect(documentEditTemplateType("rentalAgreementInvoice")).toBe(
      "salesInvoice"
    );
  });

  it.each(
    DOCUMENT_EDIT_TYPES.filter((type) => type !== "rentalAgreementInvoice")
  )("prints a %s edit with its own template", (type) => {
    expect(documentEditTemplateType(type)).toBe(type);
  });
});

// Each invoice an agreement drafts has its own dates: a saved one would print on every invoice.
describe("an agreement's invoice edit", () => {
  const dates = {
    blocks: {},
    settings: {
      valueEdits: {
        document: {
          "invoice.dateIssued": "Nov 1, 2026",
          "invoice.dateDue": "On receipt",
          "invoice.customerReference": "PO 77"
        }
      }
    }
  };

  it("cannot change the Issue Date or Due Date, which one invoice's edit can", () => {
    const fixed = ["invoice.dateIssued", "invoice.dateDue"];
    expect(
      fixed.map((t) => editLockedTokens("rentalAgreementInvoice").has(t))
    ).toEqual([true, true]);
    expect(fixed.map((t) => editLockedTokens("salesInvoice").has(t))).toEqual([
      false,
      false
    ]);
    expect(
      editLockedTokens("rentalAgreementInvoice").has("invoice.total")
    ).toBe(true);
  });

  it("refuses a saved Issue Date or Due Date", () => {
    const template = resolveTemplate("salesInvoice", null);
    expect(
      validateDocumentEdit("rentalAgreementInvoice", template, dates).map(
        (p) => [p.code, p.field]
      )
    ).toEqual([
      ["valueLocked", "invoice.dateIssued"],
      ["valueLocked", "invoice.dateDue"]
    ]);
    expect(validateDocumentEdit("salesInvoice", template, dates)).toEqual([]);
  });

  it("drops a stored Issue Date or Due Date when read", () => {
    expect(
      withoutLockedValues("rentalAgreementInvoice", dates).settings.valueEdits
    ).toEqual({
      document: { "invoice.customerReference": "PO 77" },
      rows: {}
    });
  });
});

const addedBlock: DocumentBlock = {
  id: "added",
  type: "richText",
  visible: true,
  content: { type: "doc", content: [] }
};

const ids = (blocks: { id: string }[]) => blocks.map((b) => b.id);

describe("a document's own layout", () => {
  const template = resolveTemplate("purchaseOrder", null);
  const templateIds = ids(template.blocks);
  const printedIds = (settings: DocumentEdit["settings"]) =>
    ids(applyDocumentEdit(template, { blocks: {}, settings }).blocks);

  // An order saved before the template gained a block must not drop that block.
  it("puts a block the template gained later after its template neighbour", () => {
    const printed = printedIds({
      order: [
        "watermark",
        "header",
        "parties",
        "lineItems",
        "summary",
        "notes",
        "approval"
      ]
    });
    expect(printed[printed.indexOf("summary") + 1]).toBe("terms");
    expect(printed).toEqual([
      "header",
      "watermark",
      "parties",
      "lineItems",
      "summary",
      "terms",
      "notes",
      "approval"
    ]);
  });

  it("keeps the Summary after the Line Items whatever the order", () => {
    const order = [
      ...templateIds.filter((id) => id !== "lineItems"),
      "lineItems"
    ];
    expect(order.indexOf("summary")).toBeLessThan(order.indexOf("lineItems"));
    expect(printedIds({ order })).toEqual([
      "header",
      "watermark",
      "parties",
      "notes",
      "terms",
      "approval",
      "lineItems",
      "summary"
    ]);
  });
});

describe("a production record's fixed blocks", () => {
  const record = resolveTemplate("productionRecord", null);

  it("prints Identification right after the header whatever the order", () => {
    const order = [
      "header",
      "recordSignOff",
      "recordMaterials",
      "recordSteps",
      "recordScrap",
      "recordOutput",
      "recordPurchases",
      "recordIdentification"
    ];
    expect(
      ids(applyDocumentEdit(record, { blocks: {}, settings: { order } }).blocks)
    ).toEqual([
      "header",
      "recordIdentification",
      "recordSignOff",
      "recordMaterials",
      "recordSteps",
      "recordScrap",
      "recordOutput",
      "recordPurchases"
    ]);
  });

  // The preview prints a draft no save check has seen.
  it("prints a block that must print even when the edit hides it", () => {
    const printed = applyDocumentEdit(record, {
      blocks: {
        recordSignOff: { visible: false },
        recordScrap: { visible: false }
      },
      settings: {}
    });
    expect([
      block(printed, "recordSignOff")?.visible,
      block(printed, "recordScrap")?.visible
    ]).toEqual([true, false]);
  });
});

describe("diffDocumentEdit", () => {
  it("keeps only the words, toggles and blocks that differ", () => {
    const base = companyTemplate();
    const edited = {
      ...base,
      blocks: base.blocks.map((b) =>
        b.id === "parties"
          ? {
              ...b,
              // "Vendor" is the template's word, so it is no change.
              text: { supplier: "Vendor", supplierTaxId: "GST No.:" },
              hidden: ["supplierEori", "supplierVat"]
            }
          : b.id === "notes"
            ? { ...b, visible: false }
            : b
      )
    };
    expect(diffDocumentEdit("purchaseOrder", base, edited)).toEqual({
      blocks: {
        parties: {
          text: { supplierTaxId: "GST No.:" },
          hide: ["supplierVat"]
        },
        notes: { visible: false }
      },
      settings: {}
    });
  });

  it("prints what the editor showed once applied to the template", () => {
    const base = companyTemplate();
    const edited = {
      ...base,
      blocks: base.blocks.map((b) =>
        b.id === "parties"
          ? { ...b, text: { supplier: "Seller" }, hidden: [] }
          : b
      ),
      settings: { ...base.settings, text: { title: "Order" } }
    };
    const printed = applyDocumentEdit(
      base,
      diffDocumentEdit("purchaseOrder", base, edited)
    );
    expect(block(printed, "parties")).toMatchObject({
      text: { supplier: "Seller" },
      hidden: []
    });
    expect(printed.settings.text).toEqual({ title: "Order" });
  });

  it("keeps the header parts the draft sets", () => {
    const base = resolveTemplate("purchaseOrder", null);
    expect(
      diffDocumentEdit("purchaseOrder", base, {
        ...base,
        settings: {
          ...base.settings,
          headerOptions: { showCompanyDetails: false }
        }
      }).settings.headerOptions
    ).toEqual({ showCompanyDetails: false });
  });

  it("prints the editor's layout once applied to the template", () => {
    // A template with no watermark: the editor's rail starts at the header.
    const base = resolveTemplate("productionRecord", null);
    const output = base.blocks.find((b) => b.id === "recordOutput")!;
    const blocks = [
      ...base.blocks
        .filter((b) => b !== output)
        .flatMap((b) => (b.id === "recordMaterials" ? [output, b] : [b])),
      addedBlock
    ];
    const edit = diffDocumentEdit("productionRecord", base, {
      ...base,
      blocks
    });
    expect(ids(applyDocumentEdit(base, edit).blocks)).toEqual(ids(blocks));
  });
});

describe("the language and formats of one document", () => {
  const company = DEFAULT_DOCUMENT_FORMATS;
  const base = companyTemplate();
  const template: DocumentTemplate = {
    ...base,
    settings: { ...base.settings, formats: { dateFormat: "dd/MM/yyyy" } }
  };
  const withFormats = (formats: FormatOverrides): DocumentTemplate => ({
    ...template,
    settings: { ...template.settings, formats }
  });
  const printedFormats = (
    edited: DocumentTemplate,
    from: DocumentFormats = company
  ) => {
    const edit = diffDocumentEdit("purchaseOrder", template, edited);
    const printed = applyDocumentEdit(template, edit);
    return withFormatOverrides(from, printed.settings.formats);
  };

  it("prints the document's, else the template's, else the company's", () => {
    expect(
      printedFormats(
        withFormats({ dateFormat: "dd/MM/yyyy", numberFormat: "1 234,56" })
      )
    ).toEqual({
      language: "en",
      dateFormat: "dd/MM/yyyy",
      numberFormat: "1 234,56"
    });
  });

  it("keeps only what differs from the template, so the rest follows later changes", () => {
    const edited = withFormats({ dateFormat: "dd/MM/yyyy", language: "de" });
    const edit = diffDocumentEdit("purchaseOrder", template, edited);
    expect(edit.settings.formats).toEqual({ language: "de" });

    const later = withFormats({ dateFormat: "yyyy-MM-dd" });
    const printed = applyDocumentEdit(later, edit).settings.formats;
    expect(
      withFormatOverrides({ ...company, numberFormat: "1.234,56" }, printed)
    ).toEqual({
      language: "de",
      dateFormat: "yyyy-MM-dd",
      numberFormat: "1.234,56"
    });
  });

  it("keeps a choice equal to the company's, so a company change leaves it", () => {
    const edited = withFormats({
      dateFormat: "dd/MM/yyyy",
      numberFormat: company.numberFormat
    });
    expect(
      printedFormats(edited, { ...company, numberFormat: "1.234,56" })
        .numberFormat
    ).toBe("1,234.56");
  });

  it("saves nothing when the document follows its template", () => {
    const edited = withFormats({
      dateFormat: "dd/MM/yyyy",
      language: undefined
    });
    expect(
      isEmptyDocumentEdit(diffDocumentEdit("purchaseOrder", template, edited))
    ).toBe(true);
  });

  it("refuses a format that does not exist", () => {
    expect(
      documentEditSchema.safeParse({
        blocks: {},
        settings: { formats: { dateFormat: "MM-dd" } }
      }).success
    ).toBe(false);
  });
});

describe("validateDocumentEdit", () => {
  const template = resolveTemplate("purchaseOrder", {
    ...toDocumentTemplate(null, "purchaseOrder"),
    blocks: [
      {
        id: "words",
        type: "richText",
        visible: true,
        content: { type: "doc", content: [{ type: "text", text: "{gone.x}" }] }
      }
    ]
  });

  it("reports what the edit itself got wrong", () => {
    const edit = {
      blocks: { lineItems: { text: { qtyCell: "999" } } },
      settings: { text: { title: "{gone.y}" } }
    };
    expect(
      validateDocumentEdit("purchaseOrder", template, edit).map((p) => p.field)
    ).toEqual(expect.arrayContaining(["qtyCell", "title"]));
  });

  it("always reports a locked value", () => {
    const edit = {
      blocks: {},
      settings: { valueEdits: { document: { "order.total": "$1" } } }
    };
    const problems = validateDocumentEdit("purchaseOrder", template, edit);
    expect(problems).toMatchObject([{ code: "valueLocked" }]);
    expect(problems.every(isFigureProblem)).toBe(true);
  });

  // The editor hides the switch, but a hand-made save must not drop the sign-off.
  it("refuses hiding a block that must print, and still hides one that may", () => {
    const record = resolveTemplate("productionRecord", null);
    const edit = {
      blocks: {
        recordIdentification: { visible: false },
        recordSignOff: { visible: false },
        recordScrap: { visible: false }
      },
      settings: {}
    };
    expect(validateDocumentEdit("productionRecord", record, edit)).toEqual([
      {
        blockId: "recordIdentification",
        field: "visible",
        code: "notHideable",
        message: "Identification: cannot be hidden"
      },
      {
        blockId: "recordSignOff",
        field: "visible",
        code: "notHideable",
        message: "Sign-off: cannot be hidden"
      }
    ]);
  });

  // The editor offers only extension blocks; a crafted save must not add a second record table.
  it("refuses an added block of a built-in type", () => {
    const record = resolveTemplate("productionRecord", null);
    const edit = {
      blocks: {},
      settings: {
        added: [
          { id: "x", type: "recordMaterials", visible: true } as DocumentBlock
        ]
      }
    };
    expect(
      validateDocumentEdit("productionRecord", record, edit)
    ).toMatchObject([{ code: "invalidLayout", blockId: "x", field: "added" }]);
  });

  it("refuses an added block whose id the document already has", () => {
    const template = resolveTemplate("purchaseOrder", null);
    const added = (...blockIds: string[]) => ({
      blocks: {},
      settings: { added: blockIds.map((id) => ({ ...addedBlock, id })) }
    });
    expect(
      validateDocumentEdit("purchaseOrder", template, added("notes"))
    ).toMatchObject([{ code: "invalidLayout", blockId: "notes" }]);
    expect(
      validateDocumentEdit("purchaseOrder", template, added("twin", "twin"))
    ).toMatchObject([{ code: "invalidLayout", blockId: "twin" }]);
  });

  it("reports an unknown variable in an added block", () => {
    const edit = {
      blocks: {},
      settings: {
        added: [
          { id: "f", type: "field", visible: true, value: "{nope}" } as const
        ]
      }
    };
    expect(validateDocumentEdit("purchaseOrder", template, edit)).toMatchObject(
      [{ blockId: "f", code: "unknownVariable" }]
    );
  });
});

describe("editToPrint", () => {
  const template = resolveTemplate("purchaseOrder", null);
  const saved = { blocks: {}, settings: { text: { title: "Saved words" } } };
  const print = (args: {
    locked?: boolean;
    isDownload?: boolean;
    draft: Parameters<typeof editToPrint>[0]["draft"];
  }) =>
    editToPrint({
      documentType: "purchaseOrder",
      locked: false,
      isDownload: false,
      readSaved: async () => saved,
      readTemplate: async () => template,
      ...args
    });
  const typedTotal = {
    blocks: template.blocks.map((block) =>
      block.type === "summary"
        ? { ...block, text: { totalValue: "$1" } }
        : block
    ),
    settings: template.settings
  };
  // Not a figure: a save refuses it, a preview shows it.
  const unknownVariable = {
    blocks: template.blocks,
    settings: { ...template.settings, text: { title: "{nope}" } }
  };

  it("ignores a posted display choice on a locked record", async () => {
    const result = await print({
      locked: true,
      draft: { ...template, partNumberDisplay: "Theirs Only" }
    });
    expect(result).toEqual({ edit: saved });
  });

  it("refuses a draft that takes a figure out, in a preview and a download", async () => {
    for (const isDownload of [false, true]) {
      expect(await print({ isDownload, draft: typedTotal })).toMatchObject({
        refused: expect.stringContaining("must stay")
      });
    }
  });

  it("refuses what a save would only on a download", async () => {
    expect(await print({ draft: unknownVariable })).toHaveProperty("edit");
    expect(
      await print({ isDownload: true, draft: unknownVariable })
    ).toMatchObject({ refused: expect.stringContaining("{nope}") });
  });

  it("refuses a draft it could not read on an open record", async () => {
    expect(await print({ draft: null })).toEqual({
      refused: "Invalid document"
    });
  });
});

describe("withoutLockedValues", () => {
  it("drops a stored value for a variable that is locked", () => {
    const edit = withoutLockedValues("purchaseOrder", {
      blocks: {},
      settings: {
        valueEdits: {
          document: { "order.total": "$1", "order.date": "Soon" },
          rows: { "line:a": { "line.total": "$1", "line.details": "Bus" } }
        }
      }
    });
    expect(edit.settings.valueEdits).toEqual({
      document: { "order.date": "Soon" },
      rows: { "line:a": { "line.details": "Bus" } }
    });
  });
});

describe("unsaved notes", () => {
  const template = resolveTemplate("purchaseOrder", null);
  const notesBlock = (blocks: typeof template.blocks) =>
    blocks.find((block) => block.type === "notes")!;
  const typed = { type: "doc", content: [] };

  it("print in place of the record's, even when emptied", () => {
    const printed = applyDocumentEdit(template, {
      blocks: {},
      settings: {},
      notes: typed
    });
    expect(printedNotes(notesBlock(printed.blocks), { old: true })).toEqual(
      typed
    );
    const cleared = applyDocumentEdit(template, {
      blocks: {},
      settings: {},
      notes: null
    });
    expect(printedNotes(notesBlock(cleared.blocks), { old: true })).toBeNull();
  });

  it("leave the record's notes when the draft has none", () => {
    const printed = applyDocumentEdit(template, { blocks: {}, settings: {} });
    expect(printedNotes(notesBlock(printed.blocks), { old: true })).toEqual({
      old: true
    });
  });
});

describe("a custom block's own content on one document", () => {
  const template = resolveTemplate("purchaseOrder", {
    ...toDocumentTemplate(null, "purchaseOrder"),
    blocks: [
      {
        id: "cf",
        type: "customField",
        visible: true,
        fieldId: "f1",
        label: "Project"
      },
      {
        id: "kv",
        type: "keyValue",
        visible: true,
        title: "Shipping",
        rows: [{ label: "Carrier", value: "Ground" }]
      },
      {
        id: "rt",
        type: "richText",
        visible: true,
        content: { type: "doc", content: [] }
      }
    ]
  });
  const editBlocks = (patch: Record<string, object>) => ({
    ...template,
    blocks: template.blocks.map((b) =>
      patch[b.id] ? ({ ...b, ...patch[b.id] } as typeof b) : b
    )
  });

  it("keeps only the changed label, value and rows, and prints them", () => {
    const edited = editBlocks({
      cf: { label: "Job", value: "Line 4" },
      kv: { rows: [{ label: "Carrier", value: "Air" }] }
    });
    const edit = diffDocumentEdit("purchaseOrder", template, edited);
    expect(edit.blocks).toEqual({
      cf: { label: "Job", value: "Line 4" },
      kv: { rows: [{ label: "Carrier", value: "Air" }] }
    });
    const printed = applyDocumentEdit(template, edit);
    expect(block(printed, "cf")).toMatchObject({
      label: "Job",
      value: "Line 4"
    });
    expect(block(printed, "kv")).toMatchObject({
      title: "Shipping",
      rows: [{ label: "Carrier", value: "Air" }]
    });
  });

  it("leaves no key when the content is typed back to the template's", () => {
    const edited = editBlocks({ cf: { label: "Project", value: undefined } });
    expect(
      isEmptyDocumentEdit(diffDocumentEdit("purchaseOrder", template, edited))
    ).toBe(true);
  });

  it("drops a custom field's own value from a stored template", () => {
    const stored = toDocumentTemplate(
      {
        blocks: [
          {
            id: "cf",
            type: "customField",
            visible: true,
            fieldId: "f1",
            label: "Project",
            value: "Typed on the template"
          }
        ]
      },
      "purchaseOrder"
    );
    expect(stored?.blocks).toEqual([
      {
        id: "cf",
        type: "customField",
        visible: true,
        fieldId: "f1",
        label: "Project"
      }
    ]);
  });

  it("leaves a format it does not know out of a stored template, so it follows the company", () => {
    const formatsOf = (formats: unknown) =>
      toDocumentTemplate({ blocks: [], settings: { formats } }, "purchaseOrder")
        ?.settings.formats;
    expect(formatsOf({ dateFormat: "d/M/yy", language: "de" })).toEqual({
      language: "de"
    });
    expect(formatsOf({ numberFormat: "1.234" })).toBeUndefined();
  });

  it("reports an unknown variable in an edited row, not the template's", () => {
    const templateRow = { label: "Broken", value: "{gone.y}" };
    const withBadRow = editBlocks({
      kv: { rows: [{ label: "Carrier", value: "Ground" }, templateRow] }
    });
    const edit = {
      blocks: {
        kv: { rows: [{ label: "Carrier", value: "{gone.x}" }, templateRow] }
      },
      settings: {}
    };
    expect(
      validateDocumentEdit("purchaseOrder", withBadRow, edit).map(
        (p) => p.field
      )
    ).toEqual(["rows.0.value"]);
  });
});
