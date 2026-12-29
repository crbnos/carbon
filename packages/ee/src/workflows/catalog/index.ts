// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

export type {
  ActionDeclarationLike,
  ActionInputLike,
  IntegrationDeclarationLike
} from "./actions";
export { WORKFLOW_ACTIONS } from "./actions";
export {
  WORKFLOW_ACTION_CATALOG,
  WORKFLOW_INTEGRATION_CATALOG,
  WORKFLOW_OPERATION_CATALOG
} from "./actions.generated";
export {
  createWorkflowCatalog,
  getActionRoute,
  getCatalogEvent,
  integrationStepId
} from "./catalog";
export type { CatalogOverlay, CustomFieldDef } from "./custom-fields";
export {
  buildCatalogOverlay,
  CUSTOM_FIELD_PREFIX,
  customFieldEventId,
  EMPTY_OVERLAY,
  ENTITY_BY_TABLE,
  parseCustomFieldEventId,
  resolveCustomFieldEvent
} from "./custom-fields";
export {
  isInternalColumn,
  isReadableIdColumn,
  pickableProperties
} from "./columns";
export { REGISTRY_ENTRIES, WORKFLOW_ENTITY_REGISTRY } from "./entities";
// `labels.generated` is not re-exported: `msg` is a build-time macro, so only a
// Vite-built consumer may import it, via the `@carbon/workflows/labels` subpath.
export type { GeneratedEvent } from "./events.generated";
export { WORKFLOW_ENTITIES, WORKFLOW_EVENTS } from "./events.generated";
export type { MomentEntityRef, MomentKey, MomentPayload } from "./moments";
export { WORKFLOW_MOMENTS } from "./moments";
export type { OperationDeclarationLike } from "./operations";
export { WORKFLOW_OPERATIONS } from "./operations";
