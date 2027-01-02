// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Four opportunities at different completeness levels — this is the acceptance
// test for the whole seed. Every detail page (opportunity, rfq, quote,
// salesOrder, shipment, salesInvoice) must open without a 500 or redirect.

import type {
  ContractSpec,
  CustomerAssetSpec,
  PriceBreak,
  RentalAgreementSpec,
  SalesData,
  SalesOpportunitySpec,
  SalesReturnSpec,
  SalesStatusOrderSpec,
  ServiceJobSpec,
  StaggeredDeliverySpec
} from "../../types.ts";

export const HMA_PRICE_BREAKS: readonly PriceBreak[] = [
  { quantity: 1, unitPrice: 4200, leadTime: 45 },
  { quantity: 10, unitPrice: 3980, leadTime: 55, discountPercent: 0.05 },
  { quantity: 25, unitPrice: 3760, leadTime: 65, discountPercent: 0.1 },
  { quantity: 50, unitPrice: 3540, leadTime: 80, discountPercent: 0.16 }
];

export const HSG_PRICE_BREAKS: readonly PriceBreak[] = [
  { quantity: 5, unitPrice: 1150, leadTime: 30 },
  {
    quantity: 25,
    unitPrice: 1050,
    leadTime: 40,
    discountPercent: 0.09,
    shippingCost: 320
  }
];

/**
 * The Sent quote is the one the docs screenshot at /share/quote/:externalLinkId.
 * The expiration offset must stay positive or the public page renders its
 * Expired state instead of the quote.
 */
export const GRANITE_QUOTE_EXPIRATION_OFFSET = 288;

/**
 * Three deliveries of the same make part, three weeks apart. Gives the docs a
 * real delivery schedule, and three Make to Order lines with no job attached is
 * what puts the "Jobs Required" / Create Jobs card on the order.
 */
export const STAGGERED_DELIVERIES: StaggeredDeliverySpec[] = [
  { key: "1", promisedDateOffset: 18, sortOrder: 1 },
  { key: "2", promisedDateOffset: 39, sortOrder: 2 },
  { key: "3", promisedDateOffset: 60, sortOrder: 3 }
];

