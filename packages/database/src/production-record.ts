// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Shared by the ERP and the demo datasets so both build the same record and
// hash. Browser-safe: nothing here is server-only.

export { buildProductionRecord } from "./production-record/build";
export {
  PRODUCTION_RECORD_FACTS_VERSION,
  type ProductionRecordFacts,
  productionRecordFacts
} from "./production-record/facts";
export {
  PRODUCTION_RECORD_CSV_COLUMNS,
  type ProductionRecordColumn,
  type ProductionRecordColumnKey,
  type ProductionRecordCsvColumn,
  type ProductionRecordCsvRow,
  type ProductionRecordField,
  type ProductionRecordFormat,
  type ProductionRecordLabel,
  type ProductionRecordSection,
  type ProductionRecordValue,
  productionRecordCsvRows,
  productionRecordHeader,
  productionRecordSections
} from "./production-record/sections";
export {
  canonicalJson,
  compareInstant,
  toInstant
} from "./production-record/shared";
export {
  PRODUCTION_RECORD_FORMAT_VERSION,
  type ProductionRecordCustomField,
  type ProductionRecordData,
  type ProductionRecordMaterial,
  type ProductionRecordOutputLot,
  type ProductionRecordPurchase,
  type ProductionRecordScrap,
  type ProductionRecordStatus,
  type ProductionRecordStep,
  type ProductionRecordV1,
  type RecordInstant,
  type RecordQuantity
} from "./production-record/types";
