// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  BatchPropertySpec,
  ConfigurationSpec,
  CustomerPartSpec,
  EnforcementRuleSpec,
  InspectionPlanSpec,
  ItemSpec,
  ItemsData,
  MakeMethodSpec,
  PriceOverrideSpec,
  PricingRuleSpec,
  RevisionLadderSpec,
  SupersessionSpec,
  SupplierLinkSpec
} from "../../types.ts";
import { roboticsAssembly } from "./assembly.ts";

// ---------------------------------------------------------------------------
// Robot item catalog for Helix Robotics Inc.
// Namespace items by type so readableIds can't collide across extension tables.
//   ROB- / ARM- / CTRL- / GRP- / HRN- = Make Parts (Part type)
//   PCB- = Bare boards (buy) and board assemblies (make)
//   DRV- = Servo drive (buy) and drive module (make)
//   MOT- / GBX- / ENC- / SNS- / BRG- / FST- = Buy Parts
//   MAT- = Materials
//   TL-  = Tools
//   Services are keyed by name, not a prefix
//   CN-  = Consumables
// ---------------------------------------------------------------------------

export const BUY_PARTS: ItemSpec[] = [
  // Motion
  {
    readableId: "MOT-AC-750W",
    name: "AC Servo Motor 750W 3000rpm",
    type: "Part",
    replenishment: "Buy",
    // Serial-tracked: the motor serial is what gets scanned into a joint on the
    // floor, and it is what a warranty claim is argued over.
    trackingType: "Serial",
    standardCost: 640,
    unitSalePrice: 960,
    leadTime: 45
  },
  {
    readableId: "MOT-AC-200W",
    name: "AC Servo Motor 200W 3000rpm",
    type: "Part",
    replenishment: "Buy",
    standardCost: 310,
    unitSalePrice: 465,
    leadTime: 45
  },
  {
    readableId: "GBX-HD-80",
    name: "Harmonic Gear Set 80mm 100:1",
    type: "Part",
    replenishment: "Buy",
    standardCost: 1150,
    unitSalePrice: 1725,
    leadTime: 60
  },
  {
    readableId: "GBX-HD-50",
    name: "Harmonic Gear Set 50mm 80:1",
    type: "Part",
    replenishment: "Buy",
    standardCost: 780,
    unitSalePrice: 1170,
    leadTime: 60
  },
  {
    readableId: "ENC-ABS-19",
    name: "Absolute Encoder 19-bit Single-Turn",
    type: "Part",
    replenishment: "Buy",
    // Batch-tracked: receiving captures the lot, and the lot is what a firmware
    // recall from the encoder vendor is scoped to.
    trackingType: "Batch",
    standardCost: 240,
    unitSalePrice: 360,
    leadTime: 30
  },
  // Controls
  {
    readableId: "DRV-SRV-400",
    name: "Servo Drive 400W EtherCAT",
    type: "Part",
    replenishment: "Buy",
    standardCost: 420,
    unitSalePrice: 630,
    leadTime: 45
  },
  {
    readableId: "PCB-BARE-4L",
    name: "Bare PCB 4-Layer 160x100mm",
    type: "Part",
    replenishment: "Buy",
    standardCost: 22,
    leadTime: 21
  },
  {
    readableId: "SNS-FT-6AX",
    name: "Six-Axis Force/Torque Sensor 200N",
    type: "Part",
    replenishment: "Buy",
    standardCost: 3400,
    unitSalePrice: 5100,
    leadTime: 75
  },
  // Mechanical hardware
  {
    readableId: "BRG-CRB-100",
    name: "Crossed Roller Bearing 100mm Bore",
    type: "Part",
    replenishment: "Buy",
    standardCost: 185,
    unitSalePrice: 278,
    leadTime: 30
  },
  {
    readableId: "FST-M8-SS",
    name: "M8 x 25 Socket Head Cap Screw (A4)",
    type: "Part",
    replenishment: "Buy",
    standardCost: 0.85,
    unitSalePrice: 1.4,
    leadTime: 10
  },
  {
    readableId: "FST-M5-SS",
    name: "M5 x 16 Socket Head Cap Screw (A4)",
    type: "Part",
    replenishment: "Buy",
    standardCost: 0.55,
    unitSalePrice: 0.9,
    leadTime: 10
  },
  // Deliberately absent from every BOM: job creation and picking redirect to it via SUPERSESSIONS.
  {
    readableId: "DRV-SRV-400G2",
    name: "Servo Drive 400W EtherCAT Gen2",
    type: "Part",
    replenishment: "Buy",
    standardCost: 460,
    unitSalePrice: 690,
    leadTime: 30
  }
];