export const OPPORTUNITIES: SalesOpportunitySpec[] = [
  {
    log: "opportunity 1 — full chain (Cedar Valley)",
    ref: "opp:cedarvalley",
    customer: "Cedar Valley Hydraulics",
    rfq: {
      ref: "rfq:cedarvalley",
      status: "Quoted",
      rfqDateOffset: -210,
      expirationOffset: -180,
      externalNotes:
        "Power unit manifold assemblies to customer print HPU-4000 rev C.",
      lines: [
        {
          item: "HMA-4000",
          customerPartId: "CVH-HPU-4000",
          quantity: [6],
          order: 1
        }
      ]
    },
    quote: {
      ref: "quote:cedarvalley",
      createdOffset: -190,
      status: "Ordered",
      externalNotes:
        "Quote for 6 hydraulic power unit manifold assemblies, prints supplied by the customer.",
      lines: [
        {
          ref: "quoteline:cedarvalley:hma",
          item: "HMA-4000",
          status: "Complete",
          sortOrder: 1,
          priceBreaks: [{ quantity: 6, unitPrice: 3980, leadTime: 50 }]
        }
      ]
    },
    order: {
      ref: "so:cedarvalley",
      status: "In Progress",
      orderDateOffset: -168,
      lines: [
        {
          ref: "soline:cedarvalley:hma",
          item: "HMA-4000",
          saleQuantity: 6,
          unitPrice: 3980,
          status: "In Progress"
        }
      ]
    },
    shipment: {
      ref: "shp:cedarvalley",
      status: "Draft",
      lines: [
        {
          item: "HMA-4000",
          orderQuantity: 6,
          outstandingQuantity: 6,
          shippedQuantity: 0,
          unitPrice: 3980
        }
      ]
    },
    invoice: {
      ref: "inv:cedarvalley",
      status: "Draft",
      subtotal: 23880,
      totalAmount: 23880,
      dateIssuedOffset: -150,
      lines: [{ item: "HMA-4000", quantity: 6, unitPrice: 3980 }]
    }
  },
  {
    log: "opportunity 2 — quote sent (Granite State)",
    ref: "opp:granite",
    customer: "Granite State Instruments",
    quote: {
      ref: "quote:granite",
      createdOffset: -18,
      assignee: "self",
      status: "Sent",
      expirationOffset: GRANITE_QUOTE_EXPIRATION_OFFSET,
      lines: [
        {
          ref: "quoteline:granite:hma",
          configuration: {
            rated_pressure_psi: 3000,
            port_thread: "SAE ORB",
            hydro_test_cert: false
          },
          item: "HMA-4000",
          status: "Complete",
          sortOrder: 1,
          priceBreaks: HMA_PRICE_BREAKS
        },
        {
          ref: "quoteline:granite:hsg",
          item: "MCH-HSG-PUMP",
          status: "Complete",
          sortOrder: 2,
          priceBreaks: HSG_PRICE_BREAKS
        }
      ],
      externalLink: {
        ref: "quotelink:granite",
        expiresOffset: GRANITE_QUOTE_EXPIRATION_OFFSET
      }
    }
  },
  {
    log: "opportunity 3 — RFQ only (Solstice)",
    ref: "opp:solstice",
    customer: "Solstice Medical Devices",
    rfq: {
      ref: "rfq:solstice",
      assignee: "self",
      status: "Ready for Quote",
      rfqDateOffset: -42,
      externalNotes:
        "New program — 304 stainless mounting flanges, passivation and CoC required.",
      lines: [
        {
          item: "MCH-FLANGE-SS",
          customerPartId: "SMD-FLG-0221",
          quantity: [250],
          order: 1
        }
      ]
    }
  },
  {
    log: "opportunity 4 — confirmed SO (Dominion Ag)",
    ref: "opp:dominion",
    customer: "Dominion Ag Equipment",
    quote: {
      ref: "quote:dominion",
      createdOffset: -110,
      status: "Ordered",
      lines: [
        {
          ref: "quoteline:dominion:hma",
          item: "HMA-4000",
          status: "Complete",
          sortOrder: 1,
          priceBreaks: [{ quantity: 2, unitPrice: 4100, leadTime: 45 }]
        }
      ]
    },
    order: {
      ref: "so:dominion",
      status: "Confirmed",
      orderDateOffset: -96,
      lines: [
        {
          ref: "soline:dominion:hma",
          item: "HMA-4000",
          saleQuantity: 2,
          unitPrice: 4100,
          status: "Ordered"
        }
      ]
    }
  },

  {
    log: "opportunity 5 — RFQ draft (Solstice, second flange variant)",
    ref: "opp:solstice-flange",
    customer: "Solstice Medical Devices",
    rfq: {
      ref: "rfq:solstice-flange",
      assignee: "self",
      status: "Draft",
      rfqDateOffset: -3,
      externalNotes:
        "Inquiry being logged — thin-profile flange variant for the next device rev.",
      lines: [
        {
          item: "MCH-FLANGE-SS",
          customerPartId: "SMD-FLG-0330",
          quantity: [100],
          order: 1
        }
      ]
    }
  },
  {
    log: "opportunity 6 — no-quoted RFQ, lost quote (Cedar Valley mirror rod)",
    ref: "opp:cedarvalley-rod",
    customer: "Cedar Valley Hydraulics",
    rfq: {
      ref: "rfq:cedarvalley-rod",
      status: "Closed",
      rfqDateOffset: -95,
      expirationOffset: -50,
      noQuoteReason: "Tolerance Beyond Capability",
      externalNotes:
        "Mirror-finish piston rod with sub-micron straightness call-out — beyond our grinding capability.",
      lines: [
        {
          item: "MCH-PISTON-ROD",
          customerPartId: "CVH-ROD-7710",
          quantity: [12],
          order: 1
        }
      ]
    },
    quote: {
      ref: "quote:cedarvalley-rod",
      createdOffset: -80,
      status: "Lost",
      externalNotes: "Declined to bid the mirror-finish rod line.",
      lines: [
        {
          ref: "quoteline:cedarvalley-rod:rod",
          item: "MCH-PISTON-ROD",
          status: "No Quote",
          sortOrder: 1,
          priceBreaks: []
        }
      ]
    }
  },
  {
    log: "opportunity 7 — quote draft (Dominion drive shaft)",
    ref: "opp:dominion-shaft",
    customer: "Dominion Ag Equipment",
    quote: {
      ref: "quote:dominion-shaft",
      createdOffset: -5,
      assignee: "self",
      status: "Draft",
      externalNotes:
        "Working draft — drive shaft pricing pending the heat-treat quote.",
      lines: [
        {
          ref: "quoteline:dominion-shaft:shaft",
          item: "MCH-SHAFT-DR",
          status: "Not Started",
          sortOrder: 1,
          priceBreaks: [{ quantity: 25, unitPrice: 305, leadTime: 30 }]
        }
      ]
    }
  },
  {
    log: "opportunity 8 — partial quote (Granite State retrofit kit)",
    ref: "opp:granite-retrofit",
    customer: "Granite State Instruments",
    quote: {
      ref: "quote:granite-retrofit",
      createdOffset: -11,
      status: "Partial",
      expirationOffset: 45,
      externalNotes:
        "End-cap line released to the customer; base frame still in engineering review.",
      lines: [
        {
          ref: "quoteline:granite-retrofit:cap",
          item: "MCH-END-CAP",
          status: "Complete",
          sortOrder: 1,
          priceBreaks: [{ quantity: 40, unitPrice: 232, leadTime: 35 }]
        },
        {
          ref: "quoteline:granite-retrofit:base",
          item: "FAB-BASE-WLD",
          status: "In Progress",
          sortOrder: 2,
          priceBreaks: [{ quantity: 4, unitPrice: 1450, leadTime: 40 }]
        }
      ]
    }
  },
  {
    log: "opportunity 9 — cancelled quote (Solstice enclosure panels)",
    ref: "opp:solstice-encl",
    customer: "Solstice Medical Devices",
    quote: {
      ref: "quote:solstice-encl",
      createdOffset: -120,
      status: "Cancelled",
      externalNotes: "Program defunded before pricing was issued.",
      lines: [
        {
          ref: "quoteline:solstice-encl:pnl",
          item: "FAB-ENCL-PNL",
          status: "Complete",
          sortOrder: 1,
          priceBreaks: [{ quantity: 4, unitPrice: 660, leadTime: 25 }]
        }
      ]
    }
  },
  {
    log: "opportunity 10 — expired quote (Dominion spacer sets)",
    ref: "opp:dominion-spacers",
    customer: "Dominion Ag Equipment",
    quote: {
      ref: "quote:dominion-spacers",
      createdOffset: -40,
      status: "Expired",
      expirationOffset: -14,
      externalNotes: "30-day pricing lapsed without a PO.",
      lines: [
        {
          ref: "quoteline:dominion-spacers:kit",
          item: "MCH-SPACER-KIT",
          status: "Complete",
          sortOrder: 1,
          priceBreaks: [{ quantity: 20, unitPrice: 112, leadTime: 20 }]
        }
      ]
    }
  },
  {
    log: "sales order — Needs Approval (Cedar Valley die-spring spares)",
    ref: "opp:cedarvalley-springs",
    customer: "Cedar Valley Hydraulics",
    order: {
      ref: "so:cedarvalley-springs",
      assignee: "self",
      status: "Needs Approval",
      orderDateOffset: -2,
      lines: [
        {
          ref: "soline:cedarvalley-springs:spr",
          item: "SPR-DIE-25",
          saleQuantity: 40,
          unitPrice: 7,
          status: "Ordered"
        }
      ]
    }
  }
];

