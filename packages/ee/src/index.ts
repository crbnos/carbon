// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { AiIntegration } from "./ai/config";
import { Email } from "./email/config";
import { Gmail } from "./gmail/config";
import { GoogleCalendar } from "./google-calendar/config";
import { Jira } from "./jira/config";
import { Linear } from "./linear/config";
import { Mount } from "./mount/config";
import { Onshape, OnshapeGovernment } from "./onshape/config";
import { OnshapeV2, OnshapeV2Government } from "./onshape/config-v2";
import { PaperlessParts } from "./paperless-parts/config";
import { QuickBooks } from "./quickbooks/config";
// import { Radan } from "./radan/config";
import { Ramp } from "./ramp/config";
import { Rillet } from "./rillet/config";
import { Sage } from "./sage/config";
import { Sense } from "./sense/config";
import { Slack } from "./slack/config";
import { StripeConnect } from "./stripe-connect/config";
import type { QuickInstallConnector } from "./types";
import { Xero } from "./xero/config";

export { AiIntegration } from "./ai/config";
export {
  type AiSettingsContext,
  type AiSettingsPreview,
  previewAiSettings
} from "./ai/preview";
export { Email } from "./email/config";
export type {
  CompanyTransport,
  EmailDelivery,
  GmailAccount
} from "./email/delivery";
export {
  companyTransport,
  emailSettingsForm,
  parseEmailSettings,
  picksCredentialFreeEmail,
  picksServerMail,
  resolveEmailDelivery,
  sharedMailHeaders,
  withEmailDelivery
} from "./email/delivery";
export { defineIntegration } from "./fns";
export type {
  Integration,
  IntegrationAction,
  IntegrationClientHooks,
  IntegrationConfig,
  IntegrationHealthcheckResult,
  IntegrationOptions,
  IntegrationServerHooks,
  IntegrationSetting,
  IntegrationSettingGroup,
  IntegrationSettingOption,
  OAuthConfig,
  OAuthConnectStep,
  OAuthConnectTarget,
  QuickInstallConnector
} from "./types";

import type { SyncProviderCapabilities } from "./sync/capabilities";

// Re-exported for the settings form, which resolves THIS install's capabilities to
// decide whether a setting is reachable (`IntegrationSetting.availableWhen`).
// Both are pure — no server env is touched by importing them.
export {
  CAPABILITY_DEFAULTS,
  type ResolvedCapabilities,
  resolveCapabilities,
  type SyncProviderCapabilities
} from "./sync/capabilities";

import {
  buildIntegrationTopology,
  type CompanyIntegrationRow,
  type ProviderDescriptor
} from "./sync/topology";

export const integrations = [
  // Radan,
  AiIntegration,
  Email,
  Gmail,
  GoogleCalendar,
  Jira,
  Linear,
  Mount,
  Onshape,
  OnshapeGovernment,
  OnshapeV2,
  OnshapeV2Government,
  PaperlessParts,
  QuickBooks,
  Ramp,
  Rillet,
  Sage,
  Sense,
  Slack,
  Xero,
  StripeConnect
];

export type IntegrationID = (typeof integrations)[number]["id"];