export const MATERIALS: ItemSpec[] = [
  {
    readableId: "MAT-AL6061-BIL",
    name: "Aluminum 6061-T6 Billet",
    type: "Material",
    trackingType: "Batch",
    standardCost: 4.2,
    unitOfMeasureCode: "LB",
    leadTime: 10
  },
  {
    readableId: "MAT-STEEL-SHT",
    name: "Cold-Rolled Steel Sheet 2mm",
    type: "Material",
    standardCost: 1.9,
    unitOfMeasureCode: "LB",
    leadTime: 14
  },
  {
    // Bought by the full sheet (about 160 lb of 3 mm galvanized steel).
    readableId: "MAT-GALV-SHT",
    name: "Galvanized Steel Sheet 3mm, 1250 x 2500",
    type: "Material",
    standardCost: 340,
    unitOfMeasureCode: "EA",
    leadTime: 14,
    thumbnail: "MAT-STEEL-SHT"
  },
  {
    readableId: "MAT-CBL-16AWG",
    name: "Shielded Servo Cable 16 AWG",
    type: "Material",
    standardCost: 2.4,
    unitOfMeasureCode: "FOOT",
    leadTime: 14,
    material: {
      substance: "Copper Conductor",
      form: "Cable Spool",
      materialType: "Shielded Servo Cable",
      grade: "16 AWG Tinned",
      finish: "PUR Jacket",
      dimension: "16 AWG x 4 Core"
    }
  },
  {
    readableId: "MAT-CONN-M23",
    name: "M23 Circular Connector Kit",
    type: "Material",
    standardCost: 38,
    unitOfMeasureCode: "EA",
    leadTime: 21
  },
  {
    readableId: "MAT-SOLDER-PST",
    name: "Solder Paste SAC305 500g Jar",
    type: "Material",
    // Batch-tracked: a solder joint failure is traced back to the paste lot.
    trackingType: "Batch",
    standardCost: 78,
    unitOfMeasureCode: "EA",
    leadTime: 7,
    // Partially classified on purpose.
    material: {
      substance: "Solder Alloy",
      grade: "SAC305"
    }
  },
  {
    readableId: "MAT-COAT-UV",
    name: "UV-Cure Conformal Coating 1L",
    type: "Material",
    standardCost: 96,
    unitOfMeasureCode: "EA",
    leadTime: 10
  }
];

export const CONSUMABLES: ItemSpec[] = [
  {
    readableId: "CN-COVER-KIT",
    name: "Arm Protective Cover Kit",
    type: "Consumable",
    standardCost: 210,
    leadTime: 14
  },
  {
    readableId: "CN-GREASE-EP",
    name: "EP Robot Gear Grease",
    type: "Consumable",
    standardCost: 42,
    unitOfMeasureCode: "LB"
  }
];

export const TOOLS: ItemSpec[] = [
  {
    readableId: "TL-TORQUE-M1",
    name: "Torque Wrench Set (Metric)",
    type: "Tool",
    standardCost: 380
  },
  {
    readableId: "TL-BACKLASH-J1",
    name: "Joint Backlash Test Fixture",
    type: "Tool",
    standardCost: 2150
  }
];

