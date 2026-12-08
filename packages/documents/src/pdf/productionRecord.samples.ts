// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ProductionRecordPrint } from "./blocks/productionRecord";
import { SAMPLE_JOB_TRAVELER } from "./jobTraveler.samples";

const id = { size: "fit", align: "left", holdsIds: true } as const;
const fit = { size: "fit", align: "left", holdsIds: false } as const;
const fill = { size: "fill", align: "left", holdsIds: false } as const;
const quantity = { size: "fit", align: "right", holdsIds: false } as const;

/** Made-up record values, formatted as the renderer formats them. */
const SAMPLE_PRINT = {
  footerDocumentId: "JOB-002310 · v2 · Not confirmed ·",
  version: 2,
  identification: {
    company: "Acme Manufacturing Co.",
    address: "1 Industrial Way, Detroit, MI 48201, US",
    taxId: "38-1234567",
    vatNumber: "US-VAT-0042",
    job: "JOB-002310",
    item: "WIDGET-100 Widget assembly",
    quantity: "100 EA",
    location: "Detroit Plant",
    startDate: "2026-06-01",
    endDate: "2026-06-12",
    durationDays: 12
  },
  customFields: [{ name: "Inspection Plan", value: "IP-7" }],
  correctionReason: "The scrap count on the deburr step was entered twice.",
  superseded: null,
  tables: {
    materials: {
      columns: [
        { key: "item", ...id },
        { key: "description", ...fill },
        { key: "batch", ...id },
        { key: "quantity", ...quantity },
        { key: "unit", ...fit },
        { key: "step", ...fill }
      ],
      rows: [
        ["BOLT-9", "Hex bolt M8", "LOT-2026-0117", "400", "EA", "Assemble"],
        ["PLATE-3", "Steel base plate", "LOT-2026-0098", "100", "EA", "Cut"]
      ]
    },
    steps: {
      columns: [
        { key: "step", ...fill },
        { key: "date", ...fit },
        { key: "people", ...fill },
        { key: "equipment", ...fill },
        { key: "materials", ...fill }
      ],
      rows: [
        ["Cut", "2026-06-01", "Alex Rivera", "Saw 2", "Steel base plate"],
        ["Assemble", "2026-06-05", "Sam Lee, Jo Park", "Bench 4", "Hex bolt M8"]
      ]
    },
    scrap: {
      columns: [
        { key: "item", ...id },
        { key: "description", ...fill },
        { key: "batch", ...id },
        { key: "quantity", ...quantity },
        { key: "unit", ...fit },
        { key: "reason", ...fill },
        { key: "step", ...fill },
        { key: "date", ...fit }
      ],
      rows: [
        [
          "PLATE-3",
          "Steel base plate",
          "LOT-2026-0098",
          "2",
          "EA",
          "Burr",
          "Cut",
          "2026-06-02"
        ],
        [
          "BOLT-9",
          "Hex bolt M8",
          "LOT-2026-0117",
          "3",
          "EA",
          "Stripped thread",
          "Assemble",
          "2026-06-06"
        ]
      ]
    },
    output: {
      columns: [
        { key: "item", ...id },
        { key: "description", ...fill },
        { key: "batch", ...id },
        { key: "quantity", ...quantity },
        { key: "unit", ...fit },
        { key: "storageUnit", ...fit },
        { key: "date", ...fit }
      ],
      rows: [
        [
          "WIDGET-100",
          "Widget assembly",
          "WB-0001",
          "60",
          "EA",
          "Rack A1",
          "2026-06-12"
        ],
        [
          "WIDGET-100",
          "Widget assembly",
          "WB-0002",
          "40",
          "EA",
          "Rack A2",
          "2026-06-12"
        ]
      ]
    },
    purchases: {
      columns: [
        { key: "item", ...id },
        { key: "description", ...fill },
        { key: "batch", ...id },
        { key: "receipt", ...id },
        { key: "purchaseOrder", ...id }
      ],
      rows: [
        ["BOLT-9", "Hex bolt M8", "LOT-2026-0117", "RE-000412", "PO-000188"],
        [
          "PLATE-3",
          "Steel base plate",
          "LOT-2026-0098",
          "RE-000397",
          "PO-000171"
        ]
      ]
    }
  },
  signOff: {
    reviewed: { name: "Morgan Shaw", date: "2026-06-13" },
    confirmed: { name: "", date: "" }
  }
} satisfies ProductionRecordPrint;

export const SAMPLE_PRODUCTION_RECORD = {
  company: SAMPLE_JOB_TRAVELER.company,
  ...SAMPLE_PRINT
};
