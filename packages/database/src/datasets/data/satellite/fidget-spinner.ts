// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ItemSpec, MakeMethodSpec } from "../../types.ts";

// ---------------------------------------------------------------------------
// FS-1000, a tri-arm fidget spinner: a small serial-tracked product whose
// method shows every piece of the method editor and the MES on one screen.
// Steps on each operation, parts and tools linked to the steps they serve, a
// kit (FS-1200) whose caps go to two different steps, and five corrections:
// back to the same operation, on to the next, and back to an earlier one.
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
  }
];

export const FS_CONSUMABLES: ItemSpec[] = [
  {
    readableId: "FS-3001",
    name: "COMPOUND, RETAINING, BEARING MOUNT",
    type: "Consumable",
    standardCost: 0.05,
    defaultMethodType: "Pull from Inventory"
  },
  {
    readableId: "FS-3002",
    name: "BOX, GIFT, SPINNER",
    type: "Consumable",
    standardCost: 0.35,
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
    name: "KIT, FINGER CAP SET",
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
    // A kit: no operations. Its caps are issued with it at FS-1000 operation 3
    // and used at two of that operation's steps.
    readableId: "FS-1200",
    bom: [
      { component: "FS-2004", quantity: 1, order: 1 },
      { component: "FS-2005", quantity: 1, order: 2 }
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
        component: "FS-3001",
        quantity: 1,
        order: 2,
        operation: 2,
        steps: ["Apply retaining compound to the bores"]
      },
      {
        component: "FS-2002",
        quantity: 1,
        order: 3,
        operation: 2,
        steps: ["Press center bearing"]
      },
      {
        component: "FS-2003",
        quantity: 3,
        order: 4,
        operation: 2,
        steps: ["Press a weight into each arm"]
      },
      {
        component: "FS-1200",
        quantity: 1,
        order: 5,
        operation: 3,
        methodType: "Make to Order",
        kit: true,
        uses: [
          { item: "FS-2005", quantity: 1, step: "Press bottom finger cap" },
          { item: "FS-2004", quantity: 1, step: "Press top finger cap" }
        ]
      },
      {
        component: "FS-3002",
        quantity: 1,
        order: 6,
        operation: 4,
        steps: ["Box and label"]
      }
    ],
    bop: [
      {
        process: "Ultrasonic Cleaning",
        workCenter: "PCB Lab",
        description: "Deburr and clean body by hand",
        order: 1,
        laborTime: 2,
        laborUnit: "Minutes/Piece",
        machineTime: 5,
        machineUnit: "Minutes/Piece",
        tools: [
          {
            tool: "FS-T03",
            quantity: 1,
            order: 2,
            steps: ["Measure center bore"]
          }
        ],
        steps: [
          {
            name: "Deburr arm edges",
            type: "Task",
            instruction:
              "Break every edge on the three arms. No sharp corners where a finger can catch."
          },
          { name: "Ultrasonic clean, 5 minutes", type: "Task" },
          {
            // A trial kept on the method but off, so jobs leave it out.
            name: "Bead blast the arm faces",
            type: "Task",
            instruction:
              "Trial finish: bead blast each arm face for 10 seconds. Off until the finish is approved.",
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
          }
        ],
        steps: [
          { name: "Apply retaining compound to the bores", type: "Task" },
          {
            name: "Press center bearing",
            type: "Task",
            instruction:
              "Seat the bearing on the 608 fixture and press until the outer race is flush with the body."
          },
          { name: "Press a weight into each arm", type: "Task" },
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
        description: "Fit finger caps and spin test",
        order: 3,
        laborTime: 2,
        laborUnit: "Minutes/Piece",
        tools: [
          {
            tool: "FS-T04",
            quantity: 1,
            order: 6,
            steps: ["Spin time from one flick"]
          }
        ],
        steps: [
          { name: "Press bottom finger cap", type: "Task" },
          { name: "Press top finger cap", type: "Task" },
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
        order: 4,
        laborTime: 1,
        laborUnit: "Minutes/Piece",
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
            operation: 3,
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
            steps: [{ name: "Press both caps back on", type: "Task" }]
          }
        ]
      },
      {
        name: "Cosmetic touch-up",
        description: "Grade B: light marks on the body.",
        returnTo: "Continue",
        triggers: [{ operation: 4, step: "Finish grade", listValue: "B" }],
        operations: [
          {
            process: "Ultrasonic Cleaning",
            workCenter: "PCB Lab",
            description: "Polish out marks",
            order: 1,
            laborTime: 2,
            laborUnit: "Minutes/Piece",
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
            steps: [{ name: "Re-seat the proud part", type: "Task" }]
          }
        ]
      },
      {
        // Back to an earlier operation: the stripped body is pressed again
        // from operation 2 and runs every operation after it.
        name: "Strip and rebuild",
        description:
          "Graded Reject: strip the body and rebuild it from the bearing press.",
        returnTo: "Earlier Operation",
        backTo: 2,
        maxAttempts: 1,
        triggers: [{ operation: 4, step: "Finish grade", listValue: "Reject" }],
        operations: [
          {
            process: "Bearing Pressing",
            workCenter: "Clean Room Bay A",
            description: "Remove caps, bearing and weights",
            order: 1,
            laborTime: 5,
            laborUnit: "Minutes/Piece",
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