export const SERVICES: ItemSpec[] = [
  {
    // A service's readableId is its name.
    readableId: "Robot Calibration & Certification",
    name: "Robot Calibration & Certification",
    type: "Service",
    thumbnail: "SVC-CAL",
    replenishment: "Buy",
    standardCost: 1850,
    leadTime: 21
  },
  {
    // Sold on the demo customer contract (sales.contracts); no bundled thumbnail.
    readableId: "Robot Cell Commissioning",
    name: "Robot Cell Commissioning",
    type: "Service",
    replenishment: "Buy",
    description:
      "On-site installation, teach-in and acceptance of a delivered robot cell.",
    standardCost: 6800
  },
  {
    // Sold on the demo customer contract (sales.contracts); no bundled thumbnail.
    readableId: "Fleet Uptime Support",
    name: "Fleet Uptime Support",
    type: "Service",
    replenishment: "Buy",
    description:
      "Remote monitoring and next-day field service for an installed robot fleet.",
    standardCost: 1400
  }
];

/** Make parts — BOM/BOP built programmatically in the tier */
export const MAKE_PARTS: ItemSpec[] = [
  {
    readableId: "ROB-2000",
    name: "Vertex 10 Six-Axis Robot Arm (Complete)",
    type: "Part",
    replenishment: "Make",
    // Serial-tracked: each arm gets its own genealogy in traceability.
    trackingType: "Serial",
    standardCost: 31900,
    unitSalePrice: 58000
  },
  {
    readableId: "ARM-BASE-001",
    name: "Base & Column Assembly (J1)",
    type: "Part",
    replenishment: "Make",
    standardCost: 3740,
    unitSalePrice: 6800
  },
  {
    readableId: "ARM-LINK-001",
    name: "Upper & Lower Link Assembly",
    type: "Part",
    replenishment: "Make",
    standardCost: 6820,
    unitSalePrice: 12400
  },
  {
    readableId: "DRV-J2-MOD",
    name: "Joint Drive Module (J2/J3)",
    type: "Part",
    replenishment: "Make",
    standardCost: 2140,
    unitSalePrice: 3900
  },
  {
    readableId: "ARM-WRIST-001",
    name: "Three-Axis Wrist Assembly",
    type: "Part",
    replenishment: "Make",
    standardCost: 5280,
    unitSalePrice: 9600
  },
  {
    readableId: "CTRL-100",
    name: "Robot Controller Cabinet",
    type: "Part",
    replenishment: "Make",
    standardCost: 6330,
    unitSalePrice: 11500
  },
  {
    readableId: "PCB-CTRL-R1",
    name: "Motion Control PCB Assembly",
    type: "Part",
    replenishment: "Make",
    standardCost: 539,
    unitSalePrice: 980
  },
  {
    readableId: "PCB-IO-R1",
    name: "Safety I/O Board Assembly",
    type: "Part",
    replenishment: "Make",
    standardCost: 341,
    unitSalePrice: 620
  },
  {
    readableId: "HRN-ARM-001",
    name: "Arm Cable Harness",
    type: "Part",
    replenishment: "Make",
    standardCost: 770,
    unitSalePrice: 1400
  },
  {
    readableId: "GRP-2F-80",
    name: "Two-Finger Parallel Gripper 80mm",
    type: "Part",
    replenishment: "Make",
    standardCost: 3800,
    unitSalePrice: 6900
  },
  {
    readableId: "GRP-JAW-80",
    name: "Gripper Jaw Set 80mm",
    type: "Part",
    replenishment: "Make",
    standardCost: 176,
    unitSalePrice: 320
  }
];

/**
 * BOMs and BOPs, in the order they are inserted — components before the
 * assemblies that consume them.
 * Fractional per-unit quantities are kept to halves, quarters and eighths.
 * Extended quantity is float multiplication, so 0.05 x 3 renders as
 * 0.15000000000000002 on the shop floor — these values multiply out clean.
 */
