// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  ContractorAgencySpec,
  EmployeeJobSpec,
  FoundationData,
  HolidaySpec,
  MaterialTaxonomySpec,
  PartnerSpec,
  PlantSpec,
  PrinterRouteSpec,
  ProcedureSpec,
  ProcedureStepSpec,
  ShelfSpec,
  ShiftSpec,
  TagSpec,
  WarehouseSpec,
  WorkCenterSpec
} from "../../types.ts";

// ---------------------------------------------------------------------------
// Industrial robotics theme — Helix Robotics Inc.
// ---------------------------------------------------------------------------

export const DEPT_NAMES = [
  "Engineering",
  "Machining",
  "Assembly & Integration",
  "Quality"
];
export const ABILITIES = [
  "CNC Machining",
  "Precision Assembly",
  "Electrical Wiring",
  "PCB Rework",
  "Inspection",
  "Robot Programming"
];
export const PROCESSES = [
  { name: "CNC Machining", factor: "Minutes/Piece", type: "Process" },
  {
    name: "Sheet Metal Fabrication",
    factor: "Minutes/Piece",
    type: "Process"
  },
  { name: "Gearbox Assembly", factor: "Hours/Piece", type: "Assembly" },
  { name: "PCB Assembly", factor: "Minutes/Piece", type: "Process" },
  { name: "Harness Build", factor: "Hours/Piece", type: "Process" },
  { name: "Robot Integration", factor: "Hours/Piece", type: "Assembly" },
  { name: "Burn-In Test", factor: "Total Hours", type: "Inspection" },
  { name: "Final Inspection", factor: "Hours/Piece", type: "Inspection" },
  {
    name: "Outside Processing",
    factor: "Total Hours",
    type: "Outside Processing"
  }
];

export const WORK_CENTERS = [
  {
    name: "CNC Mill Cell",
    dept: "Machining",
    ability: "CNC Machining",
    laborRate: 78,
    machineRate: 110
  },
  {
    name: "Gearbox Bench",
    dept: "Assembly & Integration",
    ability: "Precision Assembly",
    laborRate: 82,
    machineRate: 0
  },
  {
    name: "SMT Line",
    dept: "Assembly & Integration",
    ability: "PCB Rework",
    laborRate: 88,
    machineRate: 60
  },
  {
    name: "Harness Bench",
    dept: "Assembly & Integration",
    ability: "Electrical Wiring",
    laborRate: 65,
    machineRate: 0
  },
  {
    name: "Integration Cell 1",
    dept: "Assembly & Integration",
    ability: "Robot Programming",
    laborRate: 95,
    machineRate: 25
  },
  {
    name: "Burn-In Rack",
    dept: "Quality",
    ability: "Inspection",
    laborRate: 60,
    machineRate: 40
  },
  {
    name: "Inspection Bench",
    dept: "Quality",
    ability: "Inspection",
    laborRate: 72,
    machineRate: 0
  }
];

/**
 * Link work centers to processes. Most cells are capable of several — the
 * integration cell in particular absorbs subassembly work when it is idle.
 */
export const WORK_CENTER_PROCESS_LINKS: Array<[string, string]> = [
  ["CNC Mill Cell", "CNC Machining"],
  ["CNC Mill Cell", "Sheet Metal Fabrication"],
  ["Gearbox Bench", "Gearbox Assembly"],
  ["Gearbox Bench", "Final Inspection"],
  ["SMT Line", "PCB Assembly"],
  ["SMT Line", "Burn-In Test"],
  ["Harness Bench", "Harness Build"],
  ["Harness Bench", "PCB Assembly"],
  ["Integration Cell 1", "Robot Integration"],
  ["Integration Cell 1", "Gearbox Assembly"],
  ["Integration Cell 1", "Harness Build"],
  ["Burn-In Rack", "Burn-In Test"],
  ["Burn-In Rack", "Final Inspection"],
  ["Inspection Bench", "Final Inspection"],
  ["Inspection Bench", "Burn-In Test"]
];

