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

export const SAT_PRICE_BREAKS: readonly PriceBreak[] = [
  { quantity: 1, unitPrice: 1950000, leadTime: 240 },
  { quantity: 5, unitPrice: 1840000, leadTime: 270, discountPercent: 0.03 },
  { quantity: 10, unitPrice: 1725000, leadTime: 300, discountPercent: 0.06 },
  { quantity: 25, unitPrice: 1580000, leadTime: 360, discountPercent: 0.1 }
];

export const EPS_PRICE_BREAKS: readonly PriceBreak[] = [
  { quantity: 2, unitPrice: 128000, leadTime: 120 },
  {
    quantity: 10,
    unitPrice: 118000,
    leadTime: 150,
    discountPercent: 0.05,
    shippingCost: 2400
  }
];

/**
 * The Sent quote is the one the docs screenshot at /share/quote/:externalLinkId.
 * The expiration offset must stay positive or the public page renders its
 * Expired state instead of the quote.
 */
export const NOVASAT_QUOTE_EXPIRATION_OFFSET = 321;

/**
 * Three deliveries of the same make part, three weeks apart. Gives the docs a
 * real delivery schedule, and three Make to Order lines with no job attached is
 * what puts the "Jobs Required" / Create Jobs card on the order.
 */
export const STAGGERED_DELIVERIES: StaggeredDeliverySpec[] = [
  { key: "1", promisedDateOffset: 22, sortOrder: 1 },
  { key: "2", promisedDateOffset: 43, sortOrder: 2 },
  { key: "3", promisedDateOffset: 64, sortOrder: 3 }
];