/**
 * One order per remaining job status. Tier 6 hangs exactly one job on each of
 * these, so every jobStatus is reachable from an order of its own. The
 * opportunities above already carry the In Progress and Ready jobs.
 */
export const STATUS_ORDERS: SalesStatusOrderSpec[] = [
  {
    key: "planned",
    customer: "Granite State Instruments",
    item: "MCH-HSG-PUMP",
    status: "Confirmed",
    lineStatus: "Ordered",
    orderDateOffset: -84,
    unitPrice: 1150
  },
  {
    key: "draft",
    customer: "Solstice Medical Devices",
    item: "MCH-END-CAP",
    status: "Draft",
    lineStatus: "Ordered",
    orderDateOffset: -77,
    unitPrice: 240
  },
  {
    key: "paused",
    customer: "Cedar Valley Hydraulics",
    item: "FAB-BASE-WLD",
    status: "In Progress",
    lineStatus: "In Progress",
    orderDateOffset: -133,
    unitPrice: 1480
  },
  {
    key: "completed",
    customer: "Dominion Ag Equipment",
    item: "ASM-VALVE-SUB",
    status: "Completed",
    lineStatus: "Completed",
    orderDateOffset: -252,
    unitPrice: 890
  },
  {
    key: "closed",
    customer: "Granite State Instruments",
    item: "MCH-SHAFT-DR",
    status: "Closed",
    lineStatus: "Completed",
    orderDateOffset: -280,
    unitPrice: 320
  },
  {
    key: "cancelled",
    customer: "Solstice Medical Devices",
    item: "FAB-ENCL-PNL",
    status: "Cancelled",
    lineStatus: "Ordered",
    orderDateOffset: -175,
    unitPrice: 640
  }
];

/**
 * Released order — "To Ship and Invoice". The status is written by the app
 * (confirmSalesOrder), not derived by a trigger, but it must still agree with
 * what getSalesOrderStatus would compute: nothing sent and nothing invoiced.
 */
