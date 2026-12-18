// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Page } from "../registry";

// The MES screens, one page per MES menu entry. They own no table, and their
// `paths` stay empty: MES URLs overlap ERP ones (`/x/job/`), so the MES maps
// its own URLs to these pages (apps/mes/app/utils/queues.ts).

export const LABEL = "MES";

export const PAGES = [
  {
    id: "mes.schedule",
    label: "Schedule",
    maxLevel: "View",
    tables: [],
    paths: []
  },
  {
    id: "mes.assigned",
    label: "Assigned",
    maxLevel: "View",
    tables: [],
    paths: []
  },
  {
    id: "mes.active",
    label: "Active",
    maxLevel: "View",
    tables: [],
    paths: []
  },
  {
    id: "mes.recent",
    label: "Recent",
    maxLevel: "View",
    tables: [],
    paths: []
  },
  { id: "mes.jobs", label: "Jobs", maxLevel: "View", tables: [], paths: [] },
  {
    id: "mes.maintenance",
    label: "Maintenance",
    maxLevel: "View",
    tables: [],
    paths: []
  },
  {
    id: "mes.picking",
    label: "Picking",
    maxLevel: "View",
    tables: [],
    paths: []
  },
  {
    id: "mes.service",
    label: "Service",
    maxLevel: "View",
    tables: [],
    paths: []
  },
  {
    id: "mes.inspections",
    label: "Inspections",
    maxLevel: "View",
    tables: [],
    paths: []
  },
  {
    id: "mes.lineFeed",
    label: "Line feed",
    maxLevel: "View",
    tables: [],
    paths: [],
    alsoNeeds: ["inventory.pickingLists"]
  },
  {
    id: "mes.materialRequests",
    label: "Material requests",
    maxLevel: "View",
    tables: [],
    paths: [],
    alsoNeeds: ["inventory.pickingLists"]
  }
] as const satisfies readonly Page[];
