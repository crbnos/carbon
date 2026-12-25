// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { renderToBuffer } from "@react-pdf/renderer";
import { createElement, type ReactElement } from "react";
import { extractText, getDocumentProxy } from "unpdf";
import { describe, expect, it } from "vitest";
import {
  allMergeFields,
  applyDocumentEdit,
  collectValues,
  type DocumentTemplateType,
  getTextEntries,
  isEditableValue,
  resolveTemplate
} from "../template";
import {
  DEFAULT_DOCUMENT_FORMATS,
  type DocumentFormats
} from "../utils/formats";
import { DOCUMENT_PDFS } from "./preview-documents";
import { SAMPLE_SIGNATURE } from "./purchaseOrder.samples";

const documentTypes = Object.keys(DOCUMENT_PDFS) as DocumentTemplateType[];

const US_DATE = /[A-Z][a-z]{2}\s\d{1,2},\s\d{4}|\d{4}-\d\d-\d\d/g;
const US_AMOUNT = /\d,\d{3}\.\d{2}|\d\.\d{2}(?![\d.])/g;

describe("DOCUMENT_PDFS", () => {
  // Every word a document prints, so a refactor that loses a value, changes a
  // format or moves a label fails here. Update the snapshot only for a change
  // to what a document should print.
  it.each(documentTypes)(
    "prints the %s sample",
    async (documentType) => {
      const { Component, sample } = DOCUMENT_PDFS[documentType];
      const pdf = await renderToBuffer(
        createElement(Component, {
          formats: DEFAULT_DOCUMENT_FORMATS,
          ...sample
        }) as ReactElement
      );
      const { text } = await extractText(new Uint8Array(pdf));
      expect(text).toMatchSnapshot();
    },
    30000
  );

  // A date or an amount a document formats by itself would stay in US form. The
  // production record's and the service estimate's values arrive as text; their
  // renderers format them. A tracking label does not use the formats.
  it.each(
    documentTypes.filter(
      (type) =>
        type !== "productionRecord" &&
        type !== "serviceJobEstimate" &&
        type !== "trackingLabel"
    )
  )(
    "prints every date, amount and quantity of the %s in the given formats",
    async (documentType) => {
      const formats: DocumentFormats = {
        language: "de",
        dateFormat: "dd.MM.yyyy",
        numberFormat: "1.234,56"
      };
      const halves = withHalfQuantities(DOCUMENT_PDFS[documentType].sample);
      const before = await printed(documentType, halves);
      const after = await printed(documentType, { ...halves, formats });
      expect(after.match(US_DATE) ?? []).toEqual([]);
      expect(after.match(/\d\d\.\d\d\.\d{4}/g) ?? []).toHaveLength(
        before.match(US_DATE)?.length ?? 0
      );
      expect(after.match(US_AMOUNT) ?? []).toEqual([]);
      expect(after.match(/\b2\.5\b/g) ?? []).toEqual([]);
      expect(after.match(/\b2,5\b/g) ?? []).toHaveLength(
        before.match(/\b2\.5\b/g)?.length ?? 0
      );
    },
    60000
  );

  /** The sample with every quantity 2.5, the shortest number that shows its decimal sign. */
  function withHalfQuantities(sample: object): Record<string, unknown> {
    const halve = (key: string, value: unknown): unknown => {
      if (Array.isArray(value)) return value.map((item) => halve(key, item));
      if (value !== null && typeof value === "object") {
        return Object.fromEntries(
          Object.entries(value).map(([name, item]) => [name, halve(name, item)])
        );
      }
      return typeof value === "number" && /quantity/i.test(key) ? 2.5 : value;
    };
    return halve("", sample) as Record<string, unknown>;
  }

  /** Everything a document prints, with the given props on top of its sample. */
  async function printed(
    documentType: DocumentTemplateType,
    props: Record<string, unknown> = {}
  ) {
    const { Component, sample } = DOCUMENT_PDFS[documentType];
    const pdf = await renderToBuffer(
      createElement(Component, {
        formats: DEFAULT_DOCUMENT_FORMATS,
        ...sample,
        ...props
      }) as ReactElement
    );
    const { text } = await extractText(new Uint8Array(pdf));
    return text.join(" ");
  }

  const pageDocuments = documentTypes.filter(
    (documentType) => documentType !== "trackingLabel"
  );

  /** Empty notes, so the Notes block prints its "None" word. */
  const withoutNotes = (sample: any, owner: string) => ({
    [owner]: { ...sample[owner], externalNotes: {} }
  });

  /**
   * What makes each document print the tables and texts its sample leaves out.
   * A list holds one prop set per variant, for texts that exclude each other.
   */
  const everyTable: Partial<
    Record<
      DocumentTemplateType,
      (sample: any) => Record<string, unknown> | Record<string, unknown>[]
    >
  > = {
    // A delivery ticket prints its units instead of the shipment's lines, which
    // the plain slip's table already covers below. A contract delivery prints
    // as a Receiving Report, with the contract number.
    packingSlip: () => {
      const rentalUnits = [
        {
          id: "unit-1",
          name: "Flight unit",
          assetReadableId: "FU-1",
          serialNumber: "SN-9",
          quantity: 3,
          unitOfMeasure: "EA"
        }
      ];
      return [
        { documentType: "deliveryTicket", rentalUnits },
        {
          documentType: "receivingReport",
          customerReference: "CONTRACT-1",
          rentalUnits
        }
      ];
    },
    // The samples print a row per tax component; without codes, the single
    // tax row prints instead. An invoice for two orders prints the plural.
    salesInvoice: (sample) => ({
      taxSummary: [],
      salesOrderIds: ["SO-001042", "SO-001043"],
      ...withoutNotes(sample, "salesInvoice")
    }),
    salesOrder: (sample) => ({
      taxCodes: [],
      ...withoutNotes(sample, "salesOrder")
    }),
    purchaseOrder: (sample) => withoutNotes(sample, "purchaseOrder"),
    purchaseReturnOrder: (sample) =>
      withoutNotes(sample, "purchaseReturnOrder"),
    salesReturnOrder: (sample) => withoutNotes(sample, "salesReturnOrder"),
    // A line with two quantities prints the Tax & Fees column instead of the
    // summary, so it is a variant of its own.
    quote: (sample) => [
      {
        taxCodes: [],
        ...withoutNotes(sample, "quote"),
        quoteLines: sample.quoteLines.map((line: any, index: number) =>
          index === 0
            ? {
                ...line,
                additionalCharges: {
                  freight: {
                    description: "Crating",
                    amounts: { [line.quantity[0]]: 5 }
                  }
                }
              }
            : line
        )
      },
      {
        quoteLines: sample.quoteLines.map((line: any, index: number) =>
          index === 0 ? { ...line, quantity: [10, 25] } : line
        ),
        quoteLinePrices: [
          ...sample.quoteLinePrices,
          {
            quoteLineId: "line-1",
            quantity: 25,
            convertedUnitPrice: 22,
            convertedNetExtendedPrice: 550,
            convertedShippingCost: 0,
            leadTime: 14
          }
        ]
      }
    ],
    // A service, a sales order line with no readable order, and an inventory
    // job each print a word the others do not.
    jobTraveler: (sample) => [
      {
        includeMaterials: true,
        materials: [
          {
            id: "material-1",
            itemReadableId: "BOLT-9",
            description: "Bolt",
            quantity: 4,
            unitOfMeasureCode: "EA"
          }
        ],
        jobOperations: sample.jobOperations.map(
          (operation: any, index: number) =>
            index === 0
              ? {
                  ...operation,
                  jobOperationStep: [
                    { id: "step-1", sortOrder: 1, name: "Check torque" }
                  ]
                }
              : operation
        )
      },
      {
        item: { ...sample.item, type: "Service" },
        job: { ...sample.job, salesOrderReadableId: null }
      },
      {
        job: {
          ...sample.job,
          salesOrderId: null,
          salesOrderLineId: null,
          salesOrderReadableId: null
        }
      }
    ],
    // Empty tables, a one-day job and a Superseded version print words the
    // sample leaves out; an unknown replacement prints the short notice.
    productionRecord: (sample) => [
      {
        superseded: { version: 3, date: "2026-12-01" },
        identification: { ...sample.identification, durationDays: 1 },
        tables: Object.fromEntries(
          Object.entries(sample.tables).map(([key, table]: [string, any]) => [
            key,
            { ...table, rows: [] }
          ])
        )
      },
      { superseded: { version: null, date: null } }
    ],
    // The sample's unit has a labor warranty and no parts warranty.
    serviceJobEstimate: (sample) => ({
      estimate: {
        ...sample.estimate,
        laborWarranty: null,
        partsWarranty: "Jun 30, 2027"
      }
    }),
    // Neither the initiator nor the inspector is a known user.
    issue: (sample) => ({
      nonConformance: { ...sample.nonConformance, createdBy: null },
      jobOperationStepRecords: [
        {
          name: "Check finish",
          operationId: "operation-1",
          nonConformanceActionId: sample.actionTasks[0].id,
          jobOperationStepRecord: [
            {
              id: "record-1",
              booleanValue: true,
              createdBy: "user-2",
              createdAt: "2026-06-01T00:00:00Z"
            }
          ]
        }
      ]
    })
  };
  const variantsWithEveryTable = (documentType: DocumentTemplateType) => {
    const props = everyTable[documentType]?.(
      DOCUMENT_PDFS[documentType].sample
    );
    return props === undefined ? [] : Array.isArray(props) ? props : [props];
  };
  const propsWithEveryTable = (documentType: DocumentTemplateType) =>
    variantsWithEveryTable(documentType)[0] ?? {};

  /** The template with whatever option a table prints behind switched on. */
  function templateWithEveryTable(documentType: DocumentTemplateType) {
    const template = resolveTemplate(documentType, null);
    return {
      ...template,
      blocks: template.blocks.map((block) =>
        block.type === "operations"
          ? { ...block, showWorkInstructions: true }
          : block
      )
    };
  }

  // The production record prints every value from code: it has none to change.
  const valueDocuments = pageDocuments.filter((documentType) =>
    allMergeFields(documentType).some(isEditableValue)
  );

  // Deleting a driver's `values.document` or any table's `values.row` fails here.
  it.each(valueDocuments)(
    "prints the %s values one document changed, in every table",
    async (documentType) => {
      const editable = new Set(
        allMergeFields(documentType)
          .filter(isEditableValue)
          .map((field) => field.token)
      );
      const template = templateWithEveryTable(documentType);
      const catalogRows = new Set(
        ["document" as const, ...template.blocks.map((block) => block.type)]
          .flatMap((type) => getTextEntries(documentType, type))
          .flatMap((entry) => (entry.row ? [entry.row] : []))
      );
      const printedRows = new Set<string>();

      for (const props of [{}, propsWithEveryTable(documentType)]) {
        const { collector, collected } = collectValues();
        const original = await printed(documentType, {
          ...props,
          template,
          valueCollector: collector
        });
        const prints = (value: string | undefined) =>
          Boolean(value && value.length > 2 && original.includes(value));
        const documentToken = Object.keys(collected.document).find(
          (token) => editable.has(token) && prints(collected.document[token])
        );
        expect(
          editable.has(documentToken ?? ""),
          `no editable ${documentType} value prints`
        ).toBe(true);
        for (const row of collected.rows) printedRows.add(row.prefix);

        // Every row: one table can print from two places (an issue's associations).
        const rowEdits = collected.rows.flatMap((row, index) => {
          const token = Object.keys(row.values).find(
            (candidate) =>
              editable.has(candidate) && prints(row.values[candidate])
          );
          return token
            ? [{ key: row.key, token, marker: `Z${row.prefix}${index}Z` }]
            : [];
        });
        const words = await printed(documentType, {
          ...props,
          template: {
            ...template,
            settings: {
              ...template.settings,
              valueEdits: {
                document: { [documentToken as string]: "Zdocument" },
                rows: Object.fromEntries(
                  rowEdits.map(({ key, token, marker }) => [
                    key,
                    { [token]: marker }
                  ])
                )
              }
            }
          }
        });
        const page = words.replace(/\s+/g, "");
        expect(page).toContain("Zdocument");
        for (const { marker } of rowEdits) expect(page).toContain(marker);
      }

      for (const prefix of catalogRows) {
        expect([...printedRows], `no ${prefix} row printed`).toContain(prefix);
      }
    },
    60000
  );

  // Every text gets a word of its own, and each must print. A block that prints a
  // literal instead shows up in this list, whatever the text's role. What the list
  // holds today needs data no sample has: read it before updating it.
  it.each(pageDocuments)(
    "prints every text of the %s catalog it reaches",
    async (documentType) => {
      const template = templateWithEveryTable(documentType);
      let next = 0;
      const marked = (entries: readonly { key: string }[]) =>
        Object.fromEntries(
          entries.map((entry) => [entry.key, `Z${next++}Z`] as const)
        );
      const marks = new Map<string, string>();
      const remember = (scope: string, text: Record<string, string>) => {
        for (const [key, marker] of Object.entries(text)) {
          marks.set(`${scope}:${key}`, marker.toLowerCase());
        }
        return text;
      };
      const words = {
        ...template,
        blocks: template.blocks.map((block) => ({
          ...block,
          text: remember(
            block.id,
            marked(getTextEntries(documentType, block.type))
          )
        })),
        settings: {
          ...template.settings,
          text: remember(
            "document",
            marked(getTextEntries(documentType, "document"))
          )
        }
      };
      const page = (
        await Promise.all(
          [{}, ...variantsWithEveryTable(documentType)].map((props) =>
            printed(documentType, { ...props, template: words })
          )
        )
      )
        .join(" ")
        .toLowerCase()
        .replace(/\s+/g, "");
      expect(
        [...marks]
          .filter(([, marker]) => !page.includes(marker))
          .map(([key]) => key)
      ).toMatchSnapshot();
    },
    60000
  );

  const documentsWithNotes = documentTypes.filter((documentType) =>
    resolveTemplate(documentType, null).blocks.some(
      (block) => block.type === "notes" && block.visible
    )
  );
  it.each(documentsWithNotes)(
    "prints the %s draft's unsaved notes",
    async (documentType) => {
      const template = applyDocumentEdit(resolveTemplate(documentType, null), {
        blocks: {},
        settings: {},
        notes: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Unsaved draft note" }]
            }
          ]
        }
      });
      expect(await printed(documentType, { template })).toContain(
        "Unsaved draft note"
      );
    },
    30000
  );

  /** A Rich Text section one document adds, printing one paragraph. */
  const addedSection = (text: string) => ({
    id: "added",
    type: "richText" as const,
    visible: true,
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }]
    }
  });

  it("prints a section one document added where its order puts it", async () => {
    const base = resolveTemplate("salesInvoice", null);
    const template = applyDocumentEdit(base, {
      blocks: {},
      settings: {
        added: [addedSection("Added before the lines")],
        order: base.blocks.flatMap((b) =>
          b.id === "lineItems" ? ["added", b.id] : [b.id]
        )
      }
    });
    const words = await printed("salesInvoice", { template });
    const at = words.indexOf("Added before the lines");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(words.indexOf("# Description Qty"));
  }, 30000);

  it("leaves out the header parts one document hides", async () => {
    const base = resolveTemplate("salesInvoice", null);
    const hidden = await printed("salesInvoice", {
      template: applyDocumentEdit(base, {
        blocks: {},
        settings: {
          text: { title: "Pro Forma" },
          headerOptions: { showCompanyDetails: false, showDocumentTitle: false }
        }
      })
    });
    expect(hidden).not.toContain("1 Industrial Way");
    expect(hidden).not.toContain("Pro Forma");
    const shown = await printed("salesInvoice", {
      template: applyDocumentEdit(base, {
        blocks: {},
        settings: { text: { title: "Pro Forma" } }
      })
    });
    expect(shown).toContain("1 Industrial Way");
    expect(shown).toContain("Pro Forma");
  }, 30000);

  it("numbers a production record's tables in its order, and not an added section", async () => {
    const base = resolveTemplate("productionRecord", null);
    const template = applyDocumentEdit(base, {
      blocks: {},
      settings: {
        added: [addedSection("Checked by QA")],
        order: [
          "header",
          "recordIdentification",
          "recordOutput",
          "recordMaterials",
          "recordSteps",
          "added",
          "recordScrap",
          "recordPurchases",
          "recordSignOff"
        ]
      }
    });
    const words = await printed("productionRecord", { template });
    for (const heading of [
      "1. Output",
      "2. Materials",
      "3. Steps",
      "4. Scrap",
      "5. Material Purchases"
    ]) {
      expect(words).toContain(heading);
    }
    const qa = words.indexOf("Checked by QA");
    expect(qa).toBeGreaterThan(words.indexOf("3. Steps"));
    expect(qa).toBeLessThan(words.indexOf("4. Scrap"));
  }, 30000);

  // One edit prints on every version of a job: no wording may drop the replacing
  // version or its date, or leave a Superseded version without its notice.
  it.each([
    [
      "reworded",
      { supersededBy: "Replaced by v.", supersededOn: "dated" },
      "Replaced by v. 3 dated 2026-12-01"
    ],
    [
      "emptied",
      { supersededBy: "", supersededOn: " " },
      "Superseded by version 3 on 2026-12-01"
    ]
  ])(
    "prints a Superseded version's number and date when its notice is %s",
    async (_, text, notice) => {
      const template = applyDocumentEdit(
        resolveTemplate("productionRecord", null),
        { blocks: { recordIdentification: { text } }, settings: {} }
      );
      const words = await printed("productionRecord", {
        template,
        superseded: { version: 3, date: "2026-12-01" }
      });
      expect(words.replace(/\s+/g, " ")).toContain(notice);
    },
    30000
  );

  it("prints the Superseded notice of an unknown replacement when its text is emptied", async () => {
    const template = applyDocumentEdit(
      resolveTemplate("productionRecord", null),
      {
        blocks: {
          recordIdentification: { text: { supersededNoticeUndated: "" } }
        },
        settings: {}
      }
    );
    const words = await printed("productionRecord", {
      template,
      superseded: { version: null, date: null }
    });
    expect(words).toContain("Superseded");
  }, 30000);

  it("prints a contract delivery as a Receiving Report", async () => {
    const words = await printed("packingSlip", {
      documentType: "receivingReport",
      customerReference: "CONTRACT-1",
      rentalUnits: [
        {
          id: "1",
          name: "CLIN 0001 Flight unit",
          assetReadableId: "FU-1",
          serialNumber: "SN-9",
          quantity: 3,
          unitOfMeasure: "EA"
        }
      ]
    });
    expect(words).toContain("Receiving Report");
    expect(words).toContain("Contract No.: CONTRACT-1");
    expect(words).not.toContain("Customer PO #");
    expect(words).toContain("3 EA");
  });

  // react-pdf lays out a text once, at its first measured width, so a title
  // squeezed by a wide logo kept one line and ran through the margin.
  it("prints nothing past the RMA's right margin beside a wide logo", async () => {
    const { Component, sample } = DOCUMENT_PDFS.salesReturnOrder;
    const pdf = await renderToBuffer(
      createElement(Component, {
        formats: DEFAULT_DOCUMENT_FORMATS,
        ...sample,
        company: { ...sample.company, logoLight: SAMPLE_SIGNATURE }
      }) as ReactElement
    );
    const page = await (await getDocumentProxy(new Uint8Array(pdf))).getPage(1);
    // Template pads the page 16pt on each side; the body's text ends there.
    const margin = page.getViewport({ scale: 1 }).width - 16;
    const { items } = await page.getTextContent();
    const pastMargin = items.flatMap((item) =>
      "str" in item && item.transform[4] + item.width > margin + 0.5
        ? [item.str]
        : []
    );
    expect(pastMargin).toEqual([]);
  });
});