export const WORK_CENTER_SHIFTS: Array<[string, string]> = [
  ["CNC Mill Cell", "First Shift"],
  ["Gearbox Bench", "First Shift"],
  ["SMT Line", "First Shift"],
  ["SMT Line", "Second Shift"],
  ["Harness Bench", "First Shift"],
  ["Integration Cell 1", "First Shift"],
  ["Integration Cell 1", "Weekend Shift"],
  ["Burn-In Rack", "First Shift"],
  ["Burn-In Rack", "Second Shift"],
  ["Inspection Bench", "First Shift"]
];

export const EMPLOYEE_JOB: EmployeeJobSpec = {
  title: "Cell Lead",
  department: "Assembly & Integration",
  shift: "First Shift",
  startDateOffset: -910
};

export const PLANT: PlantSpec = {
  name: "Robotics Assembly Plant",
  addressLine1: "2200 Technology Drive",
  city: "Pittsburgh",
  stateProvince: "PA",
  postalCode: "15219",
  countryCode: "US",
  timezone: "America/New_York"
};

/**
 * Three shifts — an automation shop running near-continuous cells, unlike the
 * two-shift aerospace story.
 */
export const SHIFTS: ShiftSpec[] = [
  {
    name: "First Shift",
    startTime: "06:00:00",
    endTime: "14:30:00",
    monday: true,
    tuesday: true,
    wednesday: true,
    thursday: true,
    friday: true
  },
  {
    name: "Second Shift",
    startTime: "14:30:00",
    endTime: "23:00:00",
    monday: true,
    tuesday: true,
    wednesday: true,
    thursday: true,
    friday: true
  },
  {
    name: "Weekend Shift",
    startTime: "07:00:00",
    endTime: "19:00:00",
    saturday: true,
    sunday: true
  }
];

export const WAREHOUSES: WarehouseSpec[] = [
  {
    key: "Main",
    name: "Main Warehouse",
    requiresPick: true,
    requiresPutAway: true,
    requiresBin: true
  },
  { key: "RMA", name: "RMA / Field Returns" },
  { key: "QC", name: "Incoming Inspection Hold", requiresBin: true }
];

export const STORAGE_TYPES = ["Shelf", "Bin", "Rack", "Quarantine"];

/**
 * Names here are the contract for OPENING_STOCK[].shelf — a mismatch is a hard
 * error, so the racking rows are listed rather than generated.
 */
export const SHELVES: ShelfSpec[] = [
  { name: "Aisle-A", warehouse: "Main", storageType: "Rack" },
  { name: "A1-L1", warehouse: "Main", storageType: "Bin", parent: "Aisle-A" },
  { name: "A1-L2", warehouse: "Main", storageType: "Bin", parent: "Aisle-A" },
  { name: "A1-L3", warehouse: "Main", storageType: "Bin", parent: "Aisle-A" },
  { name: "A2-L1", warehouse: "Main", storageType: "Bin", parent: "Aisle-A" },
  { name: "A2-L2", warehouse: "Main", storageType: "Bin", parent: "Aisle-A" },
  { name: "A2-L3", warehouse: "Main", storageType: "Bin", parent: "Aisle-A" },
  { name: "A3-L1", warehouse: "Main", storageType: "Bin", parent: "Aisle-A" },
  { name: "A3-L2", warehouse: "Main", storageType: "Bin", parent: "Aisle-A" },
  { name: "A3-L3", warehouse: "Main", storageType: "Bin", parent: "Aisle-A" },
  // Electrostatic-sensitive stock (drives, PCBs, encoders) lives apart.
  { name: "ESD-Cage", warehouse: "Main", storageType: "Shelf" },
  // Non-nettable (its storage type is): stock held here pending a quality
  // decision is not planned against or picked.
  { name: "MRB-Hold", warehouse: "Main", storageType: "Quarantine" },
  // Non-nettable: inspected goods-in receipts wait here for their lot's decision.
  { name: "QC-Inspection", warehouse: "QC", storageType: "Quarantine" }
];

export const PRINTER_ROUTE: PrinterRouteSpec = {
  name: "Assembly Label Printer",
  format: "zpl",
  printerUrl: "http://192.168.10.42:9100"
};

/**
 * Contractors are individuals who reference a supplierContact for their
 * identity, so they need an agency supplier to hang off.
 */
export const CONTRACTOR_AGENCY: ContractorAgencySpec = {
  name: "Keystone Technical Staffing",
  type: "Services",
  phone: "+1-412-555-0180"
};