export const METHODS: MakeMethodSpec[] = [
  {
    readableId: "ARM-BASE-001",
    bom: [
      { component: "MAT-AL6061-BIL", quantity: 22, order: 1 },
      { component: "MOT-AC-750W", quantity: 1, order: 2 },
      { component: "GBX-HD-80", quantity: 1, order: 3 },
      { component: "FST-M8-SS", quantity: 24, order: 4 },
      { component: "CN-GREASE-EP", quantity: 0.25, order: 5 }
    ],
    bop: [
      {
        process: "CNC Machining",
        workCenter: "CNC Mill Cell",
        description: "Machine base casting and column",
        order: 1,
        setupTime: 1,
        machineTime: 3,
        laborTime: 4,
        parameters: [
          { key: "Fixture", value: "FX-BASE-CAST-01" },
          { key: "Coolant", value: "Flood — water-soluble" }
        ]
      },
      {
        process: "Sheet Metal Fabrication",
        workCenter: "CNC Mill Cell",
        description: "Form and weld base cover panels",
        order: 2,
        laborTime: 1.5
      },
      // Sent out to Kappa for hard anodize between machining and assembly.
      {
        process: "Outside Processing",
        description: "Hard anodize (Type III) at supplier",
        order: 3,
        operationType: "Outside Processing",
        supplierProcess: "sp:Kappa Contract Machining:Outside Processing",
        operationLeadTime: 7,
        operationUnitCost: 180,
        laborTime: 0,
        laborUnit: "Total Hours"
      },
      {
        process: "Gearbox Assembly",
        workCenter: "Gearbox Bench",
        description: "Install J1 gear set, motor & torque",
        order: 4,
        laborTime: 3,
        // Gives the MES operation screen an Instructions tab with real steps.
        procedure: "procedure:Arm Base Assembly",
        tools: [{ tool: "TL-TORQUE-M1", quantity: 1 }],
        parameters: [
          { key: "Torque Spec", value: "24 Nm, star pattern" },
          { key: "Gear Grease", value: "EP robot gear grease, 25 g fill" }
        ]
      }
    ]
  },
  {
    readableId: "DRV-J2-MOD",
    bom: [
      { component: "MOT-AC-750W", quantity: 1, order: 1 },
      { component: "GBX-HD-80", quantity: 1, order: 2 },
      { component: "ENC-ABS-19", quantity: 1, order: 3 }
    ],
    bop: [
      {
        process: "Gearbox Assembly",
        workCenter: "Gearbox Bench",
        description: "Press harmonic gear set and lubricate",
        order: 1,
        laborTime: 2
      },
      {
        process: "Gearbox Assembly",
        workCenter: "Gearbox Bench",
        description: "Mate servo motor and absolute encoder",
        order: 2,
        laborTime: 1.5
      },
      {
        process: "Final Inspection",
        workCenter: "Inspection Bench",
        description: "Backlash and holding torque test",
        order: 3,
        laborTime: 1
      }
    ]
  },
  {
    readableId: "PCB-CTRL-R1",
    bom: [
      { component: "PCB-BARE-4L", quantity: 1, order: 1 },
      { component: "MAT-SOLDER-PST", quantity: 0.25, order: 2 },
      { component: "MAT-CONN-M23", quantity: 2, order: 3 }
    ],
    bop: [
      {
        process: "PCB Assembly",
        workCenter: "SMT Line",
        description: "SMT placement & reflow",
        order: 1,
        laborTime: 1.5
      },
      {
        process: "PCB Assembly",
        workCenter: "SMT Line",
        description: "Hand-solder connectors and inspect joints",
        order: 2,
        laborTime: 0.5
      },
      {
        process: "Final Inspection",
        workCenter: "Inspection Bench",
        description: "Flying probe test",
        order: 3,
        laborTime: 1,
        operationType: "Inspection",
        inspectionPlan: "CTRL-PCB-FPT"
      }
    ]
  },
  {
    readableId: "PCB-IO-R1",
    bom: [
      { component: "PCB-BARE-4L", quantity: 1, order: 1 },
      { component: "MAT-SOLDER-PST", quantity: 0.125, order: 2 },
      { component: "MAT-COAT-UV", quantity: 0.125, order: 3 }
    ],
    bop: [
      {
        process: "PCB Assembly",
        workCenter: "SMT Line",
        description: "SMT placement & reflow",
        order: 1,
        setupTime: 0.5,
        laborTime: 1.5,
        machineTime: 0.2
      },
      {
        process: "PCB Assembly",
        workCenter: "SMT Line",
        description: "Conformal coat and UV cure",
        order: 2,
        laborTime: 0.25
      },
      {
        process: "Final Inspection",
        workCenter: "Inspection Bench",
        description: "Safety circuit functional test",
        order: 3,
        laborTime: 1
      }
    ]
  },
  {
    readableId: "ARM-LINK-001",
    bom: [
      { component: "DRV-J2-MOD", quantity: 2, order: 1 },
      { component: "MAT-AL6061-BIL", quantity: 14, order: 2 },
      { component: "BRG-CRB-100", quantity: 2, order: 3 }
    ],
    bop: [
      {
        process: "Gearbox Assembly",
        workCenter: "Gearbox Bench",
        description: "Install J2/J3 drive modules into links",
        order: 1,
        laborTime: 4
      },
      {
        process: "Final Inspection",
        workCenter: "Inspection Bench",
        description: "Link travel and backlash check",
        order: 2,
        laborTime: 2
      }
    ]
  },
  {
    readableId: "ARM-WRIST-001",
    bom: [
      { component: "MOT-AC-200W", quantity: 3, order: 1 },
      { component: "GBX-HD-50", quantity: 3, order: 2 },
      { component: "ENC-ABS-19", quantity: 3, order: 3 },
      { component: "BRG-CRB-100", quantity: 6, order: 4 }
    ],
    bop: [
      {
        process: "Gearbox Assembly",
        workCenter: "Gearbox Bench",
        description: "Build J4/J5/J6 wrist stack",
        order: 1,
        laborTime: 5
      },
      {
        process: "Final Inspection",
        workCenter: "Inspection Bench",
        description: "Wrist axis functional test",
        order: 2,
        laborTime: 3
      }
    ]
  },
  {
    readableId: "GRP-JAW-80",
    bom: [
      { component: "MAT-AL6061-BIL", quantity: 1.5, order: 1 },
      { component: "FST-M5-SS", quantity: 8, order: 2 }
    ],
    bop: [
      {
        process: "CNC Machining",
        workCenter: "CNC Mill Cell",
        description: "Machine jaw pair and dowel features",
        order: 1,
        setupTime: 0.5,
        laborTime: 1.25,
        machineTime: 0.75
      },
      {
        process: "Final Inspection",
        workCenter: "Inspection Bench",
        description: "Jaw parallelism check",
        order: 2,
        laborTime: 0.5
      }
    ]
  },
  {
    readableId: "GRP-2F-80",
    bom: [
      { component: "MOT-AC-200W", quantity: 1, order: 1 },
      { component: "GRP-JAW-80", quantity: 2, order: 2 },
      { component: "SNS-FT-6AX", quantity: 1, order: 3 },
      { component: "MAT-AL6061-BIL", quantity: 3, order: 4 }
    ],
    bop: [
      {
        process: "Gearbox Assembly",
        workCenter: "Gearbox Bench",
        description: "Assemble gripper drive and jaws",
        order: 1,
        laborTime: 3
      },
      {
        process: "Final Inspection",
        workCenter: "Inspection Bench",
        description: "Grip force and repeatability test",
        order: 2,
        laborTime: 1.5
      }
    ]
  },
  {
    readableId: "CTRL-100",
    bom: [
      { component: "DRV-SRV-400", quantity: 6, order: 1 },
      { component: "PCB-CTRL-R1", quantity: 1, order: 2 },
      { component: "PCB-IO-R1", quantity: 2, order: 3 },
      { component: "MAT-STEEL-SHT", quantity: 12, order: 4 },
      // The drive mounting plate: one 1250 x 2500 sheet cuts four 600 x 1200 plates.
      { component: "MAT-GALV-SHT", quantity: 1 / 4, partsPerUnit: 4, order: 5 }
    ],
    bop: [
      {
        process: "Sheet Metal Fabrication",
        workCenter: "CNC Mill Cell",
        description: "Form and rivet cabinet enclosure",
        order: 1,
        laborTime: 2
      },
      {
        process: "Harness Build",
        workCenter: "Harness Bench",
        description: "Mount drives, boards and wire the backplane",
        order: 2,
        laborTime: 5
      },
      {
        process: "Robot Integration",
        workCenter: "Integration Cell 1",
        description: "Cabinet power-up and safety I/O check",
        order: 3,
        laborTime: 1.5
      }
    ]
  },
  {
    readableId: "HRN-ARM-001",
    bom: [
      { component: "MAT-CBL-16AWG", quantity: 32, order: 1 },
      { component: "MAT-CONN-M23", quantity: 6, order: 2 }
    ],
    bop: [
      {
        process: "Harness Build",
        workCenter: "Harness Bench",
        description: "Cut, crimp and terminate harness",
        order: 1,
        laborTime: 6
      },
      {
        process: "Final Inspection",
        workCenter: "Inspection Bench",
        description: "Continuity & hipot test",
        order: 2,
        laborTime: 2
      }
    ]
  },
  {
    readableId: "ROB-2000",
    bom: [
      { component: "ARM-BASE-001", quantity: 1, order: 1 },
      { component: "ARM-LINK-001", quantity: 1, order: 2 },
      { component: "ARM-WRIST-001", quantity: 1, order: 3 },
      { component: "CTRL-100", quantity: 1, order: 4 },
      { component: "HRN-ARM-001", quantity: 1, order: 5 },
      { component: "GRP-2F-80", quantity: 1, order: 6 },
      { component: "CN-COVER-KIT", quantity: 1, order: 7 }
    ],
    bop: [
      // Assembly (not Process) so the MES routes this operation to the assembly
      // view, where tracked components are scanned into the serial being built.
      {
        process: "Robot Integration",
        workCenter: "Integration Cell 1",
        description: "Arm and controller integration",
        order: 1,
        laborTime: 16,
        operationType: "Assembly",
        // Gives the MES assembly view its step checklist.
        procedure: "procedure:Robot Cell Integration"
      },
      {
        process: "Burn-In Test",
        workCenter: "Burn-In Rack",
        description: "24-hour burn-in and repeatability check",
        order: 2,
        laborTime: 24,
        laborUnit: "Total Hours",
        procedure: "procedure:Burn-In Qualification Test"
      },
      {
        process: "Final Inspection",
        workCenter: "Inspection Bench",
        description: "Acceptance test review",
        order: 3,
        laborTime: 4
      }
    ]
  }
];