export const OPPORTUNITIES: SalesOpportunitySpec[] = [
  {
    log: "opportunity 1 — full chain (ORBSEC)",
    ref: "opp:orbsec",
    customer: "ORBSEC Defense",
    rfq: {
      ref: "rfq:orbsec",
      status: "Quoted",
      rfqDateOffset: -377,
      expirationOffset: -316,
      externalNotes: "GEO surveillance constellation — 3 buses required.",
      lines: [
        {
          item: "SAT-1000",
          customerPartId: "ORBSEC-SAT-001",
          quantity: [3],
          order: 1
        }
      ]
    },
    quote: {
      ref: "quote:orbsec",
      createdOffset: -330,
      status: "Ordered",
      externalNotes: "Quote for 3× ESPA-class satellite buses.",
      lines: [
        {
          ref: "quoteline:orbsec:sat",
          item: "SAT-1000",
          status: "Complete",
          sortOrder: 1,
          priceBreaks: [{ quantity: 3, unitPrice: 1800000, leadTime: 260 }]
        }
      ]
    },
    order: {
      ref: "so:orbsec",
      status: "In Progress",
      orderDateOffset: -302,
      lines: [
        {
          ref: "soline:orbsec:sat",
          item: "SAT-1000",
          saleQuantity: 3,
          unitPrice: 1800000,
          status: "In Progress"
        }
      ]
    },
    shipment: {
      ref: "shp:orbsec",
      status: "Draft",
      lines: [
        {
          item: "SAT-1000",
          orderQuantity: 3,
          outstandingQuantity: 3,
          shippedQuantity: 0,
          unitPrice: 1800000
        }
      ]
    },
    invoice: {
      ref: "inv:orbsec",
      status: "Draft",
      subtotal: 5400000,
      totalAmount: 5400000,
      dateIssuedOffset: -285,
      lines: [{ item: "SAT-1000", quantity: 3, unitPrice: 1800000 }]
    }
  },
  {
    log: "opportunity 2 — quote sent (NovaSat)",
    ref: "opp:novasat",
    customer: "NovaSat Networks",
    quote: {
      ref: "quote:novasat",
      createdOffset: -20,
      assignee: "self",
      status: "Sent",
      expirationOffset: NOVASAT_QUOTE_EXPIRATION_OFFSET,
      lines: [
        {
          ref: "quoteline:novasat:sat",
          item: "SAT-1000",
          status: "Complete",
          sortOrder: 1,
          priceBreaks: SAT_PRICE_BREAKS
        },
        {
          ref: "quoteline:novasat:eps",
          item: "EPS-001",
          status: "Complete",
          sortOrder: 2,
          priceBreaks: EPS_PRICE_BREAKS
        }
      ],
      externalLink: {
        ref: "quotelink:novasat",
        expiresOffset: NOVASAT_QUOTE_EXPIRATION_OFFSET
      }
    }
  },
  {
    log: "opportunity 3 — RFQ only (Apex)",
    ref: "opp:apex",
    customer: "Apex Space Research",
    rfq: {
      ref: "rfq:apex",
      assignee: "self",
      status: "Ready for Quote",
      rfqDateOffset: -285,
      externalNotes:
        "University research program — 1 structural frame for test campaign.",
      lines: [
        {
          item: "BUS-STR-001",
          customerPartId: "APX-STR-001",
          quantity: [1],
          order: 1
        }
      ]
    }
  },
  {
    log: "opportunity 4 — confirmed SO (PolarView)",
    ref: "opp:polar",
    customer: "PolarView Earth",
    quote: {
      ref: "quote:polar",
      createdOffset: -270,
      status: "Ordered",
      lines: [
        {
          ref: "quoteline:polar:sat",
          item: "SAT-1000",
          status: "Complete",
          sortOrder: 1,
          priceBreaks: [{ quantity: 1, unitPrice: 1800000, leadTime: 240 }]
        }
      ]
    },
    order: {
      ref: "so:polar",
      status: "Confirmed",
      orderDateOffset: -255,
      lines: [
        {
          ref: "soline:polar:sat",
          item: "SAT-1000",
          saleQuantity: 1,
          unitPrice: 1800000,
          status: "Ordered"
        }
      ]
    }
  },

  {
    log: "opportunity 5 — RFQ draft (Apex, radiation test frame)",
    ref: "opp:apex-frame",
    customer: "Apex Space Research",
    rfq: {
      ref: "rfq:apex-frame",
      assignee: "self",
      status: "Draft",
      rfqDateOffset: -3,
      externalNotes:
        "Inquiry being logged — second structural frame for radiation test rig.",
      lines: [
        {
          item: "BUS-STR-001",
          customerPartId: "APX-STR-002",
          quantity: [1],
          order: 1
        }
      ]
    }
  },
  {
    log: "opportunity 6 — no-quoted RFQ, lost quote (ORBSEC crewed-rating)",
    ref: "opp:orbsec-crewed",
    customer: "ORBSEC Defense",
    rfq: {
      ref: "rfq:orbsec-crewed",
      status: "Closed",
      rfqDateOffset: -95,
      expirationOffset: -50,
      noQuoteReason: "Out of Scope",
      externalNotes:
        "Crewed-rated avionics variant — outside our qualification envelope.",
      lines: [
        {
          item: "ADCS-001",
          customerPartId: "ORBSEC-ADCS-CR1",
          quantity: [2],
          order: 1
        }
      ]
    },
    quote: {
      ref: "quote:orbsec-crewed",
      createdOffset: -80,
      status: "Lost",
      externalNotes: "Declined to bid the crewed-rating line.",
      lines: [
        {
          ref: "quoteline:orbsec-crewed:adcs",
          item: "ADCS-001",
          status: "No Quote",
          sortOrder: 1,
          priceBreaks: []
        }
      ]
    }
  },
  {
    log: "opportunity 7 — quote draft (PolarView imager bus)",
    ref: "opp:polar-imager",
    customer: "PolarView Earth",
    quote: {
      ref: "quote:polar-imager",
      createdOffset: -4,
      assignee: "self",
      status: "Draft",
      externalNotes:
        "Working draft — imager-optimized bus pricing in progress.",
      lines: [
        {
          ref: "quoteline:polar-imager:sat",
          configuration: {
            payload_mass_kg: 180,
            orbit_regime: "SSO",
            propulsion_module: true
          },
          item: "SAT-1000",
          status: "Not Started",
          sortOrder: 1,
          priceBreaks: [{ quantity: 1, unitPrice: 1850000, leadTime: 250 }]
        }
      ]
    }
  },
  {
    log: "opportunity 8 — partial quote (NovaSat gateway subsystems)",
    ref: "opp:novasat-gateway",
    customer: "NovaSat Networks",
    quote: {
      ref: "quote:novasat-gateway",
      createdOffset: -9,
      status: "Partial",
      expirationOffset: 45,
      externalNotes:
        "EPS line released to the customer; comms line still in engineering review.",
      lines: [
        {
          ref: "quoteline:novasat-gateway:eps",
          item: "EPS-001",
          status: "Complete",
          sortOrder: 1,
          priceBreaks: [{ quantity: 2, unitPrice: 122000, leadTime: 140 }]
        },
        {
          ref: "quoteline:novasat-gateway:comms",
          item: "COMMS-001",
          status: "In Progress",
          sortOrder: 2,
          priceBreaks: [{ quantity: 2, unitPrice: 112000, leadTime: 160 }]
        }
      ]
    }
  },
  {
    log: "opportunity 9 — cancelled quote (Apex cubesat pathfinder)",
    ref: "opp:apex-pathfinder",
    customer: "Apex Space Research",
    quote: {
      ref: "quote:apex-pathfinder",
      createdOffset: -150,
      status: "Cancelled",
      externalNotes: "Program defunded before pricing was issued.",
      lines: [
        {
          ref: "quoteline:apex-pathfinder:eps",
          item: "EPS-001",
          status: "Complete",
          sortOrder: 1,
          priceBreaks: [{ quantity: 1, unitPrice: 126000, leadTime: 130 }]
        }
      ]
    }
  },
  {
    log: "opportunity 10 — expired quote (PolarView spare wing)",
    ref: "opp:polar-wing",
    customer: "PolarView Earth",
    quote: {
      ref: "quote:polar-wing",
      createdOffset: -44,
      status: "Expired",
      expirationOffset: -14,
      externalNotes: "30-day pricing lapsed without a PO.",
      lines: [
        {
          ref: "quoteline:polar-wing:saw",
          item: "SAW-001",
          status: "Complete",
          sortOrder: 1,
          priceBreaks: [{ quantity: 1, unitPrice: 36500, leadTime: 90 }]
        }
      ]
    }
  },
  {
    log: "sales order — Needs Approval (ORBSEC propulsion spares)",
    ref: "opp:orbsec-prop",
    customer: "ORBSEC Defense",
    order: {
      ref: "so:orbsec-prop",
      assignee: "self",
      status: "Needs Approval",
      orderDateOffset: -2,
      lines: [
        {
          ref: "soline:orbsec-prop:tank",
          item: "TANK-TI-4L",
          saleQuantity: 2,
          unitPrice: 4800,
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
    customer: "NovaSat Networks",
    item: "BUS-STR-001",
    status: "Confirmed",
    lineStatus: "Ordered",
    orderDateOffset: -220,
    unitPrice: 240000
  },
  {
    key: "draft",
    customer: "Apex Space Research",
    item: "EPS-001",
    status: "Draft",
    lineStatus: "Ordered",
    orderDateOffset: -213,
    unitPrice: 95000
  },
  {
    key: "paused",
    customer: "ORBSEC Defense",
    item: "ADCS-001",
    status: "In Progress",
    lineStatus: "In Progress",
    orderDateOffset: -268,
    unitPrice: 130000
  },
  {
    key: "completed",
    customer: "PolarView Earth",
    item: "COMMS-001",
    status: "Completed",
    lineStatus: "Completed",
    orderDateOffset: -437,
    unitPrice: 110000
  },
  {
    key: "closed",
    customer: "NovaSat Networks",
    item: "PROP-001",
    status: "Closed",
    lineStatus: "Completed",
    orderDateOffset: -456,
    unitPrice: 175000
  },
  {
    key: "cancelled",
    customer: "Apex Space Research",
    item: "HARNESS-001",
    status: "Cancelled",
    lineStatus: "Ordered",
    orderDateOffset: -339,
    unitPrice: 42000
  }
];

/**
 * Released order — "To Ship and Invoice". The status is written by the app
 * (confirmSalesOrder), not derived by a trigger, but it must still agree with
 * what getSalesOrderStatus would compute: nothing sent and nothing invoiced.
 */
export const RELEASED_ORDERS: SalesOpportunitySpec[] = [
  {
    log: "sales order — To Ship and Invoice (NovaSat, staggered deliveries)",
    ref: "opp:toshipinvoice",
    customer: "NovaSat Networks",
    order: {
      ref: "so:toshipinvoice",
      assignee: "self",
      status: "To Ship and Invoice",
      orderDateOffset: -10,
      lines: [
        ...STAGGERED_DELIVERIES.map((delivery) => ({
          ref: `soline:toshipinvoice:${delivery.key}`,
          // The tier appends the resolved promised date — it only exists at apply time.
          log: `  delivery ${delivery.key}`,
          item: "SAW-001",
          saleQuantity: 30,
          unitPrice: 35000,
          status: "Ordered",
          promisedDateOffset: delivery.promisedDateOffset,
          sortOrder: delivery.sortOrder
        })),
        // A weekly delivery schedule: one line split into four dated deliveries.
        {
          ref: "soline:toshipinvoice:weekly",
          item: "PCB-EPS-R1",
          saleQuantity: 8,
          unitPrice: 4200,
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
    log: "sales order — To Invoice (NovaSat, posted spare-transponder shipment)",
    ref: "opp:novasat-spares",
    customer: "NovaSat Networks",
    order: {
      ref: "so:novasat-spares",
      status: "To Invoice",
      orderDateOffset: -30,
      lines: [
        {
          ref: "soline:novasat-spares:txrx",
          item: "TXRX-SBAND",
          saleQuantity: 2,
          unitPrice: 15900,
          status: "Completed"
        }
      ]
    },
    shipment: {
      ref: "shp:novasat-spares",
      status: "Posted",
      postedOffset: -18,
      lines: [
        {
          item: "TXRX-SBAND",
          orderQuantity: 2,
          outstandingQuantity: 0,
          shippedQuantity: 2,
          unitPrice: 15900,
          fromShelf: "A2-L2"
        }
      ]
    }
  },
  {
    log: "sales order — To Ship and Invoice (ORBSEC, partial thruster shipment)",
    ref: "opp:orbsec-thrusters",
    customer: "ORBSEC Defense",
    order: {
      ref: "so:orbsec-thrusters",
      status: "To Ship and Invoice",
      orderDateOffset: -21,
      lines: [
        {
          ref: "soline:orbsec-thrusters:thr",
          item: "THR-HYDRA-1N",
          saleQuantity: 4,
          unitPrice: 11400,
          status: "In Progress"
        }
      ]
    },
    shipment: {
      ref: "shp:orbsec-thrusters",
      status: "Posted",
      postedOffset: -9,
      lines: [
        {
          item: "THR-HYDRA-1N",
          orderQuantity: 4,
          outstandingQuantity: 2,
          shippedQuantity: 2,
          unitPrice: 11400,
          fromShelf: "A3-L1"
        }
      ]
    }
  },
  {
    log: "sales order — To Ship (Apex, voided valve shipment)",
    ref: "opp:apex-valves",
    customer: "Apex Space Research",
    order: {
      ref: "so:apex-valves",
      status: "To Ship",
      orderDateOffset: -14,
      lines: [
        {
          ref: "soline:apex-valves:vlv",
          item: "VLV-SOLENOID-LP",
          saleQuantity: 8,
          unitPrice: 1550,
          status: "Ordered"
        }
      ]
    },
    shipment: {
      ref: "shp:apex-valves",
      status: "Voided",
      lines: [
        {
          item: "VLV-SOLENOID-LP",
          orderQuantity: 8,
          outstandingQuantity: 8,
          shippedQuantity: 0,
          unitPrice: 1550
        }
      ]
    }
  },

  // accounting.ts settles "paid" and "partial" by these sinv keys.
  {
    log: "sales invoice — Submitted (PolarView bearing spares)",
    ref: "opp:polar-bearings",
    customer: "PolarView Earth",
    order: {
      ref: "so:polar-bearings",
      status: "Invoiced",
      orderDateOffset: -35,
      lines: [
        {
          ref: "soline:polar-bearings:brg",
          item: "BRG-6201",
          saleQuantity: 20,
          unitPrice: 27,
          status: "Completed"
        }
      ]
    },
    invoice: {
      ref: "inv:polar-bearings",
      key: "submitted",
      status: "Submitted",
      subtotal: 540,
      totalAmount: 540,
      dateIssuedOffset: -20,
      dueDateOffset: 10,
      lines: [{ item: "BRG-6201", quantity: 20, unitPrice: 27 }]
    }
  },
  {
    log: "sales invoice — Overdue (NovaSat propellant tank)",
    ref: "opp:novasat-tank",
    customer: "NovaSat Networks",
    order: {
      ref: "so:novasat-tank",
      status: "Invoiced",
      orderDateOffset: -60,
      lines: [
        {
          ref: "soline:novasat-tank:tank",
          item: "TANK-TI-4L",
          saleQuantity: 1,
          unitPrice: 4800,
          status: "Completed"
        }
      ]
    },
    invoice: {
      ref: "inv:novasat-tank",
      key: "overdue",
      status: "Overdue",
      subtotal: 4800,
      totalAmount: 4800,
      dateIssuedOffset: -45,
      dueDateOffset: -15,
      lines: [{ item: "TANK-TI-4L", quantity: 1, unitPrice: 4800 }]
    }
  },
  {
    log: "sales invoice — Paid (ORBSEC titanium fastener lot)",
    ref: "opp:orbsec-fasteners",
    customer: "ORBSEC Defense",
    order: {
      ref: "so:orbsec-fasteners",
      status: "Closed",
      orderDateOffset: -90,
      lines: [
        {
          ref: "soline:orbsec-fasteners:fst",
          item: "FST-M4-TI",
          saleQuantity: 500,
          unitPrice: 4,
          status: "Completed"
        }
      ]
    },
    invoice: {
      ref: "inv:orbsec-fasteners",
      key: "paid",
      status: "Paid",
      subtotal: 2000,
      totalAmount: 2000,
      dateIssuedOffset: -75,
      dueDateOffset: -45,
      lines: [{ item: "FST-M4-TI", quantity: 500, unitPrice: 4 }]
    }
  },
  {
    log: "sales invoice — Partially Paid (Apex star tracker)",
    ref: "opp:apex-tracker",
    customer: "Apex Space Research",
    order: {
      ref: "so:apex-tracker",
      status: "Invoiced",
      orderDateOffset: -50,
      lines: [
        {
          ref: "soline:apex-tracker:st",
          item: "ST-050",
          saleQuantity: 1,
          unitPrice: 42000,
          status: "Completed"
        }
      ]
    },
    invoice: {
      ref: "inv:apex-tracker",
      key: "partial",
      status: "Partially Paid",
      subtotal: 42000,
      totalAmount: 42000,
      dateIssuedOffset: -38,
      dueDateOffset: -8,
      lines: [{ item: "ST-050", quantity: 1, unitPrice: 42000 }]
    }
  },
  {
    log: "sales invoice — Voided (PolarView A286 fasteners, wrong bill-to)",
    ref: "opp:polar-fasteners",
    customer: "PolarView Earth",
    order: {
      ref: "so:polar-fasteners",
      status: "To Invoice",
      orderDateOffset: -28,
      lines: [
        {
          ref: "soline:polar-fasteners:fst",
          item: "FST-M6-A286",
          saleQuantity: 100,
          unitPrice: 8,
          status: "Completed"
        }
      ]
    },
    invoice: {
      ref: "inv:polar-fasteners",
      key: "voided",
      status: "Voided",
      subtotal: 800,
      totalAmount: 800,
      dateIssuedOffset: -25,
      lines: [{ item: "FST-M6-A286", quantity: 100, unitPrice: 8 }]
    }
  },
  {
    log: "sales invoice — Credit Note Issued (NovaSat solenoid valves)",
    ref: "opp:novasat-valves",
    customer: "NovaSat Networks",
    order: {
      ref: "so:novasat-valves",
      status: "Closed",
      orderDateOffset: -70,
      lines: [
        {
          ref: "soline:novasat-valves:vlv",
          item: "VLV-SOLENOID-LP",
          saleQuantity: 2,
          unitPrice: 1425,
          status: "Completed"
        }
      ]
    },
    invoice: {
      ref: "inv:novasat-valves",
      key: "credit",
      status: "Credit Note Issued",
      subtotal: 2850,
      totalAmount: 2850,
      dateIssuedOffset: -55,
      dueDateOffset: -25,
      lines: [{ item: "VLV-SOLENOID-LP", quantity: 2, unitPrice: 1425 }]
    }
  },

  // Older overdue invoices, so receivables aging fills every bucket to 61–90.
  {
    log: "sales invoice — Overdue 31–60 days (Apex solenoid valve spares)",
    ref: "opp:apex-valve-spares",
    customer: "Apex Space Research",
    order: {
      ref: "so:apex-valve-spares",
      status: "Invoiced",
      orderDateOffset: -90,
      lines: [
        {
          ref: "soline:apex-valve-spares:vlv",
          item: "VLV-SOLENOID-LP",
          saleQuantity: 4,
          unitPrice: 1425,
          status: "Completed"
        }
      ]
    },
    invoice: {
      ref: "inv:apex-valve-spares",
      status: "Overdue",
      subtotal: 5700,
      totalAmount: 5700,
      dateIssuedOffset: -75,
      dueDateOffset: -45,
      lines: [{ item: "VLV-SOLENOID-LP", quantity: 4, unitPrice: 1425 }]
    }
  },
  {
    log: "sales invoice — Overdue 61–90 days (PolarView propellant tank)",
    ref: "opp:polar-tank",
    customer: "PolarView Earth",
    order: {
      ref: "so:polar-tank",
      status: "Invoiced",
      orderDateOffset: -120,
      lines: [
        {
          ref: "soline:polar-tank:tank",
          item: "TANK-TI-4L",
          saleQuantity: 1,
          unitPrice: 4800,
          status: "Completed"
        }
      ]
    },
    invoice: {
      ref: "inv:polar-tank",
      status: "Overdue",
      subtotal: 4800,
      totalAmount: 4800,
      dateIssuedOffset: -105,
      dueDateOffset: -75,
      lines: [{ item: "TANK-TI-4L", quantity: 1, unitPrice: 4800 }]
    }
  },

  // Each line has a job of its own in production.ts (open or just completed).
  {
    log: "sales order — In Progress (NovaSat subsystem spares, floor load)",
    ref: "opp:floor-novasat",
    customer: "NovaSat Networks",
    order: {
      ref: "so:floor-novasat",
      status: "In Progress",
      orderDateOffset: -32,
      lines: [
        {
          ref: "soline:floor-novasat:eps-pcb",
          item: "PCB-EPS-R1",
          saleQuantity: 4,
          unitPrice: 4200,
          status: "In Progress",
          promisedDateOffset: 5
        },
        {
          ref: "soline:floor-novasat:adcs-pcb",
          item: "PCB-ADCS-R1",
          saleQuantity: 2,
          unitPrice: 5800,
          status: "In Progress",
          promisedDateOffset: 3
        },
        {
          ref: "soline:floor-novasat:saw",
          item: "SAW-001",
          saleQuantity: 1,
          unitPrice: 35000,
          status: "In Progress",
          promisedDateOffset: 3
        },
        {
          ref: "soline:floor-novasat:bus",
          item: "BUS-STR-001",
          saleQuantity: 1,
          unitPrice: 45000,
          status: "In Progress",
          promisedDateOffset: 4
        },
        {
          ref: "soline:floor-novasat:antenna",
          item: "ANT-PATCH-01",
          saleQuantity: 4,
          unitPrice: 1800,
          status: "In Progress",
          promisedDateOffset: 2
        }
      ]
    }
  },
  {
    log: "sales order — In Progress (PolarView constellation refit, floor load)",
    ref: "opp:floor-polar",
    customer: "PolarView Earth",
    order: {
      ref: "so:floor-polar",
      assignee: "self",
      status: "In Progress",
      orderDateOffset: -14,
      lines: [
        {
          ref: "soline:floor-polar:adcs-pcb",
          item: "PCB-ADCS-R1",
          saleQuantity: 3,
          unitPrice: 5800,
          status: "In Progress",
          promisedDateOffset: 8
        },
        {
          ref: "soline:floor-polar:bus",
          item: "BUS-STR-001",
          saleQuantity: 1,
          unitPrice: 45000,
          status: "In Progress",
          promisedDateOffset: 15
        },
        {
          ref: "soline:floor-polar:saw",
          item: "SAW-001",
          saleQuantity: 2,
          unitPrice: 35000,
          status: "In Progress",
          promisedDateOffset: 10
        },
        {
          ref: "soline:floor-polar:prop",
          item: "PROP-001",
          saleQuantity: 1,
          unitPrice: 38000,
          status: "In Progress",
          promisedDateOffset: 24
        },
        {
          ref: "soline:floor-polar:comms",
          item: "COMMS-001",
          saleQuantity: 1,
          unitPrice: 28000,
          status: "In Progress",
          promisedDateOffset: 19
        },
        {
          ref: "soline:floor-polar:harness",
          item: "HARNESS-001",
          saleQuantity: 2,
          unitPrice: 12000,
          status: "In Progress",
          promisedDateOffset: 30
        }
      ]
    }
  }
];

/**
 * Quantities come from the posted shipments above; the Completed RMA books
 * stock back into the shelf it shipped from.
 */
export const SALES_RETURNS: SalesReturnSpec[] = [
  {
    key: "transponder",
    credit: {
      status: "Posted",
      dateOffset: -8,
      lines: [{ line: 1, quantity: 1 }]
    },
    status: "Completed",
    customer: "NovaSat Networks",
    returnReason: "Defective",
    dateOffset: -12,
    salesOrder: "so:novasat-spares",
    lines: [
      { item: "TXRX-SBAND", quantity: 1, unitPrice: 15900, toShelf: "A2-L2" }
    ]
  },
  {
    key: "thruster",
    status: "To Receive",
    customer: "ORBSEC Defense",
    returnReason: "Damaged in Transit",
    dateOffset: -5,
    salesOrder: "so:orbsec-thrusters",
    lines: [{ item: "THR-HYDRA-1N", quantity: 1, unitPrice: 11400 }]
  },
  {
    // A unit back for repair: SAT-1000-S013, the "expired" customer asset.
    // Received, so its service job (SERVICE_JOBS "bus-repair") is open and
    // the RMA is In Progress.
    key: "bus-repair",
    status: "In Progress",
    customer: "Apex Space Research",
    returnReason: "Defective",
    dateOffset: -3,
    lines: [
      {
        item: "SAT-1000",
        quantity: 1,
        unitPrice: 1800000,
        returnType: "Return for Service",
        asset: "expired",
        problem: "Reaction wheel telemetry drops out above 40 °C."
      }
    ]
  },
  {
    key: "bearings",
    status: "Draft",
    customer: "PolarView Earth",
    returnReason: "No Longer Needed",
    dateOffset: -1,
    salesOrder: "so:polar-bearings",
    lines: [{ item: "BRG-6201", quantity: 4, unitPrice: 27 }]
  }
];

/**
 * One Active contract: an implementation fee and two subscriptions on Service
 * items, two months in. Tier 04 marks every invoice dated up to today Billed
 * Externally, so the schedule shows history without drafted invoices.
 */
export const CONTRACTS: ContractSpec[] = [
  {
    key: "novasat-ops",
    name: "NovaSat constellation operations",
    customer: "NovaSat Networks",
    startOffset: -60,
    termMonths: 12,
    renewal: "Renew",
    renewalUpliftPercent: 5,
    billingFrequency: "Month",
    billingAlignment: "Calendar",
    billingTiming: "Advance",
    project: { identifier: "NSOPS" },
    lines: [
      {
        revenueType: "One-time",
        item: "Ground Segment Integration",
        description: "Ground station integration and pass testing",
        quantity: 1,
        rate: 48000,
        startOffset: -60,
        endOffset: -31,
        revenueMethod: "Daily"
      },
      {
        revenueType: "Recurring",
        item: "Mission Operations Support",
        description: "Mission operations, two buses",
        quantity: 2,
        rate: 14500,
        rateUnit: "Month",
        startOffset: -60,
        revenueMethod: "Even Period"
      },
      {
        revenueType: "Recurring",
        item: "Thermal Vacuum Test",
        description:
          "Quarterly thermal vacuum requalification of flight spares",
        quantity: 1,
        rate: 12750,
        rateUnit: "Quarter",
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
    item: "SAT-1000",
    serial: "SAT-1000-S011",
    customer: "NovaSat Networks",
    shippedOffset: -120,
    laborWarrantyEndOffset: 245,
    partsWarrantyEndOffset: 610
  },
  {
    key: "labor-ended",
    item: "SAT-1000",
    serial: "SAT-1000-S012",
    customer: "PolarView Earth",
    shippedOffset: -500,
    laborWarrantyEndOffset: -135,
    partsWarrantyEndOffset: 230
  },
  {
    key: "expired",
    item: "SAT-1000",
    serial: "SAT-1000-S013",
    customer: "Apex Space Research",
    shippedOffset: -900,
    laborWarrantyEndOffset: -535,
    partsWarrantyEndOffset: -170
  }
];

/**
 * Service jobs: one per status the job page and the RMA show. The Open job is
 * the one the "bus-repair" RMA receipt created; Completed and Invoiced carry
 * their completion journal (tier 09), and Invoiced its Draft invoice. No parts:
 * an issued part needs the issue posting's ledger, cost and journal rows.
 */
export const SERVICE_JOBS: ServiceJobSpec[] = [
  {
    key: "bus-repair",
    status: "Open",
    coverage: "Billable",
    workSite: "Depot",
    priority: "High",
    asset: "expired",
    salesReturnLine: { salesReturn: "bus-repair", line: 1 },
    problem: "Reaction wheel telemetry drops out above 40 °C.",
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
      "S-band downlink margin is 3 dB below the link budget on every pass.",
    findings:
      "The feed cable connector at the antenna panel is corroded. The patch antenna tests in specification.",
    repairable: true,
    estimate: {
      status: "Sent",
      sentWorkdaysBack: 3,
      lines: [
        { quantity: 12, unitPrice: 225 },
        {
          item: "Thermal Vacuum Test",
          description: "Post-repair thermal vacuum requalification",
          quantity: 1,
          unitPrice: 12750
        }
      ]
    },
    time: [
      {
        workdaysBack: 4,
        hours: 3,
        note: "On-site VNA sweep of the feed path"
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
    problem: "The star tracker loses lock during eclipse transitions.",
    findings:
      "Stray light from the solar array edge reaches the baffle at one sun angle.",
    repairable: true,
    time: [
      {
        workdaysBack: 2,
        hours: 3.5,
        clock: { start: "08:00:00", end: "11:30:00" },
        note: "Reproduced the loss of lock on the customer's flatsat"
      },
      {
        workdaysBack: 1,
        hours: 4,
        note: "Fitted the extended baffle and re-ran the eclipse profile"
      }
    ],
    charges: [],
    assignments: [
      {
        weekday: 0,
        plannedHours: 4,
        note: "Bring the customer's flatsat harness for the eclipse re-run"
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
    problem: "The battery heater cycles too often in thermal vacuum.",
    findings:
      "The heater controller setpoint band is 0.5 °C, tighter than the specification.",
    resolution:
      "Reset the setpoint band to 2 °C and ran a 24-hour thermal soak with no fault.",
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
    problem: "The solar array drive stalls at one end of travel.",
    findings: "The limit switch bracket has worked loose and trips early.",
    resolution:
      "Re-torqued the bracket, set the limit switch and ran a full travel test.",
    repairable: true,
    estimate: {
      status: "Accepted",
      sentWorkdaysBack: 16,
      respondedWorkdaysBack: 15,
      respondedBy: "Sofia Lindqvist",
      lines: [
        { quantity: 8, unitPrice: 225 },
        {
          item: "Thermal Vacuum Test",
          description: "Post-repair thermal vacuum requalification",
          quantity: 1,
          unitPrice: 12750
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
        item: "Thermal Vacuum Test",
        description: "Post-repair thermal vacuum requalification",
        quantity: 1,
        unitPrice: 12750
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
    customer: "Apex Space Research",
    customerReference: "ASR-4410-RENT",
    primaryContact: "Okonkwo",
    contacts: [{ contact: "Marsh", role: "Site contact" }],
    status: "Active",
    startOffset: -45,
    billingCycle: "Calendar Month",
    billingTiming: "Advance",
    lines: [
      {
        fixedAsset: "fleet-1",
        rateUnit: "Month",
        rate: 650,
        fairValue: 14500,
        economicLifeMonths: 60,
        deliveredOffset: -40
      },
      {
        fixedAsset: "fleet-2",
        rateUnit: "Month",
        rate: 650,
        fairValue: 14500,
        economicLifeMonths: 60
      }
    ],
    charges: [
      {
        line: 1,
        description: "Delivery and on-site checkout",
        amount: 1200,
        dateOffset: -40
      }
    ]
  },
  {
    key: "draft",
    customer: "PolarView Earth",
    primaryContact: "Lindqvist",
    status: "Draft",
    startOffset: 14,
    endOffset: 379,
    billingCycle: "Calendar Month",
    billingTiming: "Advance",
    lines: [
      {
        fixedAsset: "fleet-3",
        rateUnit: "Month",
        rate: 42000,
        fairValue: 990000,
        economicLifeMonths: 60
      }
    ]
  }
];

export const satelliteSales: SalesData = {
  opportunities: OPPORTUNITIES,
  statusOrders: STATUS_ORDERS,
  releasedOrders: RELEASED_ORDERS,
  salesReturns: SALES_RETURNS,
  contracts: CONTRACTS,
  customerPortals: ["NovaSat Networks", "ORBSEC Defense"],
  customerBankAccounts: [
    {
      customer: "ORBSEC Defense",
      name: "ORBSEC remittance",
      bankName: "Potomac Federal Trust (demo)",
      accountHolderName: "ORBSEC Defense Programs LLC",
      countryCode: "US",
      currencyCode: "USD",
      accountNumber: "DEMO-4410-2291",
      bankCode: "DEMO-054001",
      isPrimary: true
    },
    {
      customer: "NovaSat Networks",
      name: "NovaSat operating account",
      bankName: "Bay Commerce Bank (demo)",
      accountHolderName: "NovaSat Networks Inc.",
      countryCode: "US",
      currencyCode: "USD",
      accountNumber: "DEMO-7730-1184",
      bankCode: "DEMO-121000",
      isPrimary: true
    },
    {
      customer: "Apex Space Research",
      name: "Apex grants account",
      bankName: "Commonwealth Scholars Bank (demo)",
      accountHolderName: "Apex Space Research Foundation",
      countryCode: "US",
      currencyCode: "USD",
      accountNumber: "DEMO-2208-5563",
      isPrimary: true
    },
    {
      customer: "PolarView Earth",
      name: "PolarView payables",
      bankName: "Hill Country Bank (demo)",
      accountHolderName: "PolarView Earth Inc.",
      countryCode: "US",
      currencyCode: "USD",
      accountNumber: "DEMO-9051-3370",
      isPrimary: true
    }
  ],
  customerAssets: CUSTOMER_ASSETS,
  serviceLaborRates: { cost: 95, bill: 225 },
  serviceJobs: SERVICE_JOBS,
  rentalAgreements: RENTAL_AGREEMENTS
};