export const CUSTOMER_TYPES = [
  "Automotive",
  "System Integrator",
  "Electronics",
  "Research"
];

export const SUPPLIER_TYPES = [
  "Motion Control",
  "Electronics",
  "Materials",
  "Hardware",
  "Contract Manufacturer",
  "Services"
];

export const CUSTOMERS = [
  {
    name: "Lakeshore Automotive",
    type: "Automotive",
    status: "Active",
    phone: "+1-313-555-0100",
    website: "https://lakeshoreauto.com",
    taxCode: "PA – Allegheny",
    partNumberDisplay: "Theirs First" as const
  },
  {
    name: "Cascade Integration Group",
    type: "System Integrator",
    status: "Active",
    phone: "+1-503-555-0200",
    website: "https://cascadeintegration.com",
    taxCode: "PA – Allegheny"
  },
  {
    name: "Northwind Electronics",
    type: "Electronics",
    status: "Active",
    phone: "+1-408-555-0300",
    website: "https://northwindelectronics.com",
    taxCode: "PA – Allegheny"
  },
  {
    name: "Alpine Research Institute",
    type: "Research",
    status: "Lead",
    phone: "+1-608-555-0400",
    website: "https://alpineresearch.edu",
    taxCode: "PA – Allegheny"
  }
];

export const CUSTOMER_CONTACTS = [
  {
    customer: "Lakeshore Automotive",
    firstName: "Dana",
    lastName: "Whitfield",
    email: "d.whitfield@lakeshoreauto.com",
    title: "Manufacturing Engineering Manager"
  },
  {
    customer: "Cascade Integration Group",
    firstName: "Tomas",
    lastName: "Aguilar",
    email: "taguilar@cascadeintegration.com",
    title: "Director of Procurement"
  },
  {
    customer: "Northwind Electronics",
    firstName: "Mei",
    lastName: "Lin",
    email: "mlin@northwindelectronics.com",
    title: "Automation Lead"
  },
  {
    customer: "Alpine Research Institute",
    firstName: "Dr. Elias",
    lastName: "Rahn",
    email: "erahn@alpineresearch.edu",
    title: "Principal Investigator"
  },
  {
    customer: "Alpine Research Institute",
    firstName: "Tomas",
    lastName: "Weber",
    email: "tweber@alpineresearch.edu",
    title: "Robotics Lab Supervisor",
    sharesLocation: true as const
  }
];

export const SUPPLIERS = [
  {
    name: "Kestrel Motion",
    stage: "Production" as const,
    type: "Motion Control",
    phone: "+1-508-555-0500",
    website: "https://kestrelmotion.com"
  },
  {
    name: "Torqline Gearing",
    stage: "Production" as const,
    type: "Motion Control",
    phone: "+1-847-555-0600",
    website: "https://torqline.com",
    partNumberDisplay: "Ours First" as const
  },
  {
    name: "Northgate Electronics",
    stage: "Qualified" as const,
    type: "Electronics",
    phone: "+1-408-555-0700",
    website: "https://northgateelec.com"
  },
  {
    name: "Ironbark Metals",
    stage: "Production" as const,
    type: "Materials",
    phone: "+1-216-555-0800",
    website: "https://ironbarkmetals.com"
  },
  {
    name: "Precision Fasteners Co",
    stage: "Production" as const,
    type: "Hardware",
    phone: "+1-630-555-0900",
    website: "https://precisionfasteners.com"
  },
  {
    name: "Kappa Contract Machining",
    stage: "Qualified" as const,
    type: "Contract Manufacturer",
    phone: "+1-414-555-1000",
    website: "https://kappamachining.com"
  },
  {
    name: "Vertex Calibration Services",
    stage: "Production" as const,
    type: "Services",
    phone: "+1-919-555-1100",
    website: "https://vertexcal.com"
  },
  // Status showcases + the EUR vendor. None of these may be referenced by
  // purchasing data — they exist so every supplier status renders somewhere.
  {
    name: "Allegheny Gearworks",
    type: "Motion Control",
    phone: "+1-412-555-1200",
    website: "https://alleghenygear.com",
    status: "Inactive" as const
  },
  {
    name: "Voltaic Drive Systems",
    stage: "Sampling" as const,
    type: "Electronics",
    phone: "+1-614-555-1300",
    website: "https://voltaicdrives.com",
    status: "Pending" as const
  },
  {
    name: "Discount Servo Supply",
    stage: "Prospect" as const,
    type: "Motion Control",
    phone: "+1-216-555-1400",
    website: "https://discountservo.com",
    status: "Rejected" as const
  },
  {
    name: "Schwarzwald Antriebstechnik GmbH",
    stage: "Production" as const,
    type: "Motion Control",
    phone: "+49-761-555-1500",
    website: "https://schwarzwald-antrieb.de",
    status: "Active" as const,
    currencyCode: "EUR"
  }
];