export const SUPPLIER_LINKS: SupplierLinkSpec[] = [
  {
    supplier: "Kestrel Motion",
    item: "MOT-AC-750W",
    price: 640,
    leadTime: 45
  },
  {
    supplier: "Kestrel Motion",
    item: "MOT-AC-200W",
    price: 310,
    leadTime: 45
  },
  {
    supplier: "Kestrel Motion",
    item: "DRV-SRV-400",
    price: 420,
    leadTime: 45
  },
  {
    supplier: "Torqline Gearing",
    item: "GBX-HD-80",
    price: 1150,
    leadTime: 60
  },
  {
    supplier: "Torqline Gearing",
    item: "GBX-HD-50",
    price: 780,
    leadTime: 60
  },
  {
    supplier: "Torqline Gearing",
    item: "BRG-CRB-100",
    price: 185,
    leadTime: 30
  },
  {
    supplier: "Northgate Electronics",
    item: "PCB-BARE-4L",
    price: 22,
    leadTime: 21
  },
  {
    supplier: "Northgate Electronics",
    item: "ENC-ABS-19",
    price: 240,
    leadTime: 30
  },
  {
    supplier: "Northgate Electronics",
    item: "SNS-FT-6AX",
    price: 3400,
    leadTime: 75
  },
  {
    supplier: "Ironbark Metals",
    item: "MAT-AL6061-BIL",
    price: 4.2,
    leadTime: 10
  },
  {
    supplier: "Ironbark Metals",
    item: "MAT-STEEL-SHT",
    price: 1.9,
    leadTime: 14
  },
  {
    supplier: "Ironbark Metals",
    item: "MAT-GALV-SHT",
    price: 340,
    leadTime: 14
  },
  {
    supplier: "Precision Fasteners Co",
    item: "FST-M8-SS",
    price: 0.85,
    leadTime: 10
  },
  {
    supplier: "Precision Fasteners Co",
    item: "FST-M5-SS",
    price: 0.55,
    leadTime: 10
  },
  {
    supplier: "Kestrel Motion",
    item: "DRV-SRV-400G2",
    price: 460,
    leadTime: 30
  }
];