export const RELEASED_ORDERS: SalesOpportunitySpec[] = [
  {
    log: "sales order — To Ship and Invoice (Cedar Valley, staggered deliveries)",
    ref: "opp:toshipinvoice",
    customer: "Cedar Valley Hydraulics",
    order: {
      ref: "so:toshipinvoice",
      assignee: "self",
      status: "To Ship and Invoice",
      orderDateOffset: -8,
      lines: [
        ...STAGGERED_DELIVERIES.map((delivery) => ({
          ref: `soline:toshipinvoice:${delivery.key}`,
          // The tier appends the resolved promised date — it only exists at apply time.
          log: `  delivery ${delivery.key}`,
          item: "MCH-SPACER-KIT",
          saleQuantity: 60,
          unitPrice: 105,
          status: "Ordered",
          promisedDateOffset: delivery.promisedDateOffset,
          sortOrder: delivery.sortOrder
        })),
        // A weekly delivery schedule: one line split into four dated deliveries.
        {
          ref: "soline:toshipinvoice:weekly",
          item: "MCH-END-CAP",
          saleQuantity: 40,
          unitPrice: 232,
          status: "Ordered",
          promisedDateOffset: 14,
          sortOrder: 4,
          deliverySchedule: { frequency: "Week", deliveries: 4 }
        }
      ]
    }
  },

  // Shipped items are well-stocked untracked buy parts (spares sold from the
  // shelf), so the ledger rows never overdraw a bin.
  {
    log: "sales order — To Invoice (Granite State, posted needle-bearing shipment)",
    ref: "opp:granite-bearings",
    customer: "Granite State Instruments",
    order: {
      ref: "so:granite-bearings",
      status: "To Invoice",
      orderDateOffset: -30,
      lines: [
        {
          ref: "soline:granite-bearings:brg",
          item: "BRG-NDL-HK1512",
          saleQuantity: 6,
          unitPrice: 10.5,
          status: "Completed"
        }
      ]
    },
    shipment: {
      ref: "shp:granite-bearings",
      status: "Posted",
      postedOffset: -18,
      lines: [
        {
          item: "BRG-NDL-HK1512",
          orderQuantity: 6,
          outstandingQuantity: 0,
          shippedQuantity: 6,
          unitPrice: 10.5,
          fromShelf: "B1-L3"
        }
      ]
    }
  },
  {
    log: "sales order — To Ship and Invoice (Cedar Valley, partial clevis-pin shipment)",
    ref: "opp:cedarvalley-pins",
    customer: "Cedar Valley Hydraulics",
    order: {
      ref: "so:cedarvalley-pins",
      status: "To Ship and Invoice",
      orderDateOffset: -21,
      lines: [
        {
          ref: "soline:cedarvalley-pins:pin",
          item: "PIN-CLEVIS-12",
          saleQuantity: 24,
          unitPrice: 4,
          status: "In Progress"
        }
      ]
    },
    shipment: {
      ref: "shp:cedarvalley-pins",
      status: "Posted",
      postedOffset: -9,
      lines: [
        {
          item: "PIN-CLEVIS-12",
          orderQuantity: 24,
          outstandingQuantity: 12,
          shippedQuantity: 12,
          unitPrice: 4,
          fromShelf: "B2-L2"
        }
      ]
    }
  },
  {
    log: "sales order — To Ship (Dominion, voided dowel-pin shipment)",
    ref: "opp:dominion-dowels",
    customer: "Dominion Ag Equipment",
    order: {
      ref: "so:dominion-dowels",
      status: "To Ship",
      orderDateOffset: -14,
      lines: [
        {
          ref: "soline:dominion-dowels:dwl",
          item: "HW-DOWEL-8",
          saleQuantity: 50,
          unitPrice: 1.6,
          status: "Ordered"
        }
      ]
    },
    shipment: {
      ref: "shp:dominion-dowels",
      status: "Voided",
      lines: [
        {
          item: "HW-DOWEL-8",
          orderQuantity: 50,
          outstandingQuantity: 50,
          shippedQuantity: 0,
          unitPrice: 1.6
        }
      ]
    }
  },

  // accounting.ts settles "paid" and "partial" by these sinv keys.
  {
    log: "sales invoice — Submitted (Solstice cap-screw spares)",
    ref: "opp:solstice-screws",
    customer: "Solstice Medical Devices",
    order: {
      ref: "so:solstice-screws",
      status: "Invoiced",
      orderDateOffset: -35,
      lines: [
        {
          ref: "soline:solstice-screws:hw",
          item: "HW-SHCS-M6",
          saleQuantity: 200,
          unitPrice: 0.75,
          status: "Completed"
        }
      ]
    },
    invoice: {
      ref: "inv:solstice-screws",
      key: "submitted",
      status: "Submitted",
      subtotal: 150,
      totalAmount: 150,
      dateIssuedOffset: -20,
      dueDateOffset: 10,
      lines: [{ item: "HW-SHCS-M6", quantity: 200, unitPrice: 0.75 }]
    }
  },
  {
    log: "sales invoice — Overdue (Granite State 316L plate remnant)",
    ref: "opp:granite-plate",
    customer: "Granite State Instruments",
    order: {
      ref: "so:granite-plate",
      status: "Invoiced",
      orderDateOffset: -60,
      lines: [
        {
          ref: "soline:granite-plate:plt",
          item: "MAT-SS316-PLT",
          saleQuantity: 40,
          unitPrice: 9,
          status: "Completed"
        }
      ]
    },
    invoice: {
      ref: "inv:granite-plate",
      key: "overdue",
      status: "Overdue",
      subtotal: 360,
      totalAmount: 360,
      dateIssuedOffset: -45,
      dueDateOffset: -15,
      lines: [{ item: "MAT-SS316-PLT", quantity: 40, unitPrice: 9 }]
    }
  },
  {
    log: "sales invoice — Paid (Cedar Valley threaded-insert lot)",
    ref: "opp:cedarvalley-inserts",
    customer: "Cedar Valley Hydraulics",
    order: {
      ref: "so:cedarvalley-inserts",
      status: "Closed",
      orderDateOffset: -90,
      lines: [
        {
          ref: "soline:cedarvalley-inserts:ins",
          item: "INS-HELI-M6",
          saleQuantity: 300,
          unitPrice: 1.15,
          status: "Completed"
        }
      ]
    },
    invoice: {
      ref: "inv:cedarvalley-inserts",
      key: "paid",
      status: "Paid",
      subtotal: 345,
      totalAmount: 345,
      dateIssuedOffset: -75,
      dueDateOffset: -45,
      lines: [{ item: "INS-HELI-M6", quantity: 300, unitPrice: 1.15 }]
    }
  },
  {
    log: "sales invoice — Partially Paid (Dominion bronze bushings)",
    ref: "opp:dominion-bushings",
    customer: "Dominion Ag Equipment",
    order: {
      ref: "so:dominion-bushings",
      status: "Invoiced",
      orderDateOffset: -50,
      lines: [
        {
          ref: "soline:dominion-bushings:bsh",
          item: "BSH-BRZ-2012",
          saleQuantity: 24,
          unitPrice: 6.5,
          status: "Completed"
        }
      ]
    },
    invoice: {
      ref: "inv:dominion-bushings",
      key: "partial",
      status: "Partially Paid",
      subtotal: 156,
      totalAmount: 156,
      dateIssuedOffset: -38,
      dueDateOffset: -8,
      lines: [{ item: "BSH-BRZ-2012", quantity: 24, unitPrice: 6.5 }]
    }
  },
  {
    log: "sales invoice — Voided (Solstice M10 cap screws, wrong bill-to)",
    ref: "opp:solstice-capscrews",
    customer: "Solstice Medical Devices",
    order: {
      ref: "so:solstice-capscrews",
      status: "To Invoice",
      orderDateOffset: -28,
      lines: [
        {
          ref: "soline:solstice-capscrews:hw",
          item: "HW-SHCS-M10",
          saleQuantity: 100,
          unitPrice: 1.85,
          status: "Completed"
        }
      ]
    },
    invoice: {
      ref: "inv:solstice-capscrews",
      key: "voided",
      status: "Voided",
      subtotal: 185,
      totalAmount: 185,
      dateIssuedOffset: -25,
      lines: [{ item: "HW-SHCS-M10", quantity: 100, unitPrice: 1.85 }]
    }
  },
  {
    log: "sales invoice — Credit Note Issued (Granite State 5052 sheet remnant)",
    ref: "opp:granite-sheet",
    customer: "Granite State Instruments",
    order: {
      ref: "so:granite-sheet",
      status: "Closed",
      orderDateOffset: -70,
      lines: [
        {
          ref: "soline:granite-sheet:sht",
          item: "MAT-AL5052-SHT",
          saleQuantity: 50,
          unitPrice: 4.5,
          status: "Completed"
        }
      ]
    },
    invoice: {
      ref: "inv:granite-sheet",
      key: "credit",
      status: "Credit Note Issued",
      subtotal: 225,
      totalAmount: 225,
      dateIssuedOffset: -55,
      dueDateOffset: -25,
      lines: [{ item: "MAT-AL5052-SHT", quantity: 50, unitPrice: 4.5 }]
    }
  },

  // Older overdue invoices, so receivables aging fills every bucket to 61–90.
  {
    log: "sales invoice — Overdue 31–60 days (Dominion helical inserts)",
    ref: "opp:dominion-inserts",
    customer: "Dominion Ag Equipment",
    order: {
      ref: "so:dominion-inserts",
      status: "Invoiced",
      orderDateOffset: -90,
      lines: [
        {
          ref: "soline:dominion-inserts:ins",
          item: "INS-HELI-M6",
          saleQuantity: 400,
          unitPrice: 1.15,
          status: "Completed"
        }
      ]
    },
    invoice: {
      ref: "inv:dominion-inserts",
      status: "Overdue",
      subtotal: 460,
      totalAmount: 460,
      dateIssuedOffset: -75,
      dueDateOffset: -45,
      lines: [{ item: "INS-HELI-M6", quantity: 400, unitPrice: 1.15 }]
    }
  },
  {
    log: "sales invoice — Overdue 61–90 days (Solstice 316 plate)",
    ref: "opp:solstice-plate",
    customer: "Solstice Medical Devices",
    order: {
      ref: "so:solstice-plate",
      status: "Invoiced",
      orderDateOffset: -120,
      lines: [
        {
          ref: "soline:solstice-plate:plt",
          item: "MAT-SS316-PLT",
          saleQuantity: 30,
          unitPrice: 9,
          status: "Completed"
        }
      ]
    },
    invoice: {
      ref: "inv:solstice-plate",
      status: "Overdue",
      subtotal: 270,
      totalAmount: 270,
      dateIssuedOffset: -105,
      dueDateOffset: -75,
      lines: [{ item: "MAT-SS316-PLT", quantity: 30, unitPrice: 9 }]
    }
  },

  // Each line has a job of its own in production.ts (open or just completed).
  {
    log: "sales order — In Progress (Cedar Valley machined spares, floor load)",
    ref: "opp:floor-cedar",
    customer: "Cedar Valley Hydraulics",
    order: {
      ref: "so:floor-cedar",
      status: "In Progress",
      orderDateOffset: -30,
      lines: [
        {
          ref: "soline:floor-cedar:flange",
          item: "MCH-FLANGE-SS",
          saleQuantity: 8,
          unitPrice: 185,
          status: "In Progress",
          promisedDateOffset: 3
        },
        {
          ref: "soline:floor-cedar:panel",
          item: "FAB-ENCL-PNL",
          saleQuantity: 6,
          unitPrice: 640,
          status: "In Progress",
          promisedDateOffset: 3
        },
        {
          ref: "soline:floor-cedar:housing",
          item: "MCH-HSG-PUMP",
          saleQuantity: 2,
          unitPrice: 1150,
          status: "In Progress",
          promisedDateOffset: 4
        },
        {
          ref: "soline:floor-cedar:endcap",
          item: "MCH-END-CAP",
          saleQuantity: 10,
          unitPrice: 240,
          status: "In Progress",
          promisedDateOffset: 2
        },
        {
          ref: "soline:floor-cedar:shaft",
          item: "MCH-SHAFT-DR",
          saleQuantity: 6,
          unitPrice: 320,
          status: "In Progress",
          promisedDateOffset: 15
        }
      ]
    }
  },
  {
    log: "sales order — In Progress (Dominion loader hydraulics kit, floor load)",
    ref: "opp:floor-dominion",
    customer: "Dominion Ag Equipment",
    order: {
      ref: "so:floor-dominion",
      assignee: "self",
      status: "In Progress",
      orderDateOffset: -15,
      lines: [
        {
          ref: "soline:floor-dominion:flange",
          item: "MCH-FLANGE-SS",
          saleQuantity: 12,
          unitPrice: 185,
          status: "In Progress",
          promisedDateOffset: 5
        },
        {
          ref: "soline:floor-dominion:spacer",
          item: "MCH-SPACER-KIT",
          saleQuantity: 20,
          unitPrice: 105,
          status: "In Progress",
          promisedDateOffset: 8
        },
        {
          ref: "soline:floor-dominion:panel",
          item: "FAB-ENCL-PNL",
          saleQuantity: 8,
          unitPrice: 640,
          status: "In Progress",
          promisedDateOffset: 10
        },
        {
          ref: "soline:floor-dominion:rod",
          item: "MCH-PISTON-ROD",
          saleQuantity: 4,
          unitPrice: 420,
          status: "In Progress",
          promisedDateOffset: 24
        },
        {
          ref: "soline:floor-dominion:valve",
          item: "ASM-VALVE-SUB",
          saleQuantity: 3,
          unitPrice: 890,
          status: "In Progress",
          promisedDateOffset: 19
        },
        {
          ref: "soline:floor-dominion:manifold",
          item: "MCH-MANI-BLK",
          saleQuantity: 2,
          unitPrice: 980,
          status: "In Progress",
          promisedDateOffset: 30
        }
      ]
    }
  }
];