export const SUPPLIER_CONTACTS = [
  {
    supplier: "Kestrel Motion",
    firstName: "Hana",
    lastName: "Sato",
    email: "h.sato@kestrelmotion.com",
    title: "Account Manager"
  },
  {
    supplier: "Torqline Gearing",
    firstName: "Gregor",
    lastName: "Vasilenko",
    email: "gvasilenko@torqline.com",
    title: "Technical Sales"
  },
  {
    supplier: "Northgate Electronics",
    firstName: "Rosa",
    lastName: "Delgado",
    email: "rdelgado@northgateelec.com",
    title: "Sales Engineer"
  },
  {
    supplier: "Ironbark Metals",
    firstName: "Curtis",
    lastName: "Bramley",
    email: "cbramley@ironbarkmetals.com",
    title: "Inside Sales"
  },
  {
    supplier: "Precision Fasteners Co",
    firstName: "Nadia",
    lastName: "Petrov",
    email: "npetrov@precisionfasteners.com",
    title: "Sales Rep"
  },
  {
    supplier: "Kappa Contract Machining",
    firstName: "Owen",
    lastName: "Mbeki",
    email: "ombeki@kappamachining.com",
    title: "Account Rep"
  },
  {
    supplier: "Vertex Calibration Services",
    firstName: "Ingrid",
    lastName: "Halvorsen",
    email: "ihalvorsen@vertexcal.com",
    title: "Service Coordinator"
  },
  {
    supplier: "Allegheny Gearworks",
    firstName: "Stan",
    lastName: "Kubiak",
    email: "skubiak@alleghenygear.com",
    title: "Sales Manager"
  },
  {
    supplier: "Voltaic Drive Systems",
    firstName: "Renee",
    lastName: "Castillo",
    email: "rcastillo@voltaicdrives.com",
    title: "Business Development"
  },
  {
    supplier: "Discount Servo Supply",
    firstName: "Terry",
    lastName: "Mullins",
    email: "tmullins@discountservo.com",
    title: "Account Executive"
  },
  {
    supplier: "Schwarzwald Antriebstechnik GmbH",
    firstName: "Jürgen",
    lastName: "Baumann",
    email: "j.baumann@schwarzwald-antrieb.de",
    title: "Export Sales"
  }
];

/** Supplier processes for the contract manufacturer */
export const SUPPLIER_PROCESSES = [
  { supplier: "Kappa Contract Machining", process: "CNC Machining" },
  {
    supplier: "Kappa Contract Machining",
    process: "Sheet Metal Fabrication"
  },
  // Backs the outside-processing (hard anodize) step on the arm base.
  { supplier: "Kappa Contract Machining", process: "Outside Processing" }
];

export const PARTNERS: PartnerSpec[] = [
  {
    supplier: "Kappa Contract Machining",
    ability: "CNC Machining",
    hoursPerWeek: 40
  },
  {
    supplier: "Vertex Calibration Services",
    ability: "Inspection",
    hoursPerWeek: 16
  }
];

export const HQ_WORK_CENTER: WorkCenterSpec = {
  name: "Customer Demo Cell",
  dept: "Engineering",
  ability: "Robot Programming",
  laborRate: 85,
  machineRate: 40
};

export const CONTRACTORS = [
  {
    firstName: "Victor",
    lastName: "Salgado",
    email: "v.salgado@contractor.local",
    ability: "CNC Machining"
  },
  {
    firstName: "Bridget",
    lastName: "Nolan",
    email: "b.nolan@contractor.local",
    ability: "PCB Rework"
  }
];