/**
 * CTRL-100 still names DRV-SRV-400 (18 in the ESD cage), so Consume First
 * keeps pulling the old drive until the cage is empty, then swaps to Gen2.
 */
export const SUPERSESSIONS: SupersessionSpec[] = [
  {
    predecessor: "DRV-SRV-400",
    successor: "DRV-SRV-400G2",
    mode: "Consume First",
    successorEffectivityOffset: -14
  }
];

export const CUSTOMER_PARTS: CustomerPartSpec[] = [
  {
    item: "ROB-2000",
    customer: "Lakeshore Automotive",
    customerPartId: "LKS-ROB-001",
    customerRevision: "B"
  },
  {
    item: "CTRL-100",
    customer: "Cascade Integration Group",
    customerPartId: "CIG-CTL-4500"
  }
];

export const PRICE_OVERRIDES: PriceOverrideSpec[] = [
  {
    item: "ROB-2000",
    customer: "Cascade Integration Group",
    notes: "Integrator program pricing per 2026 master supply agreement.",
    breaks: [
      { quantity: 1, overridePrice: 55000 },
      { quantity: 10, overridePrice: 51500 }
    ]
  }
];

export const PRICING_RULES: PricingRuleSpec[] = [
  {
    name: "Lakeshore fleet discount",
    ruleType: "Discount",
    amountType: "Percentage",
    amount: 5,
    customer: "Lakeshore Automotive",
    minQuantity: 3,
    priority: 10
  },
  {
    name: "Integrator drive-train markup",
    ruleType: "Markup",
    amountType: "Percentage",
    amount: 10,
    customerType: "System Integrator",
    items: ["DRV-SRV-400", "MOT-AC-750W", "ENC-ABS-19"],
    priority: 5
  },
  {
    name: "Stainless fastener box break",
    ruleType: "Discount",
    amountType: "Fixed",
    amount: 0.05,
    items: ["FST-M8-SS", "FST-M5-SS"],
    minQuantity: 500,
    priority: 1
  }
];

