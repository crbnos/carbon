// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** Sample data for previewing the Job Traveler template. Cast `any`. */
export const SAMPLE_JOB_TRAVELER = {
  company: {
    id: "sample",
    name: "Acme Manufacturing Co.",
    addressLine1: "1 Industrial Way",
    city: "Detroit",
    stateProvince: "MI",
    postalCode: "48201",
    countryCode: "US",
    logoLight: null,
    logoLightIcon: null
  },
  job: {
    id: "job-1",
    jobId: "JOB-002310",
    itemReadableIdWithRevision: "WIDGET-100 / A",
    quantity: 100,
    unitOfMeasureCode: "EA",
    scrapQuantity: 5,
    startDate: "2026-06-01",
    dueDate: "2026-06-18",
    deadlineType: "Hard Deadline",
    salesOrderId: "so-1",
    salesOrderLineId: "sol-1",
    salesOrderReadableId: "SO-001188",
    customFields: {}
  },
  // The job's notes, as the traveler loader passes them.
  notes: {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "Handle finished parts with gloves to avoid fingerprints on the anodized surface."
          }
        ]
      }
    ]
  },
  jobMakeMethod: { id: "jmm-1", version: 2 },
  methodVersionLabel: "1.1.0",
  jobOperations: [
    {
      id: "op-1",
      order: 1,
      operationOrder: "After Previous",
      description: "CNC Mill — rough + finish",
      operationType: "Process",
      setupTime: 0.5,
      setupUnit: "Total Hours",
      laborTime: 2,
      laborUnit: "Total Hours",
      machineTime: 1.5,
      machineUnit: "Total Hours",
      targetQuantity: 100,
      workInstruction: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "Clamp on the soft jaws. Face side A first."
              }
            ]
          }
        ]
      },
      jobOperationStep: [
        {
          id: "step-0",
          sortOrder: 1,
          name: "Measure bore diameter",
          description: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "Use the 20 mm bore gauge." }]
              }
            ]
          }
        }
      ]
    },
    {
      id: "op-2",
      order: 2,
      operationOrder: "After Previous",
      description: "Deburr & inspect",
      operationType: "Process",
      setupTime: 0,
      setupUnit: "Total Hours",
      laborTime: 0.75,
      laborUnit: "Total Hours",
      machineTime: 0,
      machineUnit: "Total Hours",
      targetQuantity: 100,
      workInstruction: null,
      jobOperationStep: []
    },
    {
      id: "op-3",
      order: 3,
      operationOrder: "After Previous",
      description: "Anodize (outside vendor)",
      operationType: "Outside Processing",
      setupTime: 0,
      setupUnit: "Total Hours",
      laborTime: 0,
      laborUnit: "Total Hours",
      machineTime: 0,
      machineUnit: "Total Hours",
      targetQuantity: 100,
      workInstruction: null,
      jobOperationStep: []
    },
    {
      // Runs in an operation batch with other jobs' parts.
      id: "op-4",
      order: 4,
      operationOrder: "After Previous",
      description: "Stress relieve",
      operationType: "Process",
      setupTime: 0,
      setupUnit: "Total Hours",
      laborTime: 0,
      laborUnit: "Total Hours",
      machineTime: 4,
      machineUnit: "Total Hours",
      targetQuantity: 100,
      workInstruction: null,
      jobOperationStep: [],
      jobOperationBatch: {
        readableId: "BAT-000112",
        notes: "Load parts flat on the rack."
      }
    }
  ],
  customer: { id: "cust-1", name: "Globex Corporation" },
  item: {
    id: "item-1",
    name: "Precision Widget, anodized",
    readableIdWithRevision: "WIDGET-100 / A",
    itemTrackingType: "Batch"
  },
  batchNumber: "BATCH-44021",
  thumbnail: null,
  includeWorkInstructions: false
} as any;