export const ARM_BASE_STEPS_V2: ProcedureStepSpec[] = [
  {
    name: "Verify base kit against the pick list",
    type: "Checkbox",
    instruction:
      "Confirm the machined base casting, column, J1 gear set and both bearing sets are present and match the drawing revision on the traveler."
  },
  {
    name: "Torque J1 gearbox fasteners",
    type: "Measurement",
    instruction:
      "Torque the M8 gearbox mounting fasteners in a star pattern. Record the final torque wrench reading in Nm.",
    unitOfMeasureCode: "EA",
    minValue: 22,
    maxValue: 26
  },
  {
    name: "Measure J1 backlash",
    type: "Measurement",
    instruction:
      "Rotate the output flange against a fixed indicator and record the total backlash in arc-minutes.",
    unitOfMeasureCode: "EA",
    minValue: 0,
    maxValue: 1.5
  },
  {
    name: "Record assembler",
    type: "Person",
    instruction: "Sign off as the assembler responsible for this base."
  },
  {
    name: "Stage for link assembly",
    type: "Task",
    instruction:
      "Fit the shipping brace, apply the job label, and stage the base on the integration cart.",
    required: false
  }
];

export const PROCEDURES: ProcedureSpec[] = [
  {
    name: "Arm Base Assembly",
    process: "Gearbox Assembly",
    description:
      "Assembly and torque procedure for the J1 base and column of the Vertex 10 arm.",
    parameters: [
      { key: "J1 bolt torque", value: "45 N·m (M8 A2-70)" },
      { key: "Gearbox grease fill", value: "12 g EP-2 per joint" },
      { key: "Thread locker", value: "Loctite 243 on base bolts" }
    ],
    versions: [
      {
        version: 1,
        status: "Archived",
        steps: [
          {
            name: "Verify base kit against the pick list",
            type: "Checkbox",
            instruction:
              "Confirm the machined base casting and column are present."
          },
          {
            name: "Torque J1 gearbox fasteners",
            type: "Measurement",
            instruction:
              "Torque the M8 gearbox mounting fasteners in a star pattern to 24 Nm.",
            unitOfMeasureCode: "EA",
            minValue: 23,
            maxValue: 25
          }
        ]
      },
      { version: 2, status: "Active", steps: ARM_BASE_STEPS_V2 }
    ]
  },
  {
    name: "Robot Cell Integration",
    process: "Robot Integration",
    description:
      "Integration of the arm subassemblies and controller cabinet into a finished ROB-2000.",
    versions: [
      {
        version: 1,
        status: "Active",
        steps: [
          {
            name: "Stage subassemblies at the integration cell",
            type: "Checkbox",
            instruction:
              "Move the base, link assembly, wrist, controller cabinet and gripper into Integration Cell 1 and confirm each serial against the traveler."
          },
          {
            name: "Mate the link assembly to the base",
            type: "Task",
            instruction:
              "Seat the link assembly on the J1 output flange, torque the fastener ring in a star pattern and confirm the ground strap is bonded."
          },
          {
            name: "Route and dress the arm harness",
            type: "Checkbox",
            instruction:
              "Route HRN-ARM-001 through the internal raceways, tie at every clamp and confirm no connector is under strain at full J2 travel."
          },
          {
            name: "Measure assembled arm mass",
            type: "Measurement",
            instruction:
              "Weigh the assembled arm without the controller cabinet and record the mass in pounds.",
            unitOfMeasureCode: "LB",
            minValue: 245,
            maxValue: 265
          },
          {
            name: "Record integration lead",
            type: "Person",
            instruction:
              "Sign off as the integration lead responsible for this arm."
          }
        ]
      }
    ]
  },
  {
    name: "Burn-In Qualification Test",
    process: "Burn-In Test",
    description:
      "Twenty-four hour duty-cycle burn-in and repeatability check for an integrated arm.",
    parameters: [
      { key: "Burn-in duration", value: "24 h" },
      { key: "Chamber ambient", value: "40 °C" },
      { key: "Repeatability limit", value: "±0.02 mm" }
    ],
    versions: [
      {
        version: 1,
        status: "Draft",
        steps: [
          {
            name: "Connect the controller and safety loop",
            type: "Task",
            instruction:
              "Cable the arm to its controller cabinet, close the safety loop and confirm every axis homes without a fault."
          },
          {
            name: "Measure J1 holding current at rest",
            type: "Measurement",
            instruction:
              "Hold the arm at the burn-in start pose and record the J1 holding current in amps.",
            unitOfMeasureCode: "EA",
            minValue: 0,
            maxValue: 1.2
          },
          {
            name: "Run 24 hours of duty-cycle motion",
            type: "Checkbox",
            instruction:
              "Run the burn-in trajectory at 80% rated speed and payload for 24 hours. Tick once the cycle completes with no faults logged."
          },
          {
            name: "Repeatability check at temperature",
            type: "Checkbox",
            instruction:
              "Run the ISO 9283 pose set immediately after the burn-in and confirm every axis stays inside +/- 0.03 mm."
          },
          {
            name: "Stamp burn-in completion time",
            type: "Timestamp",
            instruction:
              "Record the moment the 24-hour duty cycle completes — the cool-down clock for the at-temperature repeatability window starts here."
          },
          {
            name: "Attach burn-in data log",
            type: "File",
            instruction:
              "Export the joint temperature and following-error log from the burn-in rack controller and attach it to the test record.",
            fileTypes: ["csv", "pdf"]
          },
          {
            name: "Post-burn-in workmanship inspection",
            type: "Inspection",
            instruction:
              "Inspect harness dress points, cover seams and gearbox output seals for heat or vibration damage. Photograph any finding.",
            required: false,
            // Optional: the seeded records of finished jobs carry no photos.
            photoCaptures: [
              { label: "Harness dress points", required: false },
              { label: "Cover seams", required: false },
              { label: "Gearbox output seal", required: false }
            ]
          }
        ]
      }
    ]
  }
];