export { Gmail } from "./gmail/config";
export { GoogleCalendar } from "./google-calendar/config";
export { Jira } from "./jira/config";
export { Mount } from "./mount/config";
export { beginOAuthPopup } from "./oauth-popup";
export {
  Logo as OnshapeLogo,
  Onshape,
  OnshapeGovernment
} from "./onshape/config";
export { OnshapeV2, OnshapeV2Government } from "./onshape/config-v2";
export type { OnshapeDocument } from "./onshape/lib";
// Client-safe (no client or env imports): lets UI ask "is Onshape connected?"
// without naming either integration id.
export {
  hasOnshapeIntegration,
  isOnshapeIntegrationId,
  ONSHAPE_INTEGRATION_IDS
} from "./onshape/lib/connection";
export type { BomDiagnostics, OnshapeBomNode } from "./onshape/panel/bom";
export {
  describeBomPayload,
  flattenBomTree,
  missingBomColumnsMessage,
  parseBomTree,
  withoutProperties
} from "./onshape/panel/bom";
export type {
  DrawingDocument,
  DrawingReference,
  DrawingSource,
  DrawingTarget,
  DrawingTie,
  OnshapeDrawing,
  SkippedDrawing
} from "./onshape/panel/drawings";
export {
  bomAssemblySources,
  parseDrawingReferences,
  skippedDrawingText,
  tieDrawings
} from "./onshape/panel/drawings";
export type { OnshapePanelContext } from "./onshape/panel/messages";
export {
  PANEL_SESSION_MESSAGE,
  parsePanelContext
} from "./onshape/panel/messages";
export { correlateCopiedLines } from "./onshape/panel/method-version";
export type { OnshapePanelMe, OnshapePanelPaths } from "./onshape/panel/Panel";
export type { ModelExport } from "./onshape/panel/part-models";
export { modelExportFor } from "./onshape/panel/part-models";
export type {
  AssemblyPlan,
  AssemblyPlanItem,
  AssemblyPlanMethod,
  AssemblyPlanMethodStatus,
  AssemblyPlanRoot,
  AssemblyRowAssets,
  AssemblyRowDrawing,
  ChangeNoticeEdit,
  DrawingTargetRow,
  ItemEdit,
  ItemFieldChange,
  ItemFieldSnapshot,
  ItemMethodType,
  ItemReplenishmentSystem,
  ItemSourcingType,
  ItemTrackingType,
  KeptDifference,
  MappedItemValues,
  MappedRowPlan,
  MergeResult,
  ModelExportRow,
  OwnedFieldChange,
  PartPlan,
  PartPlanAction,
  PartPlanRow,
  PlanItemRow,
  PlanLine,
  PlanMappingContext,
  PlanMappingRow,
  PlanMethodRow,
  PlanOptions,
  PlanUnitOfMeasure,
  ProposalInput,
  ProposedItem,
  ReleasePlan,
  ReleasePlanChild,
  ReleasePlanItem,
  ReleasePlanItemAction
} from "./onshape/panel/plan";
export {
  assemblyAssetRows,
  assemblyCurrentFileRows,
  assemblyDrawingDocuments,
  assemblyDrawingTargets,
  BOM_LINE_ITEM_TYPES,
  bomLineItemType,
  buildAssemblyPlan,
  buildPartPlan,
  buildReleasePlan,
  CHANGE_NOTICE_DESCRIPTION_MAX_LENGTH,
  CHANGE_NOTICE_NAME_MAX_LENGTH,
  changedItemFields,
  changeNoticeDescriptionJson,
  createdItemExtras,
  currentItemFields,
  defaultUnitOfMeasureCode,
  EDITABLE_ITEM_FIELDS,
  flattenNodes,
  ITEM_DESCRIPTION_MAX_LENGTH,
  ITEM_METHOD_TYPES,
  ITEM_NAME_MAX_LENGTH,
  ITEM_REPLENISHMENT_SYSTEMS,
  ITEM_SOURCING_TYPES,
  ITEM_TRACKING_TYPES,
  interlockItemFields,
  mappedItemValues,
  mergeChangeNoticeEdit,
  mergeEditsForCreates,
  mergeExistingItemEdits,
  mergeItemEdits,
  methodForReplenishment,
  pickAdoptTarget,
  pickBomChildRow,
  pickLatestRow,
  pickReuseRow,
  pickRevisionBase,
  planCreatedItem,
  planExistingItem,
  proposeItem,
  proposeMappedItem,
  reconcileMethodForReplenishment,
  rowDrawingKey,
  VALID_METHOD_TYPES_BY_REPLENISHMENT,
  withAssemblyDrawings,
  withCurrentFiles
} from "./onshape/panel/plan";
export type { OnshapePushDefaults } from "./onshape/panel/preferences";
export {
  DEFAULT_PUSH_DEFAULTS,
  parsePushDefaults,
  reconcilePushDefaults
} from "./onshape/panel/preferences";
export type {
  DescriptionModes,
  MappingMode,
  OnshapePropertyValue,
  PlanCustomField,
  PlanCustomFieldDefinition,
  PlanItemField,
  PropertyMapEntry,
  PropertyMapTarget,
  UnmappedProperty
} from "./onshape/panel/properties";
export {
  CUSTOM_FIELD_DATA_TYPES,
  CUSTOM_FIELD_TYPE_LABELS,
  coerceOnshapeValue,
  customFieldDisplayValue,
  customFieldKeptDifferences,
  customFieldWrites,
  DEFAULT_DESCRIPTION_MODES,
  everyPushTargets,
  MAPPABLE_VALUE_TYPES,
  MAPPING_MODES,
  mappedFieldValues,
  mapsPartProperties,
  mergeCustomFieldValues,
  parseDescriptionModes,
  parseProperties,
  parsePropertyMap,
  partPropertiesFromElementMetadata,
  propertyDisplayValue,
  resolveMappedFields,
  targetKey
} from "./onshape/panel/properties";
export type {
  PanelRelease,
  PanelReleaseItem,
  ReleaseCarbonItemRow,
  ReleasePackageItemLike,
  ReleaseRevisionLike
} from "./onshape/panel/releases";
export {
  drawingModels,
  groupRevisionsIntoReleases,
  isModelReleaseItem,
  releaseBomKey,
  releaseDrawingFileName,
  releaseKeyFor,
  resolveReleaseStates
} from "./onshape/panel/releases";
export type {
  StandardField,
  StandardFieldId,
  StandardFieldWriter,
  TranslatedValue,
  ValueTranslation
} from "./onshape/panel/standard-fields";
export {
  defaultTranslations,
  isStandardFieldId,
  matchingUnit,
  onshapeValueOptions,
  repeatedTranslationRows,
  STANDARD_FIELD_IDS,
  STANDARD_FIELDS,
  standardField,
  standardFieldValues,
  translateValue,
  translationErrors,
  untranslatedOptions
} from "./onshape/panel/standard-fields";
export type {
  BomColumnField,
  BomLineField,
  IdentityField,
  OnshapePropertyField,
  StandardSources
} from "./onshape/panel/standard-sources";
export {
  BOM_LINE_FIELDS,
  bomColumnIds,
  DEFAULT_STANDARD_SOURCES,
  hasIdentityOverride,
  IDENTITY_FIELDS,
  IDENTITY_VALUE_TYPES,
  identityValue,
  isIdentityProperty,
  ONSHAPE_PROPERTIES,
  onshapePropertyField,
  releaseSources,
  sourceLabel,
  standardSourceErrors,
  standardSources,
  withIdentitySources
} from "./onshape/panel/standard-sources";
export type {
  PanelAssemblyLineInput,
  PanelAssemblyLineStatus,
  PanelItemRow,
  PanelMappingRow,
  PanelPartStatus,
  ReleasedRevision
} from "./onshape/panel/status";
export {
  buildAssemblyLineStatuses,
  buildPartStatuses,
  externalIdForAssembly,
  externalIdForBomLine,
  externalIdForPart,
  normalizeConfiguration,
  releasedRevisionsByPartNumber
} from "./onshape/panel/status";
// TODO: export as @carbon/ee/paperless
export { PaperlessPartsClient } from "./paperless-parts/lib/client";
export { QuickBooks } from "./quickbooks/config";
export { Ramp } from "./ramp/config";
export { Rillet } from "./rillet/config";
export { Sense } from "./sense/config";
export { Slack } from "./slack/config";
export * from "./slack/lib/messages";
export { StripeConnect } from "./stripe-connect/config";
export { Xero } from "./xero/config";

