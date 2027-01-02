// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Page } from "../registry";

export const LABEL = "Production";

export const PAGES = [
  {
    id: "production.jobs",
    label: "Jobs",
    maxLevel: "Full",
    tables: [
      "job",
      "jobCorrection",
      "jobCorrectionTrigger",
      "jobMakeMethod",
      "jobMaterial",
      "jobMaterialScrap",
      "jobMaterialStep",
      "jobOperation",
      "jobOperationNote",
      "jobOperationParameter",
      "jobOperationStep",
      "jobOperationStepRecord",
      "jobOperationStepRecordFile",
      "jobOperationStepResult",
      "jobOperationStepResultFile",
      "jobOperationStepSlide",
      "jobOperationTool",
      "jobOperationToolStep",
      "jobOperationTrackedEntity",
      "productionEvent",
      "productionQuantity",
      "productionRecord",
      "partialIdTag",
      "partialIdTagPrint",
      "rework",
      "capacityReservation",
      "scrapRequest"
    ],
    readers: ["ability"],
    paths: [
      "/x/production/jobs",
      "/x/job/",
      "/x/production/time-analysis",
      "/x/production/scrap-approvals"
    ]
  },
  {
    id: "production.batches",
    label: "Batches",
    maxLevel: "Full",
    tables: ["jobOperationBatch"],
    paths: ["/x/production/batches"]
  },
  // Rewrites what a finished unit's history says: its own page, so Edit on Jobs
  // does not carry it.
  {
    id: "production.traceabilityCorrections",
    label: "Traceability Corrections",
    maxLevel: "Edit",
    tables: [],
    exactReads: true,
    paths: ["/x/job/$jobId/unit"],
    alsoNeeds: ["production.jobs"]
  },
  {
    id: "production.unattributedTime",
    label: "Unattributed Time",
    maxLevel: "Full",
    tables: [],
    paths: ["/x/production/machine-time"]
  },
  {
    id: "production.demandForecasts",
    label: "Demand Forecasts",
    maxLevel: "Full",
    tables: ["demandProjection"],
    // Moved from Inventory, which had no screen for it: Quantities is its most general page.
    alsoWrittenBy: { demandProjection: ["inventory.quantities"] },
    paths: ["/x/production/demand-forecasts"]
  },
  {
    id: "production.materialPlanning",
    label: "Material Planning",
    maxLevel: "Full",
    tables: [
      "planningAction",
      "plannedOrder",
      "planningRun",
      "planningRunChange",
      "planningRunActionChange",
      "demandForecast",
      "demandForecastSource",
      "supplyForecast",
      "demandActual",
      "supplyActual"
    ],
    // Moved from Inventory, which had no screen for them: Quantities is its most general page.
    alsoWrittenBy: {
      demandForecast: ["inventory.quantities"],
      demandForecastSource: ["inventory.quantities"],
      supplyForecast: ["inventory.quantities"],
      demandActual: ["inventory.quantities"],
      supplyActual: ["inventory.quantities"]
    },
    paths: ["/x/production/planning", "/x/production/planning-runs"]
  },
  {
    id: "production.resourcePlanning",
    label: "Resource Planning",
    maxLevel: "Full",
    tables: ["peopleAssignment", "peopleAbsence"],
    paths: ["/x/priority/people"]
  },
  {
    id: "production.forecast",
    label: "Forecast",
    maxLevel: "View",
    tables: [],
    paths: ["/x/scheduling/forecast"]
  },
  {
    id: "production.priorities",
    label: "Priorities",
    maxLevel: "Full",
    tables: [],
    paths: [
      "/x/priority/dates",
      "/x/priority/operations",
      "/x/priority/batching"
    ]
  },
  {
    id: "production.outbound",
    label: "Outbound",
    maxLevel: "View",
    tables: [],
    paths: ["/x/scheduling/outbound"]
  },
  {
    id: "production.assemblies",
    label: "Assemblies",
    maxLevel: "Full",
    tables: [
      "assemblyInstruction",
      "assemblyInstructionStep",
      "assemblyInstructionStepMaterial",
      "assemblyInstructionStepSlide",
      "assemblyInstructionStepTool",
      "assemblyComponentMapping",
      "assemblyPlanJob",
      "assemblyUnit"
    ],
    paths: ["/x/production/assemblies", "/x/assembly/"]
  },
  {
    id: "production.procedures",
    label: "Procedures",
    maxLevel: "Full",
    tables: ["procedure", "procedureParameter", "procedureStep"],
    paths: ["/x/production/procedures", "/x/procedure/"]
  },
  {
    id: "production.pauseReasons",
    label: "Pause Reasons",
    maxLevel: "Full",
    tables: ["pauseReason"],
    paths: ["/x/production/pause-reasons"]
  },
  {
    id: "production.scrapReasons",
    label: "Scrap Reasons",
    maxLevel: "Full",
    tables: ["scrapReason"],
    paths: ["/x/production/scrap-reasons"]
  }
] as const satisfies readonly Page[];