export const SHIPPING_METHODS = [
  "UPS Ground",
  "UPS 2nd Day Air",
  "FedEx Priority Overnight",
  "Will Call",
  "Freight"
];
export const SHIPPING_TERMS = [
  "FOB Origin",
  "FOB Destination",
  "Net 30 EOM",
  "Prepaid & Add"
];

export const ITEM_POSTING_GROUPS = [
  "Raw Material",
  "Finished Goods",
  "WIP",
  "Supplies",
  "Service Items"
];

export const COST_CENTERS = [
  "Direct Labor",
  "Manufacturing Overhead",
  "Engineering",
  "G&A"
];

export const NO_QUOTE_REASONS = [
  "Out of Scope",
  "Capacity Constraint",
  "No Margin",
  "Strategic Hold"
];

/** Offsets are positive (upcoming) and distinct — holiday has UNIQUE (date). */
export const HOLIDAYS: HolidaySpec[] = [
  { name: "Founders Day", dateOffset: 40 },
  { name: "Automation Expo Shutdown", dateOffset: 100 },
  { name: "Year-End Shutdown", dateOffset: 160 }
];

export const TAGS: TagSpec[] = [
  { name: "Safety Critical", table: "operation" },
  { name: "CE Marked", table: "procedure" },
  { name: "Robot Cell Certified", table: "training" },
  { name: "ESD Sensitive", table: "material" },
  { name: "Calibrated", table: "tool" }
];

/**
 * Names deliberately avoid the GLOBAL substances/forms migrations seed (Steel,
 * Aluminum, Sheet, Plate, …) so the settings screens don't show duplicates.
 */