/**
 * Quantities come from the posted shipments above; the Completed RMA books
 * stock back into the bin it shipped from.
 */
export const SALES_RETURNS: SalesReturnSpec[] = [
  {
    key: "needle-bearing",
    credit: {
      status: "Posted",
      dateOffset: -8,
      lines: [{ line: 1, quantity: 1 }]
    },
    status: "Completed",
    customer: "Granite State Instruments",
    returnReason: "Defective",
    dateOffset: -12,
    salesOrder: "so:granite-bearings",
    lines: [
      { item: "BRG-NDL-HK1512", quantity: 1, unitPrice: 10.5, toShelf: "B1-L3" }
    ]
  },
  {
    key: "clevis-pins",
    status: "To Receive",
    customer: "Cedar Valley Hydraulics",
    returnReason: "Damaged in Transit",
    dateOffset: -5,
    salesOrder: "so:cedarvalley-pins",
    lines: [{ item: "PIN-CLEVIS-12", quantity: 2, unitPrice: 4 }]
  },
  {
    key: "cap-screws",
    status: "Draft",
    customer: "Solstice Medical Devices",
    returnReason: "No Longer Needed",
    dateOffset: -1,
    salesOrder: "so:solstice-screws",
    lines: [{ item: "HW-SHCS-M6", quantity: 40, unitPrice: 0.75 }]
  },
  {
    // A unit back for repair: HMA-4000-S013, the "expired" customer asset.
    // Received, so its service job (SERVICE_JOBS "manifold-repair") is open and
    // the RMA is In Progress.
    key: "manifold-repair",
    status: "In Progress",
    customer: "Granite State Instruments",
    returnReason: "Defective",
    dateOffset: -3,
    lines: [
      {
        item: "HMA-4000",
        quantity: 1,
        unitPrice: 4200,
        returnType: "Return for Service",
        asset: "expired",
        problem:
          "The manifold leaks at the relief valve cavity at full pressure."
      }
    ]
  }
];