export const CONFIGURATION: ConfigurationSpec = {
  item: "ROB-2000",
  group: "Arm Configuration",
  parameters: [
    { key: "payload_kg", label: "Rated Payload (kg)", dataType: "numeric" },
    {
      key: "controller_voltage",
      label: "Controller Supply Voltage",
      dataType: "list",
      listOptions: ["208V 3-Phase", "400V 3-Phase", "480V 3-Phase"]
    },
    {
      key: "force_torque_sensor",
      label: "Include Force/Torque Sensor",
      dataType: "boolean"
    }
  ],
  rules: [
    {
      target: { component: "GRP-2F-80" },
      field: "quantity",
      code: "return params.payload_kg > 50 ? 0 : 1;"
    },
    {
      target: { operation: 2 },
      field: "laborTime",
      code: "return params.force_torque_sensor ? 30 : 24;"
    }
  ]
};

export const REVISION_LADDER: RevisionLadderSpec[] = [
  {
    item: "GRP-JAW-80",
    obsoleteRevision: "A",
    nextRevision: "B"
  }
];

/**
 * A sampling plan of its own makes the MES open an inspection lot, not a plain operation.
 */
export const INSPECTION_PLANS: InspectionPlanSpec[] = [
  {
    key: "CTRL-PCB-FPT",
    item: "PCB-CTRL-R1",
    name: "HX-MC-410 Rev C",
    aql: 1.0,
    features: [
      {
        label: "1",
        description: "24 V logic rail under full I/O load",
        nominalValue: "24.00",
        tolerancePlus: "0.50",
        toleranceMinus: "0.50",
        unit: "V"
      },
      {
        label: "2",
        description: "Encoder interface differential swing",
        nominalValue: "2.50",
        tolerancePlus: "0.30",
        toleranceMinus: "0.30",
        unit: "V"
      }
    ]
  }
];

