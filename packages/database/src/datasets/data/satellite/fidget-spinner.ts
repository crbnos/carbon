// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ItemSpec, MakeMethodSpec } from "../../types.ts";

// ---------------------------------------------------------------------------
// FS-1000, a tri-arm fidget spinner: a small serial-tracked product whose
// method shows every piece of the method editor and the MES on one screen.
// Steps on each operation, parts and tools linked to the steps they serve, a
// machined body made in the job (FS-1100), a batch-tracked compound, an
// engraved insert bought to order, and an assembly kit (FS-1200) issued at
// operation 1 whose parts go to steps of four later operations, one of them
// running alongside another; a spare weight and a spares bag stay unplaced.
// Five corrections: back to the same operation, on to the next, and back to
// an earlier one.
//   FS-1xxx made, FS-2xxx bought parts, FS-3xxx consumables, FS-Txx tools.
// ---------------------------------------------------------------------------

export const FS_BUY_PARTS: ItemSpec[] = [
  {
    readableId: "FS-2001",
    name: "PLATE, ALUMINUM 6061-T6, 6 MM",
    type: "Part",
    standardCost: 1.85,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-2002",
    name: "BEARING, 608-2RS, CERAMIC HYBRID",
    type: "Part",
    standardCost: 2.4,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-2003",
    name: "WEIGHT, ARM, BRASS, 22 MM",
    type: "Part",
    standardCost: 0.65,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-2004",
    name: "CAP, FINGER, ALUMINUM, TOP",
    type: "Part",
    standardCost: 0.9,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-2005",
    name: "CAP, FINGER, ALUMINUM, BOTTOM",
    type: "Part",
    standardCost: 0.9,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-2006",
    name: "SHIELD, BEARING, RUBBER",
    type: "Part",
    standardCost: 0.12,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-2007",
    name: "CARD, CARE, PRINTED",
    type: "Part",
    standardCost: 0.08,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-2008",
    name: "DECAL, LOGO, VINYL",
    type: "Part",
    standardCost: 0.15,
    defaultMethodType: "Pull from Inventory"
  },
  {
    // Engraved with the customer's mark for each order, so bought to order.
    readableId: "FS-2009",
    name: "INSERT, CENTER, ENGRAVED",
    type: "Part",
    standardCost: 1.2,
    defaultMethodType: "Purchase to Order"
  },
  {
    readableId: "FS-2010",
    name: "BAG, SPARE PARTS, ZIP",
    type: "Part",
    standardCost: 0.04,
    defaultMethodType: "Pull from Inventory"
  }
];

export const FS_CONSUMABLES: ItemSpec[] = [
  {
    readableId: "FS-3001",
    name: "COMPOUND, RETAINING, BEARING MOUNT",
    type: "Consumable",
    standardCost: 0.05,
    defaultMethodType: "Pull from Inventory",
    // Shelf-life limited: each bottle is a batch the operator scans.
    trackingType: "Batch"
  },
  {
    readableId: "FS-3002",
    name: "BOX, GIFT, SPINNER",
    type: "Consumable",
    standardCost: 0.35,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-3003",
    name: "LABEL, SERIAL, THERMAL",
    type: "Consumable",
    standardCost: 0.02,
    defaultMethodType: "Pull from Inventory"
  }
];

export const FS_TOOLS: ItemSpec[] = [
  {
    readableId: "FS-T01",
    name: "PRESS, ARBOR, 1 TON",
    type: "Tool",
    standardCost: 180,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-T02",
    name: "FIXTURE, BEARING PRESS, 608",
    type: "Tool",
    standardCost: 45,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-T03",
    name: "CALIPER, DIGITAL, 150 MM",
    type: "Tool",
    standardCost: 35,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-T04",
    name: "STAND, SPIN TEST",
    type: "Tool",
    standardCost: 60,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-T05",
    name: "SCANNER, BARCODE, HANDHELD",
    type: "Tool",
    standardCost: 120,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-T06",
    name: "DEBURRING TOOL, SWIVEL BLADE",
    type: "Tool",
    standardCost: 18,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-T07",
    name: "CLEANER, ULTRASONIC, 6 L",
    type: "Tool",
    standardCost: 240,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-T08",
    name: "FIXTURE, CAP PRESS, 22 MM",
    type: "Tool",
    standardCost: 40,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-T09",
    name: "PRINTER, LABEL, THERMAL",
    type: "Tool",
    standardCost: 210,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-T10",
    name: "TIMER, DIGITAL",
    type: "Tool",
    standardCost: 12,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-T11",
    name: "LOUPE, 10X",
    type: "Tool",
    standardCost: 15,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-T12",
    name: "REAMER, 22 MM, CARBIDE",
    type: "Tool",
    standardCost: 85,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-T13",
    name: "BLOW GUN, AIR",
    type: "Tool",
    standardCost: 14,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-T14",
    name: "TOOL, CAP REMOVAL, NYLON",
    type: "Tool",
    standardCost: 4,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-T15",
    name: "WHEEL, BUFFING, BENCH",
    type: "Tool",
    standardCost: 30,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-T16",
    name: "FIXTURE, PRESS-OUT, 608",
    type: "Tool",
    standardCost: 45,
    defaultMethodType: "Pull from Inventory"
  }
];