/**
 * One Active contract: an implementation fee and two subscriptions on Service
 * items, two months in. Tier 04 marks every invoice dated up to today Billed
 * Externally, so the schedule shows history without drafted invoices.
 */
export const CONTRACTS: ContractSpec[] = [
  {
    key: "cedar-quality",
    name: "Cedar Valley quality services",
    customer: "Cedar Valley Hydraulics",
    startOffset: -60,
    termMonths: 12,
    renewal: "Renew",
    renewalUpliftPercent: 5,
    billingFrequency: "Month",
    billingAlignment: "Calendar",
    billingTiming: "Advance",
    lines: [
      {
        revenueType: "One-time",
        item: "CMM Program Development",
        description: "CMM programs for the valve body family",
        quantity: 1,
        rate: 7500,
        startOffset: -60,
        endOffset: -31,
        revenueMethod: "Daily"
      },
      {
        revenueType: "Recurring",
        item: "Inspection Data Portal",
        description: "Inspection data portal, plant licence",
        quantity: 1,
        rate: 450,
        rateUnit: "Month",
        startOffset: -60,
        revenueMethod: "Even Period"
      },
      {
        revenueType: "Recurring",
        item: "Gauge Management Service",
        description: "Gauge management, up to 200 gauges",
        quantity: 1,
        rate: 980,
        rateUnit: "Month",
        discountPercent: 10,
        startOffset: -60,
        revenueMethod: "Even Period"
      }
    ]
  }
];

