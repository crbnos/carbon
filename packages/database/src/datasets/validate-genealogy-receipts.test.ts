// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { motor } from "./data/motor/index.ts";
import type {
  Dataset,
  GenealogyInputSpec,
  ProductionRecordInputSpec,
  PurchaseOrderSpec,
  ReceiptSpec
} from "./types.ts";
import { validateDataset } from "./validate.ts";

type ReceiptLine = ReceiptSpec["lines"][number];

// A copy of motor with its genealogy receipt's lines and the genealogy inputs
// changed. Only the touched arrays are copied: the dataset holds functions
// structuredClone refuses.
function withGenealogy(
  editLine: (line: ReceiptLine) => ReceiptLine,
  editInput: (input: GenealogyInputSpec) => GenealogyInputSpec = (i) => i
): Dataset {
  const purchaseOrders: PurchaseOrderSpec[] =
    motor.purchasing.purchaseOrders.map((po) =>
      po.source === "direct" && po.receipt?.ref === "receipt:genealogy"
        ? {
            ...po,
            receipt: { ...po.receipt, lines: po.receipt.lines.map(editLine) }
          }
        : po
    );
  return {
    ...motor,
    purchasing: { ...motor.purchasing, purchaseOrders },
    production: {
      ...motor.production,
      genealogyInputs: motor.production.genealogyInputs.map(editInput)
    }
  };
}

const violationsOf = (dataset: Dataset) =>
  validateDataset(dataset).filter(
    (v) => v.includes("receipt") || v.includes("genealogyInputs")
  );

describe("genealogy inputs bought on a receipt", () => {
  it("accepts inputs minted by a Posted receipt's lots and serial units", () => {
    expect(violationsOf(withGenealogy((line) => line))).toEqual([]);
  });

  it("rejects an input whose quantity differs from the unit the receipt minted", () => {
    const violations = violationsOf(
      withGenealogy(
        (line) => line,
        (input) =>
          input.readableId === "LOT-M19-2604"
            ? { ...input, quantity: 17 }
            : input
      )
    );
    expect(violations).toEqual([
      expect.stringContaining("quantity 17 is not the 18 receipt")
    ]);
  });

  it("rejects an input naming a receipt that does not exist", () => {
    const violations = violationsOf(
      withGenealogy(
        (line) => line,
        (input) =>
          input.readableId === "LOT-M19-2604"
            ? { ...input, receipt: "receipt:missing" }
            : input
      )
    );
    expect(violations).toEqual([
      expect.stringContaining(
        'unknown purchasing receipt ref "receipt:missing"'
      )
    ]);
  });

  it("rejects an input without a receipt whose id a receipt mints", () => {
    const violations = violationsOf(
      withGenealogy(
        (line) => line,
        ({ receipt: _receipt, ...input }) => input
      )
    );
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.every((v) => v.includes("collides"))).toBe(true);
  });

  it("rejects a serial unit whose quantity is not 1", () => {
    const violations = violationsOf(
      withGenealogy((line) =>
        line.item === "ENC-INC-2048"
          ? {
              ...line,
              orderQuantity: 2,
              receivedQuantity: 2,
              units: [{ readableId: "ENC2048-SN-0021", quantity: 2 }]
            }
          : line
      )
    );
    expect(violations).toContainEqual(
      expect.stringContaining('serial unit "ENC2048-SN-0021" has quantity 2')
    );
  });

  it("rejects units that do not sum to the received quantity", () => {
    const violations = violationsOf(
      withGenealogy((line) =>
        line.item === "MAT-LAM-M19" ? { ...line, receivedQuantity: 28 } : line
      )
    );
    expect(violations).toContainEqual(
      expect.stringContaining("sum to 29, not the receivedQuantity 28")
    );
  });

  it("rejects a line that repeats a unit id", () => {
    const violations = violationsOf(
      withGenealogy((line) =>
        line.item === "MAT-LAM-M19"
          ? {
              ...line,
              units: [
                { readableId: "LOT-M19-2604", quantity: 18 },
                { readableId: "LOT-M19-2604", quantity: 11 }
              ]
            }
          : line
      )
    );
    expect(violations).toContainEqual(
      expect.stringContaining("collides with another tracked entity readableId")
    );
  });
});

describe("production record inputs bought on a receipt", () => {
  const withRecordInputs = (
    edit: (input: ProductionRecordInputSpec) => ProductionRecordInputSpec
  ): Dataset => ({
    ...motor,
    production: {
      ...motor.production,
      productionRecordInputs: motor.production.productionRecordInputs.map(edit)
    }
  });
  const recordViolations = (dataset: Dataset) =>
    validateDataset(dataset).filter(
      (v) => v.includes("receipt") || v.includes("productionRecordInputs")
    );

  it("accepts a partial draw from a lot a Posted receipt minted", () => {
    expect(recordViolations(withRecordInputs((i) => i))).toEqual([]);
  });

  it("rejects an input no receipt line mints", () => {
    expect(
      recordViolations(
        withRecordInputs((input) => ({ ...input, readableId: "LOT-CU18-9999" }))
      )
    ).toEqual([expect.stringContaining('line that mints "LOT-CU18-9999"')]);
  });

  it("rejects drawing more than the receipt minted", () => {
    expect(
      recordViolations(
        withRecordInputs((input) => ({ ...input, quantity: 31 }))
      )
    ).toContainEqual(expect.stringContaining("draw 31, more than the 30"));
  });

  it("rejects a lot the genealogy already drew whole", () => {
    expect(
      recordViolations(
        withRecordInputs((input) => ({
          ...input,
          readableId: "LOT-CU18-2606",
          quantity: 1
        }))
      )
    ).toEqual([expect.stringContaining("draw 8, more than the 7")]);
  });

  it("rejects an item off the record job item's BOM", () => {
    expect(
      recordViolations(
        withRecordInputs((input) => ({
          ...input,
          item: "MAT-LAM-M19",
          readableId: "LOT-M19-2605",
          quantity: 1
        }))
      )
    ).toContainEqual(
      expect.stringContaining('"MAT-LAM-M19" is not on the BOM')
    );
  });
});