export const FS_MAKE_PARTS: ItemSpec[] = [
  {
    readableId: "FS-1000",
    name: "FIDGET SPINNER, TRI-ARM",
    type: "Part",
    standardCost: 9.5,
    replenishment: "Make",
    defaultMethodType: "Pull from Inventory",
    // Serial-tracked: a correction is taken by one unit, and maxAttempts
    // counts per unit.
    trackingType: "Serial",
    unitSalePrice: 24
  },
  {
    readableId: "FS-1100",
    name: "BODY, SPINNER, TRI-ARM, MACHINED",
    type: "Part",
    standardCost: 4.2,
    replenishment: "Make"
  },
  {
    readableId: "FS-1200",
    name: "KIT, SPINNER ASSEMBLY",
    type: "Part",
    standardCost: 1.8,
    replenishment: "Make",
    defaultMethodType: "Pull from Inventory"
  }
];

export const FS_METHODS: MakeMethodSpec[] = [
  {
    readableId: "FS-1100",
    bom: [{ component: "FS-2001", quantity: 1, order: 1, operation: 10 }],
    bop: [
      {
        process: "Machining",
        workCenter: "CNC Mill",
        description: "Mill spinner body",
        order: 10,
        setupTime: 15,
        setupUnit: "Total Minutes",
        laborTime: 1,
        laborUnit: "Minutes/Piece",
        machineTime: 6,
        machineUnit: "Minutes/Piece",
        steps: [
          { name: "Load plate and run program SPIN-3ARM", type: "Task" },
          { name: "First article check", type: "Checkbox" }
        ]
      }
    ]
  },
  {
    // A kit: no operations. It is issued at FS-1000 operation 1 and its parts
    // go to steps of operations 2 to 5. One weight and the spares bag are
    // spares no step uses.
    readableId: "FS-1200",
    bom: [
      { component: "FS-2002", quantity: 1, order: 1 },
      { component: "FS-2003", quantity: 4, order: 2 },
      { component: "FS-2006", quantity: 2, order: 3 },
      { component: "FS-2005", quantity: 1, order: 4 },
      { component: "FS-2004", quantity: 1, order: 5 },
      { component: "FS-2007", quantity: 1, order: 6 },
      { component: "FS-2008", quantity: 1, order: 7 },
      { component: "FS-2010", quantity: 1, order: 8 }
    ],
    bop: []
  },
  {
    readableId: "FS-1000",
    bom: [
      {
        component: "FS-1100",
        quantity: 1,
        order: 1,
        operation: 1,
        steps: ["Deburr arm edges"]
      },
      {
        component: "FS-1200",
        quantity: 1,
        order: 2,
        operation: 1,
        methodType: "Make to Order",
        kit: true,
        uses: [
          {
            item: "FS-2002",
            quantity: 1,
            step: "Press center bearing",
            operation: 2
          },
          {
            item: "FS-2003",
            quantity: 3,
            step: "Press a weight into each arm",
            operation: 2
          },
          {
            item: "FS-2006",
            quantity: 2,
            step: "Fit a shield on each side of the bearing",
            operation: 3
          },
          {
            item: "FS-2005",
            quantity: 1,
            step: "Press bottom finger cap",
            operation: 3
          },
          {
            item: "FS-2004",
            quantity: 1,
            step: "Press top finger cap",
            operation: 3
          },
          {
            item: "FS-2007",
            quantity: 1,
            step: "Fold the gift box and add the care card",
            operation: 4
          },
          {
            item: "FS-2008",
            quantity: 1,
            step: "Apply the logo decal",
            operation: 5
          }
        ]
      },
      {
        component: "FS-3001",
        quantity: 1,
        order: 3,
        operation: 2,
        steps: ["Apply retaining compound to the bores"]
      },
      {
        component: "FS-3003",
        quantity: 1,
        order: 4,
        operation: 4,
        steps: ["Print the serial label"]
      },
      {
        component: "FS-3002",
        quantity: 1,
        order: 5,
        operation: 4,
        steps: ["Fold the gift box and add the care card"]
      },
      {
        component: "FS-2009",
        quantity: 1,
        order: 6,
        operation: 5,
        methodType: "Purchase to Order",
        steps: ["Press the engraved insert into the top cap"]
      }
    ],
    bop: [
      {
        process: "Ultrasonic Cleaning",
        workCenter: "PCB Lab",
        description: "Kit, deburr and clean body",
        order: 1,
        laborTime: 2,
        laborUnit: "Minutes/Piece",
        machineTime: 5,
        machineUnit: "Minutes/Piece",
        tools: [
          {
            tool: "FS-T05",
            quantity: 1,
            order: 3,
            steps: ["Scan the assembly kit"]
          },
          {
            tool: "FS-T06",
            quantity: 1,
            order: 4,
            steps: ["Deburr arm edges"]
          },
          {
            tool: "FS-T07",
            quantity: 1,
            order: 5,
            steps: ["Ultrasonic clean, 5 minutes"]
          },
          {
            tool: "FS-T03",
            quantity: 1,
            order: 6,
            steps: ["Measure center bore"]
          }
        ],
        steps: [
          {
            name: "Scan the assembly kit",
            type: "Task",
            instruction:
              "Scan the FS-1200 kit tote. Its parts travel with the unit to the steps that use them."
          },
          {
            name: "Deburr arm edges",
            type: "Task",
            instruction:
              "Break every edge on the three arms. No sharp corners where a finger can catch."
          },
          { name: "Ultrasonic clean, 5 minutes", type: "Task" },
          {
            // A step kept on the method but off, so jobs leave it out.
            name: "Bead blast the arm faces",
            type: "Task",
            instruction:
              "Bead blast each arm face for 10 seconds. Off until the finish is approved.",
            active: false
          },
          {
            name: "Measure center bore",
            type: "Measurement",
            unitOfMeasureCode: "mm",
            minValue: 21.98,
            maxValue: 22.02
          }
        ]
      },
      {
        process: "Bearing Pressing",
        workCenter: "Clean Room Bay A",
        description: "Press bearing and weights on the arbor",
        order: 2,
        setupTime: 5,
        setupUnit: "Total Minutes",
        laborTime: 3,
        laborUnit: "Minutes/Piece",
        tools: [
          {
            tool: "FS-T02",
            quantity: 1,
            order: 4,
            steps: ["Press center bearing"]
          },
          {
            tool: "FS-T01",
            quantity: 1,
            order: 5,
            steps: ["Press center bearing", "Press a weight into each arm"]
          },
          {
            tool: "FS-T05",
            quantity: 1,
            order: 6,
            steps: ["Apply retaining compound to the bores"]
          }
        ],
        steps: [
          {
            name: "Apply retaining compound to the bores",
            type: "Task",
            instruction:
              "Scan the compound bottle first: an expired batch is refused."
          },
          {
            name: "Press center bearing",
            type: "Task",
            instruction:
              "Seat the bearing on the 608 fixture and press until the outer race is flush with the body."
          },
          {
            name: "Press a weight into each arm",
            type: "Task",
            instruction:
              "Three of the kit's four weights. The fourth is a spare: leave it in the tote."
          },
          {
            name: "Bearing and weights seat",
            type: "List",
            listValues: ["Flush", "Proud"]
          }
        ]
      },
      {
        process: "Press Fitting",
        workCenter: "Clean Room Bay A",
        description: "Fit shields and finger caps",
        order: 3,
        laborTime: 2,
        laborUnit: "Minutes/Piece",
        tools: [
          {
            tool: "FS-T08",
            quantity: 1,
            order: 1,
            steps: ["Press bottom finger cap", "Press top finger cap"]
          },
          {
            tool: "FS-T01",
            quantity: 1,
            order: 2,
            steps: ["Press bottom finger cap", "Press top finger cap"]
          }
        ],
        steps: [
          { name: "Fit a shield on each side of the bearing", type: "Task" },
          { name: "Press bottom finger cap", type: "Task" },
          { name: "Press top finger cap", type: "Task" }
        ]
      },
      {
        // Runs alongside operation 3: the packer readies the box while the
        // spinner is in the press.
        process: "Packing",
        workCenter: "QC Bench",
        description: "Ready the gift box and serial label",
        order: 4,
        operationOrder: "With Previous",
        laborTime: 1,
        laborUnit: "Minutes/Piece",
        tools: [
          {
            tool: "FS-T09",
            quantity: 1,
            order: 3,
            steps: ["Print the serial label"]
          }
        ],
        steps: [
          { name: "Print the serial label", type: "Task" },
          { name: "Fold the gift box and add the care card", type: "Task" }
        ]
      },
      {
        process: "Press Fitting",
        workCenter: "Clean Room Bay A",
        description: "Fit insert and decal, spin test",
        order: 5,
        laborTime: 2,
        laborUnit: "Minutes/Piece",
        tools: [
          {
            tool: "FS-T08",
            quantity: 1,
            order: 2,
            steps: ["Press the engraved insert into the top cap"]
          },
          {
            tool: "FS-T01",
            quantity: 1,
            order: 3,
            steps: ["Press the engraved insert into the top cap"]
          },
          {
            tool: "FS-T04",
            quantity: 1,
            order: 6,
            steps: ["Spin time from one flick"]
          },
          {
            tool: "FS-T10",
            quantity: 1,
            order: 7,
            steps: ["Spin time from one flick"]
          }
        ],
        steps: [
          {
            name: "Press the engraved insert into the top cap",
            type: "Task",
            instruction:
              "The insert is engraved for this order. Check the engraving against the sales order before you press it."
          },
          { name: "Apply the logo decal", type: "Task" },
          {
            // No catalog unit measures time, so the seconds are in the text.
            name: "Spin time from one flick",
            type: "Measurement",
            instruction:
              "Flick once on the spin test stand and time the spin in seconds.",
            minValue: 90
          }
        ]
      },
      {
        process: "Packing",
        workCenter: "QC Bench",
        description: "Inspect and pack",
        order: 6,
        laborTime: 1,
        laborUnit: "Minutes/Piece",
        tools: [
          {
            tool: "FS-T11",
            quantity: 1,
            order: 1,
            steps: ["Finish grade"]
          },
          {
            // The packer scans the serial label to close out the unit.
            tool: "FS-T05",
            quantity: 1,
            order: 2,
            steps: ["Box and label"]
          }
        ],
        steps: [
          {
            name: "Finish grade",
            type: "List",
            listValues: ["A", "B", "Reject"]
          },
          { name: "Box and label", type: "Task" },
          { name: "Photo of the finished spinner", type: "File" }
        ]
      }
    ],
    corrections: [
      {
        name: "Ream center bore",
        description: "The bore measured under 21.98 mm.",
        returnTo: "Re-inspect",
        maxAttempts: 2,
        triggers: [
          {
            operation: 1,
            step: "Measure center bore",
            measurementCondition: "Below Minimum"
          }
        ],
        operations: [
          {
            process: "Machining",
            workCenter: "CNC Mill",
            description: "Ream bore to 22.00 mm",
            order: 1,
            laborTime: 3,
            laborUnit: "Minutes/Piece",
            tools: [
              {
                tool: "FS-T12",
                quantity: 1,
                order: 1,
                steps: ["Ream the bore with a 22 mm reamer"]
              },
              {
                tool: "FS-T13",
                quantity: 1,
                order: 2,
                steps: ["Blow out chips"]
              }
            ],
            steps: [
              { name: "Ream the bore with a 22 mm reamer", type: "Task" },
              { name: "Blow out chips", type: "Task" }
            ]
          }
        ]
      },
      {
        name: "Clean and relube bearing",
        description: "Spin time under 90 seconds.",
        returnTo: "Re-inspect",
        maxAttempts: 2,
        triggers: [
          {
            operation: 5,
            step: "Spin time from one flick",
            measurementCondition: "Below Minimum"
          }
        ],
        operations: [
          {
            process: "Press Fitting",
            workCenter: "Clean Room Bay A",
            description: "Remove caps and clean bearing",
            order: 1,
            laborTime: 4,
            laborUnit: "Minutes/Piece",
            tools: [
              {
                tool: "FS-T14",
                quantity: 1,
                order: 1,
                steps: ["Pop off both finger caps"]
              }
            ],
            steps: [
              { name: "Pop off both finger caps", type: "Task" },
              { name: "Flush bearing in solvent", type: "Task" },
              { name: "Add one drop of light oil", type: "Task" }
            ]
          },
          {
            process: "Press Fitting",
            workCenter: "Clean Room Bay A",
            description: "Refit finger caps",
            order: 2,
            laborTime: 1,
            laborUnit: "Minutes/Piece",
            tools: [
              {
                tool: "FS-T08",
                quantity: 1,
                order: 1,
                steps: ["Press both caps back on"]
              },
              {
                tool: "FS-T01",
                quantity: 1,
                order: 2,
                steps: ["Press both caps back on"]
              }
            ],
            steps: [{ name: "Press both caps back on", type: "Task" }]
          }
        ]
      },
      {
        name: "Cosmetic touch-up",
        description: "Grade B: light marks on the body.",
        returnTo: "Continue",
        triggers: [{ operation: 6, step: "Finish grade", listValue: "B" }],
        operations: [
          {
            process: "Ultrasonic Cleaning",
            workCenter: "PCB Lab",
            description: "Polish out marks",
            order: 1,
            laborTime: 2,
            laborUnit: "Minutes/Piece",
            tools: [
              {
                tool: "FS-T15",
                quantity: 1,
                order: 1,
                steps: ["Buff marked arms"]
              }
            ],
            steps: [{ name: "Buff marked arms", type: "Task" }]
          }
        ]
      },
      {
        name: "Re-press bearing and weights",
        description: "A part stands proud of the body.",
        returnTo: "Re-inspect",
        maxAttempts: 1,
        triggers: [
          { operation: 2, step: "Bearing and weights seat", listValue: "Proud" }
        ],
        operations: [
          {
            process: "Bearing Pressing",
            workCenter: "Clean Room Bay A",
            description: "Re-press on the arbor",
            order: 1,
            laborTime: 2,
            laborUnit: "Minutes/Piece",
            tools: [
              {
                tool: "FS-T02",
                quantity: 1,
                order: 1,
                steps: ["Re-seat the proud part"]
              },
              {
                tool: "FS-T01",
                quantity: 1,
                order: 2,
                steps: ["Re-seat the proud part"]
              }
            ],
            steps: [{ name: "Re-seat the proud part", type: "Task" }]
          }
        ]
      },
      {
        // Back to a step of an earlier operation: the bores keep their
        // retaining compound, so the stripped body starts at the bearing press
        // of operation 2 and runs every step and operation after it.
        name: "Strip and rebuild",
        description:
          "Graded Reject: strip the body and rebuild it from the bearing press.",
        returnTo: "Earlier Operation",
        backTo: 2,
        backToStep: "Press center bearing",
        maxAttempts: 1,
        triggers: [{ operation: 6, step: "Finish grade", listValue: "Reject" }],
        operations: [
          {
            process: "Bearing Pressing",
            workCenter: "Clean Room Bay A",
            description: "Remove caps, bearing and weights",
            order: 1,
            laborTime: 5,
            laborUnit: "Minutes/Piece",
            tools: [
              {
                tool: "FS-T14",
                quantity: 1,
                order: 1,
                steps: ["Pop off both finger caps"]
              },
              {
                tool: "FS-T16",
                quantity: 1,
                order: 2,
                steps: ["Press out the bearing and the three weights"]
              },
              {
                tool: "FS-T01",
                quantity: 1,
                order: 3,
                steps: ["Press out the bearing and the three weights"]
              }
            ],
            steps: [
              { name: "Pop off both finger caps", type: "Task" },
              {
                name: "Press out the bearing and the three weights",
                type: "Task"
              },
              {
                name: "Clean old retaining compound from the bores",
                type: "Task"
              }
            ]
          }
        ]
      }
    ]
  }
];