/**
 * Field service: three units at customers (one in warranty, one whose
 * labor warranty has ended, one expired).
 */
export const CUSTOMER_ASSETS: CustomerAssetSpec[] = [
  {
    key: "in-warranty",
    item: "HMA-4000",
    serial: "HMA-4000-S011",
    customer: "Cedar Valley Hydraulics",
    shippedOffset: -120,
    laborWarrantyEndOffset: 245,
    partsWarrantyEndOffset: 610
  },
  {
    key: "labor-ended",
    item: "HMA-4000",
    serial: "HMA-4000-S012",
    customer: "Dominion Ag Equipment",
    shippedOffset: -500,
    laborWarrantyEndOffset: -135,
    partsWarrantyEndOffset: 230
  },
  {
    key: "expired",
    item: "HMA-4000",
    serial: "HMA-4000-S013",
    customer: "Granite State Instruments",
    shippedOffset: -900,
    laborWarrantyEndOffset: -535,
    partsWarrantyEndOffset: -170
  }
];

/**
 * Service jobs: one per status the job page and the RMA show. The Open job is
 * the one the "manifold-repair" RMA receipt created; Completed and Invoiced carry
 * their completion journal (tier 09), and Invoiced its Draft invoice. No parts:
 * an issued part needs the issue posting's ledger, cost and journal rows.
 */
export const SERVICE_JOBS: ServiceJobSpec[] = [
  {
    key: "manifold-repair",
    status: "Open",
    coverage: "Billable",
    workSite: "Depot",
    priority: "High",
    asset: "expired",
    salesReturnLine: { salesReturn: "manifold-repair", line: 1 },
    problem: "The manifold leaks at the relief valve cavity at full pressure.",
    time: [],
    charges: [],
    assignments: [
      { weekday: 2, plannedHours: 3 },
      { weekday: 3, plannedHours: 2 }
    ]
  },
  {
    key: "estimate",
    status: "Awaiting Approval",
    coverage: "Billable",
    workSite: "Customer Site",
    priority: "Medium",
    asset: "labor-ended",
    openedWorkdaysBack: 6,
    dueOffset: 10,
    problem:
      "System pressure falls by 15 bar over an hour with the pump stopped.",
    findings:
      "The check valve seat in port P2 is scored. The block itself tests in specification.",
    repairable: true,
    estimate: {
      status: "Sent",
      sentWorkdaysBack: 3,
      lines: [
        { quantity: 6, unitPrice: 125 },
        {
          item: "CMM Program Development",
          description: "CMM re-inspection program after the repair",
          quantity: 1,
          unitPrice: 1600
        }
      ]
    },
    time: [
      {
        workdaysBack: 4,
        hours: 3,
        note: "On-site pressure decay test, port by port"
      }
    ],
    charges: []
  },
  {
    key: "on-site",
    status: "In Progress",
    coverage: "Warranty",
    workSite: "Customer Site",
    priority: "High",
    asset: "in-warranty",
    openedWorkdaysBack: 3,
    dueOffset: 4,
    problem: "The directional valve sticks when the oil is cold.",
    findings: "Varnish on the spool from oil that is past its change interval.",
    repairable: true,
    time: [
      {
        workdaysBack: 2,
        hours: 3.5,
        clock: { start: "08:00:00", end: "11:30:00" },
        note: "Reproduced the sticking spool at 10 °C oil temperature"
      },
      {
        workdaysBack: 1,
        hours: 4,
        note: "Cleaned the spool and bore and flushed the circuit"
      }
    ],
    charges: [],
    assignments: [
      {
        weekday: 0,
        plannedHours: 4,
        note: "Bring cold-start test oil and a spare spool"
      },
      { weekday: 1, plannedHours: 3 }
    ]
  },
  {
    key: "warranty-repair",
    status: "Completed",
    coverage: "Warranty",
    workSite: "Depot",
    priority: "Medium",
    asset: "in-warranty",
    openedWorkdaysBack: 30,
    problem: "Port A leaks at the fitting after installation.",
    findings: "The port A thread was cut 0.1 mm undersize at the factory.",
    resolution:
      "Re-cut the port A thread to size, fitted a new seal and pressure-tested the block.",
    repairable: true,
    time: [
      { workdaysBack: 28, hours: 5 },
      { workdaysBack: 27, hours: 3.5 }
    ],
    charges: [],
    completedWorkdaysBack: 27
  },
  {
    key: "invoiced",
    status: "Invoiced",
    coverage: "Billable",
    workSite: "Customer Site",
    priority: "Medium",
    asset: "labor-ended",
    openedWorkdaysBack: 18,
    problem: "The pressure gauge port weeps oil.",
    findings:
      "The gauge adapter was over-torqued on site and its seal is extruded.",
    resolution:
      "Replaced the adapter seal, torqued it to specification and ran a pressure test.",
    repairable: true,
    estimate: {
      status: "Accepted",
      sentWorkdaysBack: 16,
      respondedWorkdaysBack: 15,
      respondedBy: "Lucia Bertrand",
      lines: [
        { quantity: 8, unitPrice: 125 },
        {
          item: "CMM Program Development",
          description: "CMM re-inspection program after the repair",
          quantity: 1,
          unitPrice: 1600
        }
      ]
    },
    time: [
      { workdaysBack: 14, hours: 4 },
      { workdaysBack: 13, hours: 3.5 },
      {
        workdaysBack: 13,
        hours: 1,
        billable: false,
        note: "Travel to site, not billed"
      }
    ],
    charges: [
      {
        item: "CMM Program Development",
        description: "CMM re-inspection program after the repair",
        quantity: 1,
        unitPrice: 1600
      }
    ],
    completedWorkdaysBack: 12,
    invoiceWorkdaysBack: 11
  }
];