export const MATERIAL_TAXONOMY: MaterialTaxonomySpec = {
  substances: [
    { name: "Polyoxymethylene", code: "POM" },
    // Backs the servo cable classification on MAT-CBL-16AWG (items.ts).
    { name: "Copper Conductor", code: "CU" },
    // Backs the solder paste classification on MAT-SOLDER-PST (items.ts).
    { name: "Solder Alloy", code: "SAC" }
  ],
  forms: [
    { name: "Extruded Profile", code: "EXTPROF" },
    { name: "Cable Spool", code: "CBLSPOOL" }
  ],
  types: [
    {
      name: "POM Extruded Profile",
      code: "POM-EXT",
      substance: "Polyoxymethylene",
      form: "Extruded Profile"
    },
    {
      name: "Shielded Servo Cable",
      code: "CU-SRVCBL",
      substance: "Copper Conductor",
      form: "Cable Spool"
    }
  ],
  grades: [
    { name: "Delrin 150", substance: "Polyoxymethylene" },
    { name: "Delrin AF", substance: "Polyoxymethylene" },
    { name: "16 AWG Tinned", substance: "Copper Conductor" },
    { name: "SAC305", substance: "Solder Alloy" }
  ],
  finishes: [
    { name: "Machined Smooth", substance: "Polyoxymethylene" },
    { name: "PUR Jacket", substance: "Copper Conductor" }
  ],
  dimensions: [
    { name: "40 x 40mm", form: "Extruded Profile", isMetric: true },
    { name: "80 x 40mm", form: "Extruded Profile", isMetric: true },
    { name: "16 AWG x 4 Core", form: "Cable Spool", isMetric: false }
  ]
};

export const roboticsFoundation: FoundationData = {
  departments: DEPT_NAMES,
  roles: [
    {
      name: "Buyer",
      grants: [
        { module: "Purchasing", level: "Edit" },
        { module: "Inventory", level: "View" }
      ]
    }
  ],
  abilities: ABILITIES,
  processes: PROCESSES,
  workCenters: WORK_CENTERS,
  hqWorkCenter: HQ_WORK_CENTER,
  customers: CUSTOMERS,
  customerContacts: CUSTOMER_CONTACTS,
  suppliers: SUPPLIERS,
  supplierContacts: SUPPLIER_CONTACTS,
  supplierProcesses: SUPPLIER_PROCESSES,
  procedures: PROCEDURES,
  shippingMethods: SHIPPING_METHODS,
  shippingTerms: SHIPPING_TERMS,
  itemPostingGroups: ITEM_POSTING_GROUPS,
  workCenterProcessLinks: WORK_CENTER_PROCESS_LINKS,
  customerTypes: CUSTOMER_TYPES,
  supplierTypes: SUPPLIER_TYPES,
  taxAuthorities: [
    { name: "Pennsylvania Department of Revenue" },
    { name: "Allegheny County" }
  ],
  taxCodes: [
    {
      name: "PA – Allegheny",
      countryCode: "US",
      state: "PA",
      components: [
        {
          name: "Pennsylvania State",
          authority: "Pennsylvania Department of Revenue",
          taxPercent: 6
        },
        {
          name: "Allegheny County",
          authority: "Allegheny County",
          taxPercent: 1
        }
      ]
    },
    {
      name: "Out of State – Exempt",
      reportingCategory: "Exempt",
      invoiceMessage: "Exempt from Pennsylvania sales tax",
      countryCode: "US",
      components: [
        {
          name: "Exempt",
          authority: "Pennsylvania Department of Revenue",
          taxPercent: 0
        }
      ]
    },
    {
      name: "Use Tax 7%",
      calculationType: "Reverse Charge",
      reportingCategory: "Reverse Charge",
      countryCode: "US",
      state: "PA",
      components: [
        {
          name: "Pennsylvania Use Tax",
          authority: "Pennsylvania Department of Revenue",
          taxPercent: 7
        }
      ]
    }
  ],
  costCenters: COST_CENTERS,
  noQuoteReasons: NO_QUOTE_REASONS,
  contractors: CONTRACTORS,
  partners: PARTNERS,
  plant: PLANT,
  shifts: SHIFTS,
  workCenterShifts: WORK_CENTER_SHIFTS,
  employeeJob: EMPLOYEE_JOB,
  warehouses: WAREHOUSES,
  storageTypes: STORAGE_TYPES,
  nonNettableStorageTypes: ["Quarantine"],
  shelves: SHELVES,
  inspectionShelf: "QC-Inspection",
  rejectedShelf: "MRB-Hold",
  printerRoute: PRINTER_ROUTE,
  holidays: HOLIDAYS,
  tags: TAGS,
  materialTaxonomy: MATERIAL_TAXONOMY,
  defaultShippingMethod: "UPS Ground",
  contractorAgency: CONTRACTOR_AGENCY,
  partyAddressCity: "Pittsburgh",
  partyAddressStateProvince: "PA",
  partyAddressPostalCode: "15219",
  partyAddressCountryCode: "US"
};
