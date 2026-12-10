// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// What a server reads of the Onshape field mapping, without the integrations' setup
// screens that `@carbon/ee` loads.
export { bomAssemblySources } from "./panel/drawings";
export {
  ITEM_METHOD_TYPES,
  ITEM_REPLENISHMENT_SYSTEMS,
  ITEM_TRACKING_TYPES
} from "./panel/item-values";
export {
  assemblyAssetRows,
  bomLineItemType,
  changeNoticeDescriptionJson,
  createdItemExtras,
  defaultUnitOfMeasureCode,
  duplicateRemovals,
  flattenNodes,
  mergeChangeNoticeEdit,
  mergeEditsForCreates,
  mergeExistingItemEdits,
  pickAdoptTarget,
  pickBomChildRow,
  pickReuseRow,
  pickRevisionBase,
  proposeItem
} from "./panel/plan";
export { reconcilePushDefaults } from "./panel/preferences";
export {
  CUSTOM_FIELD_TYPE_LABELS,
  MAPPABLE_VALUE_TYPES,
  MAPPING_MODES,
  mappedFieldValues,
  mergeCustomFieldValues,
  targetKey
} from "./panel/properties";
export { isModelReleaseItem, releaseBomKey } from "./panel/releases";
export {
  STANDARD_FIELD_IDS,
  standardField,
  translationErrors
} from "./panel/standard-fields";
export {
  BOM_LINE_FIELDS,
  IDENTITY_FIELDS,
  standardSourceErrors
} from "./panel/standard-sources";
export {
  externalIdForAssembly,
  externalIdForBomLine,
  externalIdForPart,
  normalizeConfiguration
} from "./panel/status";