/**
 * Rental agreements over the fleet units (accounting FIXED_ASSETS "fleet-*").
 * The Active one is open-ended, so every line classifies as a Rental.
 */
export const RENTAL_AGREEMENTS: RentalAgreementSpec[] = [
  {
    key: "active",
    customer: "Dominion Ag Equipment",
    customerReference: "DAE-30562",
    primaryContact: "Bertrand",
    contacts: [{ contact: "Holloway", role: "Site contact" }],
    status: "Active",
    startOffset: -45,
    billingCycle: "Calendar Month",
    billingTiming: "Advance",
    lines: [
      {
        fixedAsset: "fleet-1",
        rateUnit: "Month",
        rate: 190,
        fairValue: 2310,
        economicLifeMonths: 60,
        deliveredOffset: -40
      },
      {
        fixedAsset: "fleet-2",
        rateUnit: "Month",
        rate: 190,
        fairValue: 2310,
        economicLifeMonths: 60
      }
    ],
    charges: [
      {
        line: 1,
        description: "Freight and install",
        amount: 240,
        dateOffset: -40
      }
    ]
  },
  {
    key: "draft",
    customer: "Cedar Valley Hydraulics",
    primaryContact: "Ellwood",
    status: "Draft",
    startOffset: 14,
    endOffset: 379,
    billingCycle: "Calendar Month",
    billingTiming: "Advance",
    lines: [
      {
        fixedAsset: "fleet-3",
        rateUnit: "Month",
        rate: 190,
        fairValue: 2310,
        economicLifeMonths: 60
      }
    ]
  }
];

export const precisionSales: SalesData = {
  opportunities: OPPORTUNITIES,
  statusOrders: STATUS_ORDERS,
  releasedOrders: RELEASED_ORDERS,
  salesReturns: SALES_RETURNS,
  contracts: CONTRACTS,
  customerPortals: ["Cedar Valley Hydraulics", "Dominion Ag Equipment"],
  customerBankAccounts: [
    {
      customer: "Cedar Valley Hydraulics",
      name: "Cedar Valley remittance",
      bankName: "Prairie State Bank (demo)",
      accountHolderName: "Cedar Valley Hydraulics Inc.",
      countryCode: "US",
      currencyCode: "USD",
      accountNumber: "DEMO-5521-8804",
      bankCode: "DEMO-071000",
      isPrimary: true
    },
    {
      customer: "Granite State Instruments",
      name: "Granite State operating",
      bankName: "Merrimack Trust (demo)",
      accountHolderName: "Granite State Instruments LLC",
      countryCode: "US",
      currencyCode: "USD",
      accountNumber: "DEMO-6640-2217",
      isPrimary: true
    },
    {
      customer: "Dominion Ag Equipment",
      name: "Dominion payables",
      bankName: "Heartland Farm Credit (demo)",
      accountHolderName: "Dominion Ag Equipment Co.",
      countryCode: "US",
      currencyCode: "USD",
      accountNumber: "DEMO-7719-3358",
      bankCode: "DEMO-051000",
      isPrimary: true
    },
    {
      customer: "Solstice Medical Devices",
      name: "Solstice treasury",
      bankName: "Twin Cities Commerce (demo)",
      accountHolderName: "Solstice Medical Devices Inc.",
      countryCode: "US",
      currencyCode: "USD",
      accountNumber: "DEMO-9034-4471",
      isPrimary: true
    }
  ],
  customerAssets: CUSTOMER_ASSETS,
  serviceLaborRates: { cost: 54, bill: 125 },
  serviceJobs: SERVICE_JOBS,
  rentalAgreements: RENTAL_AGREEMENTS
};