export const ENFORCEMENT_RULES: EnforcementRuleSpec[] = [
  {
    family: "sales",
    name: "Cobot certification — US and Canada only",
    description: "UL 1740 / CSA Z434 listing covers North America.",
    message:
      "The ROB-2000 listing covers US and Canadian installations only. Export orders need the CE-marked configuration.",
    severity: "error",
    surfaces: ["salesOrderLine", "salesInvoiceLine"],
    match: "all",
    conditions: [
      {
        field: "customer.location.countryCode",
        op: "in",
        value: ["US", "CA"]
      }
    ],
    items: ["ROB-2000"]
  },
  {
    family: "sales",
    name: "Research orders ship with the teaching license",
    message:
      "Research institute orders ship with the academic teaching license — confirm the license terms with the customer.",
    severity: "warn",
    surfaces: ["quoteLine", "salesOrderLine"],
    match: "all",
    conditions: [
      {
        field: "customer.customerTypeId",
        op: "notIn",
        value: { customerTypes: ["Research"] }
      }
    ],
    items: ["CTRL-100", "ARM-BASE-001"]
  },
  {
    family: "storage",
    targetType: "item",
    name: "ESD components stay at the plant",
    message:
      "ESD-sensitive drives and encoders are stored at the Pittsburgh plant only — pick a plant bin.",
    severity: "warn",
    surfaces: ["receipt", "stockTransfer"],
    match: "all",
    conditions: [
      {
        field: "storageUnit.locationId",
        op: "eq",
        value: { location: "Plant" }
      }
    ],
    items: ["DRV-SRV-400", "ENC-ABS-19"]
  },
  {
    family: "storage",
    targetType: "item",
    name: "Bare boards in bins",
    message: "Bare PCBs go into sealed bins, never open shelving.",
    severity: "warn",
    surfaces: ["place"],
    match: "all",
    conditions: [
      {
        field: "storageUnit.storageTypeId",
        op: "eq",
        value: { storageType: "Bin" }
      }
    ],
    items: ["PCB-BARE-4L"]
  },
  {
    family: "storage",
    targetType: "workCenter",
    name: "SMT line in service",
    message:
      "The SMT line is out of service — hold the board run until maintenance releases it.",
    severity: "error",
    surfaces: ["operationStart"],
    match: "all",
    conditions: [{ field: "workCenter.active", op: "eq", value: true }],
    workCenters: ["SMT Line"]
  }
];

export const BATCH_PROPERTIES: BatchPropertySpec[] = [
  { item: "MAT-SOLDER-PST", label: "Manufacture date", dataType: "date" },
  { item: "ENC-ABS-19", label: "Firmware build", dataType: "text" },
  { item: "ENC-ABS-19", label: "Calibration date", dataType: "date" },
  { item: "MAT-AL6061-BIL", label: "Heat number", dataType: "text" },
  { item: "MAT-AL6061-BIL", label: "Hardness (HRB)", dataType: "numeric" }
];

export const roboticsItems: ItemsData = {
  assembly: roboticsAssembly,
  buyParts: BUY_PARTS,
  materials: MATERIALS,
  consumables: CONSUMABLES,
  tools: TOOLS,
  services: SERVICES,
  makeParts: MAKE_PARTS,
  methods: METHODS,
  supplierLinks: SUPPLIER_LINKS,
  supersessions: SUPERSESSIONS,
  customerParts: CUSTOMER_PARTS,
  priceOverrides: PRICE_OVERRIDES,
  pricingRules: PRICING_RULES,
  configuration: CONFIGURATION,
  revisionLadder: REVISION_LADDER,
  inspectionPlans: INSPECTION_PLANS,
  enforcementRules: ENFORCEMENT_RULES,
  batchProperties: BATCH_PROPERTIES
};
