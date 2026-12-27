// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ItemSpec, MakeMethodSpec } from "../../types.ts";

// ---------------------------------------------------------------------------
// The parts, tools and kit of a yo-yo, for a method built live in the method
// editor. The yo-yo itself (YO-1000) is left out on purpose: the demo creates
// it and writes its method, so the seed must not take its part number.
// Its operations run on the foundation's Final Inspection, Clean Room
// Assembly, PCB Assembly and Machining processes.
//   YO-12xx kits, YO-2xxx bought parts, YO-Txx tools.
// ---------------------------------------------------------------------------

export const YO_BUY_PARTS: ItemSpec[] = [
  {
    readableId: "YO-2001",
    name: "HALF, BODY, YO-YO, MACHINED",
    type: "Part",
    standardCost: 4.5,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "YO-2002",
    name: "BEARING, SIZE C, CERAMIC HYBRID",
    type: "Part",
    standardCost: 2.4,
    defaultMethodType: "Pull from Inventory",
    // Tracked, so the shop floor asks for its lot.
    trackingType: "Batch",
    thumbnail: "FS-2002"
  },
  {
    readableId: "YO-2003",
    name: "AXLE, M4 X 10, STAINLESS",
    type: "Part",
    standardCost: 0.35,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "YO-2004",
    name: "PAD, RESPONSE, SILICONE, 19 MM",
    type: "Part",
    standardCost: 0.2,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "YO-2005",
    name: "STRING, POLYESTER, 1.2 M",
    type: "Part",
    standardCost: 0.15,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "YO-2006",
    name: "CARD, CARE, PRINTED",
    type: "Part",
    standardCost: 0.08,
    defaultMethodType: "Pull from Inventory",
    thumbnail: "FS-2007"
  },
  {
    readableId: "YO-2007",
    name: "TAG, NFC, AUTHENTICITY",
    type: "Part",
    standardCost: 1.1,
    defaultMethodType: "Pull from Inventory",
    // Tracked, so the shop floor asks for its serial.
    trackingType: "Serial"
  }
];

export const YO_TOOLS: ItemSpec[] = [
  {
    readableId: "YO-T01",
    name: "PRESS, ARBOR, 1 TON",
    type: "Tool",
    standardCost: 180,
    defaultMethodType: "Pull from Inventory",
    thumbnail: "FS-T01"
  },
  {
    readableId: "YO-T02",
    name: "CALIPER, DIGITAL, 150 MM",
    type: "Tool",
    standardCost: 35,
    defaultMethodType: "Pull from Inventory",
    thumbnail: "FS-T03"
  },
  {
    readableId: "YO-T03",
    name: "STAND, SPIN TEST",
    type: "Tool",
    standardCost: 60,
    defaultMethodType: "Pull from Inventory",
    thumbnail: "FS-T04"
  },
  {
    readableId: "YO-T04",
    name: "REAMER, BEARING SEAT, CARBIDE",
    type: "Tool",
    standardCost: 85,
    defaultMethodType: "Pull from Inventory",
    thumbnail: "FS-T12"
  }
];

export const YO_MAKE_PARTS: ItemSpec[] = [
  {
    // Loose Kit and Make to Order: a line of it is a kit without asking.
    readableId: "YO-1200",
    name: "KIT, YO-YO ASSEMBLY",
    type: "Part",
    standardCost: 1.18,
    replenishment: "Make",
    looseKit: true
  }
];

export const YO_METHODS: MakeMethodSpec[] = [
  {
    // No operations. A yo-yo takes two pads: the third is a spare, which the
    // editor shows as used at no step.
    readableId: "YO-1200",
    released: true,
    bom: [
      { component: "YO-2003", quantity: 1, order: 1 },
      { component: "YO-2004", quantity: 3, order: 2 },
      { component: "YO-2005", quantity: 1, order: 3 },
      { component: "YO-2006", quantity: 1, order: 4 }
    ],
    bop: []
  }
];