/**
 * Retrieves an integration configuration by its unique ID.
 * @param id - The unique identifier of the integration
 * @returns The integration configuration if found, undefined otherwise
 */
export const getIntegrationConfigById = (id: IntegrationID) => {
  return integrations.find((integration) => integration.id === id);
};

/**
 * Every integration declaring a behavioural role (see `IntegrationConfig`).
 *
 * This is the replacement for the four hard-coded provider-id lists —
 * `Object.values(ProviderID)` in the accounting sweeps,
 * `ACCOUNTING_SYNC_INTEGRATION_IDS`, the inline `["xero","quickbooks","rillet"]`
 * in the accounting layout, and `.eq("id","ramp")` in the Ramp sweep. A new
 * provider joins by declaring its role, not by being added to a list.
 */
export type ProviderRole = "accounting" | "spend" | "oee";

/**
 * `integrations` is a union of concrete descriptor types, and only the four
 * providers that declare a role carry the property at all — so reading it off
 * the union needs this widening rather than an `any`.
 */
const roleOf = (
  integration: (typeof integrations)[number]
): ProviderRole | undefined =>
  (integration as { providerRole?: ProviderRole }).providerRole;

export const getIntegrationsByRole = (role: ProviderRole) =>
  integrations.filter((integration) => roleOf(integration) === role);

/**
 * The registry slice `buildIntegrationTopology` needs. Lives here because this
 * is where the descriptors are; the topology core stays free of this import so
 * it does not boot the server env.
 */
export const getProviderDescriptors = (): ProviderDescriptor[] =>
  integrations.flatMap((integration) => {
    const role = roleOf(integration);
    return role
      ? [
          {
            integrationId: integration.id,
            role,
            capabilities: (
              integration as { capabilities?: SyncProviderCapabilities }
            ).capabilities,
            resolveInstallCapabilities: (
              integration as {
                resolveInstallCapabilities?: (
                  metadata: unknown
                ) => SyncProviderCapabilities | undefined;
              }
            ).resolveInstallCapabilities
          }
        ]
      : [];
  });

/** Resolve a company's integration topology from its `companyIntegration` rows. */
export const resolveIntegrationTopology = (
  rows: readonly CompanyIntegrationRow[]
) => buildIntegrationTopology(rows, getProviderDescriptors());

/** The ids of every integration declaring `role`, for `.in("id", …)` filters. */
export const getIntegrationIdsByRole = (role: ProviderRole) =>
  getIntegrationsByRole(role).map((integration) => integration.id);

export {
  IntegrationSecretUnavailableError,
  persistIntegrationSecrets,
  resolveIntegrationSecrets,
  SECRET_KEYS,
  splitSecrets
} from "./integrations/secrets";

/**
 * Quick-install connectors are external link-outs with no DB state.
 * Each user connects individually. Currently empty — the section is hidden
 * until a connector is added.
 */
export const quickInstallConnectors: QuickInstallConnector[] = [];
