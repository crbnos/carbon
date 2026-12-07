// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

export { productionRecordBlockRegistry } from "./registry";
export type {
  ProductionRecordIdentification,
  ProductionRecordPdfData,
  ProductionRecordPrint,
  ProductionRecordPrintColumn,
  ProductionRecordPrintTable,
  ProductionRecordSignature,
  ProductionRecordSuperseded,
  ProductionRecordTableKey
} from "./types";
export { PRODUCTION_RECORD_TABLE_BLOCKS } from "./types";
export { buildProductionRecordVars } from "./vars";
