// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createHash } from "node:crypto";
import { type GateLevel, type RowHop, rowRule } from "@carbon/api/permissions";
import { type ServiceContext } from "@carbon/api/service-fn.server";
import { payload, unwrap } from "@carbon/api/service-tools.server";
import { error } from "@carbon/auth";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import type { Database, Json } from "@carbon/database";
import {
  fetchAllByIds,
  fetchAllFromTable,
  fetchAllRecords,
  getCompanyTimeZone
} from "@carbon/database";
import {
  type Action,
  type AnyOfGate,
  ITEM_PAGES,
  ITEM_TYPE_PAGES,
  type PageGate,
  Permissions
} from "@carbon/database/access";
import {
  type ExpressionBuilder,
  type Kysely,
  type KyselyDatabase,
  type KyselyTx,
  withTransaction
} from "@carbon/database/client";
import { classify, DatabaseError } from "@carbon/database/database-error";
import { fetchAll } from "@carbon/database/fetch-all";
import { toJson } from "@carbon/database/json";
import {
  changeOrderActionTaskStatus,
  changeOrderStatus,
  jobStatus,
  approvalRequestStatus,
  methodChangeRequestStatus
} from "@carbon/database/lifecycle";
import {
  getRevisionRootId,
  insertMethodRevision,
  METHOD_REVISION_COLUMN as ROOT_COLUMN,
  stampMakeMethods,
  stampMethodRevision
} from "@carbon/database/method-revision";
import { type DatabaseClient, Result } from "@carbon/database/postgrest";
import { deleteUnusedPmiInspectionPlans } from "@carbon/database/quality";
import {
  insertRows,
  many,
  maybeSingle,
  newIds,
  updateRowsById
} from "@carbon/database/rows";
import {
  canApproveMethodChanges,
  canApproveRequest,
  getApproverUserIdsForRule,
  getMethodChangeRule,
  hasPendingApproval,
  itemsUnderMethodChangeRule,
  pendingApprovalDocumentIds
} from "@carbon/ee/approvals.server";
import { decideApprovalRequest } from "@carbon/ee/approvals/document.server";
import {
  ConflictError,
  defineServiceError,
  ForbiddenError,
  InternalError,
  isServiceError,
  NotFoundError,
  refusal,
  RuleError,
  type ServiceError,
  ValidationError
} from "@carbon/errors";
import {
  isUnsafeStoragePath,
  storage,
  TEMP_STAGING_BUCKET
} from "@carbon/files";
import { supportedModelTypes } from "@carbon/files/cad";
import { trigger } from "@carbon/jobs";
import { inngest } from "@carbon/lib/inngest";
import { getLogger } from "@carbon/logger";
import { oncePerRead } from "@carbon/logger/context.server";
import { NotificationEvent } from "@carbon/notifications";
import { pluckUnique, withPathIds } from "@carbon/utils/arrays";
import { datetime } from "@carbon/utils/datetime";
import {
  getReadableIdWithRevision,
  getMaterialId,
  getMaterialDescription
} from "@carbon/utils/items";
import { pick } from "@carbon/utils/object";
import { planDemandForecast } from "@carbon/utils/planning-sizing";
import { requireAffected } from "@carbon/utils/require-affected";
import { searchFilter } from "@carbon/utils/supabase";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { type RawBuilder, sql, type Transaction } from "kysely";
import { nanoid } from "nanoid";
import { data } from "react-router";
import { z } from "zod";
import { createDocumentUploadUrl } from "~/modules/documents/documents.service";
import { makeToAssetItemError } from "~/modules/production/production.models";
import type { JobCorrectionDefinition } from "~/modules/production/production.service";
import * as productionPostings from "~/modules/production/production.service";
import type { nonConformancePriority } from "~/modules/quality/quality.models";
import {
  getCompanySettings,
  loadMethodWriteRefusals
} from "~/modules/settings/settings.service";
import type {
  newStepPartValidator,
  newStepSlideValidator
} from "~/modules/shared/shared.models";
import * as sharedPostings from "~/modules/shared/shared.service";
import {
  invokePosting,
  updateSortOrder
} from "~/modules/shared/shared.service";
import type { MethodType, SourcingType } from "~/modules/shared/types";
import type { ListItem } from "~/types";
import {
  buildKeysetFilter,
  type Cursor,
  type KeysetSort
} from "~/utils/cursor";
import type { GenericQueryFilters, Paging } from "~/utils/query";
import {
  listCount,
  setGenericQueryFilters,
  setSearchFilter
} from "~/utils/query";
import { ruleError, SERVICE_RULE_ERROR_CODE, sanitize } from "~/utils/supabase";
import type { plmReleaseControl } from "./items.models";
import {
  type ChangeNoticeChangeType,
  type ChangeNoticeError,
  type ChangeNoticeItemDiff,
  canEditChangeNoticeEngineering,
  canEditChangeNoticeWorkflow,
  itemPageGate,
  changeNoticeAwaitingApprovalMessage,
  changeNoticeLockedMessage,
  changeNoticeOpenStatuses,
  type changeNoticeStatus,
  type changeNoticeTaskStatus,
  type changeNoticeType,
  type configurationParameterGroupOrderValidator,
  type configurationParameterGroupValidator,
  type configurationParameterOrderValidator,
  type configurationParameterValidator,
  type configurationRuleValidator,
  type consumableValidator,
  type customerPartValidator,
  EACH_UNIT_OF_MEASURE_CODE,
  type getMethodValidator,
  type itemCostValidator,
  type itemManufacturingValidator,
  type itemPlanningValidator,
  type itemPostingGroupValidator,
  type itemPurchasingValidator,
  type itemSupersessionValidator,
  type itemTrackingTypes,
  type itemUnitSalePriceValidator,
  type itemValidator,
  type MethodChange,
  type MethodDraftInput,
  type MethodDiffEntry,
  type MethodEntity,
  type MethodRoot,
  type materialDimensionValidator,
  type materialFinishValidator,
  type materialFormValidator,
  type materialGradeValidator,
  type materialSubstanceValidator,
  type materialTypeValidator,
  type materialValidator,
  type OperationDiffEntry,
  type partValidator,
  type pickMethodSortMethods,
  type pickMethodValidator,
  type serviceValidator,
  type shelfLifeModes,
  type shelfLifeTriggerTimings,
  supersessionModes,
  type supplierPartPriceBreaksValidator,
  type supplierPartValidator,
  type toolValidator,
  type unitOfMeasureValidator
} from "./items.models";
import {
  bumpVersionLabel,
  changedOperationLineages,
  newDraftRefusal,
  changeSizeBetween,
  changeSizeOf,
  changeSizeOfChangeset,
  type MethodChangeSize,
  conflictField,
  buildMethodSnapshot,
  getNextRevision,
  mergeMethodUpgrade,
  METHOD_ROOT_TABLES,
  METHOD_ROW_ENTITIES,
  type MethodCommitPreview,
  type MethodCommitSummary,
  type MethodConflict,
  methodConflictValues,
  type MethodDocument,
  type MethodFlowCorrection,
  type MethodLabels,
  type MethodReworkRun,
  type MethodPlan,
  type MethodPlanContext,
  type MethodRecorded,
  type MethodRefusal,
  type MethodRevisionSource,
  type MethodRolloutJob,
  methodReferences,
  methodRolloutState,
  type MethodRootType,
  type MethodCommitEntry,
  type MethodDraftState,
  type MethodRow,
  type MethodRowEntity,
  type MethodSnapshot,
  type MethodTableName,
  correctionLevelIds,
  type MethodCorrectionRows,
  type MethodLevelsPlan,
  planMethodLevels,
  type RevisionChange,
  withItemDefaults,
  materialItemIds,
  type UpgradeConflict,
  CHILD_SOURCE_KEY,
  type ChildrenByOperationId,
  correlate,
  type DiffMethodResult,
  diffMethod,
  emptyChildren,
  MATERIAL_SOURCE_KEY,
  type OperationChildren,
  OPERATION_SOURCE_KEY,
  type ConflictResolution,
  type RequestConflict,
  requestConflicts,
  resolveRequestConflicts,
  type Row,
  resolveCreatedRefs,
  selectRequestRows,
  withCreatedLineages,
  snapshotChanges,
  type MethodLevels,
  methodDocumentJson,
  plannedMethod,
  requestObstacles,
  touchedRowKeys,
  type WaitingMethod,
  type WaitingRequest,
  waitingId
} from "./items.utils";

const PARTS_LIST_COLUMNS =
  "active,defaultMethodType,description,itemTrackingType,name,replenishmentSystem,unitOfMeasureCode,revision,readableId,readableIdWithRevision,id,companyId,thumbnailPath,supplierIds,revisions,customFields,tags,itemPostingGroupId,createdBy,createdAt,updatedBy,updatedAt,supersessionMode,mpn,suppliers" as const;

const MATERIALS_LIST_COLUMNS =
  "active,defaultMethodType,description,itemTrackingType,name,unitOfMeasureCode,revision,readableId,readableIdWithRevision,id,companyId,thumbnailPath,supplierIds,unitOfMeasure,revisions,materialForm,materialSubstance,dimensions,finish,grade,materialType,materialSubstanceId,materialFormId,customFields,tags,itemPostingGroupId,createdBy,createdAt,updatedBy,updatedAt,supersessionMode,mpn,suppliers" as const;

const TOOLS_LIST_COLUMNS =
  "active,assignee,defaultMethodType,description,itemTrackingType,name,replenishmentSystem,revision,readableIdWithRevision,id,companyId,thumbnailPath,supplierIds,revisions,customFields,tags,itemPostingGroupId,createdBy,createdAt,updatedBy,updatedAt,supersessionMode,mpn,suppliers" as const;

const CONSUMABLES_LIST_COLUMNS =
  "active,assignee,defaultMethodType,description,itemTrackingType,name,replenishmentSystem,readableIdWithRevision,id,companyId,thumbnailPath,supplierIds,customFields,tags,itemPostingGroupId,createdBy,createdAt,updatedBy,updatedAt,supersessionMode,mpn,suppliers" as const;

const SERVICES_LIST_COLUMNS =
  "active,defaultMethodType,description,name,replenishmentSystem,revision,readableIdWithRevision,id,companyId,thumbnailPath,supplierIds,revisions,customFields,tags,itemPostingGroupId,createdBy,createdAt,updatedBy,updatedAt,suppliers" as const;

const logger = getLogger("erp", "items");

export async function activateMethodVersion(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  payload: {
    id: string;
    companyId: string;
    userId: string;
  }
) {
  const { companyId, userId, id } = payload;
  return invokePosting(
    { client, db, companyId, userId },
    "convert",
    {
      type: "methodVersionToActive",
      id
    },
    sharedPostings.convertDocument,
    // An edit of its item, on the item type's page.
    {
      as: itemRule("Edit", {
        id: "id",
        from: "makeMethod"
      })
    }
  );
}

/** The copy only; `copyMethod` also checks the target's revision lock. */
export async function copyItem(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: z.infer<typeof getMethodValidator> & {
    companyId: string;
    userId: string;
  }
) {
  return invokePosting(
    { client, db, companyId: args.companyId, userId: args.userId },
    "get-method",
    {
      type: "itemToItem",
      sourceId: args.sourceId,
      targetId: args.targetId,
      parts: {
        billOfMaterial: args.billOfMaterial,
        billOfProcess: args.billOfProcess,
        parameters: args.parameters,
        tools: args.tools,
        steps: args.steps,
        workInstructions: args.workInstructions
      }
    },
    productionPostings.getMethod,
    { as: productionPostings.getMethodPermission }
  );
}

/** The copy only; `copyMethod` also checks the target's revision lock. */
export async function copyMakeMethod(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: z.infer<typeof getMethodValidator> & {
    companyId: string;
    userId: string;
  }
) {
  return invokePosting(
    { client, db, companyId: args.companyId, userId: args.userId },
    "get-method",
    {
      type: "makeMethodToMakeMethod",
      sourceId: args.sourceId,
      targetId: args.targetId,
      parts: {
        billOfMaterial: args.billOfMaterial,
        billOfProcess: args.billOfProcess,
        parameters: args.parameters,
        tools: args.tools,
        steps: args.steps,
        workInstructions: args.workInstructions
      }
    },
    productionPostings.getMethod,
    { as: productionPostings.getMethodPermission }
  );
}

/**
 * Copy a source item's item group (itemPostingGroupId, stored on itemCost) onto a
 * freshly-created target item whose itemCost row was just auto-created with
 * defaults by the item-insert trigger. No-op when the source has no group set.
 */
export async function copyItemPostingGroup(
  client: SupabaseClient<Database>,
  args: { sourceItemId: string; targetItemId: string; companyId: string | null }
) {
  if (!args.companyId) return;
  const source = await client
    .from("itemCost")
    .select("itemPostingGroupId")
    .eq("itemId", args.sourceItemId)
    .eq("companyId", args.companyId)
    .maybeSingle();
  const groupId = source.data?.itemPostingGroupId ?? null;
  if (!groupId) return;
  await client
    .from("itemCost")
    .update({ itemPostingGroupId: groupId })
    .eq("itemId", args.targetItemId)
    .eq("companyId", args.companyId);
}

// Kysely bypasses RLS, so before a Kysely write the caller's client vouches for
// it: the permission the table's RLS policy would have asked for, in that
// company. A service-role client passes.
async function requireCompanyPermission(
  client: SupabaseClient<Database>,
  companyId: string,
  permission: string
): Promise<{ error: WriteFailure | null }> {
  const gate = await client.rpc("assert_company_access", {
    p_company_id: companyId,
    p_permission: permission
  });
  return { error: gate.error };
}

/**
 * The item policies key on the page of each item's type, so a write that
 * skips RLS asks that page's key for every type the items have: one read of
 * the types, then one check per page (at most five). A type no page owns
 * (Fixture) is refused, as its policy refuses it.
 */
async function requireItemPagePermission(
  client: SupabaseClient<Database>,
  companyId: string,
  itemIds: string[],
  action: Action
): Promise<{ error: WriteFailure | null }> {
  if (itemIds.length === 0) return { error: null };
  const items = await client
    .from("item")
    .select("type")
    .in("id", [...new Set(itemIds)])
    .eq("companyId", companyId);
  if (items.error) return { error: items.error };
  const pages = new Set<string>();
  for (const { type } of items.data) {
    const page = ITEM_TYPE_PAGES[type];
    if (!page) return { error: { message: `${type} items cannot be changed` } };
    pages.add(page);
  }
  const checks = await Promise.all(
    [...pages].map((page) =>
      requireCompanyPermission(client, companyId, `${page}_${action}`)
    )
  );
  return { error: checks.find((check) => check.error)?.error ?? null };
}

/** A refusal thrown inside a transaction, which rolls it back. Its message is
 *  written for the person. */
class ThrownRefusal extends Error {}

// A thrown Kysely/Postgres error in the { message, code } shape services
// return. The code is the SQLSTATE (23505 for a taken revision label).
function writeError(error: unknown): WriteFailure {
  // Whole: what `classify` reads (the constraint, the detail) is in its cause.
  if (DatabaseError.is(error)) return error;
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code: unknown }).code)
      : undefined;
  const message = error instanceof Error ? error.message : String(error);
  return code ? { code, message } : { message };
}

/**
 * The service error of a failed transaction, logged as `failure`: a
 * {@link ThrownRefusal} is a rule refusal (a warning), anything else a write
 * failure.
 */
function transactionError(
  error: unknown,
  failure: string,
  context: Record<string, unknown>
): WriteFailure {
  if (error instanceof ThrownRefusal) {
    logger.warning(failure, { ...context, error });
    return ruleError(error.message);
  }
  logger.error(failure, { ...context, error });
  return writeError(error);
}

// What a new revision inherits from the revision it was copied from, beyond the
// item row and the method: replenishment (batch size, scrap percent, lead time,
// the preferred supplier and its purchasing unit), each location's reorder
// policy with its parameters, the item group, and the supplier parts with their
// price breaks. Runs in the transaction that inserted the target item: the item
// interceptor has by then created the target's itemReplenishment / itemPlanning
// / itemCost rows with defaults, and it has no supplier parts, so this updates
// those rows in place and inserts the rest. Both sides of every statement are
// scoped to the company.
async function copyItemPlanningAndPurchasing(
  trx: KyselyTx,
  args: {
    sourceItemId: string;
    targetItemId: string;
    companyId: string;
    userId: string;
  }
) {
  const { sourceItemId, targetItemId, companyId, userId } = args;
  const updatedAt = datetime.timestamp();

  await trx
    .updateTable("itemReplenishment as target")
    .from("itemReplenishment as source")
    .set((eb) => ({
      lotSize: eb.ref("source.lotSize"),
      scrapPercentage: eb.ref("source.scrapPercentage"),
      leadTime: eb.ref("source.leadTime"),
      // The purchasing unit and conversion factor are properties of the
      // preferred supplier's supplier part (see upsertItemPurchasing), which
      // is copied below, so the three travel together.
      preferredSupplierId: eb.ref("source.preferredSupplierId"),
      purchasingUnitOfMeasureCode: eb.ref("source.purchasingUnitOfMeasureCode"),
      conversionFactor: eb.ref("source.conversionFactor"),
      updatedBy: userId,
      updatedAt
    }))
    .where("target.itemId", "=", targetItemId)
    .where("target.companyId", "=", companyId)
    .where("source.itemId", "=", sourceItemId)
    .where("source.companyId", "=", companyId)
    .execute();

  // A reorder policy is only meaningful with its parameters (Maximum
  // Quantity needs a reorder point and a maximum, and so on), so the policy
  // and its sizing parameters are copied together, location by location.
  // The planning horizon, the planning time fence and the responsible
  // employee are not copied: a new revision inherits the company defaults for
  // the first and last, and the location's fence. A location the source has
  // no planning row for keeps the defaults.
  await trx
    .updateTable("itemPlanning as target")
    .from("itemPlanning as source")
    .set((eb) => ({
      reorderingPolicy: eb.ref("source.reorderingPolicy"),
      demandAccumulationPeriod: eb.ref("source.demandAccumulationPeriod"),
      demandAccumulationSafetyStock: eb.ref(
        "source.demandAccumulationSafetyStock"
      ),
      reorderPoint: eb.ref("source.reorderPoint"),
      reorderQuantity: eb.ref("source.reorderQuantity"),
      maximumInventoryQuantity: eb.ref("source.maximumInventoryQuantity"),
      minimumOrderQuantity: eb.ref("source.minimumOrderQuantity"),
      maximumOrderQuantity: eb.ref("source.maximumOrderQuantity"),
      orderMultiple: eb.ref("source.orderMultiple"),
      updatedBy: userId,
      updatedAt
    }))
    .whereRef("target.locationId", "=", "source.locationId")
    .where("target.itemId", "=", targetItemId)
    .where("target.companyId", "=", companyId)
    .where("source.itemId", "=", sourceItemId)
    .where("source.companyId", "=", companyId)
    .execute();

  await trx
    .updateTable("itemCost as target")
    .from("itemCost as source")
    .set((eb) => ({
      itemPostingGroupId: eb.ref("source.itemPostingGroupId"),
      updatedBy: userId,
      updatedAt
    }))
    .where("target.itemId", "=", targetItemId)
    .where("target.companyId", "=", companyId)
    .where("source.itemId", "=", sourceItemId)
    .where("source.companyId", "=", companyId)
    .execute();

  await trx
    .insertInto("supplierPart")
    .columns([
      "itemId",
      "supplierId",
      "supplierPartId",
      "supplierUnitOfMeasureCode",
      "minimumOrderQuantity",
      "orderMultiple",
      "conversionFactor",
      "supplierUnitPrice",
      "currencyCode",
      "active",
      "customFields",
      "tags",
      "companyId",
      "createdBy"
    ])
    .expression((eb) =>
      eb
        .selectFrom("supplierPart")
        .select((eb) => [
          eb.val(targetItemId).as("itemId"),
          "supplierId",
          "supplierPartId",
          "supplierUnitOfMeasureCode",
          "minimumOrderQuantity",
          "orderMultiple",
          "conversionFactor",
          "supplierUnitPrice",
          "currencyCode",
          "active",
          "customFields",
          "tags",
          "companyId",
          eb.val(userId).as("createdBy")
        ])
        .where("itemId", "=", sourceItemId)
        .where("companyId", "=", companyId)
    )
    .execute();

  // Price breaks hang off the supplier part, not the item. A supplier has at
  // most one supplier part per item, so the supplier pairs each source part
  // with the copy just inserted.
  await trx
    .insertInto("supplierPartPrice")
    .columns([
      "supplierPartId",
      "quantity",
      "supplierUnitPrice",
      "leadTime",
      "sourceType",
      "sourceDocumentId",
      "companyId",
      "createdBy"
    ])
    .expression((eb) =>
      eb
        .selectFrom("supplierPartPrice as price")
        .innerJoin("supplierPart as source", (join) =>
          join
            .onRef("source.id", "=", "price.supplierPartId")
            .onRef("source.companyId", "=", "price.companyId")
        )
        .innerJoin("supplierPart as target", (join) =>
          join
            .onRef("target.supplierId", "=", "source.supplierId")
            .onRef("target.companyId", "=", "source.companyId")
        )
        .select((eb) => [
          "target.id as supplierPartId",
          "price.quantity",
          "price.supplierUnitPrice",
          "price.leadTime",
          "price.sourceType",
          "price.sourceDocumentId",
          "price.companyId",
          eb.val(userId).as("createdBy")
        ])
        .where("source.itemId", "=", sourceItemId)
        .where("target.itemId", "=", targetItemId)
        .where("price.companyId", "=", companyId)
    )
    .execute();
}

export async function createRevision(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: {
    // The source item's fields a revision copies, not the whole row.
    item: Pick<
      NonNullable<Awaited<ReturnType<typeof getItem>>["data"]>,
      | "id"
      | "companyId"
      | "readableId"
      | "name"
      | "type"
      | "replenishmentSystem"
      | "defaultMethodType"
      | "itemTrackingType"
      | "unitOfMeasureCode"
      | "description"
      | "sourcingType"
      | "thumbnailPath"
      | "mpn"
      | "modelUploadId"
    > & { looseKit?: boolean; operatorPicksScrapReplacement?: boolean };
    revision: string;
    createdBy: string;
    // Change-order draft revisions are created inactive so they don't surface
    // in item pickers/production until the change notice is released. Manual
    // "New Revision" keeps the default (active).
    active?: boolean;
  }
): Promise<
  { data: { id: string }; error: null } | { data: null; error: WriteFailure }
> {
  const { item, revision, createdBy, active = true } = args;
  const companyId = item.companyId;
  if (!companyId) {
    return { data: null, error: { message: "Item has no company" } };
  }

  // The revision is written with Kysely: the item INSERT policy asks for
  // create on the page of the item's type.
  const page = ITEM_TYPE_PAGES[item.type];
  if (!page) {
    return {
      data: null,
      error: { message: `${item.type} items cannot have revisions` }
    };
  }
  const permitted = await requireCompanyPermission(
    client,
    companyId,
    `${page}_create`
  );
  if (permitted.error) return { data: null, error: permitted.error };

  // The item and what it inherits land together or not at all: a revision
  // with default planning and no suppliers is never visible, and a failure
  // leaves nothing holding the revision label against a retry.
  let revisionItemId: string;
  try {
    revisionItemId = await db.transaction().execute(async (trx) => {
      if (item.type === "Material") {
        // A rename of the material takes this lock too: under it the readable
        // id read before the transaction is still the material's.
        await lockMaterialReadableIds(trx, companyId, [item.readableId]);
        const source = await trx
          .selectFrom("item")
          .select("readableId")
          .where("id", "=", item.id)
          .where("companyId", "=", companyId)
          .executeTakeFirst();
        if (source?.readableId !== item.readableId) {
          throw new ThrownRefusal(
            `Material ${item.readableId} was renamed. Send the call again`
          );
        }
      }
      const inserted = await trx
        .insertInto("item")
        .values({
          readableId: item.readableId,
          revision,
          name: item.name,
          type: item.type,
          replenishmentSystem: item.replenishmentSystem,
          defaultMethodType: item.defaultMethodType,
          itemTrackingType: item.itemTrackingType,
          unitOfMeasureCode: item.unitOfMeasureCode,
          // A revision starts as a faithful copy of the source's attributes so
          // the only differences the user (and the CO diff) sees are ones they
          // made.
          description: item.description,
          sourcingType: item.sourcingType,
          thumbnailPath: item.thumbnailPath,
          mpn: item.mpn,
          looseKit: item.looseKit ?? false,
          operatorPicksScrapReplacement:
            item.operatorPicksScrapReplacement ?? false,
          active,
          modelUploadId: item.modelUploadId,
          companyId,
          createdBy
        })
        .returning("id")
        .executeTakeFirstOrThrow();

      await copyItemPlanningAndPurchasing(trx, {
        sourceItemId: item.id,
        targetItemId: inserted.id,
        companyId,
        userId: createdBy
      });

      return inserted.id;
    });
  } catch (error) {
    return {
      data: null,
      error: transactionError(error, "Failed to create revision", {
        companyId,
        sourceItemId: item.id,
        revision
      })
    };
  }

  if (item.replenishmentSystem !== "Buy") {
    const copy = await invokePosting(
      { client, db, companyId, userId: createdBy },
      "get-method",
      {
        type: "itemToItem",
        sourceId: item.id,
        targetId: revisionItemId
      },
      productionPostings.getMethod,
      { as: productionPostings.getMethodPermission }
    );
    // The revision stands either way; its make method can be copied again.
    if (copy.error) {
      logger.error("Failed to copy the make method onto the new revision", {
        companyId,
        sourceItemId: item.id,
        revisionItemId,
        error: copy.error
      });
    }
  }

  return { data: { id: revisionItemId }, error: null };
}

// getNextRevision — numeric → +1, A → …→ Z → AA, AA → AB, etc.

export async function deleteConfigurationParameter(
  client: SupabaseClient<Database>,
  id: string
) {
  return requireAffected(
    client.from("configurationParameter").delete().eq("id", id).select("id")
  );
}

export async function deleteConfigurationRule(
  client: SupabaseClient<Database>,
  field: string,
  itemId: string
) {
  return client
    .from("configurationRule")
    .delete()
    .eq("field", field)
    .eq("itemId", itemId);
}

export async function deleteItemCustomerPart(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return requireAffected(
    client
      .from("customerPartToItem")
      .delete()
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id")
  );
}

export async function deleteSupplierPart(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return requireAffected(
    client
      .from("supplierPart")
      .delete()
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id")
  );
}

/**
 * Deletes a configuration parameter group of the company. Its parameters move
 * to the same item's Ungrouped group in the same transaction, so a refused or
 * failed move leaves the group and its parameters as they were. The Ungrouped
 * group itself is refused, as its Delete menu item is disabled.
 */
export async function deleteConfigurationParameterGroup(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: { id: string; companyId: string }
): Promise<
  { data: { id: string }[]; error: null } | { data: null; error: WriteFailure }
> {
  const { id, companyId } = args;
  // Kysely bypasses RLS: the group's DELETE policy asks for delete on the page
  // of its item's type. The move is part of the delete, so it needs no more.
  // A group the caller cannot read is refused here, before the transaction.
  const owner = await client
    .from("configurationParameterGroup")
    .select("itemId")
    .eq("id", id)
    .eq("companyId", companyId)
    .maybeSingle();
  if (owner.error) return { data: null, error: owner.error };
  if (!owner.data) {
    return {
      data: null,
      error: ruleError("Configuration parameter group not found")
    };
  }
  const permitted = await requireItemPagePermission(
    client,
    companyId,
    [owner.data.itemId],
    "delete"
  );
  if (permitted.error) return { data: null, error: permitted.error };

  try {
    const deleted = await db.transaction().execute(async (trx) => {
      // The lock holds off a parameter added to the group meanwhile.
      const group = await trx
        .selectFrom("configurationParameterGroup")
        .select(["itemId", "isUngrouped"])
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .forUpdate()
        .executeTakeFirst();
      if (!group) {
        throw new ThrownRefusal("Configuration parameter group not found");
      }
      if (group.isUngrouped) {
        throw new ThrownRefusal("The Ungrouped group cannot be deleted");
      }

      const parameters = await trx
        .selectFrom("configurationParameter")
        .select("id")
        .where("configurationParameterGroupId", "=", id)
        .where("companyId", "=", companyId)
        .execute();
      if (parameters.length > 0) {
        // Every configurable item has its own Ungrouped group.
        const ungrouped = await trx
          .selectFrom("configurationParameterGroup")
          .select("id")
          .where("itemId", "=", group.itemId)
          .where("companyId", "=", companyId)
          .where("isUngrouped", "=", true)
          .executeTakeFirst();
        if (!ungrouped) {
          throw new ThrownRefusal(
            "The item has no Ungrouped group to move this group's parameters to"
          );
        }
        await trx
          .updateTable("configurationParameter")
          .set({ configurationParameterGroupId: ungrouped.id })
          .where("configurationParameterGroupId", "=", id)
          .where("itemId", "=", group.itemId)
          .where("companyId", "=", companyId)
          .execute();
      }

      const removed = await trx
        .deleteFrom("configurationParameterGroup")
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .returning("id")
        .execute();
      if (removed.length !== 1) {
        throw new Error(`Configuration parameter group ${id} was not deleted`);
      }
      return removed;
    });
    return { data: deleted, error: null };
  } catch (error) {
    return {
      data: null,
      error: transactionError(
        error,
        "Failed to delete the configuration parameter group",
        { companyId, id }
      )
    };
  }
}

// Runs in the caller's transaction: when the item delete is refused (inventory
// history, tracked entities) the inspection plans stay.
async function deleteItems(
  trx: KyselyTx,
  args: { itemIds: string[]; companyId: string }
) {
  const { itemIds, companyId } = args;
  if (itemIds.length === 0) return;

  // Plans made from the items' model PMI must not block the delete.
  await deleteUnusedPmiInspectionPlans(trx, { companyId, itemIds });

  await trx
    .deleteFrom("item")
    .where("id", "in", itemIds)
    .where("companyId", "=", companyId)
    .execute();
}

export async function deleteItem(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  id: string,
  companyId: string
): Promise<{ data: null; error: WriteFailure | null }> {
  // The item DELETE policy asks for delete on the page of the item's type.
  const permitted = await requireItemPagePermission(
    client,
    companyId,
    [id],
    "delete"
  );
  if (permitted.error) return { data: null, error: permitted.error };

  try {
    await db
      .transaction()
      .execute((trx) => deleteItems(trx, { itemIds: [id], companyId }));
  } catch (error) {
    logger.error("Failed to delete item", { companyId, itemId: id, error });
    return { data: null, error: writeError(error) };
  }
  return { data: null, error: null };
}

export async function deleteItemPostingGroup(
  client: SupabaseClient<Database>,
  id: string
) {
  return requireAffected(
    client.from("itemPostingGroup").delete().eq("id", id).select("id")
  );
}

export async function deleteMaterialDimension(
  client: SupabaseClient<Database>,
  id: string
) {
  return requireAffected(
    client.from("materialDimension").delete().eq("id", id).select("id")
  );
}

export async function deleteMaterialFinish(
  client: SupabaseClient<Database>,
  id: string
) {
  return requireAffected(
    client.from("materialFinish").delete().eq("id", id).select("id")
  );
}

export async function deleteMaterialForm(
  client: SupabaseClient<Database>,
  id: string
) {
  return requireAffected(
    client.from("materialForm").delete().eq("id", id).select("id")
  );
}

export async function deleteMaterialGrade(
  client: SupabaseClient<Database>,
  id: string
) {
  return requireAffected(
    client.from("materialGrade").delete().eq("id", id).select("id")
  );
}

export async function deleteMaterialSubstance(
  client: SupabaseClient<Database>,
  id: string
) {
  return requireAffected(
    client.from("materialSubstance").delete().eq("id", id).select("id")
  );
}

export async function assertMethodOperationIsDraft(
  client: SupabaseClient<Database>,
  operationId: string
) {
  const result = await client
    .from("methodOperation")
    .select("makeMethodId, makeMethod!inner(status)")
    .eq("id", operationId)
    .single();

  if (result.error || !result.data) {
    throw new Error("Failed to find method operation");
  }

  const status = (result.data.makeMethod as { status: string }).status;
  if (status !== "Draft") {
    throw new Error(
      `Cannot modify steps on a method version with status "${status}". Only Draft versions can be modified.`
    );
  }
}

export function deleteUnitOfMeasure(client: DatabaseClient, id: string) {
  return client
    .from("unitOfMeasure")
    .delete()
    .eq("id", id)
    .select("id")
    .single();
}

export async function getConfigurationRules(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  const result = await client
    .from("configurationRule")
    .select("*")
    .eq("itemId", itemId)
    .eq("companyId", companyId);
  if (result.error) {
    logger.error("Failed to get configuration rules", { error: result.error });
    return [];
  }
  return result.data ?? [];
}

export async function getConsumable(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  return client
    .rpc("get_consumable_details", {
      item_id: itemId
    })
    .single();
}

export const CONSUMABLES_PAGING: Paging = {
  defaultSorts: [{ column: "readableIdWithRevision", ascending: true }]
};

export async function getConsumables(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
    supplierId?: string | null;
  }
) {
  let query = client
    .from("consumables")
    .select(CONSUMABLES_LIST_COLUMNS, {
      count: listCount(args)
    })
    .eq("companyId", companyId);

  query = setSearchFilter(query, args.search, [
    "readableIdWithRevision",
    "name",
    "description",
    "supplierIds",
    "mpn"
  ]);

  if (args.supplierId) {
    query = query.contains("suppliers", [args.supplierId]);
  }

  query = setGenericQueryFilters(query, args, CONSUMABLES_PAGING);
  return query;
}

export async function getItem(client: SupabaseClient<Database>, id: string) {
  return client.from("item").select("*").eq("id", id).single();
}

/**
 * The item's flags: whether sales and purchase lines for it take tax
 * (`taxable`), whether it is a kit of loose parts (`looseKit`), and whether
 * an operator who scraps it may take its replacement from the shelf
 * (`operatorPicksScrapReplacement`).
 */
export async function getItemFlags(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  return client
    .from("item")
    .select("taxable, looseKit, operatorPicksScrapReplacement")
    .eq("id", itemId)
    .eq("companyId", companyId)
    .maybeSingle();
}

/** Switch whether sales and purchase lines for the items take tax. */
export async function updateItemTaxable(
  client: SupabaseClient<Database>,
  args: { ids: string[]; taxable: boolean; companyId: string; userId: string }
) {
  return client
    .from("item")
    .update({
      taxable: args.taxable,
      updatedBy: args.userId,
      updatedAt: datetime.timestamp()
    })
    .in("id", args.ids)
    .eq("companyId", args.companyId);
}

export async function getItemCost(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  return client
    .from("itemCost")
    .select("*, ...item(readableIdWithRevision)")
    .eq("itemId", itemId)
    .eq("companyId", companyId)
    .single();
}

export async function getItemCostHistory(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  const dateOneYearAgo = datetime
    .today(await getCompanyTimeZone(client, companyId))
    .subtract({ years: 1 })
    .toString();

  return client
    .from("costLedger")
    .select("*")
    .eq("itemId", itemId)
    .eq("companyId", companyId)
    .gte("postingDate", dateOneYearAgo)
    .order("postingDate", { ascending: false })
    .limit(500);
}

export async function getItemCustomerPart(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return client
    .from("customerPartToItem")
    .select("*, customer(id, name)")
    .eq("id", id)
    .eq("companyId", companyId)
    .single();
}

export async function getItemCustomerParts(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  return client
    .from("customerPartToItem")
    .select("*, customer(id, name)")
    .eq("itemId", itemId)
    .eq("companyId", companyId);
}

export async function getItemDemand(
  client: SupabaseClient<Database>,
  {
    itemId,
    locationId,
    periods,
    companyId
  }: {
    itemId: string;
    locationId: string;
    periods: string[];
    companyId: string;
  }
) {
  const [actuals, forecasts, projections, planning] = await Promise.all([
    client
      .from("demandActual")
      .select("*")
      .eq("itemId", itemId)
      .eq("locationId", locationId)
      .eq("companyId", companyId)
      .in("periodId", periods),
    client
      .from("demandForecast")
      .select("*")
      .eq("itemId", itemId)
      .eq("locationId", locationId)
      .eq("companyId", companyId)
      .in("periodId", periods)
      .order("periodId"),
    client
      .from("demandProjection")
      .select("*")
      .eq("itemId", itemId)
      .eq("locationId", locationId)
      .eq("companyId", companyId)
      .in("periodId", periods),
    client
      .from("itemPlanning")
      .select("reorderingPolicy")
      .eq("itemId", itemId)
      .eq("locationId", locationId)
      .eq("companyId", companyId)
      .maybeSingle()
  ]);

  // A failed read is reported, not folded into an empty series: an item with
  // no demand yet has empty series too, and the two must not look alike.
  // A policy that ignores forecasts plans none of the item's projections, so
  // the chart leaves them out as MRP and the planning grids do.
  return {
    actuals: actuals.data ?? [],
    forecasts: forecasts.data ?? [],
    projections: planDemandForecast(planning.data?.reorderingPolicy)
      ? (projections.data ?? [])
      : [],
    error:
      actuals.error ??
      forecasts.error ??
      projections.error ??
      planning.error ??
      null
  };
}

export type DemandForecastSourceRow = {
  itemId: string;
  locationId: string | null;
  periodId: string;
  sourceType: "Job Material" | "Sales Order" | "Demand Projection";
  quantity: number;
  jobId: string | null;
  salesOrderLineId: string | null;
  demandProjectionId: string | null;
  parentItemId: string;
  parentItem: { id: string; readableId: string; name: string } | null;
  redirectedFromItemId: string | null;
  redirectedFromItem: {
    id: string;
    readableIdWithRevision: string;
  } | null;
  job: {
    id: string;
    jobId: string;
    dueDate: string | null;
    status: string | null;
  } | null;
  salesOrderLine: {
    id: string;
    salesOrderId: string;
    promisedDate: string | null;
    salesOrder: { id: string; salesOrderId: string } | null;
  } | null;
  demandProjection: {
    id: string;
    forecastQuantity: number;
    forecastMethod: string | null;
    confidence: number | null;
    notes: string | null;
    createdBy: string;
    createdAt: string;
    period: { startDate: string } | null;
  } | null;
};

export async function getDemandForecastSources(
  client: SupabaseClient<Database>,
  {
    itemId,
    locationId,
    periods,
    companyId
  }: {
    itemId: string;
    locationId: string;
    periods: string[];
    companyId: string;
  }
) {
  const result = await client
    .from("demandForecastSource")
    .select(
      `
        itemId,
        locationId,
        periodId,
        sourceType,
        quantity,
        jobId,
        salesOrderLineId,
        demandProjectionId,
        parentItemId,
        parentItem:item!demandForecastSource_parentItemId_fkey(id, readableId, name),
        redirectedFromItemId,
        redirectedFromItem:item!demandForecastSource_redirectedFromItemId_fkey(id, readableIdWithRevision),
        job:job!demandForecastSource_jobId_fkey(id, jobId, dueDate, status),
        salesOrderLine:salesOrderLine!demandForecastSource_salesOrderLineId_fkey(
          id,
          salesOrderId,
          promisedDate,
          salesOrder:salesOrder(id, salesOrderId)
        ),
        demandProjection:demandProjection!demandForecastSource_demandProjectionId_fkey(
          id,
          forecastQuantity,
          forecastMethod,
          confidence,
          notes,
          period(startDate),
          createdBy,
          createdAt
        )
      `
    )
    .eq("itemId", itemId)
    .eq("locationId", locationId)
    .eq("companyId", companyId)
    .in("periodId", periods);

  return {
    data: result.data ?? [],
    error: result.error
  };
}

export async function getItemFiles(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  const result = await storage(client)
    .company(companyId)
    .list(`${companyId}/parts/${itemId}`);
  return result.data ?? [];
}

export async function getItemPostingGroup(
  client: SupabaseClient<Database>,
  id: string
) {
  return client.from("itemPostingGroup").select("*").eq("id", id).single();
}

export const ITEM_POSTING_GROUPS_PAGING: Paging = {
  defaultSorts: [{ column: "name", ascending: true }]
};

export async function getItemPostingGroups(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("itemPostingGroup")
    .select("*", {
      count: listCount(args)
    })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, ITEM_POSTING_GROUPS_PAGING);
  }

  return query;
}

export async function getItemPostingGroupsList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("itemPostingGroup")
    .select("id, name", { count: "exact" })
    .eq("companyId", companyId)
    .order("name");
}

export async function getItemManufacturing(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return client
    .from("itemReplenishment")
    .select("*")
    .eq("itemId", id)
    .eq("companyId", companyId)
    .single();
}

export async function getItemPlanning(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string,
  locationId: string
) {
  return client
    .from("itemPlanning")
    .select("*")
    .eq("itemId", itemId)
    .eq("companyId", companyId)
    .eq("locationId", locationId)
    .maybeSingle();
}

/**
 * An item's on-hand at a location from the aggregate MRP reads, with the part
 * that sits in non-nettable storage units: MRP and the planning screens count
 * `quantityOnHand - quantityNonNettable` as supply.
 */
export async function getItemNettableQuantities(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string,
  locationId: string
) {
  return client
    .from("itemStockQuantities")
    .select("quantityOnHand, quantityNonNettable")
    .eq("itemId", itemId)
    .eq("companyId", companyId)
    .eq("locationId", locationId)
    .maybeSingle();
}

export async function getItemQuantities(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string,
  locationId: string,
  // The stock stripe (Projects Phase 2a): a project id, '' for common stock,
  // or omitted for every stripe.
  projectId?: string | null
) {
  // item_id restricts the RPC to one item so it doesn't aggregate the whole
  // location's ledger/PO/SO/job history for a single detail page.
  return client
    .rpc("get_inventory_quantities", {
      location_id: locationId,
      company_id: companyId,
      item_id: itemId,
      project_id: projectId ?? undefined
    })
    .eq("id", itemId)
    .maybeSingle();
}

/**
 * On-hand quantity per item for the Item picker's badge, as a plain map.
 *
 * `locationId` of "all" totals every location (including the '' bucket for
 * ledger rows with no location), matching what the picker shows when no
 * location is in play. Zero rows are dropped — the picker renders no badge for
 * an item it has no row for, so they carry no information and are the bulk of
 * the table on a tenant with history.
 */
export async function getItemStockQuantitiesByLocation(
  client: SupabaseClient<Database>,
  companyId: string,
  locationId: string
) {
  const { data, error } = await fetchAllFromTable<{
    itemId: string;
    quantityOnHand: number;
  }>(client, "itemStockQuantities", "itemId, quantityOnHand", (query) => {
    const scoped = query
      .eq("companyId", companyId)
      .neq("quantityOnHand", 0)
      // Total order across the whole key: fetchAllFromTable pages, and without
      // one a concurrent write can shift a row across a page boundary.
      .order("itemId")
      .order("locationId")
      .order("projectId");

    return locationId === "all" ? scoped : scoped.eq("locationId", locationId);
  });

  if (error) return { data: null, error };

  const quantities: Record<string, number> = {};
  for (const row of data ?? []) {
    if (!row.itemId) continue;
    quantities[row.itemId] =
      (quantities[row.itemId] ?? 0) + (Number(row.quantityOnHand) || 0);
  }

  return { data: quantities, error: null };
}

export async function getItemReplenishment(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  return client
    .from("itemReplenishment")
    .select("*")
    .eq("itemId", itemId)
    .eq("companyId", companyId)
    .single();
}

export async function getItemSupersession(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  // itemSupersession has two FKs to item, so embeds must hint the FK.
  return client
    .from("itemSupersession")
    .select(
      "*, successor:item!itemSupersession_successorItemId_fkey(id, readableIdWithRevision, name)"
    )
    .eq("itemId", itemId)
    .eq("companyId", companyId)
    .maybeSingle();
}

export async function getItemSupersessionsForItems(
  client: SupabaseClient<Database>,
  itemIds: string[],
  companyId: string
) {
  if (itemIds.length === 0) return { data: [], error: null };
  return client
    .from("itemSupersession")
    .select(
      "itemId, supersessionMode, successorItemId, successorEffectivityDate, conversionFactor, successor:item!itemSupersession_successorItemId_fkey(readableIdWithRevision)"
    )
    .in("itemId", itemIds)
    .eq("companyId", companyId);
}

/**
 * Parts that point to this item as their successor (the "Supersedes" back-ref).
 */
export async function getItemSupersededBy(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  return client
    .from("itemSupersession")
    .select(
      "itemId, supersessionMode, successorEffectivityDate, predecessor:item!itemSupersession_itemId_fkey(id, readableIdWithRevision, name)"
    )
    .eq("successorItemId", itemId)
    .eq("companyId", companyId);
}

export async function getSupersessionChain(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  // Forward chain (this item -> successor -> ...), cycle-safe, capped depth.
  type ChainLink = {
    itemId: string;
    supersessionMode: Database["public"]["Enums"]["supersessionMode"];
    successorItemId: string | null;
    successorEffectivityDate: string | null;
    successor: {
      id: string;
      readableIdWithRevision: string | null;
      name: string;
    } | null;
  };
  const chain: ChainLink[] = [];
  const visited = new Set<string>();
  let currentId: string | null = itemId;
  while (currentId && !visited.has(currentId) && chain.length < 5) {
    visited.add(currentId);
    const link = await client
      .from("itemSupersession")
      .select(
        "itemId, supersessionMode, successorItemId, successorEffectivityDate, successor:item!itemSupersession_successorItemId_fkey(id, readableIdWithRevision, name)"
      )
      .eq("itemId", currentId)
      .eq("companyId", companyId)
      .maybeSingle();
    const data = link.data as ChainLink | null;
    if (!data) break;
    chain.push(data);
    currentId = data.successorItemId;
  }

  const supersededBy = await getItemSupersededBy(client, itemId, companyId);

  return { chain, supersededBy: supersededBy.data ?? [] };
}

export async function getItemUnitSalePrice(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return client
    .from("itemUnitSalePrice")
    .select("*")
    .eq("itemId", id)
    .eq("companyId", companyId)
    .single();
}

/**
 * Where a material or consumable is used.
 */
export async function getMaterialUsedIn(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  const usedIn = await readUsedIn(client, itemId, companyId);
  return {
    issues: usedIn.issues,
    jobMaterials: usedIn.jobMaterials,
    maintenanceDispatchItems: usedIn.maintenanceDispatchItems,
    methodMaterials: usedIn.methodMaterials,
    purchaseOrderLines: usedIn.purchaseOrderLines,
    receiptLines: usedIn.receiptLines,
    quoteMaterials: usedIn.quoteMaterials,
    salesOrderLines: usedIn.salesOrderLines,
    shipmentLines: usedIn.shipmentLines,
    supplierQuotes: usedIn.supplierQuotes,
    inspections: usedIn.inspections,
    jobMaterialUsage: usedIn.jobMaterialUsage
  };
}

export async function getMakeMethods(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  return client
    .from("makeMethod")
    .select("*")
    .eq("itemId", itemId)
    .eq("companyId", companyId);
}

export async function getMakeMethodById(
  client: SupabaseClient<Database>,
  makeMethodId: string,
  companyId: string
) {
  return client
    .from("makeMethod")
    .select("*")
    .eq("id", makeMethodId)
    .eq("companyId", companyId)
    .single();
}

export async function getMaterial(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  return client
    .rpc("get_material_details", {
      item_id: itemId
    })
    .single();
}

export const MATERIALS_PAGING: Paging = {
  defaultSorts: [{ column: "readableIdWithRevision", ascending: true }]
};

export async function getMaterials(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
    supplierId?: string | null;
  }
) {
  let query = client
    .from("materials")
    .select(MATERIALS_LIST_COLUMNS, {
      count: listCount(args)
    })
    .or(`companyId.eq.${companyId},companyId.is.null`);

  query = setSearchFilter(query, args.search, [
    "readableIdWithRevision",
    "name",
    "description",
    "supplierIds",
    "mpn"
  ]);

  if (args.supplierId) {
    query = query.contains("suppliers", [args.supplierId]);
  }

  query = setGenericQueryFilters(query, args, MATERIALS_PAGING);
  return query;
}

function buildSearchFilter(search: string, columns: string[]) {
  const value = `"%${search.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}%"`;
  return columns.map((column) => `${column}.ilike.${value}`).join(",");
}

export async function getMaterialDimension(
  client: SupabaseClient<Database>,
  id: string
) {
  return client.from("materialDimension").select("*").eq("id", id).single();
}

export const MATERIAL_DIMENSIONS_PAGING: Paging = {
  defaultSorts: [
    { column: "formName", ascending: true },
    { column: "name", ascending: true }
  ]
};

export async function getMaterialDimensions(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null; isMetric: boolean }
) {
  let query = client
    .from("materialDimensions")
    .select("*", {
      count: listCount(args)
    })
    .eq("isMetric", args?.isMetric ?? false)
    .or(`companyId.eq.${companyId},companyId.is.null`);

  if (args?.search) {
    query = query.or(
      buildSearchFilter(args.search, ["name", "formName", "id"])
    );
  }

  if (args) {
    query = setGenericQueryFilters(query, args, MATERIAL_DIMENSIONS_PAGING);
  }

  return query;
}

export async function getMaterialDimensionList(
  client: SupabaseClient<Database>,
  materialFormId: string,
  isMetric: boolean,
  companyId: string
) {
  return client
    .from("materialDimension")
    .select("*")
    .eq("materialFormId", materialFormId)
    .eq("isMetric", isMetric)
    .or(`companyId.eq.${companyId},companyId.is.null`);
}

export async function getMaterialFinish(
  client: SupabaseClient<Database>,
  id: string
) {
  return client.from("materialFinish").select("*").eq("id", id).single();
}

export const MATERIAL_FINISHES_PAGING: Paging = {
  defaultSorts: [
    { column: "substanceName", ascending: true },
    { column: "name", ascending: true }
  ]
};

export async function getMaterialFinishes(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("materialFinishes")
    .select("*", {
      count: listCount(args)
    })
    .or(`companyId.eq.${companyId},companyId.is.null`);

  if (args?.search) {
    query = query.or(
      buildSearchFilter(args.search, ["name", "substanceName", "id"])
    );
  }

  if (args) {
    query = setGenericQueryFilters(query, args, MATERIAL_FINISHES_PAGING);
  }

  return query;
}

export async function getMaterialFinishList(
  client: SupabaseClient<Database>,
  materialSubstanceId: string,
  companyId: string
) {
  return client
    .from("materialFinish")
    .select("*")
    .eq("materialSubstanceId", materialSubstanceId)
    .or(`companyId.eq.${companyId},companyId.is.null`);
}

export async function getMaterialForm(
  client: SupabaseClient<Database>,
  id: string
) {
  return client.from("materialForm").select("*").eq("id", id).single();
}

export const MATERIAL_FORMS_PAGING: Paging = {
  defaultSorts: [{ column: "name", ascending: true }]
};

export async function getMaterialForms(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("materialForm")
    .select("*", {
      count: listCount(args)
    })
    .or(`companyId.eq.${companyId},companyId.is.null`);

  if (args?.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, MATERIAL_FORMS_PAGING);
  }

  return query;
}

export async function getMaterialFormsList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("materialForm")
    .select("id, name, code, companyId")
    .or(`companyId.eq.${companyId},companyId.is.null`)
    .order("name");
}

export const MATERIAL_GRADES_PAGING: Paging = {
  defaultSorts: [
    { column: "substanceName", ascending: true },
    { column: "name", ascending: true }
  ]
};

export async function getMaterialGrades(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("materialGrades")
    .select("*", {
      count: listCount(args)
    })
    .or(`companyId.eq.${companyId},companyId.is.null`);

  if (args?.search) {
    query = query.or(
      buildSearchFilter(args.search, ["name", "substanceName", "id"])
    );
  }

  if (args) {
    query = setGenericQueryFilters(query, args, MATERIAL_GRADES_PAGING);
  }

  return query;
}

export async function getMaterialGrade(
  client: SupabaseClient<Database>,
  id: string
) {
  return client.from("materialGrade").select("*").eq("id", id).single();
}

export async function getMaterialGradeList(
  client: SupabaseClient<Database>,
  materialSubstanceId: string,
  companyId: string
) {
  return client
    .from("materialGrade")
    .select("*")
    .eq("materialSubstanceId", materialSubstanceId)
    .or(`companyId.eq.${companyId},companyId.is.null`);
}

export async function getMaterialSubstance(
  client: SupabaseClient<Database>,
  id: string
) {
  return client.from("materialSubstance").select("*").eq("id", id).single();
}

export const MATERIAL_SUBSTANCES_PAGING: Paging = {
  defaultSorts: [{ column: "name", ascending: true }]
};

export async function getMaterialSubstances(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("materialSubstance")
    .select("*", {
      count: listCount(args)
    })
    .or(`companyId.eq.${companyId},companyId.is.null`);

  if (args?.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, MATERIAL_SUBSTANCES_PAGING);
  }

  return query;
}

export async function getMaterialSubstancesList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("materialSubstance")
    .select("id, name, code, companyId")
    .or(`companyId.eq.${companyId},companyId.is.null`)
    .order("name");
}

export async function getMethodMaterial(
  client: SupabaseClient<Database>,
  materialId: string
) {
  return client
    .from("methodMaterial")
    .select("*, item(name)")
    .eq("id", materialId)
    .single();
}

export const METHOD_MATERIALS_PAGING: Paging = { defaultSorts: [] };

export async function getMethodMaterials(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("methodMaterial")
    .select(
      "*, item(name, readableIdWithRevision), makeMethod!makeMethodId(item(id, type, name, readableIdWithRevision))",
      {
        count: listCount(args)
      }
    )
    .eq("companyId", companyId)
    // Correction materials are not part of a bill of materials.
    .is("methodCorrectionId", null);

  if (args?.search) {
    query = query.ilike("item.readableIdWithRevision", `%${args.search}%`);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, METHOD_MATERIALS_PAGING);
  }

  return query;
}

// The step-link `quantity` column ships with this branch's migration, which only
// runs on main — previews (and the prod window between app deploy and migration)
// run this code against the pre-migration schema. PostgREST fails the WHOLE
// select on an unknown embedded column, so fall back to the quantity-less query
// instead of rendering an empty BOM. 42703 = Postgres undefined_column; PGRST204
// = PostgREST's schema-cache miss for a written column.
function isMissingQuantityColumn(
  error: { code?: string; message?: string } | null
) {
  const failure = classify(error);
  return failure?.kind === "schemaMismatch" && failure.column === "quantity";
}

export async function getMethodMaterialsByMakeMethod(
  client: SupabaseClient<Database>,
  makeMethodId: string
) {
  const result = await client
    .from("methodMaterial")
    .select(
      "*, item(name, itemTrackingType, replenishmentSystem, defaultMethodType, sourcingType), methodMaterialStep(methodOperationStepId, quantity)"
    )
    .eq("makeMethodId", makeMethodId)
    .is("methodCorrectionId", null)
    .order("order", { ascending: true });
  if (isMissingQuantityColumn(result.error)) {
    return (await client
      .from("methodMaterial")
      .select(
        "*, item(name, itemTrackingType, replenishmentSystem, defaultMethodType, sourcingType), methodMaterialStep(methodOperationStepId)"
      )
      .eq("makeMethodId", makeMethodId)
      .is("methodCorrectionId", null)
      .order("order", { ascending: true })) as unknown as typeof result;
  }
  return result;
}

export const METHOD_OPERATIONS_PAGING: Paging = {
  defaultSorts: [{ column: "order", ascending: true }]
};

export async function getMethodOperations(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("methodOperation")
    .select(
      "*, makeMethod!makeMethodId(item(id, type, name, readableIdWithRevision))",
      {
        count: listCount(args)
      }
    )
    .eq("companyId", companyId)
    // Correction operations are not part of a routing.
    .is("methodCorrectionId", null);

  if (args?.search) {
    query = query.ilike("description", `%${args.search}%`);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, METHOD_OPERATIONS_PAGING);
  }

  return query;
}

export async function getMethodOperationsByMakeMethodId(
  client: SupabaseClient<Database>,
  makeMethodId: string
) {
  return (
    client
      .from("methodOperation")
      .select(
        "*, methodOperationTool(*, methodOperationToolStep(methodOperationStepId)), methodOperationParameter(*), methodOperationStep(*, methodOperationStepSlide(*))"
      )
      .eq("makeMethodId", makeMethodId)
      // A correction's operations belong to the correction, not the method.
      .is("methodCorrectionId", null)
      .order("order", { ascending: true })
  );
}

type Method =
  Database["public"]["Functions"]["get_method_tree"]["Returns"][number];
type MethodTreeItem = {
  id: string;
  data: Method;
  children: MethodTreeItem[];
};

export async function getMethodTree(
  client: SupabaseClient<Database>,
  makeMethodId: string
) {
  const items = await getMethodTreeArray(client, makeMethodId);
  if (items.error) return items;

  const tree = getMethodTreeArrayToTree(items.data);

  return {
    data: tree,
    error: null
  };
}

/**
 * Paged: one RPC call stops at PostgREST's max_rows (1000). The tie-breakers
 * make the pages a total order, so they neither overlap nor skip.
 */
export async function getMethodTreeArray(
  client: SupabaseClient<Database>,
  makeMethodId: string
) {
  const result = await fetchAll<Method>(() =>
    client
      .rpc("get_method_tree", { uid: makeMethodId })
      .order("order")
      .order("methodMaterialId")
      .order("parentMaterialId")
      .order("isPickDescendant")
  );
  return result.error
    ? { data: null, error: result.error }
    : { data: result.data ?? [], error: null };
}

function getMethodTreeArrayToTree(items: Method[]): MethodTreeItem[] {
  const rootItems: MethodTreeItem[] = [];
  const lookup: { [id: string]: MethodTreeItem } = {};

  for (const item of items) {
    const itemId = item.methodMaterialId;
    const parentId = item.parentMaterialId;

    if (!Object.prototype.hasOwnProperty.call(lookup, itemId)) {
      // @ts-expect-error
      lookup[itemId] = { id: itemId, children: [] };
    }

    // A line under a made and a pulled branch comes once per branch, as one
    // node: it keeps the made copy, whatever order the rows came in.
    const existing = lookup[itemId].data as Method | undefined;
    if (!existing || existing.isPickDescendant) {
      lookup[itemId]["data"] = item;
    }

    const treeItem = lookup[itemId];

    if (parentId === null || parentId === undefined) {
      rootItems.push(treeItem);
    } else {
      if (!Object.prototype.hasOwnProperty.call(lookup, parentId)) {
        // @ts-expect-error
        lookup[parentId] = { id: parentId, children: [] };
      }

      lookup[parentId]["children"].push(treeItem);
    }
  }

  // A sub-assembly used in two places is one node above: give each place an
  // id of its own, the same on every load (see `withPathIds`).
  return withPathIds(rootItems);
}

export type BomItemAttributes = {
  readableId: string;
  revision: string;
  itemTrackingType: Database["public"]["Enums"]["itemTrackingType"];
  replenishmentSystem: Database["public"]["Enums"]["itemReplenishmentSystem"];
  itemPostingGroup: string | null;
  lotSize: number | null;
  leadTime: number | null;
};

export async function getBomItemAttributes(
  client: SupabaseClient<Database>,
  companyId: string,
  itemIds: string[]
) {
  const [items, costs, replenishments] = await Promise.all([
    client
      .from("item")
      .select("id, readableId, revision, itemTrackingType, replenishmentSystem")
      .in("id", itemIds)
      .eq("companyId", companyId),
    client
      .from("itemCost")
      .select("itemId, ...itemPostingGroup(itemPostingGroup:name)")
      .in("itemId", itemIds)
      .eq("companyId", companyId),
    client
      .from("itemReplenishment")
      .select("itemId, lotSize, leadTime")
      .in("itemId", itemIds)
      .eq("companyId", companyId)
  ]);

  const error = items.error ?? costs.error ?? replenishments.error;
  if (error) return { data: null, error };

  const postingGroupByItemId = new Map(
    (costs.data ?? []).map((c) => [c.itemId, c.itemPostingGroup])
  );
  const replenishmentByItemId = new Map(
    (replenishments.data ?? []).map((r) => [r.itemId, r])
  );

  const data = new Map<string, BomItemAttributes>(
    (items.data ?? []).map((item) => [
      item.id,
      {
        readableId: item.readableId,
        revision: item.revision ?? "",
        itemTrackingType: item.itemTrackingType,
        replenishmentSystem: item.replenishmentSystem,
        itemPostingGroup: postingGroupByItemId.get(item.id) ?? null,
        lotSize: replenishmentByItemId.get(item.id)?.lotSize ?? null,
        leadTime: replenishmentByItemId.get(item.id)?.leadTime ?? null
      }
    ])
  );

  return { data, error: null };
}

export async function getOpenJobMaterials(
  client: SupabaseClient<Database>,
  {
    itemId,
    companyId,
    locationId
  }: { itemId: string; companyId: string; locationId: string }
) {
  return client
    .from("openJobMaterialLines")
    .select(
      "id, parentMaterialId, jobMakeMethodId, jobId, quantity:quantityToIssue, quantityPerParent, documentReadableId:jobReadableId, documentId:jobId, dueDate"
    )
    .eq("itemId", itemId)
    .eq("locationId", locationId)
    .eq("companyId", companyId);
}

export async function getOpenProductionOrders(
  client: SupabaseClient<Database>,
  {
    itemId,
    companyId,
    locationId
  }: { itemId: string; companyId: string; locationId: string }
) {
  return fetchAllFromTable<{
    id: string;
    quantity: number | null;
    documentReadableId: string | null;
    documentId: string;
    dueDate: string | null;
    deadlineType: Database["public"]["Enums"]["deadlineType"] | null;
  }>(
    client,
    "openProductionOrders",
    "id, quantity:quantityToReceive, documentReadableId:jobId, documentId:id, dueDate, deadlineType",
    (query) =>
      query
        .eq("itemId", itemId)
        .eq("locationId", locationId)
        .eq("companyId", companyId)
        .order("id")
  );
}

export async function getOpenPurchaseOrderLines(
  client: SupabaseClient<Database>,
  {
    itemId,
    companyId,
    locationId
  }: { itemId: string; companyId: string; locationId: string }
) {
  return fetchAllFromTable<{
    id: string;
    quantity: number | null;
    promisedDate: string | null;
    dueDate: string | null;
    orderDate: string | null;
    leadTime: number | null;
    documentReadableId: string | null;
    documentId: string;
  }>(
    client,
    "openPurchaseOrderLines",
    "id, quantity:quantityToReceive, promisedDate, dueDate, orderDate, leadTime, ...purchaseOrder(documentReadableId:purchaseOrderId, documentId:id)",
    (query) =>
      query
        .eq("itemId", itemId)
        .eq("locationId", locationId)
        .eq("companyId", companyId)
        .order("id")
  );
}

export async function getOpenSalesOrderLines(
  client: SupabaseClient<Database>,
  {
    itemId,
    companyId,
    locationId
  }: { itemId: string; companyId: string; locationId: string }
) {
  return client
    .from("openSalesOrderLines")
    .select(
      "id, quantity:quantityToSend, dueDate:promisedDate, ...salesOrder(documentReadableId:salesOrderId, documentId:id)"
    )
    .eq("itemId", itemId)
    .eq("companyId", companyId)
    .eq("locationId", locationId);
}

export async function getPart(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  return client
    .rpc("get_part_details", {
      item_id: itemId
    })
    .single();
}

export const PARTS_PAGING: Paging = {
  defaultSorts: [{ column: "readableIdWithRevision", ascending: true }]
};

export async function getParts(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
    supplierId?: string | null;
  }
) {
  let query = client
    .from("parts")
    // Later pages (`cursor`) skip the count: the first page already has it.
    .select(PARTS_LIST_COLUMNS, {
      count: listCount(args)
    })
    .eq("companyId", companyId);

  query = setSearchFilter(query, args.search, [
    "readableIdWithRevision",
    "name",
    "description",
    "supplierIds",
    "mpn"
  ]);

  if (args.supplierId) {
    query = query.contains("suppliers", [args.supplierId]);
  }

  query = setGenericQueryFilters(query, args, PARTS_PAGING);
  return query;
}

/**
 * Distinct manufacturer part numbers for the company, used to populate the MPN
 * column filter in the item list tables. Deduping happens in the route loader.
 */
export async function getItemMpnsList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return fetchAllFromTable<{ mpn: string }>(client, "item", "mpn", (query) =>
    query
      .eq("companyId", companyId)
      .not("mpn", "is", null)
      .neq("mpn", "")
      .order("mpn")
  );
}

/** The order of an item search, which its page cursors are cut for. */
export const ITEM_SEARCH_ORDER: KeysetSort[] = [
  { column: "readableIdWithRevision", ascending: true }
];

/**
 * One page of the company's active items whose ID or name holds `q`, in
 * `ITEM_SEARCH_ORDER` after `after`, and one row more when a next page exists.
 * With `changeNoticeId`, that notice's affected items are listed even while
 * inactive: a new part stays inactive until the notice releases it, and only
 * the notice's own Drafts may use it before then.
 */
export async function searchItems(
  client: SupabaseClient<Database>,
  companyId: string,
  args: {
    q: string;
    types: Database["public"]["Enums"]["itemType"][];
    limit: number;
    after: Cursor | null;
    changeNoticeId?: string;
  }
) {
  let noticeItemIds: string[] = [];
  if (args.changeNoticeId) {
    const affected = await client
      .from("changeOrderAffectedItem")
      .select("itemId, newItemId")
      .eq("changeOrderId", args.changeNoticeId)
      .eq("companyId", companyId);
    if (affected.error) return { data: null, error: affected.error };
    noticeItemIds = affected.data.flatMap((a) =>
      a.newItemId ? [a.itemId, a.newItemId] : [a.itemId]
    );
  }
  let query = client
    .from("item")
    .select(
      "id, readableIdWithRevision, name, type, unitOfMeasureCode, itemTrackingType, looseKit, defaultMethodType"
    )
    .eq("companyId", companyId);
  query =
    noticeItemIds.length > 0
      ? query.or(
          `active.eq.true,id.in.(${noticeItemIds.map((id) => `"${id}"`).join(",")})`
        )
      : query.eq("active", true);
  if (args.q) query = query.or(searchFilter(["readableId", "name"], args.q));
  if (args.types.length > 0) query = query.in("type", args.types);
  if (args.after) {
    query = query.or(buildKeysetFilter(ITEM_SEARCH_ORDER, args.after, "id"));
  }
  return query
    .order("readableIdWithRevision")
    .order("id")
    .limit(args.limit + 1);
}

export async function getPartsList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return fetchAllFromTable<{
    id: string;
    name: string;
    readableIdWithRevision: string;
  }>(client, "item", "id, name, readableIdWithRevision", (query) =>
    query
      .eq("type", "Part")
      .eq("companyId", companyId)
      .eq("active", true)
      .order("name")
  );
}

// Every line's document exists: the foreign keys are NOT NULL.
type UsedInDocument = {
  id: string;
  documentReadableId: string;
  documentId: string;
};
type UsedInMethod = UsedInDocument & { methodType: string };

export type ItemUsedIn = {
  issues: UsedInDocument[];
  jobMaterials: UsedInMethod[];
  jobs: { id: string; documentReadableId: string }[];
  maintenanceDispatchItems: UsedInDocument[];
  methodMaterials: (UsedInMethod & {
    version: number;
    documentParentId: string;
    itemType: Database["public"]["Enums"]["itemType"];
  })[];
  purchaseOrderLines: UsedInDocument[];
  receiptLines: UsedInDocument[];
  quoteLines: UsedInMethod[];
  quoteMaterials: (UsedInMethod & { documentParentId: string })[];
  salesOrderLines: UsedInMethod[];
  shipmentLines: UsedInDocument[];
  supplierQuotes: UsedInDocument[];
  assemblyInstructions: {
    id: string;
    documentReadableId: string;
    version: number;
  }[];
  inspections: { id: string; documentReadableId: string }[];
  jobMaterialUsage: {
    byMaterialId: Record<string, number>;
    byJobId: Record<string, number>;
  };
};

const NOT_USED: ItemUsedIn = {
  issues: [],
  jobMaterials: [],
  jobs: [],
  maintenanceDispatchItems: [],
  methodMaterials: [],
  purchaseOrderLines: [],
  receiptLines: [],
  quoteLines: [],
  quoteMaterials: [],
  salesOrderLines: [],
  shipmentLines: [],
  supplierQuotes: [],
  assemblyInstructions: [],
  inspections: [],
  jobMaterialUsage: { byMaterialId: {}, byJobId: {} }
};

/**
 * Every place an item is referenced, in one request (`get_item_used_in`). It
 * was fifteen PostgREST requests fired at once: on a page load they took most
 * of the request's eight call slots from the queries the page was waiting on.
 * A failure is logged and reads as "not used", as each of the fifteen did.
 */
async function readUsedIn(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
): Promise<ItemUsedIn> {
  const { data, error } = await client.rpc("get_item_used_in", {
    item_id: itemId,
    company_id: companyId
  });
  if (error || !data) {
    logger.error("Failed to read where an item is used", {
      companyId,
      itemId,
      error
    });
    return structuredClone(NOT_USED);
  }
  return data as unknown as ItemUsedIn;
}

/**
 * Where a part, tool or service is used.
 */
export async function getPartUsedIn(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
): Promise<ItemUsedIn> {
  return readUsedIn(client, itemId, companyId);
}

/**
 * Where each of several items is used, in one call: one per item swamps the
 * connection pool on a change notice with hundreds of items.
 */
export async function getItemsUsedIn(
  client: SupabaseClient<Database>,
  itemIds: string[],
  companyId: string
): Promise<{
  data: Map<string, ItemUsedIn>;
  error: { message: string } | null;
}> {
  const usedIn = new Map<string, ItemUsedIn>();
  if (itemIds.length === 0) return { data: usedIn, error: null };

  const { data, error } = await client.rpc("get_items_used_in", {
    item_ids: [...new Set(itemIds)],
    company_id: companyId
  });
  if (error) return { data: usedIn, error };
  for (const row of data ?? [])
    usedIn.set(row.itemId, row.usedIn as unknown as ItemUsedIn);
  return { data: usedIn, error: null };
}

export async function getPickMethod(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string,
  locationId: string
) {
  return client
    .from("pickMethod")
    .select("*")
    .eq("itemId", itemId)
    .eq("companyId", companyId)
    .eq("locationId", locationId)
    .maybeSingle();
}

export async function getPickMethods(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  return client
    .from("pickMethod")
    .select("*")
    .eq("itemId", itemId)
    .eq("companyId", companyId);
}

export const SERVICES_PAGING: Paging = {
  defaultSorts: [{ column: "readableIdWithRevision", ascending: true }]
};

export async function getServices(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
    group?: string | null;
    supplierId?: string | null;
  }
) {
  let query = client
    .from("services")
    .select(SERVICES_LIST_COLUMNS, {
      count: listCount(args)
    })
    .eq("companyId", companyId);

  query = setSearchFilter(query, args.search, [
    "readableIdWithRevision",
    "name",
    "description",
    "supplierIds"
  ]);

  if (args.group) {
    query = query.eq("itemPostingGroupId", args.group);
  }

  if (args.supplierId) {
    query = query.contains("suppliers", [args.supplierId]);
  }

  query = setGenericQueryFilters(query, args, SERVICES_PAGING);
  return query;
}

export async function getService(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  // get_service_details returns the same shape as get_tool_details. The RPC only
  // enters the committed (cloud-sourced) types once the migration is applied to
  // the cloud DB, so until then we borrow the tool-details typing while calling
  // the real RPC. Drop the cast after the next cloud type regeneration.
  return client
    .rpc("get_service_details" as unknown as "get_tool_details", {
      item_id: itemId
    })
    .single();
}

export async function getServicesList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return fetchAllFromTable<{
    id: string;
    name: string;
    readableIdWithRevision: string;
  }>(client, "item", "id, name, readableIdWithRevision", (query) =>
    query
      .eq("type", "Service")
      .eq("companyId", companyId)
      .eq("active", true)
      .order("name")
  );
}

export async function getSupplierParts(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return client
    .from("supplierPart")
    .select("*")
    .eq("active", true)
    .eq("itemId", id)
    .eq("companyId", companyId);
}

export async function getSupplierPartsBySupplier(
  client: SupabaseClient<Database>,
  supplierId: string,
  companyId: string
) {
  // Paged past PostgREST's 1000-row cap: a distributor can supply thousands of parts.
  return fetchAllRecords(() =>
    client
      .from("supplierPart")
      .select(
        "*, item(id, readableIdWithRevision, name, type, thumbnailPath, unitOfMeasureCode)"
      )
      .eq("active", true)
      .eq("supplierId", supplierId)
      .eq("companyId", companyId)
      .order("id")
  );
}

export async function getTool(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  return client
    .rpc("get_tool_details", {
      item_id: itemId
    })
    .single();
}

export const TOOLS_PAGING: Paging = {
  defaultSorts: [{ column: "readableIdWithRevision", ascending: true }]
};

export async function getTools(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
    supplierId?: string | null;
  }
) {
  let query = client
    .from("tools")
    .select(TOOLS_LIST_COLUMNS, {
      count: listCount(args)
    })
    .eq("companyId", companyId);

  query = setSearchFilter(query, args.search, [
    "readableIdWithRevision",
    "name",
    "description",
    "supplierIds",
    "mpn"
  ]);

  if (args.supplierId) {
    query = query.contains("suppliers", [args.supplierId]);
  }

  query = setGenericQueryFilters(query, args, TOOLS_PAGING);
  return query;
}

export function getUnitOfMeasure(
  client: DatabaseClient,
  id: string,
  companyId: string
) {
  return client
    .from("unitOfMeasure")
    .select("*")
    .eq("id", id)
    .eq("companyId", companyId)
    .single();
}

/**
 * Which tables still reference a unit of measure, and how many rows each;
 * empty means safe to delete (or id not visible to the caller). RPC-backed so
 * the answer doesn't depend on the caller's module permissions.
 */
export function getUnitOfMeasureUsage(client: DatabaseClient, id: string) {
  return client.rpc("get_unit_of_measure_usage", { p_id: id });
}

export const UNIT_OF_MEASURES_PAGING: Paging = {
  defaultSorts: [{ column: "name", ascending: true }]
};

export function getUnitOfMeasures(
  client: DatabaseClient,
  companyId: string,
  args: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("unitOfMeasure")
    .select("*", {
      count: listCount(args)
    })
    .eq("companyId", companyId);

  if (args.search) {
    query = query.or(searchFilter(["name", "code"], args.search));
  }

  return setGenericQueryFilters(query, args, UNIT_OF_MEASURES_PAGING);
}

/**
 * Every unit of the company, inactive ones too: records that use an inactive
 * unit still show its name. The unit pickers offer active units only.
 */
export function getUnitOfMeasuresList(
  client: DatabaseClient,
  companyId: string
) {
  return client
    .from("unitOfMeasure")
    .select("name, code, active")
    .eq("companyId", companyId)
    .order("name");
}

export async function updateConfigurationParameterGroupOrder(
  client: SupabaseClient<Database>,
  data: z.infer<typeof configurationParameterGroupOrderValidator>
) {
  return requireAffected(
    client
      .from("configurationParameterGroup")
      .update(sanitize(data))
      .eq("id", data.id)
      .select("id")
  );
}

export async function updateDefaultRevision(
  db: Kysely<KyselyDatabase>,
  data: { id: string; updatedBy: string; companyId: string }
): Promise<{ data: { id: string } | null; error: { message: string } | null }> {
  try {
    return await withTransaction(db, async (tx) => {
      const item = await tx
        .selectFrom("item")
        .select(["readableId", "type"])
        .where("id", "=", data.id)
        .where("companyId", "=", data.companyId)
        .executeTakeFirst();
      if (!item) return { data: null, error: { message: "Item not found" } };
      const active = await tx
        .selectFrom("activeMakeMethods")
        .select("id")
        .where("itemId", "=", data.id)
        .where("companyId", "=", data.companyId)
        .executeTakeFirst();
      const revisions = tx
        .selectFrom("item")
        .select("id")
        .where("readableId", "=", item.readableId)
        .where("type", "=", item.type)
        .where("companyId", "=", data.companyId);
      // Stamp first: a commit locks the method before its rows, and so must this.
      const methods = await tx
        .selectFrom("methodMaterial")
        .select("makeMethodId")
        .distinct()
        .where("itemId", "in", revisions)
        .where("companyId", "=", data.companyId)
        .execute();
      const makeMethodIds = methods.map((m) => m.makeMethodId);
      if (makeMethodIds.length === 0)
        return { data: { id: data.id }, error: null };
      await stampMakeMethods(tx, makeMethodIds, {
        source: "Sync",
        message: "Updated to the item's default revision",
        summary: { op: "sync", source: "item", itemIds: [data.id] },
        userId: data.updatedBy,
        companyId: data.companyId
      });
      await tx
        .updateTable("methodMaterial")
        .set({
          itemId: data.id,
          materialMakeMethodId: active?.id ?? null,
          updatedBy: data.updatedBy,
          updatedAt: datetime.timestamp()
        })
        .where("itemId", "in", revisions)
        .where("makeMethodId", "in", makeMethodIds)
        .where("companyId", "=", data.companyId)
        .execute();
      return { data: { id: data.id }, error: null };
    });
  } catch (error) {
    return { data: null, error: error as { message: string } };
  }
}

/**
 * Refuses a configuration group that is not one of the item's. The foreign key
 * checks only that the group exists, and a parameter in another item's group
 * is hidden from its own item's card. No group (Ungrouped) passes.
 */
export async function requireItemConfigurationGroup(
  client: SupabaseClient<Database>,
  args: {
    groupId: string | null | undefined;
    itemId: string;
    companyId: string;
  }
): Promise<{ data: null; error: WriteFailure | null }> {
  if (args.groupId == null) return { data: null, error: null };
  const group = await client
    .from("configurationParameterGroup")
    .select("id")
    .eq("id", args.groupId)
    .eq("itemId", args.itemId)
    .eq("companyId", args.companyId)
    .maybeSingle();
  if (group.error) return { data: null, error: group.error };
  if (!group.data) {
    return {
      data: null,
      error: ruleError("The group is not one of this item's groups")
    };
  }
  return { data: null, error: null };
}

export async function updateConfigurationParameterOrder(
  client: SupabaseClient<Database>,
  data: Omit<
    z.infer<typeof configurationParameterOrderValidator>,
    "configurationParameterGroupId"
  > & {
    configurationParameterGroupId?: string | null;
    companyId: string;
    updatedBy: string;
  }
) {
  if (data.configurationParameterGroupId != null) {
    const parameter = await client
      .from("configurationParameter")
      .select("itemId")
      .eq("id", data.id)
      .eq("companyId", data.companyId)
      .maybeSingle();
    if (parameter.error) return { data: null, error: parameter.error };
    // A missing parameter is refused by the update below.
    if (parameter.data) {
      const group = await requireItemConfigurationGroup(client, {
        groupId: data.configurationParameterGroupId,
        itemId: parameter.data.itemId,
        companyId: data.companyId
      });
      if (group.error) return group;
    }
  }
  return requireAffected(
    client
      .from("configurationParameter")
      .update(sanitize(data))
      .eq("id", data.id)
      .eq("companyId", data.companyId)
      .select("id")
  );
}

export async function updateItemCost(
  client: SupabaseClient<Database>,
  itemId: string,
  cost: {
    unitCost: number;
    updatedBy: string;
  }
) {
  return client
    .from("itemCost")
    .update({
      ...cost,
      costIsAdjusted: true,
      updatedAt: datetime.timestamp()
    })
    .eq("itemId", itemId)
    .single();
}

export async function updateRevision(
  client: SupabaseClient<Database>,
  revision: {
    id: string;
    revision: string;
    updatedBy: string;
  }
) {
  return requireAffected(
    client
      .from("item")
      .update({
        ...revision,
        updatedAt: datetime.timestamp()
      })
      .eq("id", revision.id)
      .select("id")
  );
}

/**
 * Saves the parameter `id` of the item, or without `id` adds one to the sent
 * group, else to the item's Ungrouped group (made when the item has none).
 * A group must be one of the item's (`requireItemConfigurationGroup`). An add
 * answers the new parameter's id.
 */
export async function upsertConfigurationParameter(
  client: SupabaseClient<Database>,
  configurationParameter: z.infer<typeof configurationParameterValidator> & {
    companyId: string;
    userId: string;
  }
) {
  const { userId, ...data } = configurationParameter;
  const group = await requireItemConfigurationGroup(client, {
    groupId: data.configurationParameterGroupId,
    itemId: data.itemId,
    companyId: data.companyId
  });
  if (group.error) return group;

  if (configurationParameter.id) {
    return requireAffected(
      client
        .from("configurationParameter")
        .update(
          sanitize({
            ...data,
            updatedBy: userId,
            updatedAt: datetime.timestamp()
          })
        )
        .eq("id", configurationParameter.id)
        .eq("itemId", data.itemId)
        .eq("companyId", data.companyId)
        .select("id")
    );
  }

  let ungroupedGroupId: string | null = null;
  const existingGroups = await client
    .from("configurationParameterGroup")
    .select("id, isUngrouped, sortOrder")
    .eq("itemId", data.itemId)
    .eq("companyId", data.companyId);
  if (existingGroups.error) {
    return { data: null, error: existingGroups.error };
  }

  const ungroupedGroup = existingGroups.data?.find(
    (group) => group.isUngrouped
  );

  if (ungroupedGroup) {
    ungroupedGroupId = ungroupedGroup.id;
  } else {
    const maxSortOrder =
      existingGroups.data?.reduce(
        (max, group) => Math.max(max, group.sortOrder ?? 1),
        1
      ) ?? 0;
    const ungroupedGroupInsert = await client
      .from("configurationParameterGroup")
      .insert({
        itemId: data.itemId,
        name: "Ungrouped",
        isUngrouped: true,
        sortOrder: maxSortOrder + 1,
        companyId: data.companyId
      })
      .select("id")
      .single();
    if (ungroupedGroupInsert.error) return ungroupedGroupInsert;
    ungroupedGroupId = ungroupedGroupInsert.data.id;
  }

  return client
    .from("configurationParameter")
    .insert({
      ...data,
      key: data.key ?? "",
      createdBy: userId,
      configurationParameterGroupId:
        data.configurationParameterGroupId ?? ungroupedGroupId
    })
    .select("id")
    .single();
}

export async function upsertConfigurationParameterGroup(
  client: SupabaseClient<Database>,
  configurationParameterGroup: z.infer<
    typeof configurationParameterGroupValidator
  > & {
    companyId: string;
    itemId: string;
  }
) {
  const { itemId, ...data } = configurationParameterGroup;
  // A group of another item or company, or one RLS hides, matches no row:
  // `.single()` refuses it.
  if (configurationParameterGroup.id) {
    return client
      .from("configurationParameterGroup")
      .update({
        name: data.name
      })
      .eq("id", configurationParameterGroup.id)
      .eq("itemId", itemId)
      .eq("companyId", data.companyId)
      .select("id")
      .single();
  }

  const existingGroups = await client
    .from("configurationParameterGroup")
    .select("id, isUngrouped, sortOrder")
    .eq("itemId", itemId)
    .eq("companyId", data.companyId);
  if (existingGroups.error) {
    return { data: null, error: existingGroups.error };
  }

  const maxSortOrder =
    existingGroups.data?.reduce(
      (max, group) => Math.max(max, group.sortOrder ?? 1),
      1
    ) ?? 0;

  return client
    .from("configurationParameterGroup")
    .insert({
      ...data,
      itemId,
      name: data.name,
      sortOrder: maxSortOrder + 1
    })
    .select("id")
    .single();
}

export async function upsertConfigurationRule(
  client: SupabaseClient<Database>,
  configurationRule: z.infer<typeof configurationRuleValidator> & {
    itemId: string;
    companyId: string;
    updatedBy: string;
  }
) {
  return client.from("configurationRule").upsert(configurationRule, {
    onConflict: "itemId,field"
  });
}

/**
 * Persist (or clear) the per-item shelf-life policy. Shelf life lives on the
 * "itemShelfLife" table, keyed by itemId. Absence of a row = not managed.
 *
 * Three-way mode handling so this helper can be called from any upsert path
 * safely, including forms that don't surface the shelf-life fields:
 *   - mode undefined         -> no-op. The caller's form didn't opine on
 *                               shelf life; leave whatever row exists alone.
 *   - mode 'NotManaged'      -> explicit opt-out. DELETE any existing row.
 *   - mode 'Fixed Duration' or
 *     'Calculated'           -> UPSERT, clearing fields that don't apply to
 *                               the selected mode so stale values never leak
 *                               between modes.
 *
 * Callers on an item INSERT path should pass companyId so the helper can
 * seed a fresh row without a round-trip; on an UPDATE path where we know
 * the row already exists, companyId is optional.
 */
/**
 * Persist the user's "default storage unit" pick from the item form as a
 * row in the "pickMethod" table. Items are company-wide in Carbon;
 * per-location stocking facts live on pickMethod keyed by
 * (itemId, locationId). Writing the form pick here (rather than as
 * columns on "item") respects that boundary and lets a single item
 * accumulate multiple location defaults over time.
 *
 * The locationId for the pickMethod row is derived from the chosen
 * storageUnit (every storageUnit belongs to exactly one location), so
 * the caller only needs to pass the storageUnitId. This keeps the item
 * form to a single "Default Storage Unit" field - the location is
 * implicit.
 *
 * Semantics:
 *   - storageUnitId undefined -> no-op. Forms that don't surface this
 *     field (e.g. the manufacturing sub-form) can share an action
 *     without accidentally creating or clobbering a pickMethod row.
 *   - storageUnitId set -> UPSERT on (itemId, storageUnit.locationId).
 *     Existing defaultStorageUnit for that location is overwritten with
 *     the new pick.
 */
export async function upsertItemDefaultPickMethod(
  client: SupabaseClient<Database>,
  args: {
    itemId: string;
    userId: string;
    storageUnitId?: string;
  }
) {
  if (!args.storageUnitId) {
    return { data: null, error: null };
  }

  const storageUnit = await client
    .from("storageUnit")
    .select("locationId, companyId")
    .eq("id", args.storageUnitId)
    .single();
  if (storageUnit.error || !storageUnit.data) return storageUnit;

  return client.from("pickMethod").upsert(
    {
      itemId: args.itemId,
      locationId: storageUnit.data.locationId,
      defaultStorageUnitId: args.storageUnitId,
      companyId: storageUnit.data.companyId,
      createdBy: args.userId,
      updatedBy: args.userId,
      updatedAt: datetime.timestamp()
    },
    { onConflict: "itemId,locationId" }
  );
}

/**
 * Return the distinct processIds referenced by methodOperation rows on the
 * item's active makeMethod. Used to scope the shelf-life trigger-process
 * picker to processes the recipe will actually run, so users can't pick a
 * process the trigger never matches against (the set-shelf-life helper short-circuits
 * on processId mismatch). Empty array when the item has no active recipe.
 */
export async function getRecipeProcessIdsForItem(
  client: SupabaseClient<Database>,
  itemId: string
) {
  const makeMethod = await client
    .from("activeMakeMethods")
    .select("id")
    .eq("itemId", itemId)
    .maybeSingle();
  if (makeMethod.error || !makeMethod.data?.id) {
    return { data: [] as string[], error: makeMethod.error ?? null };
  }
  const operations = await client
    .from("methodOperation")
    .select("processId")
    .eq("makeMethodId", makeMethod.data.id)
    .is("methodCorrectionId", null);
  if (operations.error) {
    return { data: [] as string[], error: operations.error };
  }
  return {
    data: pluckUnique(operations.data, (operation) => operation.processId),
    error: null
  };
}

/**
 * Fetch the shelf-life policy for an item. Returns `data: null` (without
 * an error) when the item has no row, since absence = "not managed" and
 * that's a valid state we don't want to treat as an error path.
 */
export async function getItemShelfLife(
  client: SupabaseClient<Database>,
  itemId: string
) {
  return client
    .from("itemShelfLife")
    .select("mode, days, triggerProcessId, triggerTiming, calculateFromBom")
    .eq("itemId", itemId)
    .maybeSingle();
}

/**
 * Fetch the item's storage type. Returns `data: null` (without an error)
 * when the item has none.
 */
export async function getItemStorage(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  return client
    .from("itemStorage")
    .select("storageTypeId")
    .eq("itemId", itemId)
    .eq("companyId", companyId)
    .maybeSingle();
}

/**
 * Returns true when the item's active make-method has at least one BOM
 * input with a managed shelf-life policy. Used to surface a warning when
 * the user picks a BOM-driven shelf-life mode (Calculated, or Fixed
 * Duration with calculateFromBom) but no input would actually contribute
 * an expiry date.
 *
 * Returns false when there is no make-method, no materials, or every
 * material has shelf-life NotManaged. Errors are coerced to false — this
 * is a UI hint, not a correctness gate.
 */
export async function getBomHasShelfLifeManagedInput(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
): Promise<boolean> {
  const makeMethods = await getMakeMethods(client, itemId, companyId);
  if (makeMethods.error || !makeMethods.data?.length) return false;

  const active =
    makeMethods.data.find((m) => m.status === "Active") ?? makeMethods.data[0];

  const materials = await getMethodMaterialsByMakeMethod(client, active.id);
  const inputItemIds = (materials.data ?? [])
    .map((m) => m.itemId)
    .filter((id): id is string => !!id);
  if (inputItemIds.length === 0) return false;

  // Any row in itemShelfLife is by definition managed - the upsert path
  // deletes the row when mode = 'NotManaged' and the column enum has no
  // such value, so presence is sufficient.
  const managed = await client
    .from("itemShelfLife")
    .select("itemId")
    .in("itemId", inputItemIds)
    .limit(1);

  return !managed.error && (managed.data?.length ?? 0) > 0;
}

export async function upsertItemShelfLife(
  client: SupabaseClient<Database>,
  args: {
    itemId: string;
    userId: string;
    companyId?: string;
    mode?: (typeof shelfLifeModes)[number];
    days?: number;
    triggerProcessId?: string;
    triggerTiming?: (typeof shelfLifeTriggerTimings)[number];
    calculateFromBom?: boolean;
  }
) {
  if (args.mode === undefined) {
    return { data: null, error: null };
  }

  if (args.mode === "NotManaged") {
    return client.from("itemShelfLife").delete().eq("itemId", args.itemId);
  }

  const { days, triggerProcessId, triggerTiming, calculateFromBom } =
    normalizeShelfLifePolicy(args.mode, args);

  // Reject trigger processes that aren't on the item's active recipe.
  // The set-shelf-life helper gates on processId equality, so a process
  // outside the recipe would never match and the expiry start date would
  // silently never get set. Mirrors the guard inside
  // upsertPickMethodWithShelfLife.
  if (triggerProcessId) {
    const recipe = await getRecipeProcessIdsForItem(client, args.itemId);
    if (recipe.error) {
      return { data: null, error: recipe.error } as any;
    }
    if (!recipe.data.includes(triggerProcessId)) {
      return {
        data: null,
        error: {
          message:
            "Shelf-life trigger process must be one of the operations on this item's recipe",
          details: "",
          hint: "",
          code: "shelf_life_trigger_process_not_in_recipe"
        }
      } as any;
    }
  }

  const existing = await client
    .from("itemShelfLife")
    .select("itemId")
    .eq("itemId", args.itemId)
    .maybeSingle();

  if (existing.error) return existing;

  if (existing.data) {
    return client
      .from("itemShelfLife")
      .update({
        mode: args.mode,
        days,
        triggerProcessId,
        triggerTiming,
        calculateFromBom,
        updatedBy: args.userId,
        updatedAt: datetime.timestamp()
      })
      .eq("itemId", args.itemId);
  }

  let companyId = args.companyId;
  if (!companyId) {
    const itemRow = await client
      .from("item")
      .select("companyId")
      .eq("id", args.itemId)
      .single();
    if (itemRow.error || !itemRow.data) return itemRow;
    companyId = itemRow.data.companyId ?? undefined;
  }

  return client.from("itemShelfLife").insert({
    itemId: args.itemId,
    mode: args.mode!,
    days,
    triggerProcessId,
    triggerTiming,
    calculateFromBom,
    companyId: companyId!,
    createdBy: args.userId
  });
}

/** The shelf-life fields a form or call sends. An undefined `mode` leaves the
 *  item's policy alone. */
type ShelfLifeSetup = {
  mode?: (typeof shelfLifeModes)[number];
  days?: number;
  triggerProcessId?: string;
  triggerTiming?: (typeof shelfLifeTriggerTimings)[number];
  calculateFromBom?: boolean;
};

/**
 * The itemShelfLife row a managed mode stores. Days, the trigger process and
 * calculate-from-BOM belong to Fixed Duration only (the table's CHECK holds
 * the last), and the timing to a trigger process; otherwise they reset, so a
 * row never keeps a value from an earlier policy.
 */
function normalizeShelfLifePolicy(
  mode: Exclude<(typeof shelfLifeModes)[number], "NotManaged">,
  setup: ShelfLifeSetup
): {
  mode: Exclude<(typeof shelfLifeModes)[number], "NotManaged">;
  days: number | null;
  triggerProcessId: string | null;
  triggerTiming: (typeof shelfLifeTriggerTimings)[number];
  calculateFromBom: boolean;
} {
  const fixed = mode === "Fixed Duration";
  const triggerProcessId = fixed ? (setup.triggerProcessId ?? null) : null;
  return {
    mode,
    days: fixed ? (setup.days ?? null) : null,
    triggerProcessId,
    triggerTiming: triggerProcessId
      ? (setup.triggerTiming ?? "After")
      : "After",
    calculateFromBom: fixed ? (setup.calculateFromBom ?? false) : false
  };
}

/** The shelf-life setup of an item form or call, by its item field names. */
function shelfLifeSetupOf(item: {
  shelfLifeMode?: ShelfLifeSetup["mode"];
  shelfLifeDays?: number;
  shelfLifeTriggerProcessId?: string;
  shelfLifeTriggerTiming?: ShelfLifeSetup["triggerTiming"];
  shelfLifeCalculateFromBom?: boolean;
}): ShelfLifeSetup {
  return {
    mode: item.shelfLifeMode,
    days: item.shelfLifeDays,
    triggerProcessId: item.shelfLifeTriggerProcessId,
    triggerTiming: item.shelfLifeTriggerTiming,
    calculateFromBom: item.shelfLifeCalculateFromBom
  };
}

/**
 * Writes the items' shelf-life policy (one setup for all of them) inside the
 * caller's transaction, with the rules of {@link upsertItemShelfLife}. The
 * setup is checked for every item before the one write. Throws
 * {@link ThrownRefusal} for a trigger process that is not on an item's recipe.
 */
async function writeItemShelfLife(
  trx: KyselyTx,
  args: {
    itemIds: string[];
    companyId: string;
    userId: string;
    updatedAt: string;
    shelfLife: ShelfLifeSetup;
  }
): Promise<void> {
  const { itemIds, companyId, updatedAt } = args;
  const { mode } = args.shelfLife;

  // mode undefined = caller didn't surface the field; leave any existing
  // row alone (matches upsertItemShelfLife semantics).
  if (mode === undefined || itemIds.length === 0) return;

  if (mode === "NotManaged") {
    await trx
      .deleteFrom("itemShelfLife")
      .where("itemId", "in", itemIds)
      .where("companyId", "=", companyId)
      .execute();
    return;
  }

  const policy = normalizeShelfLifePolicy(mode, args.shelfLife);

  // Reject trigger processes that aren't on each item's active recipe.
  // The set-shelf-life helper gates on processId equality, so picking a
  // process the recipe never runs would silently never set the expiry.
  if (policy.triggerProcessId) {
    const onRecipe = await trx
      .selectFrom("methodOperation as mo")
      .innerJoin("activeMakeMethods as amm", "amm.id", "mo.makeMethodId")
      .select("amm.itemId")
      .where("amm.itemId", "in", itemIds)
      .where("amm.companyId", "=", companyId)
      .where("mo.processId", "=", policy.triggerProcessId)
      .where("mo.methodCorrectionId", "is", null)
      .execute();
    const allowed = new Set(pluckUnique(onRecipe, (row) => row.itemId));
    if (itemIds.some((itemId) => !allowed.has(itemId))) {
      throw new ThrownRefusal(
        "Shelf-life trigger process must be one of the operations on this item's recipe"
      );
    }
  }

  // An item that has a policy keeps its creator. A row of another company is
  // left alone, and the write fails.
  const written = await trx
    .insertInto("itemShelfLife")
    .values(
      itemIds.map((itemId) => ({
        itemId,
        ...policy,
        companyId,
        createdBy: args.userId
      }))
    )
    .onConflict((oc) =>
      oc
        .column("itemId")
        .doUpdateSet({ ...policy, updatedBy: args.userId, updatedAt })
        .where("itemShelfLife.companyId", "=", companyId)
    )
    .executeTakeFirst();
  if (Number(written.numInsertedOrUpdatedRows) !== itemIds.length) {
    throw new Error("The shelf-life policy was not saved for every item");
  }
}

/**
 * Sets the items' default storage unit at its location inside the caller's
 * transaction, as {@link upsertItemDefaultPickMethod} does: no storage unit
 * leaves the pick methods alone. Throws {@link ThrownRefusal} for a storage unit
 * that is not the company's.
 */
async function writeItemDefaultPickMethod(
  trx: KyselyTx,
  args: {
    itemIds: string[];
    companyId: string;
    userId: string;
    updatedAt: string;
    storageUnitId: string | undefined;
  }
): Promise<void> {
  const { itemIds, companyId, userId, updatedAt, storageUnitId } = args;
  if (!storageUnitId || itemIds.length === 0) return;

  const storageUnit = await trx
    .selectFrom("storageUnit")
    .select("locationId")
    .where("id", "=", storageUnitId)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (!storageUnit) {
    throw new ThrownRefusal(`Storage unit ${storageUnitId} not found`);
  }

  await trx
    .insertInto("pickMethod")
    .values(
      itemIds.map((itemId) => ({
        itemId,
        locationId: storageUnit.locationId,
        defaultStorageUnitId: storageUnitId,
        companyId,
        createdBy: userId,
        updatedBy: userId,
        updatedAt
      }))
    )
    .onConflict((oc) =>
      oc
        .columns(["itemId", "locationId"])
        .doUpdateSet({
          defaultStorageUnitId: storageUnitId,
          updatedBy: userId,
          updatedAt
        })
        .where("pickMethod.companyId", "=", companyId)
    )
    .execute();
}

/**
 * Writes the items' group (posting group) and unit cost inside the caller's
 * transaction; a field left out of `cost` is left alone. The item insert
 * trigger creates each item's itemCost row, so this updates it. Throws
 * {@link ThrownRefusal} for a group that is not the company's (its foreign key
 * checks only that it exists, and Kysely bypasses RLS) and for an item whose
 * cost row is missing, naming it `label`.
 */
async function writeItemCost(
  trx: KyselyTx,
  args: {
    itemIds: string[];
    label: string;
    companyId: string;
    userId: string;
    updatedAt: string;
    cost: { itemPostingGroupId?: string | null; unitCost?: number | null };
  }
): Promise<void> {
  const { itemIds, companyId, cost } = args;
  if (itemIds.length === 0 || Object.keys(cost).length === 0) return;

  if (cost.itemPostingGroupId) {
    const group = await trx
      .selectFrom("itemPostingGroup")
      .select("id")
      .where("id", "=", cost.itemPostingGroupId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (!group) {
      throw new ThrownRefusal(
        `Item group ${cost.itemPostingGroupId} not found`
      );
    }
  }

  const updated = await trx
    .updateTable("itemCost")
    .set({ ...cost, updatedBy: args.userId, updatedAt: args.updatedAt })
    .where("itemId", "in", itemIds)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (Number(updated.numUpdatedRows) !== itemIds.length) {
    throw new ThrownRefusal(`Item cost for ${args.label} not found`);
  }
}

/**
 * Atomic counterpart to {@link upsertPickMethod} + {@link upsertItemShelfLife}.
 *
 * The inventory form card submits pickMethod fields and shelf-life fields in
 * the same POST (see pickMethodWithShelfLifeValidator). Writing them through
 * two independent Supabase calls means a failure between the two leaves a
 * partial update committed. This helper runs both writes inside a single
 * Postgres transaction via Kysely.
 */
export async function upsertPickMethodWithShelfLife(
  db: Kysely<KyselyDatabase>,
  args: {
    itemId: string;
    locationId: string;
    defaultStorageUnitId?: string | null;
    sortMethod?: (typeof pickMethodSortMethods)[number];
    customFields?: NonNullable<Json>;
    companyId: string;
    userId: string;
    shelfLife: ShelfLifeSetup;
    /** The item's storage type at every location; null clears it, undefined keeps it. */
    storageTypeId?: string | null;
  }
) {
  const updatedAt = datetime.timestamp();

  return db.transaction().execute(async (trx) => {
    // Kysely bypasses RLS and itemId comes from the URL, so prove the item is
    // this company's before any write — every statement below is also scoped.
    const item = await trx
      .selectFrom("item")
      .select("id")
      .where("id", "=", args.itemId)
      .where("companyId", "=", args.companyId)
      .executeTakeFirst();
    if (!item) {
      throw new Error(`Item ${args.itemId} not found`);
    }

    const saved = await trx
      .updateTable("pickMethod")
      .set({
        defaultStorageUnitId: args.defaultStorageUnitId ?? null,
        // Only overwrite when the caller surfaced the field; the column is
        // NOT NULL DEFAULT 'Default' so we never set it null.
        ...(args.sortMethod ? { sortMethod: args.sortMethod } : {}),
        customFields: args.customFields ?? null,
        updatedBy: args.userId,
        updatedAt
      })
      .where("itemId", "=", args.itemId)
      .where("locationId", "=", args.locationId)
      .where("companyId", "=", args.companyId)
      .returning("itemId")
      .executeTakeFirst();
    if (!saved) throw new NotFoundError({ message: "Pick method not found" });

    await writeItemShelfLife(trx, {
      itemIds: [args.itemId],
      companyId: args.companyId,
      userId: args.userId,
      updatedAt,
      shelfLife: args.shelfLife
    });

    if (args.storageTypeId !== undefined) {
      await writeItemStorage(trx, {
        itemId: args.itemId,
        companyId: args.companyId,
        userId: args.userId,
        updatedAt,
        storageTypeId: args.storageTypeId || null
      });
    }
  });
}

/**
 * Sets or clears the item's storage type inside the caller's transaction.
 * Throws {@link ThrownRefusal} for a storage type that is not the company's.
 */
async function writeItemStorage(
  trx: KyselyTx,
  args: {
    itemId: string;
    companyId: string;
    userId: string;
    updatedAt: string;
    storageTypeId: string | null;
  }
) {
  const { itemId, companyId, userId, updatedAt, storageTypeId } = args;
  if (!storageTypeId) {
    await trx
      .deleteFrom("itemStorage")
      .where("itemId", "=", itemId)
      .where("companyId", "=", companyId)
      .execute();
    return;
  }

  const storageType = await trx
    .selectFrom("storageType")
    .select("id")
    .where("id", "=", storageTypeId)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (!storageType) throw new ThrownRefusal("Storage type not found");

  await trx
    .insertInto("itemStorage")
    .values({ itemId, companyId, storageTypeId, createdBy: userId })
    .onConflict((oc) =>
      oc
        .columns(["itemId", "companyId"])
        .doUpdateSet({ storageTypeId, updatedBy: userId, updatedAt })
    )
    .execute();
}

/**
 * Updates item-level method/sourcing columns and mirrors the change down to
 * every methodMaterial that references the item — in a single transaction, so
 * the item and its mirrors can never be left half-applied.
 *
 * sourcingType and defaultMethodType are item-level properties; method
 * materials are read-only mirrors. Only mirrors on Draft make methods are
 * touched — Active and Archived methods are frozen, and so is a Draft waiting
 * on its release. The write only:
 * `setItemSourcing` derives the interlocked fields first.
 */
export async function updateItemMethodAndSourcing(
  db: Kysely<KyselyDatabase>,
  args: {
    itemIds: string[];
    companyId: string;
    userId: string;
    itemUpdate: {
      replenishmentSystem?: Database["public"]["Enums"]["itemReplenishmentSystem"];
      defaultMethodType?: MethodType;
      sourcingType?: SourcingType;
    };
    cascade: {
      sourcingType?: SourcingType;
      methodType?: MethodType;
    };
  }
) {
  if (args.itemIds.length === 0) return;

  const updatedAt = datetime.timestamp();

  // An explicit allow-list, never a spread: `itemUpdate` reaches this from the
  // API with whatever keys the caller sent, and Kysely bypasses RLS — a spread
  // would let `{ companyId }` (or any other column) through to the UPDATE.
  const { replenishmentSystem, defaultMethodType, sourcingType } =
    args.itemUpdate;

  return db.transaction().execute(async (trx) => {
    await trx
      .updateTable("item")
      .set({
        ...(replenishmentSystem !== undefined && { replenishmentSystem }),
        ...(defaultMethodType !== undefined && { defaultMethodType }),
        ...(sourcingType !== undefined && { sourcingType }),
        updatedBy: args.userId,
        updatedAt
      })
      .where("id", "in", args.itemIds)
      .where("companyId", "=", args.companyId)
      .execute();

    await cascadeSourcingAndMethodTypeToMethodMaterials(trx, {
      itemIds: args.itemIds,
      companyId: args.companyId,
      userId: args.userId,
      newSourcingType: args.cascade.sourcingType,
      newMethodType: args.cascade.methodType
    });
  });
}

/**
 * Mirrors an item's sourcingType/methodType onto every methodMaterial that
 * references it. Operates on a caller-supplied transaction so it composes with
 * the item update above. Only method materials on Draft make methods not
 * waiting on their release are touched.
 */
async function cascadeSourcingAndMethodTypeToMethodMaterials(
  trx: KyselyTx,
  args: {
    itemIds: string[];
    companyId: string;
    userId: string;
    newSourcingType?: SourcingType;
    newMethodType?: MethodType;
  }
) {
  if (args.itemIds.length === 0) return;
  if (!args.newSourcingType && !args.newMethodType) return;

  const updatedAt = datetime.timestamp();

  // Restrict to method materials whose make method is still Draft.
  const onDraftMakeMethod = (
    eb: ExpressionBuilder<KyselyDatabase, "methodMaterial">
  ) =>
    eb(
      "makeMethodId",
      "in",
      eb
        .selectFrom("makeMethod")
        .select("id")
        .where("companyId", "=", args.companyId)
        .where("status", "=", "Draft")
    );

  const baseSet: {
    updatedBy: string;
    updatedAt: string;
    sourcingType?: SourcingType;
  } = {
    updatedBy: args.userId,
    updatedAt
  };
  if (args.newSourcingType) baseSet.sourcingType = args.newSourcingType;

  // Stamp first: a commit locks the method before its rows, and so must this.
  const methods = await trx
    .selectFrom("methodMaterial")
    .select("makeMethodId")
    .distinct()
    .where("itemId", "in", args.itemIds)
    .where("companyId", "=", args.companyId)
    .where(onDraftMakeMethod)
    .execute();
  const candidateIds = [...new Set(methods.map((m) => m.makeMethodId))].sort();
  if (candidateIds.length === 0) return;
  // A Draft waiting on its release holds still for its approver, as a commit
  // does (`methodNotEditable`): its lines keep their sourcing, and the item
  // still saves. Read under the methods' row locks, in the id order
  // `stampMakeMethods` takes them: a release request is inserted under the
  // same lock, so it lands before this read or after the cascade.
  await trx
    .selectFrom("makeMethod")
    .select("id")
    .where("id", "in", candidateIds)
    .where("companyId", "=", args.companyId)
    .orderBy("id")
    .forUpdate()
    .execute();
  const held = new Set(
    (await pendingMethodReleases(trx, candidateIds, args.companyId)).map(
      (method) => method.makeMethodId
    )
  );
  const makeMethodIds = candidateIds.filter((id) => !held.has(id));
  if (makeMethodIds.length === 0) return;
  await stampMakeMethods(trx, makeMethodIds, {
    source: "Sync",
    message: "Updated from the item's sourcing",
    summary: { op: "sync", source: "item", itemIds: args.itemIds },
    userId: args.userId,
    companyId: args.companyId
  });

  await trx
    .updateTable("methodMaterial")
    .set((eb) => ({
      ...baseSet,
      ...(args.newMethodType === "Make to Order"
        ? {
            methodType: "Make to Order" as const,
            // materialMakeMethodId points at the component item's active make
            // method (mirrors methodMaterialSourcing). Resolved with a correlated
            // subquery so a single statement covers every item; null when the
            // component has no active make method.
            materialMakeMethodId: eb
              .selectFrom("activeMakeMethods")
              .select("id")
              .whereRef(
                "activeMakeMethods.itemId",
                "=",
                "methodMaterial.itemId"
              )
              .where("activeMakeMethods.companyId", "=", args.companyId)
              .limit(1)
          }
        : args.newMethodType
          ? { methodType: args.newMethodType, materialMakeMethodId: null }
          : {})
    }))
    .where("itemId", "in", args.itemIds)
    .where("makeMethodId", "in", makeMethodIds)
    .where("companyId", "=", args.companyId)
    .where(onDraftMakeMethod)
    .execute();
}

type WriteFailure = PostgrestError | { message: string; code?: string };

/**
 * Resolves the typed item (part, material, tool, consumable, service) an
 * update addresses. `item` is keyed by uuid while the typed tables are keyed
 * by the item's readable id plus companyId, so writing the pair needs both
 * keys. Accepts either one: the uuid every read tool and route hands out, or
 * the readable id a person types. A uuid names one revision; a readable id
 * names every revision that shares it.
 */
async function resolveTypedItem(
  client: SupabaseClient<Database>,
  args: {
    id: string;
    companyId: string;
    type: Database["public"]["Enums"]["itemType"];
  }
): Promise<
  | { data: { readableId: string; itemIds: string[] }; error: null }
  | { data: null; error: WriteFailure }
> {
  const byId = await client
    .from("item")
    .select("id, readableId")
    .eq("id", args.id)
    .eq("companyId", args.companyId)
    .eq("type", args.type)
    .maybeSingle();
  if (byId.error) return { data: null, error: byId.error };
  if (byId.data) {
    return {
      data: { readableId: byId.data.readableId, itemIds: [byId.data.id] },
      error: null
    };
  }

  const byReadableId = await client
    .from("item")
    .select("id")
    .eq("readableId", args.id)
    .eq("companyId", args.companyId)
    .eq("type", args.type);
  if (byReadableId.error) return { data: null, error: byReadableId.error };
  if (byReadableId.data.length === 0) {
    return {
      data: null,
      error: ruleError(`${args.type} ${args.id} not found`)
    };
  }
  return {
    data: {
      readableId: args.id,
      itemIds: byReadableId.data.map((item) => item.id)
    },
    error: null
  };
}

/** resolveTypedItem for a write to one revision's item row. */
async function resolveTypedItemRevision(
  client: SupabaseClient<Database>,
  args: {
    id: string;
    companyId: string;
    type: Database["public"]["Enums"]["itemType"];
  }
): Promise<
  | { data: { id: string; readableId: string }; error: null }
  | { data: null; error: WriteFailure }
> {
  const item = await resolveTypedItem(client, args);
  if (item.error) return item;
  const { readableId, itemIds } = item.data;
  if (itemIds.length > 1) {
    return {
      data: null,
      error: ruleError(
        `${args.type} ${args.id} has ${itemIds.length} revisions; pass the item id of the revision to update`
      )
    };
  }
  return { data: { id: itemIds[0], readableId }, error: null };
}

/**
 * The update half of upsertPart / upsertTool / upsertConsumable /
 * upsertService: resolves the item, then writes the item row and the typed
 * row. Each write selects its row back so a miss fails instead of reporting
 * success. It never writes `active`: `setItemActive` is the only writer, so a
 * details save cannot activate an item an unreleased change notice holds.
 */
async function updateTypedItem(
  client: SupabaseClient<Database>,
  args: {
    id: string;
    companyId: string;
    updatedBy: string;
    type: "Part" | "Tool" | "Consumable" | "Service";
    item: Omit<
      Database["public"]["Tables"]["item"]["Update"],
      "active" | "readableIdWithRevision"
    >;
    typed: { customFields?: Json };
  }
): Promise<
  | { data: { id: string; readableId: string }; error: null }
  | { data: null; error: WriteFailure }
> {
  const resolved = await resolveTypedItemRevision(client, args);
  if (resolved.error) return resolved;
  const { id: itemId, readableId } = resolved.data;

  const table = typedItemTables[args.type];
  const audit = { updatedBy: args.updatedBy, updatedAt: datetime.timestamp() };
  const [itemWrite, typedWrite] = await Promise.all([
    client
      .from("item")
      .update({ ...sanitize(args.item), ...audit })
      .eq("id", itemId)
      .eq("companyId", args.companyId)
      .select("id")
      .single(),
    client
      .from(table)
      .update({ ...sanitize(args.typed), ...audit })
      .eq("id", readableId)
      .eq("companyId", args.companyId)
      .select("id")
      .single()
  ]);
  if (itemWrite.error) return { data: null, error: itemWrite.error };
  if (typedWrite.error) return { data: null, error: typedWrite.error };
  return resolved;
}

const typedItemTables = {
  Part: "part",
  Tool: "tool",
  Consumable: "consumable",
  Service: "service"
} as const;

/** The fields a part, tool or consumable is created with. */
/** An API call may leave out the shelf-life checkbox a form always posts. */
type ItemWrite<T> = Omit<T, "shelfLifeCalculateFromBom"> & {
  shelfLifeCalculateFromBom?: boolean;
};

type NewTypedItem = Pick<
  z.infer<typeof itemValidator>,
  | "id"
  | "name"
  | "description"
  | "replenishmentSystem"
  | "defaultMethodType"
  | "itemTrackingType"
  | "unitOfMeasureCode"
  | "postingGroupId"
  | "unitCost"
  | "defaultStorageUnitId"
  | "shelfLifeMode"
  | "shelfLifeDays"
  | "shelfLifeTriggerProcessId"
  | "shelfLifeTriggerTiming"
> & {
  shelfLifeCalculateFromBom?: boolean;
  revision?: string;
  modelUploadId?: string;
  lotSize?: number;
  looseKit?: boolean;
  customFields?: NonNullable<Json>;
  companyId: string;
  createdBy: string;
};

/**
 * Creates a part, tool or consumable numbered `item.id`: the item row and its
 * type row, its item group and unit cost, a part's batch size, the default
 * storage unit and the shelf life, in one transaction, so a refused or failed
 * step leaves no item holding the number against a retry. A part made in
 * house gets no unit cost, and one only bought no batch size. A number
 * another item has fails as a unique violation (23505). Returns the new
 * item's id.
 */
export async function insertTypedItem(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  type: "Part" | "Tool" | "Consumable",
  item: NewTypedItem
): Promise<
  { data: { id: string }; error: null } | { data: null; error: WriteFailure }
> {
  const { companyId, createdBy } = item;
  // Kysely bypasses RLS: the item INSERT policy asks for create on the page
  // of the item's type.
  const permitted = await requireCompanyPermission(
    client,
    companyId,
    `${ITEM_TYPE_PAGES[type]}_create`
  );
  if (permitted.error) return { data: null, error: permitted.error };

  const isPart = type === "Part";
  try {
    const id = await db.transaction().execute(async (trx) => {
      const inserted = await trx
        .insertInto("item")
        .values({
          readableId: item.id,
          revision: item.revision,
          name: item.name,
          description: item.description,
          type,
          replenishmentSystem: item.replenishmentSystem,
          defaultMethodType: item.defaultMethodType,
          itemTrackingType: item.itemTrackingType,
          unitOfMeasureCode: item.unitOfMeasureCode,
          looseKit: item.looseKit ?? false,
          active: true,
          modelUploadId: item.modelUploadId,
          companyId,
          createdBy
        })
        .returning("id")
        .executeTakeFirstOrThrow();

      // A type row left by the number's deleted items is taken over.
      const typed = {
        createdBy,
        customFields: toJson(item.customFields ?? null)
      };
      await trx
        .insertInto(typedItemTables[type])
        .values({ id: item.id, companyId, ...typed })
        .onConflict((oc) => oc.columns(["id", "companyId"]).doUpdateSet(typed))
        .execute();

      const writes = {
        itemIds: [inserted.id],
        companyId,
        userId: createdBy,
        updatedAt: datetime.timestamp()
      };
      const madeInHouse = isPart && item.replenishmentSystem === "Make";
      await writeItemCost(trx, {
        ...writes,
        label: item.id,
        cost: {
          itemPostingGroupId: item.postingGroupId ?? null,
          unitCost: madeInHouse ? null : (item.unitCost ?? null)
        }
      });
      if (
        isPart &&
        item.replenishmentSystem !== "Buy" &&
        item.lotSize !== undefined
      ) {
        await trx
          .updateTable("itemReplenishment")
          .set({ lotSize: item.lotSize })
          .where("itemId", "=", inserted.id)
          .where("companyId", "=", companyId)
          .execute();
      }
      await writeItemDefaultPickMethod(trx, {
        ...writes,
        storageUnitId: item.defaultStorageUnitId
      });
      await writeItemShelfLife(trx, {
        ...writes,
        shelfLife: shelfLifeSetupOf(item)
      });
      return inserted.id;
    });
    return { data: { id }, error: null };
  } catch (error) {
    return {
      data: null,
      error: transactionError(
        error,
        `Failed to create ${typedItemTables[type]}`,
        {
          companyId,
          readableId: item.id
        }
      )
    };
  }
}

/**
 * Updates a consumable; `id` is the item id (uuid) or the consumable's
 * readable id and the write is a full replace, so omitted optional fields are
 * cleared, but `active` is left as stored. `insertTypedItem` creates one.
 */
export async function upsertConsumable(
  client: SupabaseClient<Database>,
  consumable: ItemWrite<z.infer<typeof consumableValidator>> & {
    companyId: string;
    updatedBy: string;
    customFields?: NonNullable<Json>;
  }
) {
  const updated = await updateTypedItem(client, {
    id: consumable.id,
    companyId: consumable.companyId,
    updatedBy: consumable.updatedBy,
    type: "Consumable",
    item: {
      name: consumable.name,
      description: consumable.description,
      replenishmentSystem: consumable.replenishmentSystem,
      defaultMethodType: consumable.defaultMethodType,
      itemTrackingType: consumable.itemTrackingType,
      unitOfMeasureCode: consumable.unitOfMeasureCode
    },
    typed: { customFields: consumable.customFields }
  });
  if (updated.error) return updated;
  const itemId = updated.data.id;

  const pickMethod = await upsertItemDefaultPickMethod(client, {
    itemId,
    userId: consumable.updatedBy,
    storageUnitId: consumable.defaultStorageUnitId
  });
  if (pickMethod.error) return pickMethod;

  const shelfLife = await upsertItemShelfLife(client, {
    itemId,
    userId: consumable.updatedBy,
    companyId: consumable.companyId,
    mode: consumable.shelfLifeMode,
    days: consumable.shelfLifeDays,
    triggerProcessId: consumable.shelfLifeTriggerProcessId,
    triggerTiming: consumable.shelfLifeTriggerTiming,
    calculateFromBom: consumable.shelfLifeCalculateFromBom
  });
  if (shelfLife.error) return shelfLife;

  return updated;
}

/**
 * Best-effort match of extracted text to an existing item. Tries every
 * candidate string (e.g. an extracted part number AND description — the
 * classification doesn't matter) against the item's `readableId` then `name`,
 * case-insensitively; when nothing matches exactly, retries word-boundary
 * prefixes of each candidate against `readableId`. Returns the first item id
 * found, or null.
 *
 * Callers that also have a customer/supplier part mapping should try that
 * first; this covers the readableId/name half of the match.
 */
export async function matchItemIdByText(
  client: SupabaseClient<Database>,
  companyId: string,
  candidates: Array<string | null | undefined>
): Promise<string | null> {
  const seen = new Set<string>();
  const dedupe = (raw: string | null | undefined) => {
    const value = raw?.trim();
    if (!value) return null;
    const key = value.toLowerCase();
    if (seen.has(key)) return null;
    seen.add(key);
    return value;
  };

  // 1. Exact match against readableId or name.
  for (const raw of candidates) {
    const value = dedupe(raw);
    if (!value) continue;

    const byReadableId = await client
      .from("item")
      .select("id")
      .eq("companyId", companyId)
      .ilike("readableId", value)
      .limit(1);
    if (byReadableId.data?.[0]) return byReadableId.data[0].id;

    const byName = await client
      .from("item")
      .select("id")
      .eq("companyId", companyId)
      .ilike("name", value)
      .limit(1);
    if (byName.data?.[0]) return byName.data[0].id;
  }

  // 2. Extracted part numbers often carry suffixes the item id doesn't (file
  // extensions, revision notes) — e.g. "LAT pole cut 1 - take 2.ai" for item
  // "LAT POLE CUT 1". Retry progressively shorter word-boundary prefixes,
  // longest first so the most specific item wins, against readableId only
  // (names are free text and too likely to collide with a description
  // fragment).
  const prefixes: string[] = [];
  for (const raw of candidates) {
    const value = raw?.trim();
    if (!value) continue;

    const withoutExtension = dedupe(value.replace(/\.[a-z]{1,5}$/i, ""));
    if (withoutExtension) prefixes.push(withoutExtension);

    // Only phrase-like text also treats dashes as word boundaries
    // ("cut 2-take 2"); a compact part number ("ABC-100-02") stays whole so
    // we never map it to a shorter dashed sibling.
    const variants = [value];
    if (/\s/.test(value) && value.includes("-")) {
      variants.push(value.replace(/-/g, " - "));
    }

    const candidatePrefixes: string[] = [];
    for (const variant of variants) {
      const words = variant.split(/\s+/);
      for (let end = words.length - 1; end > 0; end--) {
        const prefix = dedupe(
          words
            .slice(0, end)
            .join(" ")
            .replace(/[\s\-–—_:;,.]+$/, "")
        );
        if (prefix && prefix.length >= 4) candidatePrefixes.push(prefix);
      }
    }
    candidatePrefixes.sort((a, b) => b.length - a.length);
    prefixes.push(...candidatePrefixes);
  }

  for (const value of prefixes) {
    const byReadableId = await client
      .from("item")
      .select("id")
      .eq("companyId", companyId)
      .ilike("readableId", value)
      .limit(1);
    if (byReadableId.data?.[0]) return byReadableId.data[0].id;
  }

  return null;
}

/**
 * Resolve extracted document line text to an item id: first through the
 * party's part mapping (customerPartToItem / supplierPart), then by exact
 * readableId/name match. Returns null when nothing matches directly.
 */
export async function resolveItemIdFromExtractedText(
  client: SupabaseClient<Database>,
  companyId: string,
  party:
    | { type: "customer"; id?: string | null }
    | { type: "supplier"; id?: string | null },
  candidates: Array<string | null | undefined>
): Promise<string | null> {
  if (party.id) {
    for (const raw of candidates) {
      const candidate = raw?.trim();
      if (!candidate) continue;

      if (party.type === "customer") {
        const { data: mapping } = await client
          .from("customerPartToItem")
          .select("itemId")
          .eq("companyId", companyId)
          .eq("customerId", party.id)
          .eq("customerPartId", candidate)
          .maybeSingle();
        if (mapping) return mapping.itemId;
      } else {
        const { data: supplierPart } = await client
          .from("supplierPart")
          .select("itemId")
          .eq("companyId", companyId)
          .eq("supplierId", party.id)
          .ilike("supplierPartId", candidate)
          .limit(1);
        if (supplierPart?.[0]) return supplierPart[0].itemId;
      }
    }
  }

  return matchItemIdByText(client, companyId, candidates);
}

/**
 * Creates a part (item row and part row) or updates one; on update `id` is the
 * item id (uuid) or the part's readable id and the write is a full replace, so
 * omitted optional fields are cleared, but `active` and an omitted `looseKit`
 * are left as stored.
 * `updatePart` is the operation. The create writes one row at a time, so a
 * late failure leaves the item behind: `createPart` creates through
 * `insertTypedItem` instead, in one transaction.
 */
export async function upsertPart(
  client: SupabaseClient<Database>,
  part:
    | (z.infer<typeof partValidator> & {
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (z.infer<typeof partValidator> & {
        companyId: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("createdBy" in part) {
    const itemInsert = await client
      .from("item")
      .insert({
        readableId: part.id,
        revision: part.revision ?? "0",
        name: part.name,
        description: part.description,
        type: "Part",
        replenishmentSystem: part.replenishmentSystem,
        defaultMethodType: part.defaultMethodType,
        itemTrackingType: part.itemTrackingType,
        unitOfMeasureCode: part.unitOfMeasureCode,
        looseKit: part.looseKit ?? false,
        active: true,
        modelUploadId: part.modelUploadId,
        companyId: part.companyId,
        createdBy: part.createdBy
      })
      .select("id")
      .single();
    if (itemInsert.error) return itemInsert;
    const itemId = itemInsert.data?.id;

    const [partInsert, itemCostUpdate] = await Promise.all([
      client.from("part").upsert({
        id: part.id,
        companyId: part.companyId,
        createdBy: part.createdBy,
        customFields: part.customFields ?? null
      }),
      client
        .from("itemCost")
        .update(
          sanitize({
            itemPostingGroupId: part.postingGroupId,
            unitCost:
              part.replenishmentSystem !== "Make" ? part.unitCost : undefined
          })
        )
        .eq("itemId", itemId)
        .eq("companyId", part.companyId)
    ]);

    if (partInsert.error) return partInsert;
    if (itemCostUpdate.error) {
      logger.error("Failed to update item cost", {
        error: itemCostUpdate.error
      });
    }

    if (part.replenishmentSystem !== "Buy") {
      const itemReplenishmentInsert = await client
        .from("itemReplenishment")
        .update({ lotSize: part.lotSize })
        .eq("itemId", itemId)
        .eq("companyId", part.companyId);

      if (itemReplenishmentInsert.error) return itemReplenishmentInsert;
    }

    if (itemId) {
      const pickMethod = await upsertItemDefaultPickMethod(client, {
        itemId,
        userId: part.createdBy,
        storageUnitId: part.defaultStorageUnitId
      });
      if (pickMethod.error) return pickMethod;

      const shelfLife = await upsertItemShelfLife(client, {
        itemId,
        userId: part.createdBy,
        companyId: part.companyId,
        mode: part.shelfLifeMode,
        days: part.shelfLifeDays,
        triggerProcessId: part.shelfLifeTriggerProcessId,
        triggerTiming: part.shelfLifeTriggerTiming,
        calculateFromBom: part.shelfLifeCalculateFromBom
      });
      if (shelfLife.error) return shelfLife;
    }

    const newPart = await client
      .from("parts")
      .select("id")
      .eq("readableId", part.id)
      .eq("companyId", part.companyId)
      .single();

    return newPart;
  }

  const updated = await updateTypedItem(client, {
    id: part.id,
    companyId: part.companyId,
    updatedBy: part.updatedBy,
    type: "Part",
    item: {
      name: part.name,
      description: part.description,
      replenishmentSystem: part.replenishmentSystem,
      defaultMethodType: part.defaultMethodType,
      itemTrackingType: part.itemTrackingType,
      unitOfMeasureCode: part.unitOfMeasureCode,
      // Left out, it stays as stored: `getPart` does not read it back.
      ...(part.looseKit !== undefined && { looseKit: part.looseKit })
    },
    typed: { customFields: part.customFields }
  });
  if (updated.error) return updated;
  const itemId = updated.data.id;

  const pickMethod = await upsertItemDefaultPickMethod(client, {
    itemId,
    userId: part.updatedBy,
    storageUnitId: part.defaultStorageUnitId
  });
  if (pickMethod.error) return pickMethod;

  const shelfLife = await upsertItemShelfLife(client, {
    itemId,
    userId: part.updatedBy,
    companyId: part.companyId,
    mode: part.shelfLifeMode,
    days: part.shelfLifeDays,
    triggerProcessId: part.shelfLifeTriggerProcessId,
    triggerTiming: part.shelfLifeTriggerTiming,
    calculateFromBom: part.shelfLifeCalculateFromBom
  });
  if (shelfLife.error) return shelfLife;

  return updated;
}

/**
 * Writes the item row's own fields. Never the readable id or the type: the
 * type row (`part`, `tool`, …) is keyed by the readable id, so changing either
 * here would orphan it. Refused when the item is not of `type`, or when
 * `readableId` differs from the item's (`setItemReadableId` changes it).
 */
export async function updateItem(
  client: SupabaseClient<Database>,
  item: ItemWrite<z.infer<typeof itemValidator>> & {
    companyId: string;
    type: Database["public"]["Enums"]["itemType"];
  }
) {
  // These are stored elsewhere (pickMethod, itemCost, itemShelfLife), not on
  // the item row.
  const {
    defaultStorageUnitId: _defaultStorageUnitId,
    postingGroupId: _postingGroupId,
    unitCost: _unitCost,
    shelfLifeMode: _shelfLifeMode,
    shelfLifeDays: _shelfLifeDays,
    shelfLifeTriggerProcessId: _shelfLifeTriggerProcessId,
    shelfLifeTriggerTiming: _shelfLifeTriggerTiming,
    shelfLifeCalculateFromBom: _shelfLifeCalculateFromBom,
    readableId,
    type,
    ...row
  } = item;

  const current = await client
    .from("item")
    .select("readableId")
    .eq("id", item.id)
    .eq("companyId", item.companyId)
    .eq("type", type)
    .maybeSingle();
  if (current.error) return current;
  if (!current.data) {
    return { data: null, error: ruleError(`${type} ${item.id} not found`) };
  }
  if (readableId !== undefined && readableId !== current.data.readableId) {
    return {
      data: null,
      error: ruleError(
        `updateItem does not change the readable id ${current.data.readableId}; use setItemReadableId`
      )
    };
  }

  return client
    .from("item")
    .update(sanitize(row))
    .eq("id", item.id)
    .eq("companyId", item.companyId)
    .select("id")
    .single();
}

export async function upsertItemCost(
  client: SupabaseClient<Database>,
  itemCost: z.infer<typeof itemCostValidator> & {
    updatedBy: string;
    customFields?: NonNullable<Json>;
  }
) {
  return client
    .from("itemCost")
    .update(sanitize(itemCost))
    .eq("itemId", itemCost.itemId);
}

/** A loader can race a save after reading an absent pick method. Never replace the winner. */
export function initializePickMethod(
  client: SupabaseClient<Database>,
  key: {
    itemId: string;
    locationId: string;
    companyId: string;
    createdBy: string;
  }
) {
  return client.from("pickMethod").upsert(key, {
    onConflict: "itemId,locationId",
    ignoreDuplicates: true
  });
}

export async function upsertPickMethod(
  client: SupabaseClient<Database>,
  pickMethod:
    | (z.infer<typeof pickMethodValidator> & {
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (z.infer<typeof pickMethodValidator> & {
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("createdBy" in pickMethod) {
    return client.from("pickMethod").upsert(pickMethod, {
      onConflict: "itemId,locationId"
    });
  }

  return client
    .from("pickMethod")
    .update(sanitize(pickMethod))
    .eq("itemId", pickMethod.itemId)
    .eq("locationId", pickMethod.locationId);
}

/** The row write only; `updateItemManufacturing` also re-plans the item. */
export async function upsertItemManufacturing(
  client: SupabaseClient<Database>,
  partManufacturing: z.infer<typeof itemManufacturingValidator> & {
    updatedBy: string;
    customFields?: NonNullable<Json>;
  }
) {
  return client
    .from("itemReplenishment")
    .update(sanitize(partManufacturing))
    .eq("itemId", partManufacturing.itemId);
}

/** The row write only; `updateItemPlanning` also checks the responsible employee and re-plans. */
export async function upsertItemPlanning(
  client: SupabaseClient<Database>,
  partPlanning:
    | {
        companyId: string;
        itemId: string;
        locationId: string;
        createdBy: string;
      }
    | (z.infer<typeof itemPlanningValidator> & {
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("createdBy" in partPlanning) {
    return client.from("itemPlanning").insert(partPlanning);
  }
  return client
    .from("itemPlanning")
    .update(sanitize(partPlanning))
    .eq("itemId", partPlanning.itemId)
    .eq("locationId", partPlanning.locationId);
}

export async function upsertItemPurchasing(
  client: SupabaseClient<Database>,
  itemPurchasing: z.infer<typeof itemPurchasingValidator> & {
    companyId: string;
    updatedBy: string;
  }
) {
  const { companyId, ...update } = itemPurchasing;

  // `purchasingUnitOfMeasureCode` and `conversionFactor` are a property of the
  // preferred supplier's supplierPart, not free-form input — the form submits
  // them only as (client-derived) hidden fields. Re-derive them server-side so
  // a forged submission can't persist a conversion factor that disagrees with
  // the supplier part (which drives PO quantities and costs). The
  // ("itemId","supplierId","companyId") unique constraint makes the lookup
  // single; `.single()` rejects a preferred supplier with no matching part.
  if (update.preferredSupplierId) {
    const supplierPart = await client
      .from("supplierPart")
      .select("supplierUnitOfMeasureCode, conversionFactor")
      .eq("companyId", companyId)
      .eq("itemId", update.itemId)
      .eq("supplierId", update.preferredSupplierId)
      .single();
    if (supplierPart.error) return supplierPart;
    update.purchasingUnitOfMeasureCode =
      supplierPart.data.supplierUnitOfMeasureCode ?? undefined;
    update.conversionFactor = supplierPart.data.conversionFactor ?? 1;
  } else {
    // No preferred supplier → identity conversion, no purchasing UoM override.
    update.purchasingUnitOfMeasureCode = undefined;
    update.conversionFactor = 1;
  }

  return client
    .from("itemReplenishment")
    .update(sanitize(update))
    .eq("itemId", update.itemId);
}

export const SUPERSESSION_CYCLE_CODE = "SUPERSESSION_CYCLE";

const SUPERSESSION_CHAIN_LIMIT = 10;

async function findSupersessionCycle(
  client: SupabaseClient<Database>,
  itemId: string,
  successorItemId: string,
  companyId: string
): Promise<
  | { kind: "ok" }
  | { kind: "cycle"; path: string[] }
  | { kind: "tooLong" }
  | { kind: "error"; error: PostgrestError }
> {
  const path = [itemId, successorItemId];
  const visited = new Set(path);
  let currentId = successorItemId;
  let closed = false;
  for (let hop = 0; hop < SUPERSESSION_CHAIN_LIMIT; hop++) {
    const link = await client
      .from("itemSupersession")
      .select("successorItemId")
      .eq("itemId", currentId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (link.error) return { kind: "error", error: link.error };
    const next = link.data?.successorItemId;
    if (!next) return { kind: "ok" };
    path.push(next);
    if (visited.has(next)) {
      closed = true;
      break;
    }
    visited.add(next);
    currentId = next;
  }
  if (!closed) return { kind: "tooLong" };

  const items = await client
    .from("item")
    .select("id, readableIdWithRevision")
    .in("id", Array.from(new Set(path)))
    .eq("companyId", companyId);
  if (items.error) return { kind: "error", error: items.error };
  const readable = new Map(
    (items.data ?? []).map((i) => [i.id, i.readableIdWithRevision ?? i.id])
  );
  return { kind: "cycle", path: path.map((id) => readable.get(id) ?? id) };
}

/** The building block of `setItemSupersession` and `addItemPredecessor`. */
export async function upsertItemSupersession(
  client: SupabaseClient<Database>,
  itemSupersession: z.infer<typeof itemSupersessionValidator> & {
    companyId: string;
    createdBy: string;
    updatedBy: string;
  }
) {
  const {
    itemId,
    companyId,
    createdBy,
    updatedBy,
    supersessionMode,
    successorItemId,
    discontinuationDate,
    successorEffectivityDate,
    conversionFactor,
    locationId,
    minimumReserveQuantity
  } = itemSupersession;

  // The minimum service-stock floor is per-location, so it lives on
  // itemPlanning rather than the global supersession record.
  if (locationId && minimumReserveQuantity !== undefined) {
    const reserveUpdate = await client
      .from("itemPlanning")
      .update({ minimumReserveQuantity, updatedBy })
      .eq("itemId", itemId)
      .eq("locationId", locationId)
      .eq("companyId", companyId);
    if (reserveUpdate.error) return reserveUpdate;
  }

  // No mode selected = no supersession; clear any existing config.
  if (!supersessionMode) {
    return client
      .from("itemSupersession")
      .delete()
      .eq("itemId", itemId)
      .eq("companyId", companyId);
  }

  const isNoStock = supersessionMode === "No Stock";

  if (!isNoStock && successorItemId) {
    const check = await findSupersessionCycle(
      client,
      itemId,
      successorItemId,
      companyId
    );
    if (check.kind === "error") return { data: null, error: check.error };
    if (check.kind === "tooLong") {
      return {
        data: null,
        error: {
          code: SUPERSESSION_CYCLE_CODE,
          message: `Supersession chains longer than ${SUPERSESSION_CHAIN_LIMIT} hops are not allowed`
        }
      };
    }
    if (check.kind === "cycle") {
      return {
        data: null,
        error: {
          code: SUPERSESSION_CYCLE_CODE,
          message: `This would create a supersession loop: ${check.path.join(" → ")}`
        }
      };
    }
  }

  const row = {
    supersessionMode,
    // No Stock has no successor (nothing takes over the demand).
    successorItemId: isNoStock ? null : (successorItemId ?? null),
    discontinuationDate: discontinuationDate ?? null,
    successorEffectivityDate: isNoStock
      ? null
      : (successorEffectivityDate ?? null),
    conversionFactor: isNoStock ? 1 : (conversionFactor ?? 1)
  };

  const existing = await client
    .from("itemSupersession")
    .select("itemId")
    .eq("itemId", itemId)
    .eq("companyId", companyId)
    .maybeSingle();

  if (existing.data) {
    return client
      .from("itemSupersession")
      .update({ ...row, updatedBy, updatedAt: datetime.timestamp() })
      .eq("itemId", itemId)
      .eq("companyId", companyId);
  }

  return client
    .from("itemSupersession")
    .insert({ ...row, itemId, companyId, createdBy });
}

export async function upsertItemPostingGroup(
  client: SupabaseClient<Database>,
  itemPostingGroup:
    | (Omit<z.infer<typeof itemPostingGroupValidator>, "id"> & {
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Omit<z.infer<typeof itemPostingGroupValidator>, "id"> & {
        id: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("createdBy" in itemPostingGroup) {
    return client
      .from("itemPostingGroup")
      .insert([itemPostingGroup])
      .select("*")
      .single();
  }
  return client
    .from("itemPostingGroup")
    .update(sanitize(itemPostingGroup))
    .eq("id", itemPostingGroup.id)
    .select("id")
    .single();
}

/** The row write only; `createSupplierPart` / `updateSupplierPart` also save the price breaks. */
export async function upsertSupplierPart(
  client: SupabaseClient<Database>,
  supplierPart:
    | (Omit<z.infer<typeof supplierPartValidator>, "id"> & {
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Omit<z.infer<typeof supplierPartValidator>, "id"> & {
        id: string;
        companyId: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("createdBy" in supplierPart) {
    return client
      .from("supplierPart")
      .insert([supplierPart])
      .select("id")
      .single();
  }
  return client
    .from("supplierPart")
    .update(sanitize(supplierPart))
    .eq("id", supplierPart.id)
    .eq("companyId", supplierPart.companyId)
    .select("id")
    .single();
}

export async function upsertItemCustomerPart(
  client: SupabaseClient<Database>,
  customerPart:
    | (Omit<z.infer<typeof customerPartValidator>, "id"> & {
        companyId: string;
      })
    | (Omit<z.infer<typeof customerPartValidator>, "id"> & {
        id: string;
      })
) {
  if ("id" in customerPart) {
    return client
      .from("customerPartToItem")
      .update(sanitize(customerPart))
      .eq("id", customerPart.id)
      .select("id")
      .single();
  }
  return client
    .from("customerPartToItem")
    .insert([customerPart])
    .select("id")
    .single();
}

export async function upsertItemUnitSalePrice(
  client: SupabaseClient<Database>,
  itemUnitSalePrice: Omit<
    z.infer<typeof itemUnitSalePriceValidator>,
    "laborWarrantyMonths" | "partsWarrantyMonths"
  > & {
    laborWarrantyMonths?: number | null;
    partsWarrantyMonths?: number | null;
    companyId: string;
    updatedBy: string;
    customFields?: NonNullable<Json>;
  }
) {
  const { companyId, laborWarrantyMonths, partsWarrantyMonths, ...rest } =
    itemUnitSalePrice;
  return client
    .from("itemUnitSalePrice")
    .update({
      ...sanitize(rest),
      ...("laborWarrantyMonths" in itemUnitSalePrice
        ? { laborWarrantyMonths: laborWarrantyMonths ?? null }
        : {}),
      ...("partsWarrantyMonths" in itemUnitSalePrice
        ? { partsWarrantyMonths: partsWarrantyMonths ?? null }
        : {})
    })
    .eq("itemId", itemUnitSalePrice.itemId)
    .eq("companyId", companyId);
}

/**
 * A new Draft version of a make method with `copyFromId`'s header, bill of
 * materials and bill of process. With `activate`, a Draft source while no
 * other version is Active is released first, so the new Draft never outranks
 * it: as any release, through `releaseLockedMakeMethod` (snapshot, label),
 * and a release request waiting on it is approved by it. Under an approval
 * rule on the item only an approver of the rule (`createdBy`) releases it, in
 * person; anyone else is refused before anything is written. The insert, the release
 * and the copy run in one transaction, or in the one `db` already is: a failed
 * copy leaves no empty version and no source released. Kysely bypasses RLS, so
 * the caller's client is checked for what the makeMethod policies ask; the
 * copy then runs as the system, since the method line policies ask for no
 * more than create on the item's page, while get-method's own gate asks for
 * production update.
 */
export async function createMakeMethodVersion(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: {
    copyFromId: string;
    version: number;
    /** Set a Draft source Active. An Active or Archived source is left alone. */
    activate?: boolean;
    /** The change notice the new Draft belongs to; else the source's. */
    changeOrderId?: string;
    /**
     * A person started this Draft: refuse it while the item has a Draft. A
     * writer that makes a Draft of its own (a change notice, Save Method, a
     * sync) leaves it unset.
     */
    oneDraft?: boolean;
    /** `ctx.inPerson`: a release an approval rule covers needs it. */
    inPerson?: boolean;
    companyId: string;
    createdBy: string;
  }
): Promise<
  | {
      data: {
        id: string;
        itemId: string;
        type: Database["public"]["Tables"]["item"]["Row"]["type"];
        /** The source's release, when `activate` released it. */
        released: {
          release: MethodRelease;
          /** The release request it approved, for its author to hear. */
          approvedRequest: { id: string; requestedBy: string } | null;
        } | null;
      };
      error: null;
    }
  | { data: null; error: WriteFailure | ServiceError }
> {
  const { copyFromId, version, companyId, createdBy } = args;

  const source = await client
    .from("makeMethod")
    .select(
      "itemId, status, version, customFields, tags, changeOrderId, ...item(type)"
    )
    .eq("id", copyFromId)
    .eq("companyId", companyId)
    .single();
  if (source.error) return { data: null, error: source.error };

  // The makeMethod policies ask for create on the page of the item's type to
  // insert, and update to set a version Active.
  const activate = args.activate === true && source.data.status === "Draft";
  const permitted = await requireItemPagePermission(
    client,
    companyId,
    [source.data.itemId],
    "create"
  );
  if (permitted.error) return { data: null, error: permitted.error };
  if (activate) {
    const canActivate = await requireItemPagePermission(
      client,
      companyId,
      [source.data.itemId],
      "update"
    );
    if (canActivate.error) return { data: null, error: canActivate.error };
    const refused = await sourceReleaseRefusal(db, {
      makeMethodId: copyFromId,
      itemId: source.data.itemId,
      version: source.data.version,
      companyId,
      userId: createdBy,
      inPerson: args.inPerson === true
    });
    if (refused) return { data: null, error: refused };
  }

  const created = await Result.tryPromise({
    try: () =>
      withTransaction(db, async (trx) => {
        // Read under the lock an activation takes: the source goes Active only
        // while it is a Draft and no other version of the item is Active.
        const versions =
          activate || args.oneDraft
            ? await sharedPostings.lockItemMakeMethods(trx, {
                itemIds: [source.data.itemId],
                companyId
              })
            : [];
        const setActive =
          activate &&
          versions.some(
            (method) => method.id === copyFromId && method.status === "Draft"
          ) &&
          !versions.some((method) => method.status === "Active");
        // A source set Active meanwhile, or archived behind a newer Active, is
        // not outranked by the new Draft either: nothing to release.
        const released = setActive
          ? {
              release: await sharedPostings.releaseLockedMakeMethod(trx, {
                makeMethodId: copyFromId,
                versions,
                companyId,
                userId: createdBy
              }),
              // The version is released: a request waiting on it is decided by it.
              approvedRequest: await closeMethodRelease(trx, {
                makeMethodId: copyFromId,
                to: "Approved",
                userId: createdBy,
                companyId
              })
            }
          : null;

        const refusal = newDraftRefusal(versions, {
          oneDraft: args.oneDraft === true,
          // A source this call released is no longer a Draft.
          releasedId: setActive ? copyFromId : null
        });
        if (refusal) throw new RuleError({ message: refusal });

        const draft = await trx
          .insertInto("makeMethod")
          .values({
            itemId: source.data.itemId,
            customFields: toJson(source.data.customFields),
            tags: source.data.tags,
            changeOrderId: args.changeOrderId ?? source.data.changeOrderId,
            status: "Draft",
            version,
            companyId,
            createdBy
          })
          .returning("id")
          .executeTakeFirstOrThrow();

        const copy = await copyMakeMethod(getCarbonServiceRole(), trx, {
          sourceId: copyFromId,
          targetId: draft.id,
          billOfMaterial: true,
          billOfProcess: true,
          parameters: true,
          tools: true,
          steps: true,
          workInstructions: true,
          companyId,
          userId: createdBy
        });
        if (copy.error) throw copy.error;

        return { id: draft.id, released };
      }),
    catch: (error) => error
  });
  if (created.isErr()) {
    const { error } = created;
    // The copy's refusal, with the status its category is read from.
    if (isServiceError(error)) return { data: null, error };
    // A taken version number is the caller's to retry.
    if (classify(error)?.kind !== "duplicate") {
      logger.error("Failed to create make method version", {
        companyId,
        copyFromId,
        version,
        error
      });
    }
    return { data: null, error: writeError(error) };
  }

  return {
    data: {
      id: created.value.id,
      itemId: source.data.itemId,
      type: source.data.type,
      released: created.value.released
    },
    error: null
  };
}

/**
 * Deletes a Draft with its operations, parts and saved changes.
 * Lines of other methods that pull it as a sub-assembly are pointed at
 * `fallbackId`: the item's Active version, else its newest other one.
 * @throws NotFoundError when the version is not the company's.
 * @throws RuleError when it is not a Draft, a change notice owns it, a
 * release request waits on it, or it is the item's only version.
 */
export async function discardMethodVersion(
  db: Kysely<KyselyDatabase>,
  args: { makeMethodId: string; companyId: string; userId: string }
): Promise<{ id: string; fallbackId: string }> {
  const { makeMethodId, companyId, userId } = args;
  return withTransaction(db, async (trx) => {
    const versions = await lockVersionsOf(trx, makeMethodId, companyId);
    const draft = versions.find((version) => version.id === makeMethodId);
    const refuse = (message: string) => new RuleError({ message });
    if (draft?.status !== "Draft") {
      throw refuse(
        "Only a draft can be discarded. A released version is kept."
      );
    }
    if (draft.changeOrderId) {
      throw refuse(
        "A change notice owns this draft. Remove it from the notice to discard it."
      );
    }
    const others = versions.filter((version) => version.id !== makeMethodId);
    const fallback =
      others.find((version) => version.status === "Active") ??
      others.toSorted((a, b) => Number(b.version) - Number(a.version))[0];
    if (!fallback) {
      throw refuse(
        "This is the item's only method, so it cannot be discarded."
      );
    }
    const pending = await pendingMethodReleases(trx, [makeMethodId], companyId);
    if (pending.length > 0) {
      throw refuse(
        "A release request is waiting on this draft. Withdraw it before discarding the draft."
      );
    }

    // Before the delete, which would take these lines with it.
    const parents = await trx
      .selectFrom("methodMaterial")
      .select("makeMethodId")
      .distinct()
      .where("materialMakeMethodId", "=", makeMethodId)
      .where("makeMethodId", "!=", makeMethodId)
      .where("companyId", "=", companyId)
      .execute();
    if (parents.length > 0) {
      // Stamp first: a commit locks the method before its rows.
      await stampMakeMethods(
        trx,
        parents.map((parent) => parent.makeMethodId),
        {
          source: "Sync",
          message: "Updated when the component's draft was discarded",
          summary: { op: "sync", source: "discard", makeMethodId },
          userId,
          companyId
        }
      );
      await trx
        .updateTable("methodMaterial")
        .set({ materialMakeMethodId: fallback.id })
        .where("materialMakeMethodId", "=", makeMethodId)
        .where("makeMethodId", "!=", makeMethodId)
        .where("companyId", "=", companyId)
        .execute();
    }

    // A part on the draft may be restricted by its own item's delete rule.
    // deleted with its method
    await trx
      .deleteFrom("methodMaterial")
      .where("makeMethodId", "=", makeMethodId)
      .where("companyId", "=", companyId)
      .execute();
    const deleted = await trx
      .deleteFrom("makeMethod")
      .where("id", "=", makeMethodId)
      .where("companyId", "=", companyId)
      .where("status", "=", "Draft")
      .returning("id")
      .execute();
    if (deleted.length === 0)
      throw refuse("That version is no longer a draft.");
    return { id: makeMethodId, fallbackId: fallback.id };
  });
}

/** Every version of the item `makeMethodId` belongs to, under the activation lock. */
async function lockVersionsOf(
  trx: Kysely<KyselyDatabase>,
  makeMethodId: string,
  companyId: string
) {
  const method = await trx
    .selectFrom("makeMethod")
    .select("itemId")
    .where("id", "=", makeMethodId)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (!method) {
    throw new NotFoundError({ message: "That version no longer exists." });
  }
  return sharedPostings.lockItemMakeMethods(trx, {
    itemIds: [method.itemId],
    companyId
  });
}

/**
 * Why `userId` may not release a Draft version on the way to a new one, or
 * null. Under an approval rule on the item, only an approver of the rule, in
 * person, releases a version (`activateMethodVersion`); no rule, or another version
 * already Active (nothing is released), and anyone may.
 */
async function sourceReleaseRefusal(
  db: Kysely<KyselyDatabase>,
  input: {
    makeMethodId: string;
    itemId: string;
    version: number;
    companyId: string;
    userId: string;
    inPerson: boolean;
  }
): Promise<ServiceError | null> {
  const { makeMethodId, itemId, companyId, userId } = input;
  const active = await db
    .selectFrom("makeMethod")
    .select("id")
    .where("itemId", "=", itemId)
    .where("companyId", "=", companyId)
    .where("status", "=", "Active")
    .executeTakeFirst();
  if (active) return null;
  const system = getCarbonServiceRole();
  const covered = await methodReleaseRule(system, db, makeMethodId, companyId);
  if (
    !covered ||
    (input.inPerson &&
      (await canApproveMethodChanges(system, companyId, itemId, userId)))
  ) {
    return null;
  }
  return new ForbiddenError({
    message: `Release v${input.version} before you start a new version: request its release, or ask an approver.`
  });
}

/**
 * On BoM material add, seed `methodMaterial.storageUnitIds` with every
 * (locationId -> defaultStorageUnitId) pair configured for the child item
 * in "pickMethod". Values set by the caller win so downstream BoMs
 * constructed with explicit picks are untouched.
 *
 * The JSONB is modelled as Record<locationId, storageUnitId>. Reading all
 * pickMethods (rather than a single "default") matches Carbon's model
 * where an item can be stocked across multiple locations, each with its
 * own preferred bin.
 */
/**
 * Coerce whatever a caller supplied for `storageUnitIds` into the
 * location → storageUnitId map the column stores. The web form pre-parses its
 * JSON string through `methodMaterialValidator`, but the MCP/API dispatch path
 * bypasses that validator and hands the service the raw value, so normalize
 * defensively here too: an object map is kept (string values only), a JSON
 * string is parsed, and null/undefined/anything-else collapses to `{}`. A bare
 * string used to be spread character-by-character into the JSONB column
 * (`"false"` → `{"0":"f","1":"a",…}`) — this is where that is stopped.
 */
function normalizeStorageUnitIds(value: unknown): Record<string, string> {
  const fromObject = (obj: Record<string, unknown>): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [key, v] of Object.entries(obj)) {
      if (typeof v === "string") out[key] = v;
    }
    return out;
  };

  if (value == null) return {};
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? fromObject(parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  if (typeof value === "object" && !Array.isArray(value)) {
    return fromObject(value as Record<string, unknown>);
  }
  return {};
}

async function resolveMethodMaterialStorageUnitIds(
  client: SupabaseClient<Database>,
  args: {
    itemId?: string | null;
    companyId: string;
    current?: Record<string, string>;
  }
): Promise<Record<string, string>> {
  const current = { ...(args.current ?? {}) };
  if (!args.itemId) return current;

  // A non-nettable (quarantine) default is not seeded: the line would then
  // name it, and jobs would consume quarantined stock as named.
  const pickMethods = await client
    .from("pickMethod")
    .select(
      "locationId, defaultStorageUnitId, storageUnit!inner(effectiveNettable)"
    )
    .eq("itemId", args.itemId)
    .eq("companyId", args.companyId)
    .eq("storageUnit.effectiveNettable", true);

  for (const row of pickMethods.data ?? []) {
    if (
      row.locationId &&
      row.defaultStorageUnitId &&
      !current[row.locationId]
    ) {
      current[row.locationId] = row.defaultStorageUnitId;
    }
  }

  return current;
}

type MaterialPropertyPlan = {
  next: MaterialPropertyValues;
  changed: Partial<MaterialPropertyValues>;
  generated: { readableId: string; name: string } | null;
};

async function materialIdsAreGenerated(
  client: SupabaseClient<Database>,
  companyId: string
): Promise<
  { data: boolean; error: null } | { data: null; error: WriteFailure }
> {
  const settings = await client
    .from("companySettings")
    .select("materialGeneratedIds")
    .eq("id", companyId)
    .single();
  if (settings.error) return { data: null, error: settings.error };
  return { data: settings.data.materialGeneratedIds === true, error: null };
}

async function getMaterialPropertyValues(
  client: SupabaseClient<Database>,
  readableId: string,
  companyId: string
): Promise<
  | { data: MaterialPropertyValues; error: null }
  | { data: null; error: WriteFailure }
> {
  const material = await client
    .from("material")
    .select(
      "materialSubstanceId, materialFormId, materialTypeId, finishId, gradeId, dimensionId"
    )
    .eq("id", readableId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (material.error) return { data: null, error: material.error };
  if (!material.data) {
    return { data: null, error: ruleError(`Material ${readableId} not found`) };
  }
  return { data: material.data, error: null };
}

async function getMaterialPropertyLookups(
  client: SupabaseClient<Database>,
  companyId: string,
  values: MaterialPropertyValues
): Promise<
  | { data: MaterialPropertyLookups; error: null }
  | { data: null; error: WriteFailure }
> {
  const visible = `companyId.eq.${companyId},companyId.is.null`;
  const none = { data: null, error: null };
  const [substance, form, type, finish, grade, dimension] = await Promise.all([
    values.materialSubstanceId
      ? client
          .from("materialSubstance")
          .select("name, code")
          .eq("id", values.materialSubstanceId)
          .or(visible)
          .maybeSingle()
      : none,
    values.materialFormId
      ? client
          .from("materialForm")
          .select("name, code")
          .eq("id", values.materialFormId)
          .or(visible)
          .maybeSingle()
      : none,
    values.materialTypeId
      ? client
          .from("materialType")
          .select("name, code, materialSubstanceId, materialFormId")
          .eq("id", values.materialTypeId)
          .or(visible)
          .maybeSingle()
      : none,
    values.finishId
      ? client
          .from("materialFinish")
          .select("name, materialSubstanceId")
          .eq("id", values.finishId)
          .or(visible)
          .maybeSingle()
      : none,
    values.gradeId
      ? client
          .from("materialGrade")
          .select("name, materialSubstanceId")
          .eq("id", values.gradeId)
          .or(visible)
          .maybeSingle()
      : none,
    values.dimensionId
      ? client
          .from("materialDimension")
          .select("name, materialFormId")
          .eq("id", values.dimensionId)
          .or(visible)
          .maybeSingle()
      : none
  ]);

  const error = [substance, form, type, finish, grade, dimension].find(
    (result) => result.error
  )?.error;
  if (error) return { data: null, error };

  return {
    data: {
      substance: substance.data,
      form: form.data,
      type: type.data,
      finish: finish.data,
      grade: grade.data,
      dimension: dimension.data
    },
    error: null
  };
}

async function planMaterialPropertyChanges(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    current: MaterialPropertyValues;
    changes: Partial<MaterialPropertyValues>;
    generatedIds: boolean;
  }
): Promise<
  | { data: MaterialPropertyPlan; error: null }
  | { data: null; error: WriteFailure }
> {
  const { next, changed } = resolveMaterialProperties(
    args.current,
    args.changes
  );
  if (Object.keys(changed).length === 0) {
    return { data: { next, changed, generated: null }, error: null };
  }
  if (args.generatedIds && clearsSubstanceOrShape(args.current, next)) {
    return { data: null, error: ruleError(generatedIdsNeedSubstanceAndShape) };
  }

  const lookups = await getMaterialPropertyLookups(
    client,
    args.companyId,
    next
  );
  if (lookups.error) return { data: null, error: lookups.error };

  const invalid = checkMaterialProperties(args.current, next, lookups.data);
  if (invalid) return { data: null, error: ruleError(invalid) };

  return {
    data: {
      next,
      changed,
      generated: args.generatedIds
        ? generateMaterialIdentity(next, lookups.data)
        : null
    },
    error: null
  };
}

/** What a new material is created with: its properties, and the readable id
 *  and name derived from them when the company generates material IDs (null
 *  when IDs are typed). */
export type NewMaterialPlan = {
  generated: { readableId: string; name: string } | null;
  properties: MaterialPropertyValues;
};

/**
 * Plans a new material from the properties sent, checked as the properties
 * panel checks them. With generated material IDs the readable id and name are
 * derived from them; without a substance and a shape that is refused.
 */
export async function planNewMaterial(
  client: SupabaseClient<Database>,
  material: { companyId: string } & Partial<
    Record<MaterialPropertyField, string | null>
  >
): Promise<
  { data: NewMaterialPlan; error: null } | { data: null; error: WriteFailure }
> {
  const generatedIds = await materialIdsAreGenerated(
    client,
    material.companyId
  );
  if (generatedIds.error) return { data: null, error: generatedIds.error };

  const plan = await planMaterialPropertyChanges(client, {
    companyId: material.companyId,
    current: noMaterialProperties,
    changes: sentMaterialProperties(material),
    generatedIds: generatedIds.data
  });
  if (plan.error) return plan;
  if (generatedIds.data && !plan.data.generated) {
    return { data: null, error: ruleError(generatedIdsNeedSubstanceAndShape) };
  }
  return {
    data: { generated: plan.data.generated, properties: plan.data.next },
    error: null
  };
}

/**
 * Serializes the creates of one material ID in a company, so each decides
 * under it whether the ID is free. Two creates of a new ID with different
 * sizes would both find it free, both add revisions and share one material
 * row. Transaction-scoped: released at commit.
 */
export async function lockMaterialReadableId(
  trx: KyselyTx,
  companyId: string,
  readableId: string
): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`material-id:${companyId}:${readableId}`}, 0))`.execute(
    trx
  );
}

/**
 * {@link lockMaterialReadableId} for several IDs, in sorted order, so two
 * transactions that lock the same IDs never wait on each other in a cycle.
 * A rename locks its old and new ID, so it waits for a create of either and
 * for a new revision of the old one.
 */
export async function lockMaterialReadableIds(
  trx: KyselyTx,
  companyId: string,
  readableIds: string[]
): Promise<void> {
  for (const readableId of [...new Set(readableIds)].sort()) {
    await lockMaterialReadableId(trx, companyId, readableId);
  }
}

// Kysely bypasses RLS, so the caller's client must be able to update the
// material row first. Its policy (Materials Edit) also covers the material's
// item and itemCost rows.
async function requireMaterialUpdatable(
  client: SupabaseClient<Database>,
  args: { readableId: string; companyId: string; updatedBy: string }
): Promise<{ error: WriteFailure | null }> {
  const probe = await client
    .from("material")
    .update({ updatedBy: args.updatedBy, updatedAt: datetime.timestamp() })
    .eq("id", args.readableId)
    .eq("companyId", args.companyId)
    .select("id")
    .single();
  return { error: probe.error };
}

async function writeMaterialIdentity(
  trx: KyselyTx,
  args: {
    readableId: string;
    newReadableId?: string;
    name?: string;
    companyId: string;
    updatedBy: string;
    changes: Partial<MaterialPropertyValues>;
  }
): Promise<string> {
  const { readableId, companyId, updatedBy, changes } = args;
  const newReadableId = args.newReadableId ?? readableId;
  const renamed = newReadableId !== readableId;
  if (!newReadableId) {
    throw new ThrownRefusal("Material ID cannot be empty");
  }
  if (!renamed && args.name === undefined && !Object.keys(changes).length) {
    return readableId;
  }

  const updatedAt = datetime.timestamp();
  if (renamed) {
    // A create of either ID, and a new revision of the old one, take these
    // locks before their own check.
    await lockMaterialReadableIds(trx, companyId, [readableId, newReadableId]);
    const taken = await trx
      .selectFrom("item")
      .select("id")
      .where("readableId", "=", newReadableId)
      .where("companyId", "=", companyId)
      .where("type", "=", "Material")
      .executeTakeFirst();
    if (taken) {
      throw new ThrownRefusal(`Material ${newReadableId} already exists`);
    }
  }

  const material = await trx
    .updateTable("material")
    .set({ ...changes, id: newReadableId, updatedBy, updatedAt })
    .where("id", "=", readableId)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (Number(material.numUpdatedRows) !== 1) {
    throw new ThrownRefusal(`Material ${readableId} not found`);
  }

  if (renamed || args.name !== undefined) {
    await trx
      .updateTable("item")
      .set({
        readableId: newReadableId,
        ...(args.name !== undefined ? { name: args.name } : {}),
        updatedBy,
        updatedAt
      })
      .where("readableId", "=", readableId)
      .where("companyId", "=", companyId)
      .where("type", "=", "Material")
      .execute();
  }
  return newReadableId;
}

/** Refused while the material is open in a change notice, as New Revision is. */
async function getNewMaterialSizes(
  client: SupabaseClient<Database>,
  args: {
    itemId: string;
    readableId: string;
    companyId: string;
    sizes: string[];
  }
): Promise<
  { data: string[]; error: null } | { data: null; error: WriteFailure }
> {
  const existing = await client
    .from("item")
    .select("revision")
    .eq("readableId", args.readableId)
    .eq("companyId", args.companyId)
    .eq("type", "Material");
  if (existing.error) return { data: null, error: existing.error };

  const revisions = new Set(
    pluckUnique(existing.data, (item) => item.revision)
  );
  const sizes = [...new Set(args.sizes)].filter(
    (size) => size && !revisions.has(size)
  );
  if (sizes.length === 0) return { data: [], error: null };

  const open = await findChangeNoticesForItem(client, {
    itemId: args.itemId,
    companyId: args.companyId,
    statuses: changeNoticeOpenStatuses
  });
  if (open.error) {
    return {
      data: null,
      error: { message: "Could not check open change notices for this item" }
    };
  }
  if (open.data.length > 0) {
    const ids = open.data.map((co) => co.changeOrderId).join(", ");
    return {
      data: null,
      error: ruleError(
        `This item is open in change notice ${ids}. Release it to create new revisions.`
      )
    };
  }
  return { data: sizes, error: null };
}

/**
 * Updates a material by item id or readable id; it keeps any optional field
 * it leaves out, and `sizes` adds a revision per new size. Property changes
 * follow updateMaterialProperties: dependents reset, picks are checked against
 * their substance and shape, and with generated material IDs on the readable
 * id and name are derived from the properties. There it refuses a
 * `readableId` or a derived `name` it would not write
 * (`generatedMaterialUpdateRefusal`); a call that changes no property writes a
 * sent `name` to the item, as the properties panel does. `readableId` renames
 * the material when IDs are typed by hand. An item group must be the
 * company's. The material, item, item cost, pick method and shelf life writes
 * land together or not at all; new sizes are added after them.
 */
export async function updateMaterial(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  material: Omit<ItemWrite<z.infer<typeof materialValidator>>, "name"> & {
    name?: string;
    companyId: string;
    updatedBy: string;
    customFields?: NonNullable<Json>;
  }
) {
  const generatedIds = await materialIdsAreGenerated(
    client,
    material.companyId
  );
  if (generatedIds.error) return generatedIds;

  const { companyId, updatedBy } = material;
  const item = await resolveTypedItemRevision(client, {
    id: material.id,
    companyId,
    type: "Material"
  });
  if (item.error) return item;
  const itemId = item.data.id;
  let readableId = item.data.readableId;

  // Everything that can be refused is checked before the first write.
  const current = await getMaterialPropertyValues(
    client,
    readableId,
    companyId
  );
  if (current.error) return current;

  const plan = await planMaterialPropertyChanges(client, {
    companyId,
    current: current.data,
    changes: sentMaterialProperties(material),
    generatedIds: generatedIds.data
  });
  if (plan.error) return plan;

  if (generatedIds.data) {
    const refusal = generatedMaterialUpdateRefusal(
      readableId,
      plan.data.generated,
      material
    );
    if (refusal) return { data: null, error: ruleError(refusal) };
  }

  let newSizes: string[] = [];
  if (material.sizes?.length) {
    const sizes = await getNewMaterialSizes(client, {
      itemId,
      readableId,
      companyId,
      sizes: material.sizes
    });
    if (sizes.error) return sizes;
    newSizes = sizes.data;
  }

  const itemUpdate = sentFields(
    material,
    materialItemUpdateFields(plan.data.generated !== null)
  );

  const permitted = await requireMaterialUpdatable(client, {
    readableId,
    companyId,
    updatedBy
  });
  if (permitted.error) return { data: null, error: permitted.error };

  const updatedAt = datetime.timestamp();
  const writes = { itemIds: [itemId], companyId, userId: updatedBy, updatedAt };
  try {
    readableId = await db.transaction().execute(async (trx) => {
      await writeItemCost(trx, {
        ...writes,
        label: itemId,
        cost: materialCostFields(material, { clearsEmptyGroup: true })
      });
      const saved = await writeMaterialIdentity(trx, {
        readableId,
        newReadableId: generatedIds.data
          ? plan.data.generated?.readableId
          : material.readableId || undefined,
        name: plan.data.generated?.name,
        companyId,
        updatedBy,
        changes: plan.data.changed
      });

      await trx
        .updateTable("item")
        .set({
          ...itemUpdate,
          name: itemUpdate.name ?? undefined,
          updatedBy,
          updatedAt
        })
        .where("id", "=", itemId)
        .where("companyId", "=", companyId)
        .execute();

      if ("customFields" in material) {
        await trx
          .updateTable("material")
          .set({ customFields: material.customFields ?? null, updatedAt })
          .where("id", "=", saved)
          .where("companyId", "=", companyId)
          .execute();
      }

      await writeItemDefaultPickMethod(trx, {
        ...writes,
        storageUnitId: material.defaultStorageUnitId
      });
      await writeItemShelfLife(trx, {
        ...writes,
        shelfLife: shelfLifeSetupOf(material)
      });
      return saved;
    });
  } catch (error) {
    return {
      data: null,
      error: transactionError(error, "Failed to update material", {
        companyId,
        itemId
      })
    };
  }

  if (newSizes.length > 0) {
    const source = await getItem(client, itemId);
    if (source.error) return source;
    for (const size of newSizes) {
      const revision = await createRevision(client, db, {
        item: source.data,
        revision: size,
        createdBy: updatedBy
      });
      if (revision.error) return revision;
    }
  }

  return client
    .from("item")
    .select("id, readableId, readableIdWithRevision, revision, name")
    .eq("id", itemId)
    .single();
}

/**
 * Creates a material under the readable id and name of `plan` (from
 * {@link planNewMaterial}), with one revision per distinct size in `sizes`: a
 * repeated or empty size is ignored, and no size makes the initial revision.
 * An ID another material has is refused, and so is an item group of another
 * company. The item revisions, their item cost, the material row, the pick
 * method and the shelf life are written in one transaction: a refused setup
 * rolls the whole create back and leaves the ID free for a corrected call.
 * Returns the id of the revision the `materials` view shows, read in that
 * transaction.
 */
export async function insertMaterial(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  material: Omit<
    ItemWrite<z.infer<typeof materialValidator>>,
    "id" | "name"
  > & {
    id?: string;
    name?: string;
    companyId: string;
    createdBy: string;
    customFields?: NonNullable<Json>;
    sizes?: string[];
  },
  plan: {
    readableId: string;
    name: string;
    properties: MaterialPropertyValues;
  }
): Promise<{
  data: { id: string } | null;
  error: WriteFailure | null;
}> {
  const { companyId, createdBy } = material;
  const { readableId, name } = plan;

  // Kysely bypasses RLS: the item INSERT policy asks for create on the page
  // of the item's type. The pick method and shelf life rows ask for the same.
  const permitted = await requireCompanyPermission(
    client,
    companyId,
    `${ITEM_TYPE_PAGES.Material}_create`
  );
  if (permitted.error) return { data: null, error: permitted.error };

  try {
    const id = await db.transaction().execute(async (trx) => {
      // An existing ID would take the new item rows as extra revisions and
      // overwrite its material row; sizes on an update add revisions instead.
      await lockMaterialReadableId(trx, companyId, readableId);
      const taken = await trx
        .selectFrom("item")
        .select("id")
        .where("readableId", "=", readableId)
        .where("companyId", "=", companyId)
        .where("type", "=", "Material")
        .executeTakeFirst();
      if (taken) {
        throw new ThrownRefusal(`Material ${readableId} already exists`);
      }

      const items = await trx
        .insertInto("item")
        .values(
          newMaterialRevisions(material.sizes).map((revision) => ({
            readableId,
            name,
            description: material.description,
            mpn: material.mpn,
            type: "Material" as const,
            replenishmentSystem: material.replenishmentSystem,
            defaultMethodType: material.defaultMethodType,
            itemTrackingType: material.itemTrackingType,
            unitOfMeasureCode: material.unitOfMeasureCode,
            active: true,
            revision,
            companyId,
            createdBy
          }))
        )
        .returning("id")
        .execute();
      const writes = {
        itemIds: items.map((item) => item.id),
        companyId,
        userId: createdBy,
        updatedAt: datetime.timestamp()
      };

      await writeItemCost(trx, {
        ...writes,
        label: readableId,
        cost: materialCostFields(material, { clearsEmptyGroup: false })
      });

      // A row left by the material's deleted items is taken over, as the
      // upsert before this did.
      const properties = {
        ...plan.properties,
        createdBy,
        customFields: toJson(material.customFields ?? null)
      };
      await trx
        .insertInto("material")
        .values({ id: readableId, companyId, ...properties })
        .onConflict((oc) =>
          oc.columns(["id", "companyId"]).doUpdateSet(properties)
        )
        .execute();

      await writeItemDefaultPickMethod(trx, {
        ...writes,
        storageUnitId: material.defaultStorageUnitId
      });
      await writeItemShelfLife(trx, {
        ...writes,
        shelfLife: shelfLifeSetupOf(material)
      });

      // Read under the ID's lock, before a rename or another create of the
      // ID can commit: the revision the material list opens.
      const shown = await trx
        .selectFrom("materials")
        .select("id")
        .where("readableId", "=", readableId)
        .where("companyId", "=", companyId)
        .where("id", "in", writes.itemIds)
        .executeTakeFirst();
      if (!shown?.id) {
        throw new Error(`Material ${readableId} is missing after its insert`);
      }
      return shown.id;
    });
    return { data: { id }, error: null };
  } catch (error) {
    return {
      data: null,
      error: transactionError(error, "Failed to create material", {
        companyId,
        readableId
      })
    };
  }
}

/**
 * Changes a material's substance, shape, type, finish, grade or dimension by
 * item id or readable id, as the item properties panel does. Omitted
 * properties keep their value; null or an empty string clears one. A new
 * substance clears finish, grade and type, and a new shape clears dimension
 * and type, unless the same call sets them. Grade and finish must belong to
 * the substance, dimension to the shape, and type to both. With generated
 * material IDs on, every revision's readable id and name are regenerated once
 * the material has a substance and a shape.
 */
export async function updateMaterialProperties(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  material: {
    id: string;
    companyId: string;
    updatedBy: string;
    materialSubstanceId?: string | null;
    materialFormId?: string | null;
    materialTypeId?: string | null;
    finishId?: string | null;
    gradeId?: string | null;
    dimensionId?: string | null;
  }
) {
  const { companyId, updatedBy } = material;

  const item = await resolveTypedItem(client, {
    id: material.id,
    companyId,
    type: "Material"
  });
  if (item.error) return item;
  let readableId = item.data.readableId;

  const [current, generatedIds] = await Promise.all([
    getMaterialPropertyValues(client, readableId, companyId),
    materialIdsAreGenerated(client, companyId)
  ]);
  if (current.error) return current;
  if (generatedIds.error) return generatedIds;

  const plan = await planMaterialPropertyChanges(client, {
    companyId,
    current: current.data,
    changes: sentMaterialProperties(material),
    generatedIds: generatedIds.data
  });
  if (plan.error) return plan;

  if (Object.keys(plan.data.changed).length > 0) {
    const permitted = await requireMaterialUpdatable(client, {
      readableId,
      companyId,
      updatedBy
    });
    if (permitted.error) return { data: null, error: permitted.error };

    try {
      readableId = await db.transaction().execute((trx) =>
        writeMaterialIdentity(trx, {
          readableId,
          newReadableId: plan.data.generated?.readableId,
          name: plan.data.generated?.name,
          companyId,
          updatedBy,
          changes: plan.data.changed
        })
      );
    } catch (error) {
      return {
        data: null,
        error: transactionError(error, "Failed to change material properties", {
          companyId,
          readableId
        })
      };
    }
  }

  const row = await client
    .from("materials")
    .select("*")
    .eq("readableId", readableId)
    .eq("companyId", companyId)
    .single();
  if (row.error) return row;
  // The view names finish, grade, dimension and type but has no ids for them.
  return { data: { ...row.data, ...plan.data.next }, error: null };
}

/**
 * Creates a dimension (a named size) for a material shape, or updates the one
 * whose `id` is sent; a new dimension's id is generated.
 */
export async function upsertMaterialDimension(
  client: SupabaseClient<Database>,
  materialDimension:
    | (Omit<z.infer<typeof materialDimensionValidator>, "id"> & {
        companyId: string;
        isMetric: boolean;
      })
    | (Omit<z.infer<typeof materialDimensionValidator>, "id"> & {
        id: string;
        companyId?: string;
      })
) {
  if ("id" in materialDimension) {
    // companyId narrows the match; it must never move the row.
    const { id, companyId, ...update } = materialDimension;
    let query = client
      .from("materialDimension")
      .update(sanitize(update))
      .eq("id", id);
    if (companyId) query = query.eq("companyId", companyId);
    return query.select("id").single();
  }

  return client
    .from("materialDimension")
    .insert([materialDimension])
    .select("*")
    .single();
}

/**
 * Creates a finish for a material substance, or updates the one whose `id` is
 * sent; a new finish's id is generated.
 */
export async function upsertMaterialFinish(
  client: SupabaseClient<Database>,
  materialFinish:
    | (Omit<z.infer<typeof materialFinishValidator>, "id"> & {
        companyId: string;
      })
    | (Omit<z.infer<typeof materialFinishValidator>, "id"> & {
        id: string;
        companyId?: string;
      })
) {
  if ("id" in materialFinish) {
    // companyId narrows the match; it must never move the row.
    const { id, companyId, ...update } = materialFinish;
    let query = client
      .from("materialFinish")
      .update(sanitize(update))
      .eq("id", id);
    if (companyId) query = query.eq("companyId", companyId);
    return query.select("id").single();
  }
  return client
    .from("materialFinish")
    .insert([materialFinish])
    .select("*")
    .single();
}

export async function upsertMaterialForm(
  client: SupabaseClient<Database>,
  materialForm:
    | (Omit<z.infer<typeof materialFormValidator>, "id"> & {
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Omit<z.infer<typeof materialFormValidator>, "id"> & {
        id: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("createdBy" in materialForm) {
    return client
      .from("materialForm")
      .insert([materialForm])
      .select("*")
      .single();
  }
  return client
    .from("materialForm")
    .update(sanitize(materialForm))
    .eq("id", materialForm.id)
    .select("id")
    .single();
}

/**
 * Creates a grade for a material substance, or updates the one whose `id` is
 * sent; a new grade's id is generated.
 */
export async function upsertMaterialGrade(
  client: SupabaseClient<Database>,
  materialGrade:
    | (Omit<z.infer<typeof materialGradeValidator>, "id"> & {
        companyId: string;
      })
    | (Omit<z.infer<typeof materialGradeValidator>, "id"> & {
        id: string;
        companyId?: string;
      })
) {
  if ("id" in materialGrade) {
    // companyId narrows the match; it must never move the row.
    const { id, companyId, ...update } = materialGrade;
    let query = client
      .from("materialGrade")
      .update(sanitize(update))
      .eq("id", id);
    if (companyId) query = query.eq("companyId", companyId);
    return query.select("id").single();
  }
  return client
    .from("materialGrade")
    .insert([materialGrade])
    .select("*")
    .single();
}

export async function deleteMaterialType(
  client: SupabaseClient<Database>,
  id: string
) {
  return requireAffected(
    client.from("materialType").delete().eq("id", id).select("id")
  );
}

export const MATERIAL_TYPES_PAGING: Paging = { defaultSorts: [] };

export async function getMaterialTypes(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("materialTypes")
    .select("*", { count: listCount(args) })
    .or(`companyId.eq.${companyId},companyId.is.null`);

  if (args?.search) {
    query = query.or(
      buildSearchFilter(args.search, [
        "name",
        "substanceName",
        "formName",
        "id"
      ])
    );
  }

  query = setGenericQueryFilters(query, args ?? {}, MATERIAL_TYPES_PAGING);
  return query;
}

export async function getMaterialType(
  client: SupabaseClient<Database>,
  id: string
) {
  return client.from("materialType").select("*").eq("id", id).single();
}

export async function getMaterialTypeList(
  client: SupabaseClient<Database>,
  materialSubstanceId: string,
  materialFormId: string,
  companyId: string
) {
  return client
    .from("materialType")
    .select("*")
    .eq("materialSubstanceId", materialSubstanceId)
    .eq("materialFormId", materialFormId)
    .or(`companyId.eq.${companyId},companyId.is.null`);
}

/**
 * Creates a material type for a substance and shape pair, or updates the one
 * whose `id` is sent; a new type's id is generated.
 */
export async function upsertMaterialType(
  client: SupabaseClient<Database>,
  materialType:
    | (Omit<z.infer<typeof materialTypeValidator>, "id"> & {
        companyId: string;
      })
    | (Omit<z.infer<typeof materialTypeValidator>, "id"> & {
        id: string;
        companyId?: string;
      })
) {
  if ("id" in materialType) {
    // companyId narrows the match; it must never move the row.
    const { id, companyId, ...update } = materialType;
    let query = client
      .from("materialType")
      .update(sanitize(update))
      .eq("id", id);
    if (companyId) query = query.eq("companyId", companyId);
    return query.select("id").single();
  }
  return client
    .from("materialType")
    .insert([materialType])
    .select("*")
    .single();
}

export async function upsertMaterialSubstance(
  client: SupabaseClient<Database>,
  materialSubstance:
    | (Omit<z.infer<typeof materialSubstanceValidator>, "id"> & {
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Omit<z.infer<typeof materialSubstanceValidator>, "id"> & {
        id: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("createdBy" in materialSubstance) {
    return client
      .from("materialSubstance")
      .insert([materialSubstance])
      .select("*")
      .single();
  }
  return client
    .from("materialSubstance")
    .update(sanitize(materialSubstance))
    .eq("id", materialSubstance.id)
    .select("id")
    .single();
}

/**
 * Creates a service (item row and service row) or updates one. A service is
 * identified by its name: on create the readable id is `name`, and on update
 * a changed name renames the readable id with it (a name another service uses
 * is refused). On update `id` is the item id (uuid) or the
 * service's readable id and the write is a full replace, so omitted optional
 * fields are cleared, but `active` is left as stored.
 */
export async function upsertService(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  service:
    | (ItemWrite<z.infer<typeof serviceValidator>> & {
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (ItemWrite<z.infer<typeof serviceValidator>> & {
        companyId: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("createdBy" in service) {
    const readableId = service.name;
    const existing = await client
      .from("item")
      .select("id")
      .eq("readableId", readableId)
      .eq("type", "Service")
      .eq("companyId", service.companyId)
      .limit(1);
    if (existing.error) return existing;
    if (existing.data.length > 0) {
      return {
        data: null,
        error: ruleError(`A service named "${readableId}" already exists`)
      };
    }

    const itemInsert = await client
      .from("item")
      .insert({
        readableId,
        revision: service.revision || "0",
        name: service.name,
        description: service.description,
        type: "Service",
        replenishmentSystem: service.replenishmentSystem,
        defaultMethodType: service.defaultMethodType,
        // Services can never be shipped, received, or stocked
        itemTrackingType: "Non-Inventory",
        // A service is always counted in Each, whatever unit a caller sends.
        unitOfMeasureCode: EACH_UNIT_OF_MEASURE_CODE,
        active: true,
        companyId: service.companyId,
        createdBy: service.createdBy
      })
      .select("id")
      .single();
    if (itemInsert.error) return itemInsert;
    const itemId = itemInsert.data?.id;

    const [serviceInsert, itemCostUpdate] = await Promise.all([
      client.from("service").upsert({
        id: readableId,
        // Legacy column, no longer surfaced in the UI; the migration adds a
        // DB-level default of "External". Passed explicitly until the committed
        // (cloud-sourced) types pick up that default and make it optional.
        serviceType: "External",
        companyId: service.companyId,
        createdBy: service.createdBy,
        customFields: service.customFields ?? null
      }),
      client
        .from("itemCost")
        .update(
          sanitize({
            itemPostingGroupId: service.postingGroupId,
            unitCost: service.unitCost
          })
        )
        .eq("itemId", itemId)
    ]);

    if (serviceInsert.error) return serviceInsert;
    if (itemCostUpdate.error) return itemCostUpdate;

    const newService = await client
      .from("services")
      .select("*")
      .eq("readableId", readableId)
      .eq("companyId", service.companyId)
      .single();

    return newService;
  }

  if (!service.id) {
    return { data: null, error: ruleError("Service id is required") };
  }

  const updated = await updateTypedItem(client, {
    id: service.id,
    companyId: service.companyId,
    updatedBy: service.updatedBy,
    type: "Service",
    item: {
      description: service.description,
      replenishmentSystem: service.replenishmentSystem,
      defaultMethodType: service.defaultMethodType,
      itemTrackingType: "Non-Inventory",
      // A service is always counted in Each, whatever unit a caller sends.
      unitOfMeasureCode: EACH_UNIT_OF_MEASURE_CODE
    },
    typed: { customFields: service.customFields }
  });
  if (updated.error) return updated;

  // The name is the readable id, so it is written by the rename (after the
  // update above, which resolves `id` against the current readable id).
  const renamed = await updateServiceName(db, {
    itemId: updated.data.id,
    name: service.name,
    companyId: service.companyId,
    userId: service.updatedBy
  });
  if (renamed.error) return renamed;
  return {
    data: { id: updated.data.id, readableId: renamed.data.readableId },
    error: null
  };
}

/**
 * Renames a service. A service is identified by its name, so every revision's
 * readable id and the service row's id follow it; a name another service
 * already uses is refused.
 */
export async function updateServiceName(
  db: Kysely<KyselyDatabase>,
  args: { itemId: string; name: string; companyId: string; userId: string }
): Promise<
  | { data: { readableId: string }; error: null }
  | { data: null; error: { code: string; message: string } }
> {
  const name = args.name.trim();
  if (!name) {
    return { data: null, error: ruleError("Name is required") };
  }

  const updatedAt = datetime.timestamp();

  return db.transaction().execute(async (trx) => {
    const item = await trx
      .selectFrom("item")
      .select("readableId")
      .where("id", "=", args.itemId)
      .where("type", "=", "Service")
      .where("companyId", "=", args.companyId)
      .executeTakeFirst();
    if (!item) {
      return { data: null, error: ruleError("Service not found") };
    }

    if (item.readableId !== name) {
      const taken = await trx
        .selectFrom("item")
        .select("id")
        .where("readableId", "=", name)
        .where("type", "=", "Service")
        .where("companyId", "=", args.companyId)
        .executeTakeFirst();
      if (taken) {
        return {
          data: null,
          error: ruleError(`A service named "${name}" already exists`)
        };
      }

      await trx
        .updateTable("service")
        .set({ id: name, updatedBy: args.userId, updatedAt })
        .where("id", "=", item.readableId)
        .where("companyId", "=", args.companyId)
        .execute();
    }

    await trx
      .updateTable("item")
      .set({ readableId: name, name, updatedBy: args.userId, updatedAt })
      .where("readableId", "=", item.readableId)
      .where("type", "=", "Service")
      .where("companyId", "=", args.companyId)
      .execute();

    return { data: { readableId: name }, error: null };
  });
}

/**
 * Turns units of measure on or off. Each stays active: the database refuses
 * to change it, so it is left out of the update.
 */
export async function updateUnitsOfMeasureActive(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    ids: string[];
    active: boolean;
    updatedBy: string;
  }
) {
  return client
    .from("unitOfMeasure")
    .update({
      active: args.active,
      updatedBy: args.updatedBy,
      updatedAt: datetime.timestamp()
    })
    .in("id", args.ids)
    .eq("companyId", args.companyId)
    .neq("code", EACH_UNIT_OF_MEASURE_CODE)
    .select("id");
}

export function upsertUnitOfMeasure(
  client: DatabaseClient,
  unitOfMeasure:
    | (Omit<z.infer<typeof unitOfMeasureValidator>, "id" | "active"> & {
        active?: boolean;
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Omit<z.infer<typeof unitOfMeasureValidator>, "id" | "active"> & {
        active?: boolean;
        id: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("id" in unitOfMeasure) {
    return client
      .from("unitOfMeasure")
      .update(sanitize(unitOfMeasure))
      .eq("id", unitOfMeasure.id)
      .select("id")
      .single();
  }

  return client
    .from("unitOfMeasure")
    .insert([unitOfMeasure])
    .select("id")
    .single();
}

/**
 * Updates a tool; `id` is the item id (uuid) or the tool's readable id and the
 * write is a full replace, so omitted optional fields are cleared, but
 * `active` is left as stored. `insertTypedItem` creates one.
 */
export async function upsertTool(
  client: SupabaseClient<Database>,
  tool: z.infer<typeof toolValidator> & {
    companyId: string;
    updatedBy: string;
    customFields?: NonNullable<Json>;
  }
) {
  const updated = await updateTypedItem(client, {
    id: tool.id,
    companyId: tool.companyId,
    updatedBy: tool.updatedBy,
    type: "Tool",
    item: {
      name: tool.name,
      description: tool.description,
      replenishmentSystem: tool.replenishmentSystem,
      defaultMethodType: tool.defaultMethodType,
      itemTrackingType: tool.itemTrackingType,
      unitOfMeasureCode: tool.unitOfMeasureCode
    },
    typed: { customFields: tool.customFields }
  });
  if (updated.error) return updated;
  const itemId = updated.data.id;

  const pickMethod = await upsertItemDefaultPickMethod(client, {
    itemId,
    userId: tool.updatedBy,
    storageUnitId: tool.defaultStorageUnitId
  });
  if (pickMethod.error) return pickMethod;

  const shelfLife = await upsertItemShelfLife(client, {
    itemId,
    userId: tool.updatedBy,
    companyId: tool.companyId,
    mode: tool.shelfLifeMode,
    days: tool.shelfLifeDays,
    triggerProcessId: tool.shelfLifeTriggerProcessId,
    triggerTiming: tool.shelfLifeTriggerTiming,
    calculateFromBom: tool.shelfLifeCalculateFromBom
  });
  if (shelfLife.error) return shelfLife;

  return updated;
}

// =============================================================================
// Change Notices — header CRUD, stage transitions, list, and CO Types config.
// =============================================================================

// -----------------------------------------------------------------------------
// Reads
// -----------------------------------------------------------------------------
export async function getChangeNotice(
  client: SupabaseClient<Database>,
  changeNoticeId: string,
  companyId: string
) {
  return client
    .from("changeOrder")
    .select("*")
    .eq("id", changeNoticeId)
    .eq("companyId", companyId)
    .single();
}

export const CHANGE_NOTICES_PAGING: Paging = {
  defaultSorts: [{ column: "changeOrderId", ascending: false }]
};

export async function getChangeNotices(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("changeOrders")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.or(searchFilter(["changeOrderId", "name"], args.search));
  }

  if (args) {
    query = setGenericQueryFilters(query, args, CHANGE_NOTICES_PAGING);
  }

  return query;
}

// -----------------------------------------------------------------------------
// Header CRUD
// -----------------------------------------------------------------------------
/** The header insert only; `createChangeNotice` also dates it and adds its parts. */
export async function insertChangeNotice(
  client: SupabaseClient<Database>,
  input: {
    companyId: string;
    createdBy: string;
    changeNoticeId?: string;
    name: string;
    type?: (typeof changeNoticeType)[number];
    priority?: (typeof nonConformancePriority)[number];
    changeNoticeTypeId?: string;
    nonConformanceId?: string;
    openDate: string;
    reasonForChange?: Json;
    description?: Json;
    dueDate?: string;
    assignee?: string;
    customFields?: NonNullable<Json>;
  }
): Promise<{
  data: { id: string; changeNoticeId: string } | null;
  error: ChangeNoticeError | null;
}> {
  let changeNoticeId: string;
  if (input.changeNoticeId) {
    changeNoticeId = input.changeNoticeId;
  } else {
    const seq = await client.rpc("get_next_sequence", {
      sequence_name: "changeOrder",
      company_id: input.companyId
    });
    if (seq.error || !seq.data) {
      return {
        data: null,
        error: seq.error ?? {
          message: "Failed to generate changeOrder sequence"
        }
      };
    }
    changeNoticeId = seq.data;
  }

  const result = await client
    .from("changeOrder")
    .insert({
      changeOrderId: changeNoticeId,
      name: input.name,
      type: input.type ?? "Engineering",
      priority: input.priority ?? null,
      changeOrderTypeId: input.changeNoticeTypeId ?? null,
      nonConformanceId: input.nonConformanceId ?? null,
      openDate: input.openDate,
      reasonForChange: input.reasonForChange ?? {},
      description: input.description ?? {},
      dueDate: input.dueDate ?? null,
      assignee: input.assignee ?? null,
      customFields: input.customFields,
      companyId: input.companyId,
      createdBy: input.createdBy
    })
    .select("id, changeOrderId")
    .single();

  if (result.error || !result.data) {
    return { data: null, error: result.error };
  }

  // No default actions are seeded on create — the CO starts with zero required
  // actions selected; the user picks them afterward from the rail's Required
  // Actions multiselect (reconciled by setChangeNoticeActionTasks).

  return {
    data: { id: result.data.id, changeNoticeId: result.data.changeOrderId },
    error: null
  };
}

const changeNoticeHeaderFields = [
  "changeOrderId",
  "name",
  "type",
  "priority",
  "changeOrderTypeId",
  "nonConformanceId",
  "openDate",
  "reasonForChange",
  "description",
  "dueDate",
  "assignee",
  "customFields"
] as const;

/**
 * Writes only the header fields sent, from `changeNoticeHeaderFields`:
 * `status` moves only through `updateChangeNoticeStatus` and the release.
 */
export async function updateChangeNotice(
  client: SupabaseClient<Database>,
  input: {
    id: string;
    companyId: string;
    updatedBy: string;
    changeOrderId?: string;
    name?: string;
    type?: (typeof changeNoticeType)[number];
    priority?: (typeof nonConformancePriority)[number] | null;
    changeOrderTypeId?: string | null;
    nonConformanceId?: string | null;
    openDate?: string;
    reasonForChange?: NonNullable<Json>;
    description?: NonNullable<Json>;
    dueDate?: string | null;
    assignee?: string | null;
    customFields?: NonNullable<Json>;
  }
): Promise<{
  data: { id: string } | null;
  error: ChangeNoticeError | null;
}> {
  const result = await client
    .from("changeOrder")
    .update({
      ...sanitize(pick(input, [...changeNoticeHeaderFields])),
      updatedBy: input.updatedBy,
      updatedAt: datetime.timestamp()
    })
    .eq("id", input.id)
    .eq("companyId", input.companyId)
    .select("id")
    .single();

  if (result.error) return { data: null, error: result.error };
  return { data: { id: result.data.id }, error: null };
}

export async function deleteChangeNotice(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  changeNoticeId: string,
  companyId: string
) {
  // Discard each affected item's CO-owned Draft first (the Draft make method for
  // a Version, or the revealed inactive item for a Revision/New Part). These are
  // NOT FK children of the change notice, so the cascade below won't remove them —
  // only the changeOrderAffectedItem rows cascade. Without this, deleting a CO
  // orphans its drafts (mirrors removeChangeNoticeAffectedItem's cleanup).
  const affected = await client
    .from("changeOrderAffectedItem")
    .select("draftMakeMethodId, newItemId")
    .eq("changeOrderId", changeNoticeId)
    .eq("companyId", companyId);
  if (affected.error) return { data: null, error: affected.error };

  // A draft that cannot be discarded keeps its change notice: deleting the
  // notice anyway would leave the draft with nothing pointing at it.
  const discarded = await discardChangeNoticeDrafts(
    client,
    db,
    affected.data,
    companyId
  );
  if (discarded.error) return { data: null, error: discarded.error };

  // Remaining children (affected items, action tasks) cascade via ON DELETE CASCADE.
  return requireAffected(
    client
      .from("changeOrder")
      .delete()
      .eq("id", changeNoticeId)
      .eq("companyId", companyId)
      .select("id")
  );
}

// -----------------------------------------------------------------------------
// Stage transition — the single guarded writer, a compare-and-swap.
// Forward-only (changeOrderStatus).
// -----------------------------------------------------------------------------
export const changeNoticeUpdatedElsewhere =
  "The change notice was updated by someone else. Refresh and try again.";

/**
 * The guarded write only; `setChangeNoticeStatus` also gates approval,
 * releases and notifies. Never Done: the release is `applyChangeNotice`.
 */
export async function updateChangeNoticeStatus(
  client: SupabaseClient<Database>,
  update: {
    id: string;
    companyId: string;
    fromStatus: (typeof changeNoticeStatus)[number];
    toStatus: (typeof changeNoticeStatus)[number];
    assignee?: string | null;
    updatedBy: string;
  }
): Promise<{
  data: { id: string; status: (typeof changeNoticeStatus)[number] } | null;
  error: { message: string } | null;
}> {
  const { id, companyId, fromStatus, toStatus, ...rest } = update;

  if (toStatus === "Done") {
    return {
      data: null,
      error: ruleError("A change notice is completed only by its release")
    };
  }
  if (fromStatus === toStatus || !changeOrderStatus.can(fromStatus, toStatus)) {
    return {
      data: null,
      error: ruleError(changeOrderStatus.refusal(fromStatus, toStatus))
    };
  }

  // Build the update explicitly rather than sanitize({...rest}): sanitize coerces
  // every `undefined` field to null, which would wipe an existing assignee on a
  // transition where the caller passes it as undefined. Only set an optional
  // field when the caller provided a value.
  const payload: {
    status: (typeof changeNoticeStatus)[number];
    updatedBy: string;
    assignee?: string | null;
  } = { status: toStatus, updatedBy: rest.updatedBy };
  if (rest.assignee !== undefined) payload.assignee = rest.assignee;

  const result = await client
    .from("changeOrder")
    .update(payload)
    .eq("id", id)
    .eq("companyId", companyId)
    .in("status", changeOrderStatus.from(toStatus, [fromStatus]))
    .select("id, status")
    .maybeSingle();

  if (result.error) return { data: null, error: result.error };
  if (!result.data) {
    return { data: null, error: { message: changeNoticeUpdatedElsewhere } };
  }
  return { data: result.data, error: null };
}

// -----------------------------------------------------------------------------
// Change Notice Types (the "Category" lookup — configured like Issue Types)
// -----------------------------------------------------------------------------
export const CHANGE_NOTICE_TYPES_PAGING: Paging = {
  defaultSorts: [{ column: "name", ascending: true }]
};

export async function getChangeNoticeTypes(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("changeOrderType")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, CHANGE_NOTICE_TYPES_PAGING);
  }

  return query;
}

export async function getChangeNoticeTypesList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("changeOrderType")
    .select("id, name")
    .eq("companyId", companyId)
    .order("name", { ascending: true });
}

export async function getChangeNoticeType(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return client
    .from("changeOrderType")
    .select("*")
    .eq("id", id)
    .eq("companyId", companyId)
    .single();
}

export async function upsertChangeNoticeType(
  client: SupabaseClient<Database>,
  changeNoticeType:
    | {
        name: string;
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      }
    | {
        id: string;
        name: string;
        companyId: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      }
) {
  // changeOrderType has no customFields column.
  if ("createdBy" in changeNoticeType) {
    const { customFields: _customFields, ...type } = changeNoticeType;
    return client.from("changeOrderType").insert([type]).select("id").single();
  }
  // companyId scopes the row, it is not part of the payload (it's in the PK).
  const {
    companyId,
    customFields: _customFields,
    ...update
  } = changeNoticeType;
  return client
    .from("changeOrderType")
    .update(sanitize(update))
    .eq("id", changeNoticeType.id)
    .eq("companyId", companyId)
    .select("id")
    .single();
}

export async function deleteChangeNoticeType(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return requireAffected(
    client
      .from("changeOrderType")
      .delete()
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id")
  );
}

// =============================================================================
// Phase 2 — Products Affected
// =============================================================================

// Joins to `item` throughout Phase 2 are done as separate FLAT scalar selects +
// a JS stitch rather than PostgREST embeds: an embedded select instantiates
// PostgREST's deeply-recursive relation parser, and across the module that
// pushed TS's global instantiation budget over the edge (TS2589 in unrelated
// files). Flat selects barely instantiate.

// =============================================================================
// v2 — CO-owned Draft make-method orchestration (affected items).
//
// A CO's edits for one affected item live on a REAL Draft makeMethod owned by
// the CO (makeMethod.changeOrderId set). That draft is shown/edited both in the
// CO workspace and on the affected item's own master page (same rows, in sync);
// changeOrderId is cleared at release. Creating an affected item spins that
// draft per the change type:
//   Version  → new Draft method version on the SAME item (BoM/BoP edits).
//   Revision → new inactive revision item + its Draft method (attrs/docs).
//   New Part → new inactive part number (new readableId) + copied Draft method.
// All three keep the user client (the release path uses the same client for the
// same privileged method helpers — see applyChangeNotice).
// =============================================================================

// Mint the next readableId for a CO-derived New Part, following the SAME numbering
// scheme as the source part — so "GA-0029" yields "GA-0030", not a bare number.
// Server-side mirror of useNextItemId: split the source readableId into its
// non-numeric prefix + trailing number, ask the matching sequence RPC for the
// current MAX with that shape, then increment + zero-pad to the same width.
// Falls back to a plain numeric id when the source has no prefix.
async function getNextItemIdFromSource(
  client: SupabaseClient<Database>,
  companyId: string,
  itemType: Database["public"]["Enums"]["itemType"],
  sourceReadableId: string
): Promise<string> {
  const prefix = sourceReadableId.match(/^(.*?)\d+$/)?.[1] ?? "";

  const rpc = prefix
    ? await client.rpc("get_next_prefixed_sequence", {
        company_id: companyId,
        item_type: itemType,
        prefix
      })
    : await client.rpc("get_next_numeric_sequence", {
        company_id: companyId,
        item_type: itemType
      });

  const current = rpc.data;
  const sequence = current?.slice(prefix.length) ?? "";
  const currentSequence = parseInt(sequence, 10);
  if (!current || Number.isNaN(currentSequence)) {
    return `${prefix}${(1).toString().padStart(9, "0")}`;
  }
  // Preserve the source's digit width (mirrors useNextItemId's pad math).
  const tail = current.split(`${currentSequence}`)?.[1]?.length ?? 0;
  const width = Math.max(sequence.length - tail, 1);
  return `${prefix}${(currentSequence + 1).toString().padStart(width, "0")}`;
}

// Resolve the current Active make method id for an item (the base the draft is
// copied from + the merge base at release). Falls back to the highest version.
// Also returns `maxVersion` = the highest version number across ALL of the
// item's methods (Draft/Active/Archived) — a new draft must be numbered above
// this, not above the Active one, so parallel COs on the same item don't collide
// on the `(itemId, version)` unique constraint (a hidden CO draft already holds
// Active+1).
async function getActiveMakeMethodId(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
): Promise<{
  id: string;
  version: number;
  maxVersion: number;
  // `status` of the chosen method. Since `chosen = active ?? rows[0]`, a value of
  // "Draft" means the item has NO Active method — its current method is still an
  // un-activated draft (the common case for a Make item that never spun a v2).
  status: string;
} | null> {
  const methods = await client
    .from("makeMethod")
    .select("id, version, status")
    .eq("itemId", itemId)
    .eq("companyId", companyId)
    .order("version", { ascending: false });
  const rows = methods.data ?? [];
  if (rows.length === 0) return null;
  const active = rows.find((r) => r.status === "Active");
  const chosen = active ?? rows[0];
  // rows are ordered by version DESC, so rows[0] holds the highest version.
  const maxVersion = rows[0].version ?? chosen.version ?? 1;
  return {
    id: chosen.id,
    version: chosen.version ?? 1,
    maxVersion,
    status: chosen.status
  };
}

// Fetch the (single) Draft make method for a freshly-created item — the trigger
// creates one and createRevision/copyItem populate it.
async function getDraftMakeMethodIdForItem(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
): Promise<string | null> {
  const draft = await client
    .from("makeMethod")
    .select("id")
    .eq("itemId", itemId)
    .eq("companyId", companyId)
    .eq("status", "Draft")
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  return draft.data?.id ?? null;
}

type DraftMethodResult = {
  data: {
    draftMakeMethodId: string | null;
    baseMakeMethodId: string | null;
    newItemId: string | null;
  } | null;
  error: ChangeNoticeError | null;
};

/**
 * The gate of the item a change mints when it is made, Create on its page: a
 * Revision or Replacement Part makes a new item of the affected item's type,
 * and so does a bought item's Version, which becomes a Revision. The item is
 * named directly or by its affected-item row. Null when the change mints none,
 * or the item is not this company's (the write answers that). The database
 * refuses the mint too, but names no page.
 */
export async function changeNoticeNewItemGate(
  client: SupabaseClient<Database>,
  args: ({ itemId: string } | { affectedItemId: string }) & {
    changeType: ChangeNoticeChangeType;
    companyId: string;
  }
): Promise<{ data: PageGate | null; error: PostgrestError | null }> {
  if (args.changeType === "New Part") return { data: null, error: null };
  let itemId: string | null;
  if ("itemId" in args) {
    itemId = args.itemId;
  } else {
    const affected = await client
      .from("changeOrderAffectedItem")
      .select("itemId")
      .eq("id", args.affectedItemId)
      .eq("companyId", args.companyId)
      .maybeSingle();
    if (affected.error) return { data: null, error: affected.error };
    itemId = affected.data?.itemId ?? null;
  }
  if (!itemId) return { data: null, error: null };
  const item = await client
    .from("item")
    .select("type, replenishmentSystem")
    .eq("id", itemId)
    .eq("companyId", args.companyId)
    .maybeSingle();
  if (item.error || !item.data) return { data: null, error: item.error };
  const mints =
    args.changeType !== "Version" || item.data.replenishmentSystem === "Buy";
  return {
    data: mints ? itemPageGate(item.data.type, "Create") : null,
    error: null
  };
}

/**
 * Create the CO-owned Draft make method for an affected item per its change type.
 */
export async function createChangeNoticeDraftMethod(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  input: {
    changeNoticeId: string;
    itemId: string;
    changeType: ChangeNoticeChangeType;
    // Optional revision label for the Revision path — when the caller already
    // knows the target revision (e.g. the value typed in the new-revision
    // modal). Omitted → the next revision is auto-computed.
    revision?: string;
    /** `ctx.inPerson`: releasing a covered base Draft needs it. */
    inPerson: boolean;
    companyId: string;
    userId: string;
  }
): Promise<DraftMethodResult> {
  const { changeNoticeId, itemId, changeType, revision, companyId, userId } =
    input;

  const base = await getActiveMakeMethodId(client, itemId, companyId);

  if (changeType === "Version") {
    if (!base) {
      return {
        data: null,
        error: { message: "Item has no make method to version" }
      };
    }
    // If the item's current method is still an un-activated Draft (no Active
    // version — the common case for a Make item that never spun a v2), promote it
    // to Active as we create the CO's new draft, mirroring the make-method-tools
    // "New Version" flow. Otherwise the CO draft (numbered above the base) would
    // outrank the base draft in `activeMakeMethods` — which falls back to the
    // highest-version draft when there is no Active — and `get-method` would hand
    // the CO's UNRELEASED edits to jobs/quotes. Freezing the base as Active keeps
    // production on the current method until the CO is released. The base is
    // released as any version is (snapshot, label); under an approval rule on
    // the item only an approver may, so anyone else is refused here.
    // `createMakeMethodVersion` activates only a Draft base, and writes the new
    // Draft with the CO's id and its BoM/BoP rows in one transaction. Number it
    // above ALL existing versions (maxVersion + 1), not the Active one, so a
    // second CO on the same part doesn't collide on (itemId, version). Retry on
    // a concurrent unique-violation by recomputing the next free version.
    let draftId: string | null = null;
    let nextVersion = base.maxVersion + 1;
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await createMakeMethodVersion(client, db, {
        copyFromId: base.id,
        activate: true,
        inPerson: input.inPerson,
        changeOrderId: changeNoticeId,
        version: nextVersion,
        companyId,
        createdBy: userId
      });
      if (!res.error && res.data) {
        draftId = res.data.id;
        break;
      }
      // A duplicate on makeMethod_unique_itemId_version: a parallel CO grabbed
      // this number first — recompute the next free version + retry.
      if (classify(res.error)?.kind === "duplicate") {
        const latest = await getActiveMakeMethodId(client, itemId, companyId);
        nextVersion = (latest?.maxVersion ?? nextVersion) + 1;
        continue;
      }
      // Under an approval rule, only an approver releases the base Draft.
      if (isServiceError(res.error) && res.error.category === "forbidden") {
        return { data: null, error: ruleError(res.error.message) };
      }
      return {
        data: null,
        error: res.error ?? { message: "Failed to create draft version" }
      };
    }
    if (!draftId) {
      return {
        data: null,
        error: { message: "Failed to create draft version" }
      };
    }
    return {
      data: {
        draftMakeMethodId: draftId,
        baseMakeMethodId: base.id,
        newItemId: null
      },
      error: null
    };
  }

  if (changeType === "Revision") {
    const source = await getItem(client, itemId);
    if (source.error || !source.data) {
      return { data: null, error: { message: "Item not found" } };
    }
    // Honor a caller-supplied revision label (e.g. the value typed in the
    // new-revision modal); otherwise auto-pick the next revision string across
    // the item's readableId siblings.
    let nextRevision = revision?.trim();
    if (!nextRevision) {
      const siblings = await client
        .from("item")
        .select("revision")
        .eq("readableId", source.data.readableId)
        .eq("companyId", companyId)
        .eq("type", source.data.type)
        .order("revision", { ascending: false });
      const maxRevision = siblings.data?.[0]?.revision ?? "0";
      nextRevision = getNextRevision(maxRevision);
    }

    const created = await createRevision(client, db, {
      item: source.data,
      revision: nextRevision,
      createdBy: userId,
      active: false
    });
    if (created.error || !created.data) {
      return { data: null, error: created.error };
    }
    const newItemId = created.data.id;
    const draftId = await getDraftMakeMethodIdForItem(
      client,
      newItemId,
      companyId
    );
    const stampItem = await requireAffected(
      client
        .from("item")
        .update({ changeOrderId: changeNoticeId })
        .eq("id", newItemId)
        .eq("companyId", companyId)
        .select("id")
    );
    if (stampItem.error) return { data: null, error: stampItem.error };
    if (draftId) {
      await client
        .from("makeMethod")
        .update({ changeOrderId: changeNoticeId })
        .eq("id", draftId)
        .eq("companyId", companyId);
    }
    return {
      data: {
        draftMakeMethodId: draftId,
        baseMakeMethodId: base?.id ?? null,
        newItemId
      },
      error: null
    };
  }

  if (changeType === "New Part") {
    // Net-new part — no predecessor, no supersession. addChangeNoticeAffectedItem
    // already minted the item (inactive, CO-stamped); here `itemId` IS that new
    // item. Its insert trigger created a Draft makeMethod (status default 'Draft');
    // stamp it CO-owned so it hides from version lists until release (parity with
    // Revision). No source to copy from → empty draft, no baseMakeMethodId.
    const draftId = await getDraftMakeMethodIdForItem(
      client,
      itemId,
      companyId
    );
    if (draftId) {
      const stamp = await requireAffected(
        client
          .from("makeMethod")
          .update({ changeOrderId: changeNoticeId })
          .eq("id", draftId)
          .eq("companyId", companyId)
          .select("id")
      );
      if (stamp.error) return { data: null, error: stamp.error };
    }
    return {
      data: {
        draftMakeMethodId: draftId,
        baseMakeMethodId: null,
        newItemId: itemId
      },
      error: null
    };
  }

  // Replacement Part — a new part number derived from + (at release) superseding
  // the affected part. This is the only remaining change type here: Version /
  // Revision / New Part all returned above, so `changeType` is narrowed to
  // "Replacement Part". ECO scope is Parts + Tools (Materials/Consumables/Services
  // excluded); reject other types rather than mint a malformed row.
  const source = await getItem(client, itemId);
  if (source.error || !source.data) {
    return { data: null, error: { message: "Item not found" } };
  }
  if (source.data.type !== "Part" && source.data.type !== "Tool") {
    return {
      data: null,
      error: {
        message: `New Part is only supported for Parts and Tools (got ${source.data.type})`
      }
    };
  }
  const newReadableId = await getNextItemIdFromSource(
    client,
    companyId,
    source.data.type,
    source.data.readableId
  );
  const newItem = await client
    .from("item")
    .insert({
      readableId: newReadableId,
      revision: "0",
      name: source.data.name,
      type: source.data.type,
      replenishmentSystem: source.data.replenishmentSystem,
      defaultMethodType: source.data.defaultMethodType,
      itemTrackingType: source.data.itemTrackingType,
      unitOfMeasureCode: source.data.unitOfMeasureCode,
      // Faithfully copy the source's attributes so the CO diff shows only the
      // user's edits, not gaps left by an incomplete copy.
      description: source.data.description,
      sourcingType: source.data.sourcingType,
      thumbnailPath: source.data.thumbnailPath,
      mpn: source.data.mpn,
      looseKit: source.data.looseKit,
      operatorPicksScrapReplacement: source.data.operatorPicksScrapReplacement,
      active: false,
      revisionStatus: "Design",
      changeOrderId: changeNoticeId,
      companyId,
      createdBy: userId
    })
    .select("id")
    .single();
  if (newItem.error || !newItem.data) {
    return { data: null, error: newItem.error };
  }
  const newItemId = newItem.data.id;
  const typeTable = source.data.type === "Part" ? "part" : "tool";
  // A discarded draft leaves its number's type row: the new item takes it.
  const typeRow = await client
    .from(typeTable)
    .upsert(
      { id: newReadableId, companyId, createdBy: userId },
      { onConflict: "id,companyId", ignoreDuplicates: true }
    );
  if (typeRow.error) return { data: null, error: typeRow.error };

  // Carry the source's item group (on itemCost) onto the new part.
  await copyItemPostingGroup(client, {
    sourceItemId: itemId,
    targetItemId: newItemId,
    companyId
  });

  // Copy the affected part's method into the new item's (trigger-created) draft.
  // @ts-expect-error TS2345 - getMethodValidator flags default in get-method
  const copy = await copyItem(client, db, {
    sourceId: itemId,
    targetId: newItemId,
    companyId,
    userId
  });
  if (copy.error) {
    return { data: null, error: { message: "Failed to copy make method" } };
  }
  const draftId = await getDraftMakeMethodIdForItem(
    client,
    newItemId,
    companyId
  );
  if (draftId) {
    await client
      .from("makeMethod")
      .update({ changeOrderId: changeNoticeId })
      .eq("id", draftId)
      .eq("companyId", companyId);
  }
  return {
    data: {
      draftMakeMethodId: draftId,
      baseMakeMethodId: base?.id ?? null,
      newItemId
    },
    error: null
  };
}

type ChangeNoticeDraft = {
  draftMakeMethodId: string | null;
  newItemId: string | null;
};

// What a discarded draft is: the new item for a Revision / Replacement Part /
// New Part, which cascades its method rows, or the Draft method for a Version.
function changeNoticeDraftIds(drafts: ChangeNoticeDraft[]) {
  return {
    itemIds: drafts.flatMap((draft) =>
      draft.newItemId ? [draft.newItemId] : []
    ),
    makeMethodIds: drafts.flatMap((draft) =>
      !draft.newItemId && draft.draftMakeMethodId
        ? [draft.draftMakeMethodId]
        : []
    )
  };
}

// Runs in the caller's transaction, after its permission check: a draft that
// is still used refuses the delete, and every draft stays in place.
async function deleteChangeNoticeDrafts(
  trx: KyselyTx,
  drafts: ChangeNoticeDraft[],
  companyId: string
) {
  const { itemIds, makeMethodIds } = changeNoticeDraftIds(drafts);
  if (itemIds.length === 0 && makeMethodIds.length === 0) return;

  // One draft may use another's item, which a bill of material restricts.
  // Only the drafts' own materials: any other use still refuses the delete.
  // deleted with its method
  await trx
    .deleteFrom("methodMaterial")
    .where("companyId", "=", companyId)
    .where("makeMethodId", "in", (eb) =>
      eb
        .selectFrom("makeMethod")
        .select("makeMethod.id")
        .where("makeMethod.companyId", "=", companyId)
        .where(({ eb, or }) =>
          or([
            ...(itemIds.length > 0
              ? [eb("makeMethod.itemId", "in", itemIds)]
              : []),
            ...(makeMethodIds.length > 0
              ? [eb("makeMethod.id", "in", makeMethodIds)]
              : [])
          ])
        )
    )
    .execute();
  await deleteItems(trx, { itemIds, companyId });
  if (makeMethodIds.length > 0) {
    await trx
      .deleteFrom("makeMethod")
      .where("id", "in", makeMethodIds)
      .where("companyId", "=", companyId)
      .execute();
  }
}

// Discard affected items' CO-owned Drafts (when an affected item or its change
// notice is removed). One transaction, so a failure leaves every draft in place
// and the caller can stop instead of orphaning one.
async function discardChangeNoticeDrafts(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  drafts: ChangeNoticeDraft[],
  companyId: string
): Promise<{ error: WriteFailure | null }> {
  const { itemIds, makeMethodIds } = changeNoticeDraftIds(drafts);
  if (itemIds.length === 0 && makeMethodIds.length === 0) {
    return { error: null };
  }

  // The item and makeMethod DELETE policies both ask for delete on the page
  // of the item's type; a Version draft is a method of its item.
  const methods = makeMethodIds.length
    ? await client
        .from("makeMethod")
        .select("itemId")
        .in("id", makeMethodIds)
        .eq("companyId", companyId)
    : { data: [], error: null };
  if (methods.error) return { error: methods.error };
  const permitted = await requireItemPagePermission(
    client,
    companyId,
    [...itemIds, ...methods.data.map((method) => method.itemId)],
    "delete"
  );
  if (permitted.error) return permitted;

  try {
    await db
      .transaction()
      .execute((trx) => deleteChangeNoticeDrafts(trx, drafts, companyId));
  } catch (error) {
    logger.error("Failed to discard change notice drafts", {
      companyId,
      itemIds,
      makeMethodIds,
      error
    });
    return { error: writeError(error) };
  }
  return { error: null };
}

/**
 * Add an affected item to a CO: insert the row, then spin its CO-owned Draft
 * make method per the change type and write the draft refs back. Rolls the row
 * back if draft creation fails (get-method runs its own transaction — G2).
 */
export async function addChangeNoticeAffectedItem(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  input: {
    changeNoticeId: string;
    // The existing affected item (Version / Revision / Replacement Part). Omitted
    // for the net-new New Part path, where `newPart` is supplied and the item is
    // minted here.
    itemId?: string;
    changeType: ChangeNoticeChangeType;
    // Forwarded to the Revision draft path so a Revision affected item can take
    // an explicit revision label (e.g. from the new-revision modal).
    revision?: string;
    // Net-new "New Part": mint a brand-new inactive Part/Tool and add it as a New
    // Part affected item (no existing itemId, no predecessor/supersession).
    newPart?: {
      readableId: string;
      name: string;
      itemType: "Part" | "Tool";
      replenishmentSystem: "Buy" | "Make" | "Buy and Make";
      itemTrackingType?: (typeof itemTrackingTypes)[number];
    };
    /** `ctx.inPerson`: releasing a covered base Draft needs it. */
    inPerson: boolean;
    companyId: string;
    userId: string;
  }
): Promise<{
  data: { id: string; draftMakeMethodId: string | null } | null;
  error: ChangeNoticeError | null;
}> {
  const { changeNoticeId, changeType, revision, newPart, companyId, userId } =
    input;
  let itemId = input.itemId;
  let effectiveChangeType: ChangeNoticeChangeType = changeType;

  if (newPart) {
    // Net-new part introduced by the CO — mint an inactive Part/Tool + its type
    // row, CO-stamped. The minted id becomes the affected item (no predecessor).
    if (newPart.itemType !== "Part" && newPart.itemType !== "Tool") {
      return {
        data: null,
        error: { message: "New Part is only supported for Parts and Tools" }
      };
    }
    const defaultMethodType =
      newPart.replenishmentSystem === "Make"
        ? "Make to Order"
        : newPart.replenishmentSystem === "Buy"
          ? "Purchase to Order"
          : "Pull from Inventory";
    const minted = await client
      .from("item")
      .insert({
        readableId: newPart.readableId,
        revision: "0",
        name: newPart.name,
        type: newPart.itemType,
        replenishmentSystem: newPart.replenishmentSystem,
        defaultMethodType,
        itemTrackingType: newPart.itemTrackingType ?? "Inventory",
        unitOfMeasureCode: "EA",
        active: false,
        revisionStatus: "Design",
        changeOrderId: changeNoticeId,
        companyId,
        createdBy: userId
      })
      .select("id")
      .single();
    if (minted.error || !minted.data) {
      return { data: null, error: minted.error };
    }
    itemId = minted.data.id;
    const typeTable = newPart.itemType === "Part" ? "part" : "tool";
    // A discarded draft leaves its number's type row: the new item takes it.
    const typeRow = await client
      .from(typeTable)
      .upsert(
        { id: newPart.readableId, companyId, createdBy: userId },
        { onConflict: "id,companyId", ignoreDuplicates: true }
      );
    if (typeRow.error) return { data: null, error: typeRow.error };
    effectiveChangeType = "New Part";
  }

  if (!itemId) {
    return { data: null, error: { message: "Item is required" } };
  }

  // A purchased (Buy) item has no BoM/BoP, so a Version change is a no-op —
  // default it to a Revision (part-data/docs), the meaningful change for Buy.
  if (!newPart && changeType === "Version") {
    const item = await client
      .from("item")
      .select("replenishmentSystem")
      .eq("id", itemId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (item.data?.replenishmentSystem === "Buy") {
      effectiveChangeType = "Revision";
    }
  }

  const last = await client
    .from("changeOrderAffectedItem")
    .select("sortOrder")
    .eq("changeOrderId", changeNoticeId)
    .eq("companyId", companyId)
    .order("sortOrder", { ascending: false })
    .limit(1)
    .maybeSingle();
  const sortOrder = (last.data?.sortOrder ?? -1) + 1;

  const inserted = await client
    .from("changeOrderAffectedItem")
    .insert({
      changeOrderId: changeNoticeId,
      itemId,
      changeType: effectiveChangeType,
      sortOrder,
      companyId,
      createdBy: userId
    })
    .select("id")
    .single();
  if (inserted.error || !inserted.data) {
    return { data: null, error: inserted.error };
  }
  const affectedItemId = inserted.data.id;

  const draft = await createChangeNoticeDraftMethod(client, db, {
    changeNoticeId,
    itemId,
    changeType: effectiveChangeType,
    revision,
    inPerson: input.inPerson,
    companyId,
    userId
  });
  if (draft.error || !draft.data) {
    await client
      .from("changeOrderAffectedItem")
      .delete()
      .eq("id", affectedItemId)
      .eq("companyId", companyId);
    return { data: null, error: draft.error };
  }

  await client
    .from("changeOrderAffectedItem")
    .update({
      draftMakeMethodId: draft.data.draftMakeMethodId,
      baseMakeMethodId: draft.data.baseMakeMethodId,
      newItemId: draft.data.newItemId,
      updatedBy: userId
    })
    .eq("id", affectedItemId)
    .eq("companyId", companyId);

  return {
    data: {
      id: affectedItemId,
      draftMakeMethodId: draft.data.draftMakeMethodId
    },
    error: null
  };
}

/**
 * Switch an affected item's change type: discard its current draft and rebuild
 * for the new type (Q2 — the editable surface differs per type, so edits reset).
 */
export async function updateChangeNoticeAffectedItemChangeType(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  input: {
    id: string;
    changeType: ChangeNoticeChangeType;
    /** `ctx.inPerson`: releasing a covered base Draft needs it. */
    inPerson: boolean;
    companyId: string;
    userId: string;
  }
): Promise<{ data: { id: string } | null; error: ChangeNoticeError | null }> {
  const { id, changeType, companyId, userId } = input;

  const affected = await client
    .from("changeOrderAffectedItem")
    .select(
      "id, changeOrderId, itemId, changeType, draftMakeMethodId, newItemId"
    )
    .eq("id", id)
    .eq("companyId", companyId)
    .single();
  if (affected.error || !affected.data) {
    return { data: null, error: { message: "Affected item not found" } };
  }
  // A New Part is net-new by construction — it cannot be switched to another type,
  // nor can an existing-part change become net-new. Reject both directions.
  if (changeType === "New Part" || affected.data.changeType === "New Part") {
    return {
      data: null,
      error: { message: "New Part change type cannot be switched" }
    };
  }
  if (affected.data.changeType === changeType) {
    return { data: { id }, error: null };
  }

  // The swap below bypasses RLS: the affected item's UPDATE policy, and delete
  // on the page of the current draft's type (a draft item has its source's).
  const [canUpdate, canDiscard] = await Promise.all([
    requireCompanyPermission(client, companyId, "parts.changeNotices_update"),
    requireItemPagePermission(
      client,
      companyId,
      [affected.data.newItemId ?? affected.data.itemId],
      "delete"
    )
  ]);
  if (canUpdate.error) return { data: null, error: canUpdate.error };
  if (canDiscard.error) return { data: null, error: canDiscard.error };

  const previous = affected.data;
  const created = await createChangeNoticeDraftMethod(client, db, {
    changeNoticeId: previous.changeOrderId,
    itemId: previous.itemId,
    changeType,
    inPerson: input.inPerson,
    companyId,
    userId
  });
  if (created.error || !created.data) {
    return { data: null, error: created.error };
  }
  const draft = created.data;

  // The row takes the new draft and the current one goes in one transaction:
  // a current draft that is still used leaves the item as it was.
  try {
    await db.transaction().execute(async (trx) => {
      const swapped = await trx
        .updateTable("changeOrderAffectedItem")
        .set({
          changeType,
          draftMakeMethodId: draft.draftMakeMethodId,
          baseMakeMethodId: draft.baseMakeMethodId,
          newItemId: draft.newItemId,
          updatedBy: userId
        })
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .where("changeType", "=", previous.changeType)
        // The type alone may have been switched away and back since the read.
        .where(
          "draftMakeMethodId",
          "is not distinct from",
          previous.draftMakeMethodId
        )
        .where("newItemId", "is not distinct from", previous.newItemId)
        .returning("id")
        .execute();
      if (swapped.length === 0) {
        throw new ThrownRefusal(changeNoticeUpdatedElsewhere);
      }
      await deleteChangeNoticeDrafts(trx, [previous], companyId);
    });
  } catch (error) {
    const refused = transactionError(
      error,
      "Failed to switch the change type of an affected item",
      { companyId, affectedItemId: id, changeType }
    );
    // Nothing points at the new draft (the discard logs its own failure).
    await discardChangeNoticeDrafts(client, db, [draft], companyId);
    return { data: null, error: refused };
  }
  return { data: { id }, error: null };
}

/**
 * Update the per-item revision cutover config (mode + dates). The existence of
 * the oldRev→newRev supersession is automatic at release; this only tunes it.
 */
export async function updateChangeNoticeAffectedItemCutover(
  client: SupabaseClient<Database>,
  input: {
    id: string;
    supersessionMode: Database["public"]["Enums"]["supersessionMode"];
    discontinuationDate?: string;
    successorEffectivityDate?: string;
    userId: string;
  }
) {
  const { id, userId, ...rest } = input;
  return client
    .from("changeOrderAffectedItem")
    .update({
      ...sanitize(rest),
      updatedBy: userId,
      updatedAt: datetime.timestamp()
    })
    .eq("id", id)
    .select("id")
    .single();
}

// =============================================================================
// Affected-item + supersession reads/writes (label-stitched). Flat selects + JS
// stitch (no composite-FK PostgREST embeds — the erp TS2589 budget).
// =============================================================================

/**
 * The minimal item label rendered next to each affected item / supersession.
 */
export type ChangeNoticeStagingItemLabel = {
  id: string;
  readableId: string;
  readableIdWithRevision: string | null;
  name: string;
  type: Database["public"]["Enums"]["itemType"];
  active: boolean;
  revisionStatus: Database["public"]["Enums"]["itemRevisionStatus"];
  replenishmentSystem: Database["public"]["Enums"]["itemReplenishmentSystem"];
};

type ChangeNoticeAffectedItemRow =
  Database["public"]["Tables"]["changeOrderAffectedItem"]["Row"];

export type ChangeNoticeAffectedItemWithLabel = ChangeNoticeAffectedItemRow & {
  item: ChangeNoticeStagingItemLabel | null;
  // The version of the CO-owned Draft make method (null before it exists).
  draftVersion: number | null;
};

const ITEM_LABEL_COLUMNS =
  "id, readableId, readableIdWithRevision, name, type, active, revisionStatus, replenishmentSystem";

// Fetch minimal item labels for a set of ids, indexed by item id.
async function stitchItemLabels(
  client: SupabaseClient<Database>,
  itemIds: string[],
  companyId: string
): Promise<{
  labels: Map<string, ChangeNoticeStagingItemLabel>;
  error: { message: string } | null;
}> {
  const uniqueIds = [...new Set(itemIds)];
  const labels = new Map<string, ChangeNoticeStagingItemLabel>();
  if (uniqueIds.length === 0) return { labels, error: null };

  const items = await client
    .from("item")
    .select(ITEM_LABEL_COLUMNS)
    .in("id", uniqueIds)
    .eq("companyId", companyId);

  if (items.error) return { labels, error: items.error };
  for (const it of items.data ?? [])
    labels.set(it.id, it as ChangeNoticeStagingItemLabel);

  return { labels, error: null };
}

/**
 * The affected items of a CO (or the one `affectedId` names), each stitched to
 * a minimal item label and its draft's version.
 */
export async function getChangeNoticeAffectedItems(
  client: SupabaseClient<Database>,
  changeNoticeId: string,
  companyId: string,
  affectedId?: string
): Promise<{
  data: ChangeNoticeAffectedItemWithLabel[];
  error: { message: string } | null;
}> {
  let query = client
    .from("changeOrderAffectedItem")
    .select(
      "*, draftMakeMethod:makeMethod!changeOrderAffectedItem_draftMakeMethodId_fkey(version)"
    )
    .eq("changeOrderId", changeNoticeId)
    .eq("companyId", companyId);
  if (affectedId) query = query.eq("id", affectedId);
  const affected = await query
    .order("sortOrder", { ascending: true })
    .order("createdAt", { ascending: true });

  if (affected.error) return { data: [], error: affected.error };
  const rows = affected.data ?? [];
  if (rows.length === 0) return { data: [], error: null };

  const { labels, error } = await stitchItemLabels(
    client,
    rows.map((r) => r.itemId),
    companyId
  );
  if (error) return { data: [], error };

  return {
    data: rows.map(({ draftMakeMethod, ...r }) => ({
      ...r,
      item: labels.get(r.itemId) ?? null,
      draftVersion: draftMakeMethod?.version ?? null
    })),
    error: null
  };
}

/**
 * One affected item with its CO-owned Draft make method and, for an item whose
 * attributes the notice edits, the draft item's part data. The method itself is
 * edited in the method editor. Loaded for the open item only: a change notice
 * can hold hundreds of items.
 */
export async function getChangeNoticeAffectedItemDraft(
  client: SupabaseClient<Database>,
  companyId: string,
  args: {
    changeNoticeId: string;
    affectedId: string;
    locations: ListItem[];
    partTags: { name: string }[];
  }
) {
  const affected = await getChangeNoticeAffectedItems(
    client,
    args.changeNoticeId,
    companyId,
    args.affectedId
  );
  if (affected.error) return { data: null, error: affected.error };
  const affectedItem = affected.data[0];
  if (!affectedItem) return { data: null, error: null };
  // The draft lives on the same item for a Version, or on the new item
  // (newItemId) for Revision / New Part.
  const draftItemId = affectedItem.newItemId ?? affectedItem.itemId;
  const draftMakeMethodId = affectedItem.draftMakeMethodId;

  if (!draftMakeMethodId) {
    return {
      data: {
        affectedItem,
        draftItemId,
        makeMethod: null,
        partData: null
      },
      error: null
    };
  }

  // Revision / Replacement Part / New Part edit the item's attributes + files
  // on the draft item, embedded on the CO card. Parts only; Version has no
  // attribute editing.
  const needsAttributes =
    (affectedItem.changeType === "Revision" ||
      affectedItem.changeType === "Replacement Part" ||
      affectedItem.changeType === "New Part") &&
    affectedItem.item?.type === "Part";
  const [makeMethod, part] = await Promise.all([
    getMakeMethodById(client, draftMakeMethodId, companyId),
    needsAttributes
      ? Promise.all([
          getPart(client, draftItemId, companyId),
          getSupplierParts(client, draftItemId, companyId),
          getPickMethods(client, draftItemId, companyId)
        ])
      : null
  ]);

  const failed =
    makeMethod.error ?? part?.find((result) => result.error)?.error;
  if (failed) return { data: null, error: failed };

  const partSummary = part?.[0].data;
  const partData = partSummary
    ? {
        itemId: draftItemId,
        locations: args.locations,
        partSummary,
        files: getItemFiles(client, draftItemId, companyId),
        supplierParts: part?.[1].data ?? [],
        pickMethods: part?.[2].data ?? [],
        makeMethods: getMakeMethods(client, draftItemId, companyId),
        tags: args.partTags
      }
    : null;

  return {
    data: {
      affectedItem,
      draftItemId,
      makeMethod: makeMethod.data,
      partData
    },
    error: null
  };
}

/**
 * Remove an affected item + discard its CO-owned Draft (delete the new item for
 * Revision/New Part, or the Draft method for Version) so no orphan draft leaks.
 */
export async function removeChangeNoticeAffectedItem(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  id: string,
  companyId: string
) {
  const affected = await client
    .from("changeOrderAffectedItem")
    .select("itemId, draftMakeMethodId, newItemId")
    .eq("id", id)
    .eq("companyId", companyId)
    .maybeSingle();
  if (affected.error) return { data: null, error: affected.error };
  if (affected.data) {
    // The affected row is the only pointer at its draft, so it stays until the
    // draft is gone.
    const discarded = await discardChangeNoticeDrafts(
      client,
      db,
      [affected.data],
      companyId
    );
    if (discarded.error) return { data: null, error: discarded.error };
    // A New Part is its own affected item: the row went with it.
    if (affected.data.newItemId === affected.data.itemId) {
      return { data: [{ id }], error: null };
    }
  }
  return requireAffected(
    client
      .from("changeOrderAffectedItem")
      .delete()
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id")
  );
}

// =============================================================================
// Change Notices — item traceability reads (part/tool ↔ CO) and the linked-NCR
// reverse view. Kept as its own section of items.service.ts to keep each area
// focused and under the module's 1000-line budget.
// =============================================================================

/**
 * G6 — the SINGLE canonical "change notices referencing this item" query,
 * parameterized by status. The item-detail history (all COs), the open-CO alert
 * (open statuses), and the single-open-CO guard all call this — no forked
 * implementations. Spans every way a CO references an item in the top-to-bottom
 * model: an affected item the user selected to change, a staged BOM component,
 * a manual supersession (predecessor or successor), and the reverse link from a
 * released revision (`item.changeOrderId`). Scoped by readableId so it matches
 * the part across all its revisions. Flat queries + JS union (no embeds —
 * TS2589 budget).
 */
export type ChangeNoticeForItem = {
  id: string;
  changeOrderId: string;
  name: string;
  status: Database["public"]["Enums"]["changeOrderStatus"];
  changeOrderTypeId: string | null;
  createdAt: string;
};

/**
 * Every change notice that touches an item or any other revision of it: as an
 * affected item, as a component on a notice's draft method, as either side of
 * a supersession, or as the revision a notice created. One request
 * (`get_item_change_notices`); it was eight in five steps, awaited by every
 * item page.
 */
export async function findChangeNoticesForItem(
  client: SupabaseClient<Database>,
  args: {
    itemId: string;
    companyId: string;
    statuses?: Database["public"]["Enums"]["changeOrderStatus"][];
  }
): Promise<{ data: ChangeNoticeForItem[]; error: { message: string } | null }> {
  const result = await client.rpc("get_item_change_notices", {
    item_id: args.itemId,
    company_id: args.companyId,
    ...(args.statuses && args.statuses.length > 0
      ? { statuses: args.statuses }
      : {})
  });
  if (result.error) return { data: [], error: result.error };
  return { data: result.data ?? [], error: null };
}

/**
 * Reverse of the Linked-NCR cross-link (4a): every change notice that references
 * a given non-conformance. Read-only, minimal columns; rendered on the Issue
 * detail. Flat select (no embeds — TS2589 budget).
 */
export async function getChangeNoticesForNonConformance(
  client: SupabaseClient<Database>,
  nonConformanceId: string,
  companyId: string
) {
  return client
    .from("changeOrder")
    .select("id, changeOrderId, name, status")
    .eq("nonConformanceId", nonConformanceId)
    .eq("companyId", companyId)
    .order("createdAt", { ascending: false });
}

// =============================================================================
// Change Notices — Actions (freeform tasks; reuse changeOrderActionTask). Any
// user, any stage; non-gating. Kept as its own section of items.service.ts to
// keep each area focused and under the module's 1000-line budget.
// =============================================================================
export async function getChangeNoticeActions(
  client: SupabaseClient<Database>,
  changeNoticeId: string,
  companyId: string
) {
  const result = await client
    .from("changeOrderActionTask")
    .select("*")
    .eq("changeOrderId", changeNoticeId)
    .eq("companyId", companyId)
    .order("sortOrder", { ascending: true })
    .order("createdAt", { ascending: true });

  if (result.error || !result.data) {
    return result;
  }

  const taskIds = result.data.map((t) => t.id);
  let linearMappings: Map<string, unknown> = new Map();
  let jiraMappings: Map<string, unknown> = new Map();

  if (taskIds.length > 0) {
    const [{ data: linearData }, { data: jiraData }] = await Promise.all([
      client
        .from("externalIntegrationMapping")
        .select("entityId, metadata")
        .eq("entityType", "changeOrderActionTask")
        .eq("integration", "linear")
        .eq("companyId", companyId)
        .in("entityId", taskIds),
      client
        .from("externalIntegrationMapping")
        .select("entityId, metadata")
        .eq("entityType", "changeOrderActionTask")
        .eq("integration", "jira")
        .eq("companyId", companyId)
        .in("entityId", taskIds)
    ]);

    linearMappings = new Map(
      (linearData ?? []).map((m) => [m.entityId, m.metadata])
    );
    jiraMappings = new Map(
      (jiraData ?? []).map((m) => [m.entityId, m.metadata])
    );
  }

  return {
    ...result,
    data: result.data.map((task) => ({
      ...task,
      linearIssue: linearMappings.get(task.id) ?? null,
      jiraIssue: jiraMappings.get(task.id) ?? null
    }))
  };
}

export async function updateChangeNoticeActionStatus(
  client: SupabaseClient<Database>,
  input: {
    id: string;
    companyId: string;
    status: (typeof changeNoticeTaskStatus)[number];
    userId: string;
  }
) {
  const completedDate =
    input.status === "Completed"
      ? datetime
          .today(await getCompanyTimeZone(client, input.companyId))
          .toString()
      : null;
  return client
    .from("changeOrderActionTask")
    .update({
      status: input.status,
      completedDate,
      updatedBy: input.userId
    })
    .eq("id", input.id)
    .eq("companyId", input.companyId)
    .in("status", changeOrderActionTaskStatus.from(input.status))
    .select("id")
    .single();
}

export async function deleteChangeNoticeAction(
  client: SupabaseClient<Database>,
  id: string
) {
  return requireAffected(
    client.from("changeOrderActionTask").delete().eq("id", id).select("id")
  );
}

export async function updateChangeNoticeActionOrder(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  userId: string,
  changeNoticeId: string,
  updates: { id: string; sortOrder: number }[]
) {
  return updateSortOrder(db, {
    table: "changeOrderActionTask",
    column: "sortOrder",
    companyId,
    userId,
    parent: { column: "changeOrderId", id: changeNoticeId },
    updates
  });
}

// =============================================================================
// Change Notice Required Actions (the configurable default-action templates the
// config CRUD page manages, and the source new change notices are seeded from).
// =============================================================================
export const CHANGE_NOTICE_REQUIRED_ACTIONS_PAGING: Paging = {
  defaultSorts: [{ column: "name", ascending: true }]
};

export async function getChangeNoticeRequiredActions(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("changeOrderRequiredAction")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  if (args) {
    query = setGenericQueryFilters(
      query,
      args,
      CHANGE_NOTICE_REQUIRED_ACTIONS_PAGING
    );
  }

  return query;
}

export async function getChangeNoticeRequiredActionsList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("changeOrderRequiredAction")
    .select("id, name")
    .eq("companyId", companyId)
    .eq("active", true)
    .order("name", { ascending: true });
}

export async function getChangeNoticeRequiredAction(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return client
    .from("changeOrderRequiredAction")
    .select("*")
    .eq("id", id)
    .eq("companyId", companyId)
    .single();
}

export async function upsertChangeNoticeRequiredAction(
  client: SupabaseClient<Database>,
  input: {
    id?: string;
    name: string;
    active: boolean;
    companyId: string;
    userId: string;
  }
) {
  if (input.id) {
    return client
      .from("changeOrderRequiredAction")
      .update({
        name: input.name,
        active: input.active,
        updatedBy: input.userId
      })
      .eq("id", input.id)
      .eq("companyId", input.companyId)
      .select("id")
      .single();
  }

  return client
    .from("changeOrderRequiredAction")
    .insert({
      name: input.name,
      active: input.active,
      companyId: input.companyId,
      createdBy: input.userId
    })
    .select("id")
    .single();
}

export async function deleteChangeNoticeRequiredAction(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return requireAffected(
    client
      .from("changeOrderRequiredAction")
      .delete()
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id")
  );
}

/**
 * Reconcile a change notice's action tasks to a chosen set of required-action
 * templates — the sidebar's editable "Required Actions" multiselect (mirrors
 * Quality's requiredActionIds field). Templates newly selected are instantiated
 * (appended); templates deselected have their task removed. Tasks with no
 * template link (actionTypeId IS NULL) are left untouched.
 */
export async function setChangeNoticeActionTasks(
  client: SupabaseClient<Database>,
  input: {
    changeNoticeId: string;
    requiredActionIds: string[];
    companyId: string;
    userId: string;
  }
) {
  const existing = await client
    .from("changeOrderActionTask")
    .select("id, actionTypeId, sortOrder")
    .eq("changeOrderId", input.changeNoticeId)
    .eq("companyId", input.companyId);
  if (existing.error) return existing;

  const rows = existing.data ?? [];
  const desired = new Set(input.requiredActionIds);
  const linked = new Set(
    rows.map((r) => r.actionTypeId).filter((id): id is string => Boolean(id))
  );

  const toRemove = rows
    .filter((r) => r.actionTypeId && !desired.has(r.actionTypeId))
    .map((r) => r.id);
  if (toRemove.length > 0) {
    const del = await client
      .from("changeOrderActionTask")
      .delete()
      .in("id", toRemove);
    if (del.error) return del;
  }

  const toAddIds = input.requiredActionIds.filter((id) => !linked.has(id));
  if (toAddIds.length > 0) {
    const templates = await client
      .from("changeOrderRequiredAction")
      .select("id, name")
      .in("id", toAddIds)
      .eq("companyId", input.companyId);
    if (templates.error) return templates;

    const base = rows.reduce((max, r) => Math.max(max, r.sortOrder ?? 0), 0);
    const ins = await client.from("changeOrderActionTask").insert(
      (templates.data ?? []).map((template, index) => ({
        changeOrderId: input.changeNoticeId,
        actionTypeId: template.id,
        name: template.name,
        status: "Pending" as const,
        sortOrder: base + index + 1,
        companyId: input.companyId,
        createdBy: input.userId
      }))
    );
    if (ins.error) return ins;
  }

  return { data: null, error: null };
}

// -----------------------------------------------------------------------------
// DB-facing wrapper
// -----------------------------------------------------------------------------

export type ChangeNoticeDiff = {
  items: ChangeNoticeItemDiff[];
};

// Editable item attribute columns compared for the attribute diff. `mpn` lives on
// item; the item group (itemPostingGroupId) lives on itemCost and is merged in
// separately by readItemsAttributes. `active` is intentionally excluded — a CO
// draft is created inactive until release, so it always differs (not a real edit).
const ITEM_ATTRIBUTE_COLUMNS =
  "name, description, unitOfMeasureCode, itemTrackingType, defaultMethodType, replenishmentSystem, sourcingType, thumbnailPath, mpn";

type MethodRows = {
  materials: Row[];
  operations: Row[];
  children: ChildrenByOperationId;
};

const NO_METHOD_ROWS: MethodRows = {
  materials: [],
  operations: [],
  children: {}
};

// Several make methods' materials + operations + per-operation children, one
// read per table for all of them (a change notice can hold hundreds of items).
async function readMethodsRows(
  client: SupabaseClient<Database>,
  makeMethodIds: string[],
  companyId: string
): Promise<{
  data: Map<string, MethodRows>;
  error: { message: string } | null;
}> {
  const byMethod = new Map<string, MethodRows>();
  const ids = [...new Set(makeMethodIds)];
  if (ids.length === 0) return { data: byMethod, error: null };

  const [materials, operations] = await Promise.all([
    fetchAllByIds(ids, (batch) =>
      client
        .from("methodMaterial")
        .select("*")
        .in("makeMethodId", batch)
        .eq("companyId", companyId)
        // v1: corrections are not part of the change-notice diff.
        .is("methodCorrectionId", null)
        .order("order", { ascending: true })
        .order("id")
    ),
    fetchAllByIds(ids, (batch) =>
      client
        .from("methodOperation")
        .select("*")
        .in("makeMethodId", batch)
        .eq("companyId", companyId)
        .is("methodCorrectionId", null)
        .order("order", { ascending: true })
        .order("id")
    )
  ]);
  if (materials.error) return { data: byMethod, error: materials.error };
  if (operations.error) return { data: byMethod, error: operations.error };

  for (const id of ids)
    byMethod.set(id, { materials: [], operations: [], children: {} });
  for (const row of materials.data as Row[])
    byMethod.get(row.makeMethodId as string)?.materials.push(row);

  const childrenByOperation = new Map<string, OperationChildren>();
  for (const row of operations.data as Row[]) {
    const method = byMethod.get(row.makeMethodId as string);
    if (!method || typeof row.id !== "string") continue;
    method.operations.push(row);
    method.children[row.id] = emptyChildren();
    childrenByOperation.set(row.id, method.children[row.id]);
  }
  const opIds = [...childrenByOperation.keys()];
  if (opIds.length === 0) return { data: byMethod, error: null };

  const [steps, parameters, tools] = await Promise.all(
    (
      [
        "methodOperationStep",
        "methodOperationParameter",
        "methodOperationTool"
      ] as const
    ).map((table) =>
      fetchAllByIds(opIds, (batch) =>
        client
          .from(table)
          .select("*")
          .in("operationId", batch)
          .eq("companyId", companyId)
          // Insertion order, as the diff read them one method at a time.
          .order("createdAt")
          .order("id")
      )
    )
  );
  const failed = steps.error ?? parameters.error ?? tools.error;
  if (failed) return { data: byMethod, error: failed };

  const childrenOf = (row: Row) =>
    childrenByOperation.get(row.operationId as string);
  for (const r of steps.data as Row[]) childrenOf(r)?.steps.push(r);
  for (const r of parameters.data as Row[]) childrenOf(r)?.parameters.push(r);
  for (const r of tools.data as Row[]) childrenOf(r)?.tools.push(r);

  return { data: byMethod, error: null };
}

// Several items' attribute rows, keyed by item id; the item group lives on
// itemCost, not item, so it is merged in to diff too.
async function readItemsAttributes(
  client: SupabaseClient<Database>,
  itemIds: string[],
  companyId: string
): Promise<{ data: Map<string, Row>; error: { message: string } | null }> {
  const byItem = new Map<string, Row>();
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) return { data: byItem, error: null };

  const [items, costs] = await Promise.all([
    fetchAllByIds(ids, (batch) =>
      client
        .from("item")
        .select(`id, ${ITEM_ATTRIBUTE_COLUMNS}`)
        .in("id", batch)
        .eq("companyId", companyId)
        .order("id")
    ),
    fetchAllByIds(ids, (batch) =>
      client
        .from("itemCost")
        .select("itemId, itemPostingGroupId")
        .in("itemId", batch)
        .eq("companyId", companyId)
        .order("itemId")
    )
  ]);
  if (items.error) return { data: byItem, error: items.error };
  if (costs.error) return { data: byItem, error: costs.error };

  const groupByItem = new Map(
    costs.data.map((c) => [c.itemId, c.itemPostingGroupId])
  );
  for (const { id, ...attributes } of items.data)
    byItem.set(id, {
      ...attributes,
      itemPostingGroupId: groupByItem.get(id) ?? null
    });
  return { data: byItem, error: null };
}

// Several items' active supplier parts (as getSupplierParts reads them), keyed
// by item id.
async function readSupplierPartRowsByItem(
  client: SupabaseClient<Database>,
  itemIds: string[],
  companyId: string
): Promise<{ data: Map<string, Row[]>; error: { message: string } | null }> {
  const byItem = new Map<string, Row[]>();
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) return { data: byItem, error: null };

  const res = await fetchAllByIds(ids, (batch) =>
    client
      .from("supplierPart")
      .select("*")
      .in("itemId", batch)
      .eq("companyId", companyId)
      .eq("active", true)
      .order("id")
  );
  if (res.error) return { data: byItem, error: res.error };
  for (const row of res.data as Row[]) {
    const itemId = row.itemId as string;
    byItem.set(itemId, [...(byItem.get(itemId) ?? []), row]);
  }
  return { data: byItem, error: null };
}

// Resolve item-group ids → their names for readable diff display.
async function readPostingGroupNames(
  client: SupabaseClient<Database>,
  ids: string[],
  companyId: string
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const unique = [...new Set(ids)].filter((id) => id.length > 0);
  if (unique.length === 0) return map;
  const groups = await client
    .from("itemPostingGroup")
    .select("id, name")
    .in("id", unique)
    .eq("companyId", companyId);
  for (const g of groups.data ?? []) {
    if (g.id && g.name) map.set(g.id, g.name);
  }
  return map;
}

// Resolve component item UUIDs → human-readable ids (e.g. `P000123.A`). The diff
// viewer labels each BOM line by its component; a `methodMaterial` row carries only
// the item UUID, and the client `useItems` store can miss a just-minted/placeholder
// component. Resolving here (server-side, guaranteed present) makes the label
// store-independent. Flat select scoped by companyId.
async function readItemReadableIds(
  client: SupabaseClient<Database>,
  itemIds: string[],
  companyId: string
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const unique = [...new Set(itemIds)].filter((id) => id.length > 0);
  if (unique.length === 0) return map;
  const items = await fetchAllByIds(unique, (batch) =>
    client
      .from("item")
      .select("id, readableIdWithRevision")
      .in("id", batch)
      .eq("companyId", companyId)
      .order("id")
  );
  for (const row of items.data ?? []) {
    if (row.id && row.readableIdWithRevision)
      map.set(row.id, row.readableIdWithRevision);
  }
  return map;
}

// Stamp the resolved readable id onto each material diff row (before + after) under
// `itemReadableId`, so the read-only viewer can label the line without a store
// lookup. Applied AFTER diffMethod so it never counts as a business-field change.
function stampMaterialReadableIds(
  materials: MethodDiffEntry<Row>[],
  readableIds: Map<string, string>
): void {
  for (const entry of materials) {
    for (const row of [entry.before, entry.after]) {
      const itemId = (row as { itemId?: string } | null)?.itemId;
      if (row && typeof itemId === "string") {
        const readable = readableIds.get(itemId);
        if (readable) (row as Row).itemReadableId = readable;
      }
    }
  }
}

// A methodOperationTool row references a Tool item by `toolId` (a UUID). Stamp the
// resolved readable id onto each tool child row (before + after) under
// `toolReadableId` so the viewer labels the tool by its readable id, not the UUID.
function stampToolReadableIds(
  operations: OperationDiffEntry[],
  readableIds: Map<string, string>
): void {
  for (const op of operations) {
    for (const entry of op.children?.tools ?? []) {
      for (const row of [entry.before, entry.after]) {
        const toolId = (row as { toolId?: string } | null)?.toolId;
        if (row && typeof toolId === "string") {
          const readable = readableIds.get(toolId);
          if (readable) (row as Row).toolReadableId = readable;
        }
      }
    }
  }
}

// Operation rows reference a process / work center / procedure / supplier process
// by UUID. Resolve those to human names and rewrite them IN PLACE — both the
// changedFields (old→new) and the before/after rows (add/remove property lists) —
// so the diff and merge UIs read "CNC Milling", not a raw id. Display-only, applied
// AFTER diffMethod (so it never counts as a business-field change); the release
// apply re-reads rows by id, so mutating these display rows is safe.
const OPERATION_REF_FIELDS = [
  "processId",
  "workCenterId",
  "procedureId",
  "operationSupplierProcessId",
  "assemblyInstructionId",
  "inspectionDocumentId"
] as const;
const OPERATION_REF_FIELD_SET = new Set<string>(OPERATION_REF_FIELDS);

async function stampOperationRefNames(
  client: SupabaseClient<Database>,
  operations: OperationDiffEntry[],
  companyId: string
): Promise<void> {
  // Gather every referenced id per field, from both the rows and changedFields.
  const collected: Record<string, Set<string>> = {
    processId: new Set(),
    workCenterId: new Set(),
    procedureId: new Set(),
    operationSupplierProcessId: new Set(),
    assemblyInstructionId: new Set(),
    inspectionDocumentId: new Set()
  };
  const addFrom = (row: Row | null) => {
    if (!row) return;
    for (const f of OPERATION_REF_FIELDS) {
      const v = row[f];
      if (typeof v === "string" && v) collected[f].add(v);
    }
  };
  for (const op of operations) {
    addFrom(op.before as Row | null);
    addFrom(op.after as Row | null);
    for (const [f, cf] of Object.entries(op.changedFields ?? {})) {
      if (!OPERATION_REF_FIELD_SET.has(f)) continue;
      if (typeof cf.before === "string" && cf.before)
        collected[f].add(cf.before);
      if (typeof cf.after === "string" && cf.after) collected[f].add(cf.after);
    }
  }

  const names = new Map<string, string>(); // id → display name (any ref type)
  const load = async (
    table: "process" | "workCenter" | "procedure" | "assemblyInstruction",
    ids: Set<string>
  ) => {
    const unique = [...ids];
    if (unique.length === 0) return;
    const rows = await client
      .from(table)
      .select("id, name")
      .in("id", unique)
      .eq("companyId", companyId);
    for (const r of rows.data ?? []) {
      if (r.id && r.name) names.set(r.id, r.name);
    }
  };

  // A supplier process has no name of its own — resolve it to its process name
  // (its underlying process ids join the process lookup below).
  const supplierProcessIds = [...collected.operationSupplierProcessId];
  const supplierProcessToProcess = new Map<string, string>();
  if (supplierProcessIds.length > 0) {
    const sp = await client
      .from("supplierProcess")
      .select("id, processId")
      .in("id", supplierProcessIds)
      .eq("companyId", companyId);
    for (const r of sp.data ?? []) {
      if (r.id && r.processId) {
        supplierProcessToProcess.set(r.id, r.processId);
        collected.processId.add(r.processId);
      }
    }
  }

  await Promise.all([
    load("process", collected.processId),
    load("workCenter", collected.workCenterId),
    load("procedure", collected.procedureId),
    load("assemblyInstruction", collected.assemblyInstructionId)
  ]);

  // Inspection documents have no "name" column — label them by drawing/file name.
  const inspectionDocumentIds = [...collected.inspectionDocumentId];
  if (inspectionDocumentIds.length > 0) {
    const docs = await client
      .from("inspectionDocument")
      .select("id, name, fileName")
      .in("id", inspectionDocumentIds)
      .eq("companyId", companyId);
    for (const d of docs.data ?? []) {
      if (d.id) names.set(d.id, d.name || d.fileName || d.id);
    }
  }

  for (const [spId, processId] of supplierProcessToProcess) {
    const name = names.get(processId);
    if (name) names.set(spId, name);
  }

  const rewrite = (row: Row | null) => {
    if (!row) return;
    for (const f of OPERATION_REF_FIELDS) {
      const v = row[f];
      if (typeof v === "string" && names.has(v)) row[f] = names.get(v);
    }
  };
  for (const op of operations) {
    rewrite(op.before as Row | null);
    rewrite(op.after as Row | null);
    for (const [f, cf] of Object.entries(op.changedFields ?? {})) {
      if (!OPERATION_REF_FIELD_SET.has(f)) continue;
      if (typeof cf.before === "string" && names.has(cf.before))
        cf.before = names.get(cf.before);
      if (typeof cf.after === "string" && names.has(cf.after))
        cf.after = names.get(cf.after);
    }
  }
}

/**
 * For every affected item: read the base (source Active) method as `base` and the
 * CO-owned Draft method as `target` (both REAL method tables), correlate by
 * natural keys, run the pure `diffMethod`, and collect. Each table is read once
 * for the whole notice; the diffs are then computed in memory.
 */
export async function getChangeNoticeDiff(
  client: SupabaseClient<Database>,
  changeNoticeId: string,
  companyId: string
): Promise<{ data: ChangeNoticeDiff; error: { message: string } | null }> {
  const affected = await getChangeNoticeAffectedItems(
    client,
    changeNoticeId,
    companyId
  );
  if (affected.error) return { data: { items: [] }, error: affected.error };

  // A Version's draft is on the same item; Revision / Replacement Part / New Part
  // draft a new item (a New Part's IS its own item).
  const draftItemIdOf = (a: ChangeNoticeAffectedItemWithLabel) =>
    a.newItemId ?? a.itemId;
  // Supplier parts on the draft item (Revision/Replacement Part/New Part; a
  // Version shares the live item's suppliers, which are not a CO change).
  const diffsSupplierParts = (a: ChangeNoticeAffectedItemWithLabel) =>
    draftItemIdOf(a) !== a.itemId || a.changeType === "New Part";

  const [methods, attributes, supplierParts] = await Promise.all([
    readMethodsRows(
      client,
      affected.data.flatMap((a) =>
        [a.baseMakeMethodId, a.draftMakeMethodId].filter(
          (id): id is string => !!id
        )
      ),
      companyId
    ),
    readItemsAttributes(
      client,
      affected.data.flatMap((a) => [a.itemId, draftItemIdOf(a)]),
      companyId
    ),
    readSupplierPartRowsByItem(
      client,
      affected.data
        .filter(diffsSupplierParts)
        .flatMap((a) =>
          a.changeType === "Revision"
            ? [draftItemIdOf(a), a.itemId]
            : [draftItemIdOf(a)]
        ),
      companyId
    )
  ]);
  const failed = methods.error ?? attributes.error ?? supplierParts.error;
  if (failed) return { data: { items: [] }, error: failed };

  // Copies: correlate() and the name stamping below write into the rows.
  const methodRows = (id: string | null): MethodRows =>
    structuredClone((id && methods.data.get(id)) || NO_METHOD_ROWS);
  const attributeRow = (itemId: string): Row | null =>
    structuredClone(attributes.data.get(itemId) ?? null);

  const diffs = affected.data.map((affectedItem) => {
    const base = methodRows(affectedItem.baseMakeMethodId);
    const target = methodRows(affectedItem.draftMakeMethodId);

    // Reconstruct source pointers by natural key.
    correlate(base.materials, target.materials, "itemId", MATERIAL_SOURCE_KEY);
    correlate(
      base.operations,
      target.operations,
      "order",
      OPERATION_SOURCE_KEY
    );
    for (const top of target.operations) {
      const baseOpId = top[OPERATION_SOURCE_KEY];
      const topId = top.id;
      if (typeof baseOpId !== "string" || typeof topId !== "string") continue;
      const bKids = base.children[baseOpId];
      const tKids = target.children[topId];
      if (!bKids || !tKids) continue;
      correlate(bKids.steps, tKids.steps, "name", CHILD_SOURCE_KEY);
      correlate(bKids.parameters, tKids.parameters, "key", CHILD_SOURCE_KEY);
      correlate(bKids.tools, tKids.tools, "toolId", CHILD_SOURCE_KEY);
    }

    // A New Part is net-new: no predecessor item, so `newItemId === itemId`.
    // Its whole attribute set + supplier parts are additions, not old→new edits.
    const isNewPart = affectedItem.changeType === "New Part";

    // Attribute diff: base = source item columns; target = the draft item's
    // columns. For a Version both sides are the same row (no attribute change);
    // a New Part has a null base, so every attribute is an addition.
    const draftItemId = draftItemIdOf(affectedItem);
    const baseAttributes = attributeRow(affectedItem.itemId);
    const targetAttributes =
      draftItemId === affectedItem.itemId
        ? baseAttributes
        : attributeRow(draftItemId);

    // A Revision is diffed against the source revision it was copied from; the
    // other two start with none, so theirs are all additions.
    const ownSupplierParts = diffsSupplierParts(affectedItem);
    const diff = diffMethod({
      baseMaterials: base.materials,
      targetMaterials: target.materials,
      baseOperations: base.operations,
      targetOperations: target.operations,
      baseAttributes: isNewPart ? null : baseAttributes,
      targetAttributes,
      baseOperationChildren: base.children,
      targetOperationChildren: target.children,
      baseSupplierParts:
        ownSupplierParts && affectedItem.changeType === "Revision"
          ? (supplierParts.data.get(affectedItem.itemId) ?? [])
          : null,
      targetSupplierParts: ownSupplierParts
        ? (supplierParts.data.get(draftItemId) ?? [])
        : []
    });
    const componentIds = [...base.materials, ...target.materials]
      .map((m) => m.itemId)
      .filter((id): id is string => typeof id === "string");
    return { affectedItem, diff, componentIds };
  });

  // Label BOM lines by their component's readable id and BOP tools by the tool
  // item's readable id (both reference item UUIDs) — store-independent.
  const allOperations = diffs.flatMap(({ diff }) => diff.operations);
  const toolIds = allOperations.flatMap((op) =>
    (op.children?.tools ?? [])
      .flatMap((tool) => [tool.before, tool.after])
      .map((row) => (row as { toolId?: string } | null)?.toolId)
      .filter((id): id is string => typeof id === "string")
  );
  const readableIds = await readItemReadableIds(
    client,
    [...diffs.flatMap(({ componentIds }) => componentIds), ...toolIds],
    companyId
  );
  for (const { diff } of diffs) {
    stampMaterialReadableIds(diff.materials, readableIds);
    stampToolReadableIds(diff.operations, readableIds);
  }
  await stampOperationRefNames(client, allOperations, companyId);

  // Resolve the item-group id → name so the attribute diff reads "Group A →
  // Group B" instead of opaque ids. A modified attribute carries the id in
  // `changedFields`; an added/removed one (a New Part) carries it on the raw
  // before/after row that the full-property list renders directly.
  const allAttributes = diffs.flatMap(({ diff }) => diff.attributes);
  const groupIds = allAttributes.flatMap((a) => {
    const ids: string[] = [];
    const cf = a.changedFields?.itemPostingGroupId;
    if (cf) {
      if (typeof cf.before === "string") ids.push(cf.before);
      if (typeof cf.after === "string") ids.push(cf.after);
    }
    for (const row of [a.before, a.after]) {
      const gid = (row as { itemPostingGroupId?: unknown } | null)
        ?.itemPostingGroupId;
      if (typeof gid === "string") ids.push(gid);
    }
    return ids;
  });
  if (groupIds.length > 0) {
    const names = await readPostingGroupNames(client, groupIds, companyId);
    for (const a of allAttributes) {
      const cf = a.changedFields?.itemPostingGroupId;
      if (cf) {
        if (typeof cf.before === "string")
          cf.before = names.get(cf.before) ?? cf.before;
        if (typeof cf.after === "string")
          cf.after = names.get(cf.after) ?? cf.after;
      }
      for (const row of [a.before, a.after]) {
        const r = row as { itemPostingGroupId?: unknown } | null;
        if (r && typeof r.itemPostingGroupId === "string") {
          r.itemPostingGroupId =
            names.get(r.itemPostingGroupId) ?? r.itemPostingGroupId;
        }
      }
    }
  }

  return {
    data: {
      items: diffs.map(({ affectedItem, diff }) => ({
        affectedItemId: affectedItem.id,
        itemId: affectedItem.itemId,
        materials: diff.materials,
        operations: diff.operations,
        attributes: diff.attributes,
        supplierParts: diff.supplierParts
      }))
    },
    error: null
  };
}

/**
 * Create a presigned upload URL for a CAD model (STEP or another supported
 * format). First step of the two-step model upload: PUT the file bytes to the
 * returned `signedUrl`, then call `insertModelUpload` with the returned `modelId`,
 * `path` and the file's size in bytes. The file is staged in the `temp-staging`
 * bucket, as the browser upload does, so models up to 2.5 GB are accepted.
 */
export async function createModelUploadUrl(
  client: SupabaseClient<Database>,
  args: { companyId: string; name: string }
) {
  const extension = args.name.split(".").pop()?.toLowerCase() ?? "";
  if (!supportedModelTypes.includes(extension)) {
    return {
      data: null,
      error: {
        message: `Unsupported model file "${args.name}": use ${supportedModelTypes.join(", ")}`
      }
    };
  }
  const modelId = nanoid();
  const path = `${args.companyId}/models/${modelId}.${extension}`;
  const signed = await storage(client)
    .from(TEMP_STAGING_BUCKET)
    .createSignedUploadUrl(path, { upsert: true });
  if (signed.error) return { data: null, error: signed.error };
  return { data: { ...signed.data, modelId, path }, error: null };
}

const modelUploadTargets = [
  "item",
  "job",
  "salesRfqLine",
  "quoteLine",
  "salesOrderLine"
] as const;

/** Whether `path` is the one `createModelUploadUrl` minted for this model. */
export function isModelUploadPath(
  companyId: string,
  modelId: string,
  path: string
) {
  return (
    path.startsWith(`${companyId}/models/${modelId}.`) &&
    !isUnsafeStoragePath(path)
  );
}

/**
 * Record a CAD model uploaded with `createModelUploadUrl`, as the CAD model
 * dropzone does, and make it the model of the records named: an item, a job, a
 * sales RFQ line, a quote line and/or a sales order line (a line and its item
 * together, as the dropzone does). With none the model is only recorded; pass
 * its id as `modelUploadId` to `upsertPart` or `upsertJob` later. The new row
 * starts the optimisation job itself (the `queue_model_pipeline` handler on
 * `modelUpload`), which also renders the thumbnail. Set `convert` for a STEP
 * file whose assembly structure is needed (assembly instructions, step slides).
 */
export async function insertModelUpload(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    createdBy: string;
    modelId: string;
    /** The `path` returned by `createModelUploadUrl`. */
    path: string;
    /** The file name, shown in the viewer. */
    name: string;
    /** The file's size in bytes. */
    size: number;
    itemId?: string;
    jobId?: string;
    salesRfqLineId?: string;
    quoteLineId?: string;
    salesOrderLineId?: string;
    /** Convert a STEP file into an assembly (GLB + graph) now, not on first use. */
    convert?: boolean;
  }
) {
  const { companyId, createdBy, modelId, path, name, size } = args;
  // The path comes from the caller: it must be the one minted for this model,
  // inside this tenant's storage prefix.
  if (!isModelUploadPath(companyId, modelId, path)) {
    return { data: null, error: { message: "Invalid model path" } };
  }

  const ids = {
    item: args.itemId,
    job: args.jobId,
    salesRfqLine: args.salesRfqLineId,
    quoteLine: args.quoteLineId,
    salesOrderLine: args.salesOrderLineId
  };
  const targets = modelUploadTargets.flatMap((table) => {
    const id = ids[table];
    return id ? [{ table, id }] : [];
  });

  // Check the records first, so a wrong id does not leave an unattached model.
  const found = await Promise.all(
    targets.map(({ table, id }) =>
      client
        .from(table)
        .select("id")
        .eq("id", id)
        .eq("companyId", companyId)
        .maybeSingle()
    )
  );
  for (const [index, result] of found.entries()) {
    if (result.error) return { data: null, error: result.error };
    if (!result.data) {
      return {
        data: null,
        error: { message: `${targets[index]!.table} not found` }
      };
    }
  }

  const inserted = await client.from("modelUpload").insert({
    id: modelId,
    modelPath: path,
    name,
    size,
    // Frozen as-uploaded bytes: `size` is later overwritten with the compacted
    // (.zst) stored size, but the viewer's reduction badge compares the original.
    originalSize: size,
    // Frozen as-uploaded path: `modelPath` is later repointed at the compacted
    // artifact (STEP → `.xbf.zst`), but downloads must serve the original bytes.
    // Mesh compaction nulls this again (its `.zst` decompresses to the original).
    originalPath: path,
    companyId,
    createdBy
  });
  if (inserted.error) return { data: null, error: inserted.error };

  const linked = await Promise.all(
    targets.map(({ table, id }) =>
      client
        .from(table)
        .update({ modelUploadId: modelId })
        .eq("id", id)
        .eq("companyId", companyId)
        .select("id")
        .maybeSingle()
    )
  );
  const failed = linked.findIndex((result) => result.error || !result.data);
  const failedTable = failed === -1 ? null : targets[failed]!.table;
  if (failedTable) {
    logger.error("Failed to attach a model upload", {
      companyId,
      modelUploadId: modelId,
      table: failedTable,
      error: linked[failed]!.error
    });
  }

  const { trigger } = await import("@carbon/jobs");
  const isStep = [".step", ".stp"].some((ext) =>
    path.toLowerCase().endsWith(ext)
  );
  if (args.convert && isStep) {
    // Skipped by the job when no assembler is configured; the viewer then
    // parses the raw model.
    try {
      await trigger("assembly-convert", {
        companyId,
        modelUploadId: modelId,
        userId: createdBy
      });
    } catch (e) {
      logger.error("Failed to start model conversion", {
        companyId,
        modelUploadId: modelId,
        error: e
      });
    }
  }

  if (failedTable) {
    // The model row stands (and is processed); only the link is missing.
    return {
      data: null,
      error: linked[failed]!.error ?? {
        message: `The model ${modelId} was saved but could not be attached to the ${failedTable}`
      }
    };
  }
  return { data: { modelUploadId: modelId }, error: null };
}

const thumbnailExtensions = ["png", "jpg", "jpeg", "webp"];

/**
 * Create a presigned upload URL for an item's own thumbnail image (PNG, JPEG or
 * WebP). PUT the bytes to `signedUrl`, then call `updateItemThumbnail` with the
 * returned `path`. An item thumbnail is shown in place of the one rendered from
 * its model.
 */
export async function createItemThumbnailUploadUrl(
  client: SupabaseClient<Database>,
  args: { companyId: string; itemId: string; name: string }
) {
  const extension = args.name.split(".").pop()?.toLowerCase() ?? "";
  if (!thumbnailExtensions.includes(extension)) {
    return {
      data: null,
      error: {
        message: `Unsupported thumbnail "${args.name}": use ${thumbnailExtensions.join(", ")}`
      }
    };
  }
  const path = `${args.companyId}/thumbnails/${args.itemId}/${nanoid()}.${extension}`;
  const signed = await storage(client)
    .company(args.companyId)
    .createSignedUploadUrl(path, { upsert: true });
  if (signed.error) return { data: null, error: signed.error };
  return { data: { ...signed.data, path }, error: null };
}

/**
 * Set an item's thumbnail to an image uploaded with
 * `createItemThumbnailUploadUrl`, or clear it (`thumbnailPath: null`) to show
 * the one rendered from its model.
 */
export async function updateItemThumbnail(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    itemId: string;
    thumbnailPath: string | null;
    updatedBy: string;
  }
) {
  const { companyId, itemId, thumbnailPath, updatedBy } = args;
  if (
    thumbnailPath !== null &&
    (!thumbnailPath.startsWith(`${companyId}/thumbnails/${itemId}/`) ||
      isUnsafeStoragePath(thumbnailPath))
  ) {
    return { data: null, error: { message: "Invalid thumbnail path" } };
  }
  return client
    .from("item")
    .update({ thumbnailPath, updatedBy })
    .eq("id", itemId)
    .eq("companyId", companyId)
    .select("id, thumbnailPath")
    .single();
}

/**
 * Create a presigned upload URL for an item (part/material/tool/consumable/service)
 * document. First step of the two-step upload flow: PUT the file bytes to the
 * returned `signedUrl`, then call `documents_insertUploadedDocument` with the
 * returned `path`, the item's type as `sourceDocument`, and
 * `sourceDocumentId: itemId`.
 *       (packages/files/AGENTS.md): a non-browser caller mints a staged
 *       upload URL, then insertUploadedDocument converts and lands it.
 */
export async function createItemDocumentUploadUrl(
  client: SupabaseClient<Database>,
  args: { companyId: string; itemId: string; name: string }
) {
  return createDocumentUploadUrl(client, {
    companyId: args.companyId,
    folder: "parts",
    entityId: args.itemId,
    name: args.name
  });
}
// An item page's layout and its tab loaders run in ONE request and each read the
// item's methods and change notices. These share that read across the loaders;
// on a mutation they are plain calls, so a revalidation never sees stale rows.

export const getMakeMethodsOnce = (
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) =>
  oncePerRead(`makeMethods:${companyId}:${itemId}`, () =>
    getMakeMethods(client, itemId, companyId)
  );

export const getMakeMethodByIdOnce = (
  client: SupabaseClient<Database>,
  makeMethodId: string,
  companyId: string
) =>
  oncePerRead(`makeMethod:${companyId}:${makeMethodId}`, () =>
    getMakeMethodById(client, makeMethodId, companyId)
  );

export const findChangeNoticesForItemOnce = (
  client: SupabaseClient<Database>,
  args: { itemId: string; companyId: string }
) =>
  oncePerRead(`changeNotices:${args.companyId}:${args.itemId}`, () =>
    findChangeNoticesForItem(client, args)
  );

export async function getItemChangeNoticeDataOnce(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  const [changeNotices, changeNoticeTypes] = await Promise.all([
    findChangeNoticesForItemOnce(client, { itemId, companyId }),
    getChangeNoticeTypesList(client, companyId)
  ]);
  return {
    changeNotices: changeNotices.data,
    changeNoticeTypes: changeNoticeTypes.data ?? []
  };
}

// Release-lock helpers — gate BOM/BOP mutations on a released (Production)
// revision. A Production revision is the controlled, released make method;
// changes must flow through a change notice. The pending revision an ECO creates
// is Design/Prototype (NOT Production), so it stays editable.

export type ReleaseControl = (typeof plmReleaseControl)[number];

type ItemRevisionStatus = Database["public"]["Enums"]["itemRevisionStatus"];

export const LOCKED_REVISION_MESSAGE =
  "This revision is released (Production). Open a change notice to modify it.";

export type LockKind =
  | "item"
  | "makeMethod"
  | "material"
  | "operation"
  | "step"
  | "tool"
  | "parameter";

export type RevisionLock = {
  isLocked: boolean;
  releaseControl: ReleaseControl;
  revisionStatus: ItemRevisionStatus | null;
};

export type LockCheck =
  | { ok: true; warn: false }
  | { ok: true; warn: true; message: string }
  | { ok: false; warn: false; message: string };

export function getLockVerdict(lock: {
  isLocked: boolean;
  releaseControl: ReleaseControl;
}): LockCheck {
  if (!lock.isLocked || lock.releaseControl === "off") {
    return { ok: true, warn: false };
  }
  if (lock.releaseControl === "warn") {
    return { ok: true, warn: true, message: LOCKED_REVISION_MESSAGE };
  }
  return { ok: false, warn: false, message: LOCKED_REVISION_MESSAGE };
}

/**
 * Why a CAD sync must not write this BOM, or null: a change notice's Draft at
 * any stage, a Draft waiting on its release (`methodNotEditable`), a method
 * whose changes need approval, or a Production revision under `enforce` (`checkRevisionLock`).
 */
export function methodWriteRefusal(
  target: {
    changeOrderId: string | null | undefined;
    revisionStatus: ItemRevisionStatus | null | undefined;
    releasePending?: boolean;
    /** An approval rule covers it and it has content (`approvalGuardedMethods`). */
    needsApproval?: boolean;
  },
  context: { noticeNumber?: string | null; releaseControl: ReleaseControl }
): string | null {
  if (target.changeOrderId) {
    return `its make method is a Draft on ${context.noticeNumber ? `change notice ${context.noticeNumber}` : "a change notice"}. Change the BOM there.`;
  }
  if (target.releasePending) {
    return "its make method is waiting for release approval. Withdraw the request to change it.";
  }
  if (target.needsApproval) {
    return "changes to its make method need approval. Change the BOM in the method editor and submit it for approval.";
  }
  const verdict = getLockVerdict({
    isLocked: target.revisionStatus === "Production",
    releaseControl: context.releaseControl
  });
  return verdict.ok ? null : verdict.message;
}

type MethodLock = {
  revisionStatus: ItemRevisionStatus | null;
  changeNoticeId: string | null;
  changeNoticeStatus: string | null;
};

const NO_LOCK: MethodLock = {
  revisionStatus: null,
  changeNoticeId: null,
  changeNoticeStatus: null
};

// The FK chain from each lock kind up to its owning make method, expressed once.
// The two lock inputs (the item's revisionStatus and the owning change notice's
// status) hang off that method, so one nested select answers both — walking the
// chain twice would double a query that runs on every BOM/BOP mutation.
// `methodMaterial` has two FKs to `makeMethod` (makeMethodId and
// materialMakeMethodId); the parent method is methodMaterial_methodId_fkey.
const METHOD_LOCK_SOURCE = "changeOrder(id, status), item(revisionStatus)";

const methodLockQueries = {
  makeMethod: ["makeMethod", METHOD_LOCK_SOURCE],
  material: [
    "methodMaterial",
    `makeMethod!methodMaterial_methodId_fkey(${METHOD_LOCK_SOURCE})`
  ],
  operation: ["methodOperation", `makeMethod(${METHOD_LOCK_SOURCE})`],
  step: [
    "methodOperationStep",
    `methodOperation(makeMethod(${METHOD_LOCK_SOURCE}))`
  ],
  tool: [
    "methodOperationTool",
    `methodOperation(makeMethod(${METHOD_LOCK_SOURCE}))`
  ],
  parameter: [
    "methodOperationParameter",
    `methodOperation(makeMethod(${METHOD_LOCK_SOURCE}))`
  ]
} as const satisfies Partial<Record<LockKind, readonly [string, string]>>;

// Every base query is scoped by companyId (defense-in-depth; the id is a global
// UUID but tenant scoping is a golden rule). The lock is advisory — RLS +
// authorize are the real boundary — so a null/unresolvable status
// leaves the gate open by design (see checkRevisionLock).
async function resolveMethodLock(
  client: SupabaseClient<Database>,
  kind: LockKind,
  id: string,
  companyId: string
): Promise<MethodLock> {
  if (kind === "item") {
    const item = await client
      .from("item")
      .select("revisionStatus")
      .eq("id", id)
      .eq("companyId", companyId)
      .maybeSingle();
    // item.changeOrderId is a PERMANENT back-link stamped at release (not cleared
    // like makeMethod's), so it means "was created by" — never "is owned by".
    // Resolving it would lock every CO-created item forever once its CO hit Done.
    return { ...NO_LOCK, revisionStatus: item.data?.revisionStatus ?? null };
  }

  const [table, select] = methodLockQueries[kind];
  const result = await client
    .from(table)
    .select(select)
    .eq("id", id)
    .eq("companyId", companyId)
    .maybeSingle();

  // The select is built from a lookup, so PostgREST's row typing degrades to a
  // generic shape — narrow it once, here, rather than at each read below.
  const method = unwrapMakeMethod(result.data as MethodLockRow | null, kind);
  return {
    revisionStatus: method?.item?.revisionStatus ?? null,
    changeNoticeId: method?.changeOrder?.id ?? null,
    changeNoticeStatus: method?.changeOrder?.status ?? null
  };
}

type MakeMethodLockRow = {
  changeOrder: { id: string; status: string | null } | null;
  item: { revisionStatus: ItemRevisionStatus | null } | null;
};

type MethodLockRow =
  | MakeMethodLockRow
  | { makeMethod: MakeMethodLockRow | null }
  | { methodOperation: { makeMethod: MakeMethodLockRow | null } | null };

function unwrapMakeMethod(
  row: MethodLockRow | null,
  kind: LockKind
): MakeMethodLockRow | null {
  if (!row) return null;
  if (kind === "makeMethod") return row as MakeMethodLockRow;
  if (kind === "tool" || kind === "parameter" || kind === "step") {
    return (
      (row as { methodOperation: { makeMethod: MakeMethodLockRow | null } })
        .methodOperation?.makeMethod ?? null
    );
  }
  return (row as { makeMethod: MakeMethodLockRow | null }).makeMethod ?? null;
}

async function getReleaseControl(
  client: SupabaseClient<Database>,
  companyId: string
): Promise<ReleaseControl> {
  const settings = await getCompanySettings(client, companyId);
  return (settings.data?.plmReleaseControl ?? "enforce") as ReleaseControl;
}

/**
 * Read variant for loaders that need the raw lock state (revisionStatus +
 * releaseControl) to drive read-only UI. A revision is locked ONLY when it is
 * "Production".
 */
export async function getRevisionLock(
  client: SupabaseClient<Database>,
  args: { itemId: string | null; companyId: string }
): Promise<RevisionLock> {
  const [lock, releaseControl] = await Promise.all([
    args.itemId
      ? resolveMethodLock(client, "item", args.itemId, args.companyId)
      : Promise.resolve(NO_LOCK),
    getReleaseControl(client, args.companyId)
  ]);

  return {
    isLocked: lock.revisionStatus === "Production",
    releaseControl,
    revisionStatus: lock.revisionStatus
  };
}

/**
 * The single guard entry point for mutation routes: resolves the entity's
 * parent item and returns the enforce/warn/off verdict. A missing/null id
 * (cannot resolve) leaves the lock unlocked, so the gate is safely skipped.
 */
export async function checkRevisionLock(
  client: SupabaseClient<Database>,
  args: { kind: LockKind; id: string | null | undefined; companyId: string }
): Promise<LockCheck> {
  const [lock, releaseControl] = await Promise.all([
    args.id
      ? resolveMethodLock(client, args.kind, args.id, args.companyId)
      : Promise.resolve(NO_LOCK),
    getReleaseControl(client, args.companyId)
  ]);

  // Hard block, independent of releaseControl — releaseControl only governs the
  // revision lock.
  const changeNoticeLock = lock.changeNoticeId
    ? await getChangeNoticeEngineeringLock(
        lock.changeNoticeId,
        lock.changeNoticeStatus
      )
    : null;
  if (changeNoticeLock) {
    return { ok: false, warn: false, message: changeNoticeLock };
  }

  return getLockVerdict({
    isLocked: lock.revisionStatus === "Production",
    releaseControl
  });
}

/**
 * The first refusal among several locks, else the first warning. An update
 * that can move a row checks both the method it leaves and the one it joins.
 */
export async function checkRevisionLocks(
  client: SupabaseClient<Database>,
  companyId: string,
  targets: { kind: LockKind; id: string | null | undefined }[]
): Promise<LockCheck> {
  const checks = await Promise.all(
    targets.map((target) => checkRevisionLock(client, { ...target, companyId }))
  );
  return (
    checks.find((check) => !check.ok) ??
    checks.find((check) => check.warn) ?? { ok: true, warn: false }
  );
}

/**
 * Why a step, a slide or a step link cannot change, or null. Only a Draft
 * method's steps change. The release lock is the caller's: its warning is
 * returned with the write.
 */
export async function methodStepRefusal(
  client: SupabaseClient<Database>,
  companyId: string,
  ref: { operationId: string } | { stepId: string } | { slideId: string }
): Promise<string | null> {
  let operationId: string | null = null;
  if ("operationId" in ref) {
    operationId = ref.operationId;
  } else if ("stepId" in ref) {
    const step = await client
      .from("methodOperationStep")
      .select("operationId")
      .eq("id", ref.stepId)
      .eq("companyId", companyId)
      .maybeSingle();
    operationId = step.data?.operationId ?? null;
  } else {
    const slide = await client
      .from("methodOperationStepSlide")
      .select("methodOperationStep(operationId)")
      .eq("id", ref.slideId)
      .eq("companyId", companyId)
      .maybeSingle();
    operationId = slide.data?.methodOperationStep?.operationId ?? null;
  }
  if (!operationId) return "Failed to find method operation";

  try {
    await assertMethodOperationIsDraft(client, operationId);
    return null;
  } catch (err) {
    return err instanceof Error
      ? err.message
      : "Failed to find method operation";
  }
}

// =============================================================================
// Change Notices — server-only helpers (imports @carbon/jobs).
// =============================================================================

type ChangeNoticeEditScope = "engineering" | "workflow";

// Why a change notice's engineering content cannot be edited, or null. An
// approval request can only be pending at Engineering Complete (approval gates
// the move to Implementation), so only that stage pays for the lookup;
// approvalRequest is service-role only.
async function getChangeNoticeEngineeringLock(
  changeNoticeId: string,
  status: string | null | undefined
): Promise<string | null> {
  return engineeringLockMessage(
    status,
    needsApprovalLookup(status) &&
      (await hasPendingApproval(
        getCarbonServiceRole(),
        "changeOrder",
        changeNoticeId
      ))
  );
}

/**
 * getChangeNoticeEngineeringLock for several notices, with one approval
 * lookup for all of them: notice id → why it is locked, or null.
 */
export async function getChangeNoticeEngineeringLocks(
  companyId: string,
  notices: Array<{ id: string; status: string | null }>
): Promise<Map<string, string | null>> {
  const awaitingApproval = await pendingApprovalDocumentIds(
    getCarbonServiceRole(),
    {
      documentType: "changeOrder",
      documentIds: notices
        .filter((notice) => needsApprovalLookup(notice.status))
        .map((notice) => notice.id),
      companyId
    }
  );
  return new Map(
    notices.map((notice) => [
      notice.id,
      engineeringLockMessage(notice.status, awaitingApproval.has(notice.id))
    ])
  );
}

const needsApprovalLookup = (status: string | null | undefined) =>
  status === "Engineering Complete";

function engineeringLockMessage(
  status: string | null | undefined,
  awaitingApproval: boolean
): string | null {
  if (!canEditChangeNoticeEngineering(status)) {
    return changeNoticeLockedMessage(status);
  }
  return awaitingApproval ? changeNoticeAwaitingApprovalMessage : null;
}

/**
 * One status read + predicate. Mutation routes call this before writing; the
 * UI disable is cosmetic on top of it.
 */
export async function requireChangeNoticeEditable(
  client: SupabaseClient<Database>,
  args: {
    changeNoticeId: string;
    companyId: string;
    scope: ChangeNoticeEditScope;
  }
): Promise<{ error: { message: string }; data: null } | null> {
  const existing = await client
    .from("changeOrder")
    .select("status")
    .eq("id", args.changeNoticeId)
    .eq("companyId", args.companyId)
    .maybeSingle();

  if (existing.error || !existing.data) {
    return { error: { message: "Could not find change notice" }, data: null };
  }

  const { status } = existing.data;
  const message =
    args.scope === "engineering"
      ? await getChangeNoticeEngineeringLock(args.changeNoticeId, status)
      : canEditChangeNoticeWorkflow(status)
        ? null
        : changeNoticeLockedMessage(status);

  return message ? { error: { message }, data: null } : null;
}

/**
 * A child row (affected item, action task) is addressed by its own id, so its
 * notice is the one the row belongs to, not one the caller names.
 */
export async function requireChangeNoticeChildEditable(
  client: SupabaseClient<Database>,
  args: {
    table: "changeOrderAffectedItem" | "changeOrderActionTask";
    id: string;
    companyId: string;
    scope: ChangeNoticeEditScope;
  }
): Promise<{ error: { message: string }; data: null } | null> {
  const row = await client
    .from(args.table)
    .select("changeOrderId")
    .eq("id", args.id)
    .eq("companyId", args.companyId)
    .maybeSingle();
  if (row.error || !row.data) {
    return {
      error: { message: "Could not find the change notice record" },
      data: null
    };
  }
  return requireChangeNoticeEditable(client, {
    changeNoticeId: row.data.changeOrderId,
    companyId: args.companyId,
    scope: args.scope
  });
}

/**
 * The inverse gate: an item owned by an open change notice must not get a manual
 * revision, because the notice authors it. Fails closed — a lookup we couldn't
 * read cannot prove the item is free.
 */
export async function requireItemChangeNoticeUnlocked(
  client: SupabaseClient<Database>,
  args: { itemId: string; companyId: string }
): Promise<{ error: { message: string }; data: null } | null> {
  const open = await findChangeNoticesForItem(client, {
    itemId: args.itemId,
    companyId: args.companyId,
    statuses: changeNoticeOpenStatuses
  });

  if (open.error) {
    return {
      error: { message: "Could not check open change notices for this item" },
      data: null
    };
  }

  if (open.data.length === 0) return null;

  const ids = open.data.map((co) => co.changeOrderId).join(", ");
  return {
    error: {
      message: `This item is open in change notice ${ids}. Release it to create new revisions.`
    },
    data: null
  };
}

/**
 * Child rows (affected items, action tasks) are addressed by their own id, so
 * authorizing the change notice in the URL proves nothing about the row being
 * mutated — an editable notice's URL would otherwise let a user mutate a frozen
 * notice's rows. Same failure contract as requireEditableChangeNoticeRoute;
 * null means the route may proceed.
 */
export async function requireChangeNoticeChildRoute(
  request: Request,
  args: {
    client: SupabaseClient<Database>;
    table: "changeOrderAffectedItem" | "changeOrderActionTask";
    id: string;
    changeNoticeId: string;
    companyId: string;
  }
) {
  const row = await args.client
    .from(args.table)
    .select("id")
    .eq("id", args.id)
    .eq("changeOrderId", args.changeNoticeId)
    .eq("companyId", args.companyId)
    .maybeSingle();

  if (row.error || !row.data) {
    const message = "Record does not belong to this change notice";
    return data(
      { success: false },
      await flash(request, error(row.error, message))
    );
  }

  return null;
}

/**
 * The route-level guard: resolves the change notice from the URL, checks the
 * scope, and returns the flashed failure response so all eight mutation routes
 * share one failure contract. Returns null when the route may proceed.
 */
export async function requireEditableChangeNoticeRoute(
  request: Request,
  args: {
    client: SupabaseClient<Database>;
    changeNoticeId: string | undefined;
    companyId: string;
    scope: ChangeNoticeEditScope;
  }
) {
  if (!args.changeNoticeId) throw new Error("Could not find id");

  const locked = await requireChangeNoticeEditable(args.client, {
    changeNoticeId: args.changeNoticeId,
    companyId: args.companyId,
    scope: args.scope
  });
  if (!locked) return null;

  return data(
    { success: false },
    await flash(request, error(locked.error, locked.error.message))
  );
}

/**
 * Maps a notifying stage to its notification event. Only Start, Implementation
 * and Done notify; Draft and Engineering Complete are silent, so callers simply
 * don't invoke this for those stages.
 */
export const changeNoticeStageEvent: Record<string, NotificationEvent> = {
  Start: NotificationEvent.ChangeNoticeStarted,
  Implementation: NotificationEvent.ChangeNoticeImplementation,
  Done: NotificationEvent.ChangeNoticeDone
};

/**
 * Notifies the people involved in the CO — its assignee plus every action-task
 * assignee — on a stage entry (best-effort). Deliberately NOT a company-wide
 * broadcast; the notify function dedupes and drops the acting user itself.
 */
export async function notifyChangeNoticeTransition(args: {
  client: SupabaseClient<Database>;
  event: NotificationEvent;
  changeNoticeId: string;
  companyId: string;
  userId: string;
}): Promise<void> {
  try {
    const [changeNotice, actionTasks] = await Promise.all([
      args.client
        .from("changeOrder")
        .select("assignee")
        .eq("id", args.changeNoticeId)
        .eq("companyId", args.companyId)
        .single(),
      args.client
        .from("changeOrderActionTask")
        .select("assignee")
        .eq("changeOrderId", args.changeNoticeId)
        .eq("companyId", args.companyId)
        .not("assignee", "is", null)
    ]);

    if (changeNotice.error) {
      logger.error("Failed to resolve change notice for CO notification", {
        error: changeNotice.error,
        changeNoticeId: args.changeNoticeId,
        companyId: args.companyId
      });
      return;
    }

    if (actionTasks.error) {
      logger.error("Failed to resolve CO action-task assignees", {
        error: actionTasks.error,
        changeNoticeId: args.changeNoticeId,
        companyId: args.companyId
      });
    }

    const userIds = [
      ...new Set(
        [
          changeNotice.data?.assignee,
          ...(actionTasks.data ?? []).map((task) => task.assignee)
        ].filter((id): id is string => !!id)
      )
    ];

    if (userIds.length === 0) return;

    await trigger("notify", {
      event: args.event,
      companyId: args.companyId,
      documentId: args.changeNoticeId,
      recipient: { type: "users", userIds },
      from: args.userId
    });
  } catch (e) {
    logger.error("Failed to trigger change notice notification", { error: e });
  }
}

// =============================================================================
// applyChangeNotice — the top-to-bottom "release", run on the Implementation →
// Done transition (this function IS that transition). It materializes each
// affected item's CO-staged end-state onto a NEW inactive revision, activates
// it, then auto-writes the oldRev → newRev supersession.
//
// Atomicity: createRevision + activateMethodVersion call the get-method /
// convert operations, each of which commits its own transaction, so this CANNOT
// be one Kysely transaction. The apply is therefore an idempotent, CAS-guarded orchestration:
//   - PER-AFFECTED-ITEM idempotency: each changeOrderAffectedItem gets its
//     created revision id stamped into `newItemId` at the END of its processing.
//     A re-run skips any affected item whose `newItemId` is already set, so a
//     partial failure re-run resumes at the first unprocessed item instead of
//     re-creating revisions.
//   - CO-LEVEL idempotency: the final flip to 'Done' is a compare-and-swap on
//     status='Implementation', so a re-run can't double-transition the CO; only
//     the closing status flip is transactional.
// =============================================================================
export async function applyChangeNotice(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: {
    changeNoticeId: string;
    userId: string;
    /** `ctx.inPerson`: a release only an approver may make needs it. */
    inPerson: boolean;
    companyId: string;
  }
): Promise<{ data: { id: string } | null; error: { message: string } | null }> {
  const { changeNoticeId, userId, companyId } = args;

  const cn = await client
    .from("changeOrder")
    .select("id, status")
    .eq("id", changeNoticeId)
    .eq("companyId", companyId)
    .single();
  if (cn.error || !cn.data) {
    return { data: null, error: ruleError("Change notice not found") };
  }
  if (cn.data.status !== "Implementation") {
    return { data: null, error: { message: changeNoticeUpdatedElsewhere } };
  }

  const unapproved = await changeNoticeReleaseRefusal(db, {
    changeNoticeId,
    companyId,
    userId,
    inPerson: args.inPerson
  });
  if (unapproved) return { data: null, error: ruleError(unapproved) };

  // Load the affected items with change type + draft refs + cutover config.
  // v2: the draft make method already holds the edited BOM/BOP; release just
  // activates it (and reveals the new item for Revision/New Part). Idempotency
  // is per-item inside releaseAffectedItem (skip once the draft is no longer
  // CO-owned).
  const affectedItems = await client
    .from("changeOrderAffectedItem")
    .select(
      "id, itemId, changeType, draftMakeMethodId, baseMakeMethodId, newItemId, supersessionMode, discontinuationDate, successorEffectivityDate"
    )
    .eq("changeOrderId", changeNoticeId)
    .eq("companyId", companyId)
    .order("sortOrder", { ascending: true })
    .order("createdAt", { ascending: true });
  if (affectedItems.error) {
    return { data: null, error: affectedItems.error };
  }

  // Release New Part (net-new) items first, so a parent assembly whose draft BOM
  // references a new part resolves to an already-active item when its own method
  // activates. Stable sort preserves the sortOrder/createdAt order within groups.
  const ordered = [...(affectedItems.data ?? [])].sort(
    (a, b) =>
      (a.changeType === "New Part" ? 0 : 1) -
      (b.changeType === "New Part" ? 0 : 1)
  );

  for (const affected of ordered) {
    const result = await releaseAffectedItem(client, db, {
      changeNoticeId,
      companyId,
      userId,
      affected
    });
    if (result.error) return { data: null, error: result.error };
  }

  // Final compare-and-swap: Implementation → Done (the only transactional write).
  try {
    const updated = await db.transaction().execute(async (trx) => {
      const res = await trx
        .updateTable("changeOrder")
        .set({ status: "Done", updatedBy: userId })
        .where("id", "=", changeNoticeId)
        .where("companyId", "=", companyId)
        .where(
          "status",
          "in",
          changeOrderStatus.from("Done", ["Implementation"])
        )
        .executeTakeFirst();
      return Number(res.numUpdatedRows);
    });
    if (updated === 0) {
      return { data: null, error: { message: changeNoticeUpdatedElsewhere } };
    }
  } catch (err) {
    return {
      data: null,
      error: { message: err instanceof Error ? err.message : "Apply failed" }
    };
  }

  return { data: { id: changeNoticeId }, error: null };
}

/**
 * Why a change notice may not release the methods it drafted, or null. Under
 * an approval rule on a drafted method's item, the notice's own approval is
 * the release's: its latest decided request is Approved. A notice no rule
 * gated (none was asked) releases such a method only in the hands of an
 * approver of the item's rule, in person, as Make Active does.
 */
export async function changeNoticeReleaseRefusal(
  db: Kysely<KyselyDatabase>,
  input: {
    changeNoticeId: string;
    companyId: string;
    userId: string;
    inPerson: boolean;
  }
): Promise<string | null> {
  const { changeNoticeId, companyId, userId } = input;
  // The Drafts the notice still holds: a released one has its id cleared.
  const drafts = await db
    .selectFrom("makeMethod as m")
    .innerJoin("item as i", (join) =>
      join
        .onRef("i.id", "=", "m.itemId")
        .onRef("i.companyId", "=", "m.companyId")
    )
    .select(["m.itemId", "i.readableIdWithRevision"])
    .distinct()
    .where("m.changeOrderId", "=", changeNoticeId)
    .where("m.companyId", "=", companyId)
    .where("m.status", "=", "Draft")
    .orderBy("i.readableIdWithRevision")
    .execute();
  if (drafts.length === 0) return null;
  const latest = await db
    .selectFrom("approvalRequest")
    .select("status")
    .where("documentType", "=", "changeOrder")
    .where("documentId", "=", changeNoticeId)
    .where("companyId", "=", companyId)
    .where("status", "!=", "Cancelled")
    .orderBy("requestedAt", "desc")
    .limit(1)
    .executeTakeFirst();
  if (latest?.status === "Approved") return null;

  const system = getCarbonServiceRole();
  // A notice drafts few items: one rule read and one approver check each.
  const unapproved = await Promise.all(
    drafts.map(async (draft) => {
      const rule = await getMethodChangeRule(system, companyId, draft.itemId);
      if (rule.error) {
        throw new InternalError({
          message: "Failed to read the method approval rule",
          cause: rule.error
        });
      }
      if (!rule.data) return null;
      const approves =
        input.inPerson &&
        (await canApproveMethodChanges(
          system,
          companyId,
          draft.itemId,
          userId
        ));
      return approves ? null : (draft.readableIdWithRevision ?? draft.itemId);
    })
  );
  const items = unapproved.filter((id): id is string => id !== null);
  if (items.length === 0) return null;
  return `The release of ${items.join(", ")} needs approval: approve this change notice, or ask an approver of ${items.length === 1 ? "that item" : "those items"} to release it.`;
}

/**
 * Why a caller that is not a person in the app may not approve a change
 * notice, or null: its approval releases the methods it drafts, so where a
 * rule covers one of them a person decides.
 */
export async function noticeApprovalRefusal(
  ctx: ServiceContext,
  changeNoticeId: string
): Promise<ForbiddenError | null> {
  const drafts = await ctx.asSystem.pg
    .selectFrom("makeMethod")
    .select("id")
    .where("changeOrderId", "=", changeNoticeId)
    .where("companyId", "=", ctx.company.id)
    .where("status", "=", "Draft")
    .execute();
  const guarded = await approvalGuardedMethods(
    ctx.asSystem.pg,
    drafts.map((draft) => draft.id),
    ctx.company.id
  );
  return guarded.length > 0 ? refuseUnlessInPerson(ctx) : null;
}

// -----------------------------------------------------------------------------
// releaseAffectedItem (v2) — dispatch by change type. The CO-owned Draft make
// method already holds the edited BOM/BOP, so release just:
//   Version          → activate the Draft on the SAME item (prior Active →
//                      Archived); no new item, no supersession.
//   Revision         → activate the Draft + reveal the new revision item + auto
//                      oldRev→newRev supersession.
//   Replacement Part → activate the Draft + reveal the new part + auto
//                      affected→new supersession.
//   New Part         → activate the Draft + reveal the net-new part; NO
//                      supersession (no predecessor).
// Idempotent: once the Draft's changeOrderId is cleared it counts as released.
// -----------------------------------------------------------------------------
async function releaseAffectedItem(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  input: {
    changeNoticeId: string;
    companyId: string;
    userId: string;
    affected: {
      id: string;
      itemId: string;
      changeType: Database["public"]["Enums"]["changeOrderChangeType"];
      draftMakeMethodId: string | null;
      baseMakeMethodId: string | null;
      newItemId: string | null;
      supersessionMode: Database["public"]["Enums"]["supersessionMode"] | null;
      discontinuationDate: string | null;
      successorEffectivityDate: string | null;
    };
  }
): Promise<{ error: { message: string } | null }> {
  const { changeNoticeId, companyId, userId, affected } = input;
  const { changeType, draftMakeMethodId, newItemId } = affected;
  const sourceItemId = affected.itemId;

  if (!draftMakeMethodId) {
    return { error: { message: "Affected item has no draft make method" } };
  }

  // Idempotency: a Draft still owned by this CO has not been released yet; once
  // released we clear changeOrderId, so a re-run skips it.
  const draft = await client
    .from("makeMethod")
    .select("changeOrderId")
    .eq("id", draftMakeMethodId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (draft.error) return { error: draft.error };
  if (!draft.data || !draft.data.changeOrderId) {
    return { error: null };
  }

  // Activate the Draft method (Draft → Active; prior Active → Archived). A
  // Version simply appends a new Active version and archives the prior one — the
  // prior version's rows are preserved as method history, so there is nothing to
  // merge even if another CO released a newer version in the meantime.
  const activated = await activateMethodVersion(client, db, {
    id: draftMakeMethodId,
    companyId,
    userId
  });
  if (activated.error) {
    return {
      error: {
        message: activated.error.message || "Failed to activate method"
      }
    };
  }
  // The notice released the version: a release request waiting on it is
  // decided by it, so none is left pointing at an Active version.
  await closeMethodRelease(db, {
    makeMethodId: draftMakeMethodId,
    to: "Approved",
    userId,
    companyId
  });

  // Reveal the new item for Revision / New Part (Version edits the same item).
  if (newItemId) {
    const reveal = await requireAffected(
      client
        .from("item")
        .update({
          active: true,
          changeOrderId: changeNoticeId,
          updatedBy: userId,
          updatedAt: datetime.timestamp()
        })
        .eq("id", newItemId)
        .eq("companyId", companyId)
        .select("id")
    );
    if (reveal.error) return { error: reveal.error };
  }

  // Auto supersession: Revision (oldRev→newRev) / Replacement Part (affected→new).
  // Version edits the SAME item, and a net-new New Part has NO predecessor — so
  // neither writes a supersession (they still reveal their item above). This runs
  // BEFORE clearing the CO-ownership marker so a supersession failure leaves the
  // draft still owned by the CO (changeOrderId set) — the item is re-attempted on
  // retry instead of the CO silently completing without its required supersession.
  // Re-runs are safe: activate/reveal are idempotent and upsertItemSupersession is
  // an upsert.
  if (
    (changeType === "Revision" || changeType === "Replacement Part") &&
    newItemId
  ) {
    const sup = await upsertItemSupersession(client, {
      itemId: sourceItemId,
      successorItemId: newItemId,
      supersessionMode: normalizeSupersessionMode(affected.supersessionMode),
      // Empty per-item dates mean "effective immediately at release" — the
      // supersession redirect map treats a null successorEffectivityDate as
      // always-effective. Cutover timing is driven purely per affected item now.
      discontinuationDate: affected.discontinuationDate ?? undefined,
      successorEffectivityDate: affected.successorEffectivityDate ?? undefined,
      companyId,
      createdBy: userId,
      updatedBy: userId
    });
    if (sup.error) {
      logger.error("Failed to write revision supersession", {
        error: sup.error
      });
      return { error: sup.error };
    }
  }

  // Clear CO ownership on the Draft — the FINAL, idempotency-marking step. Once
  // cleared the draft is normal method history and a re-run skips this item.
  const clear = await client
    .from("makeMethod")
    .update({ changeOrderId: null })
    .eq("id", draftMakeMethodId)
    .eq("companyId", companyId);
  if (clear.error) return { error: clear.error };

  return { error: null };
}

// Coerce a possibly-null DB supersession mode to a valid enum member, defaulting
// to 'Consume First' (Q3 default) when unset/invalid.
function normalizeSupersessionMode(
  mode: string | null | undefined
): Database["public"]["Enums"]["supersessionMode"] {
  return (supersessionModes as readonly string[]).includes(mode ?? "")
    ? (mode as Database["public"]["Enums"]["supersessionMode"])
    : "Consume First";
}

// -----------------------------------------------------------------------------
// Unreleased-change-order guard.
//
// Release is what activates a change notice's items: `applyChangeNotice` flips
// `active` on the revisions and parts the notice minted. Nothing stops a user
// switching the Active toggle on by hand first, and once it is on the item is
// selectable everywhere — carrying the notice's un-approved draft BOM, since a
// minted revision's only make method is that Draft and `activeMakeMethods` falls
// back to it when no Active version exists.
//
// So two kinds of write ask this question: one that would ACTIVATE such an item,
// and one that would CONSUME it (a sales order line, a purchase order line, a
// job).
//
// `item.changeOrderId` is NOT a draft marker on its own — release leaves it in
// place as a provenance back-link, so the owning change order's status decides.
// Release IS the Implementation -> Done transition, so every other status means
// the item is still a draft.
//
// Pass a service-role client: reading `changeOrder` requires View on Change
// Notices, which the caller need not have.
// -----------------------------------------------------------------------------
const RELEASED_CHANGE_ORDER_STATUS = "Done";

export type UnreleasedChangeOrderItem = {
  itemId: string;
  itemName: string;
  changeOrderReadableId: string;
};

// Both reads go through fetchAllByIds: an `in` filter rides in the URL and a
// response stops at PostgREST's row cap. Truncating either one would drop an
// item from the answer, and a missing row reads as "no change order holds it".

/**
 * Two queries per batch of ids — the bulk item update can carry a whole table
 * selection.
 *
 * `error` is a message to show the user, not a thrown failure — a read that did
 * not answer says nothing about the items, so callers block on it rather than
 * wave the write through on a database blip.
 */
export async function getUnreleasedChangeOrderItems(
  client: SupabaseClient<Database>,
  args: { itemIds: string[]; companyId: string }
): Promise<{ data: UnreleasedChangeOrderItem[]; error: string | null }> {
  if (args.itemIds.length === 0) return { data: [], error: null };

  const items = await fetchAllByIds(args.itemIds, (batch) =>
    client
      .from("item")
      .select("id, readableIdWithRevision, changeOrderId")
      .in("id", batch)
      .eq("companyId", args.companyId)
      .order("id")
  );

  if (items.error) {
    logger.error("Failed to read items for change order check", {
      error: items.error,
      itemIds: args.itemIds
    });
    return {
      data: [],
      error: "These items could not be checked against their change orders."
    };
  }

  const owned = (items.data ?? []).filter(
    (item): item is typeof item & { changeOrderId: string } =>
      !!item.changeOrderId
  );
  if (owned.length === 0) return { data: [], error: null };

  const changeOrders = await fetchAllByIds(
    [...new Set(owned.map((item) => item.changeOrderId))],
    (batch) =>
      client
        .from("changeOrder")
        .select("id, changeOrderId, status")
        .in("id", batch)
        .eq("companyId", args.companyId)
        .order("id")
  );

  if (changeOrders.error) {
    logger.error("Failed to read change orders for change order check", {
      error: changeOrders.error,
      itemIds: args.itemIds
    });
    return {
      data: [],
      error: "These items could not be checked against their change orders."
    };
  }

  const unreleased = new Map(
    (changeOrders.data ?? [])
      .filter((co) => co.status !== RELEASED_CHANGE_ORDER_STATUS)
      .map((co) => [co.id, co.changeOrderId])
  );

  return {
    data: owned.flatMap((item) => {
      const changeOrderReadableId = unreleased.get(item.changeOrderId);
      if (!changeOrderReadableId) return [];
      return [
        {
          itemId: item.id,
          itemName: item.readableIdWithRevision ?? "This item",
          changeOrderReadableId
        }
      ];
    }),
    error: null
  };
}

/**
 * Single-item form for the loaders that only need to know whether to lock the
 * Active toggle on this one item's page. Best-effort: a failed read leaves the
 * toggle unlocked, and the action behind it still refuses the write.
 */
export async function getUnreleasedChangeOrderForItem(
  client: SupabaseClient<Database>,
  args: { itemId: string; companyId: string }
): Promise<UnreleasedChangeOrderItem | null> {
  const unreleased = await getUnreleasedChangeOrderItems(client, {
    itemIds: [args.itemId],
    companyId: args.companyId
  });
  return unreleased.data[0] ?? null;
}

/**
 * Single-item form for the actions that put an item into circulation. Returns
 * the reason to refuse, or null. Unlike the loader form this fails closed: a
 * read that did not answer says nothing about the item.
 *
 * Deliberately does NOT judge `active`. Plain inactive items are allowed onto
 * these documents today, and changing that is a separate decision from closing
 * the change order hole.
 */
export async function getUnreleasedChangeOrderIssue(
  client: SupabaseClient<Database>,
  args: { itemId: string; companyId: string }
): Promise<string | null> {
  const unreleased = await getUnreleasedChangeOrderItems(client, {
    itemIds: [args.itemId],
    companyId: args.companyId
  });
  if (unreleased.error) return unreleased.error;
  if (unreleased.data.length === 0) return null;
  return unreleasedChangeOrderItemsMessage(unreleased.data);
}

/** Names every offending item so a bulk edit says which row to fix. */
export function unreleasedChangeOrderItemsMessage(
  unreleased: UnreleasedChangeOrderItem[]
) {
  return unreleased
    .map(
      (item) =>
        `${item.itemName} was created by change order ${item.changeOrderReadableId}, which has not been released yet.`
    )
    .join(" ");
}

/**
 * Not awaited by the item layouts: only the header badge and the properties
 * sidebar read these, so they stream instead of holding the page.
 */
export function streamItemSupersession(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  return {
    supersession: getItemSupersession(client, itemId, companyId).then(
      (result) => result.data,
      (error) => {
        logger.error("Failed to load item supersession", {
          companyId,
          itemId,
          error
        });
        return null;
      }
    ),
    supersededBy: getItemSupersededBy(client, itemId, companyId).then(
      (result) => result.data ?? [],
      (error) => {
        logger.error("Failed to load item predecessors", {
          companyId,
          itemId,
          error
        });
        return [];
      }
    )
  };
}

export function priceBreakRows(
  ctx: ServiceContext,
  supplierPartId: string,
  priceBreaks: z.output<typeof supplierPartPriceBreaksValidator>
) {
  return priceBreaks.map((priceBreak) => ({
    supplierPartId,
    quantity: priceBreak.quantity,
    supplierUnitPrice: priceBreak.supplierUnitPrice,
    leadTime: priceBreak.leadTime ?? 0,
    sourceType: "Manual Entry" as const,
    companyId: ctx.company.id,
    createdBy: ctx.auditUserId,
    updatedBy: ctx.auditUserId
  }));
}

// ── Make methods ────────────────────────────────────────────────────────────

export const isMakeMethodId = (id: string) => id.startsWith("make_");

/**
 * The gate of an operation on one item's data: the page of the item's type
 * (Parts, Materials, Tools, Consumables or Services) at `level`. `id` names
 * the item, or a row that leads to it through `from` and `path`
 * (`[fk, table]` hops ending at `item`). An item type no page owns, a
 * Fixture, is refused.
 */
export function itemRule<const L extends GateLevel, const K extends string>(
  level: L,
  at: { id: K; from?: string; path?: readonly RowHop[] }
) {
  return rowRule("item", level, at);
}

/**
 * `itemRule` for an input field that holds an item id or a make method id
 * (`copyMethod`'s source and target), which no single row rule can name:
 * `run` checks it with `ctx.check`.
 */
export function itemOrMethodRule<
  const L extends GateLevel,
  const K extends string
>(level: L, field: K, id: string) {
  return isMakeMethodId(id)
    ? itemRule(level, {
        id: field,
        from: "makeMethod",
        path: [["itemId", "item"]]
      })
    : itemRule(level, { id: field });
}

// ── Change notices ──────────────────────────────────────────────────────────

const onShapeDataValidator = z.object({
  index: z.string(),
  id: z.string().optional(),
  readableId: z.string().optional(),
  revision: z.string().optional(),
  name: z.string(),
  quantity: z.number(),
  replenishmentSystem: z.enum(["Make", "Buy", "Buy and Make"]),
  defaultMethodType: z.enum([
    "Make to Order",
    "Purchase to Order",
    "Pull from Inventory"
  ]),
  data: z.record(z.string(), z.any())
});

export const syncInput = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("onshape"),
    makeMethodId: z.string(),
    data: onShapeDataValidator.array(),
    // Whether the caller holds Create on Parts: a row no part matches makes one.
    createParts: z.boolean()
  })
]);

interface MakeMethodInfo {
  id: string;
  itemId: string;
  version: number;
  status: "Draft" | "Active" | "Archived";
}

/**
 * Copies a make method's routing onto another make method, then its
 * corrections, which map results of the copied steps.
 */
async function copyMakeMethodOperations(
  trx: Transaction<KyselyDatabase>,
  sourceMakeMethodId: string,
  targetMakeMethodId: string,
  companyId: string,
  userId: string
) {
  // Fetch source operations
  const sourceOperations = await trx
    .selectFrom("methodOperation")
    .selectAll()
    .where("makeMethodId", "=", sourceMakeMethodId)
    .where("companyId", "=", companyId)
    .where("methodCorrectionId", "is", null)
    .execute();

  if (sourceOperations.length === 0) return;

  // New ids are made here so each table is copied with one insert.
  const operationIds = await newIds(trx, "mop", sourceOperations.length);
  const newOperationId = new Map(
    sourceOperations.map((operation, i) => [operation.id, operationIds[i]!])
  );
  const oldOperationIds = [...newOperationId.keys()];
  const tools = await trx
    .selectFrom("methodOperationTool")
    .selectAll()
    .where("operationId", "in", oldOperationIds)
    .execute();
  const parameters = await trx
    .selectFrom("methodOperationParameter")
    .selectAll()
    .where("operationId", "in", oldOperationIds)
    .execute();
  const steps = await trx
    .selectFrom("methodOperationStep")
    .selectAll()
    .where("operationId", "in", oldOperationIds)
    .execute();

  await trx
    .insertInto("methodOperation")
    .values(
      sourceOperations.map(
        ({
          id: oldOpId,
          createdAt: _createdAt,
          updatedAt: _updatedAt,
          updatedBy: _updatedBy,
          ...opData
        }) => ({
          ...opData,
          id: newOperationId.get(oldOpId)!,
          makeMethodId: targetMakeMethodId,
          createdBy: userId
        })
      )
    )
    .execute();

  if (tools.length > 0) {
    await trx
      .insertInto("methodOperationTool")
      .values(
        tools.map(
          ({
            id: _id,
            createdAt: _createdAt,
            updatedAt: _updatedAt,
            updatedBy: _updatedBy,
            ...tool
          }) => ({
            ...tool,
            operationId: newOperationId.get(tool.operationId)!,
            createdBy: userId
          })
        )
      )
      .execute();
  }

  if (parameters.length > 0) {
    await trx
      .insertInto("methodOperationParameter")
      .values(
        parameters.map(
          ({
            id: _id,
            createdAt: _createdAt,
            updatedAt: _updatedAt,
            updatedBy: _updatedBy,
            ...param
          }) => ({
            ...param,
            operationId: newOperationId.get(param.operationId)!,
            createdBy: userId
          })
        )
      )
      .execute();
  }

  // Step ids are made here so the corrections' result mappings can follow
  // each step to its copy.
  const stepIds = await newIds(trx, null, steps.length);
  const stepIdMap: Record<string, string> = {};
  steps.forEach((step, i) => {
    stepIdMap[step.id] = stepIds[i]!;
  });
  if (steps.length > 0) {
    await trx
      .insertInto("methodOperationStep")
      .values(
        steps.map(
          ({
            id,
            createdAt: _createdAt,
            updatedAt: _updatedAt,
            updatedBy: _updatedBy,
            ...step
          }) => ({
            ...step,
            id: stepIdMap[id]!,
            operationId: newOperationId.get(step.operationId)!,
            createdBy: userId
          })
        )
      )
      .execute();
  }

  await productionPostings.copyMethodCorrections(trx, {
    sourceMakeMethodId,
    targetMakeMethodId,
    companyId,
    userId,
    stepIdMap,
    // A correction that goes back to an earlier operation points at the copy's.
    operationIdMap: Object.fromEntries(newOperationId)
  });
}

/**
 * What the Onshape sync does with a make method. An Active one is never
 * edited: the sync writes into `pickSyncDraft`'s Draft, else a new version.
 * An Archived one is frozen, as in the BOM editor.
 */
export type SyncMethodChoice =
  | { action: "skip"; makeMethodId: string; reason: string }
  | { action: "write"; makeMethodId: string }
  | { action: "draftFromActive"; activeMakeMethodId: string };

export function chooseSyncMethod(
  method: { id: string; status: string },
  refusal: string | null | undefined
): SyncMethodChoice {
  if (refusal) {
    return { action: "skip", makeMethodId: method.id, reason: refusal };
  }
  if (method.status === "Active") {
    return { action: "draftFromActive", activeMakeMethodId: method.id };
  }
  if (method.status !== "Draft") {
    return {
      action: "skip",
      makeMethodId: method.id,
      reason:
        "its make method is archived. Sync the Active version or a Draft instead."
    };
  }
  return { action: "write", makeMethodId: method.id };
}

/**
 * The Draft the sync writes in place of an Active method: the newest one no
 * change notice holds, as the panel's `pickReusableDraft` picks.
 */
export function pickSyncDraft<
  T extends { version: number | null; changeOrderId: string | null }
>(drafts: readonly T[]): T | null {
  let chosen: T | null = null;
  for (const draft of drafts) {
    if (draft.changeOrderId) continue;
    if (!chosen || (draft.version ?? 0) > (chosen.version ?? 0)) chosen = draft;
  }
  return chosen;
}

/**
 * `drafts` less those waiting on their release: the approver reviews the
 * version as it was asked for, so a sync makes a new Draft instead.
 */
async function withoutPendingRelease<T extends { id: string }>(
  db: Kysely<KyselyDatabase>,
  drafts: readonly T[],
  companyId: string
): Promise<T[]> {
  if (drafts.length === 0) return [];
  const pending = await db
    .selectFrom("approvalRequest")
    .select("documentId")
    .where("documentType", "=", "methodRelease")
    .where("status", "=", "Pending")
    .where(
      "documentId",
      "in",
      drafts.map((draft) => draft.id)
    )
    .where("companyId", "=", companyId)
    .execute();
  const held = new Set(pending.map((request) => request.documentId));
  return drafts.filter((draft) => !held.has(draft.id));
}

/** Syncs an external CAD structure (Onshape) into a make method's BOM, per `type`. */
export async function syncMakeMethod(
  ctx: ServiceContext,
  raw: z.input<typeof syncInput>
) {
  const payload = syncInput.parse(raw);

  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;

  switch (payload.type) {
    case "onshape": {
      const { type, makeMethodId, data, createParts } = payload;

      logger.info("Syncing a make method from Onshape", {
        type,
        makeMethodId,
        data,
        companyId,
        userId
      });

      const topLevelMakeMethod = await maybeSingle(
        db,
        "makeMethod",
        { id: makeMethodId, companyId },
        { columns: ["id", "itemId", "version", "status", "changeOrderId"] }
      );

      // Service-role client: a make method outside companyId is a 404.
      if (!topLevelMakeMethod.data) {
        throw new NotFoundError({ message: "Make method not found" });
      }
      const topLevelItemId = topLevelMakeMethod.data.itemId;

      const existingItemIds = new Set(
        data.map((item) => item.id).filter((id): id is string => Boolean(id))
      );

      const existingItems = await many(
        db,
        "item",
        { companyId, id: Array.from(existingItemIds) },
        {
          columns: [
            "id",
            "readableId",
            "readableIdWithRevision",
            "unitOfMeasureCode",
            "type",
            "revision",
            "revisionStatus"
          ]
        }
      );
      if (existingItems.error) throw new Error("Failed to fetch items");

      const existingItemsByItemId = new Map<
        string,
        Omit<(typeof existingItems.data)[number], "revisionStatus">
      >(existingItems.data?.map((item) => [item.id, item]) ?? []);

      // Every item id in the body is updated by id alone below, so each must
      // have come back from the companyId-scoped read above. Checked before
      // anything is written (the Draft make method below).
      for (const itemId of existingItemIds) {
        if (!existingItemsByItemId.has(itemId as string)) {
          throw new NotFoundError({ message: "Item not found" });
        }
      }

      // Read before any write, so a refusal below leaves nothing behind.
      const existingMakeMethods = await many(
        db,
        "activeMakeMethods",
        { companyId, itemId: Array.from(existingItemIds) },
        { columns: ["id", "itemId", "version", "status"] }
      );
      if (existingMakeMethods.error) {
        throw new Error("Failed to fetch make methods");
      }

      logger.info("Fetched the active make methods", {
        count: existingMakeMethods.data?.length ?? 0,
        data: existingMakeMethods.data
      });

      // With no Active method the view names the newest Draft, which can be a
      // change notice's; the view does not carry `changeOrderId`.
      const draftOwners = await many(
        db,
        "makeMethod",
        {
          companyId,
          id: existingMakeMethods.data
            .filter((method) => method.id && method.status !== "Active")
            .map((method) => method.id as string)
        },
        { columns: ["id", "changeOrderId"] }
      );
      const changeOrderIdByMethodId = new Map(
        draftOwners.data.map((method) => [method.id, method.changeOrderId])
      );
      const topLevelItem = await maybeSingle(
        db,
        "item",
        { id: topLevelItemId, companyId },
        { columns: ["readableIdWithRevision", "revisionStatus"] }
      );
      const revisionStatusByItemId = new Map(
        existingItems.data.map((item) => [item.id, item.revisionStatus])
      );

      // Refused as the Onshape panel refuses them (`methodWriteRefusal`).
      const refusalByItemId = await loadMethodWriteRefusals(
        ctx.asSystem.supabase,
        db,
        companyId,
        [
          {
            itemId: topLevelItemId,
            method: {
              id: topLevelMakeMethod.data.id,
              status: topLevelMakeMethod.data.status,
              changeOrderId:
                topLevelMakeMethod.data.status === "Active"
                  ? null
                  : topLevelMakeMethod.data.changeOrderId
            },
            revisionStatus: topLevelItem.data?.revisionStatus
          },
          ...existingMakeMethods.data.flatMap((method) =>
            method.id && method.itemId
              ? [
                  {
                    itemId: method.itemId,
                    method: {
                      id: method.id,
                      status: method.status,
                      changeOrderId:
                        changeOrderIdByMethodId.get(method.id) ?? null
                    },
                    revisionStatus: revisionStatusByItemId.get(method.itemId)
                  }
                ]
              : []
          )
        ]
      );

      const topLevel = chooseSyncMethod(
        topLevelMakeMethod.data,
        refusalByItemId.get(topLevelItemId)
      );
      if (topLevel.action === "skip") {
        // The sync writes nothing when the method it was given is refused.
        throw new RuleError({
          message: `${topLevelItem.data?.readableIdWithRevision ?? "This item"}: ${topLevel.reason}`
        });
      }

      let activeMakeMethodId = makeMethodId;
      let topLevelSourceMakeMethodId: string | null = null;

      if (topLevel.action === "draftFromActive") {
        // Check if there's already a Draft version we can use
        const drafts = await many(
          db,
          "makeMethod",
          { itemId: topLevelItemId, status: "Draft", companyId },
          { columns: ["id", "version", "changeOrderId"] }
        );
        const existingDraft = pickSyncDraft(
          await withoutPendingRelease(db, drafts.data, companyId)
        );

        if (existingDraft) {
          // Use the existing Draft
          activeMakeMethodId = existingDraft.id;
        } else {
          // Get max version across ALL make methods for this item
          const allVersions = await maybeSingle(
            db,
            "makeMethod",
            { itemId: topLevelItemId, companyId },
            { columns: ["version"], orderBy: [{ desc: "version" }], limit: 1 }
          );

          const maxVersion = Number(allVersions.data?.version ?? 0);
          const newVersion = maxVersion + 1;

          logger.info("Creating the top-level draft make method", {
            itemId: topLevelItemId,
            maxVersion,
            newVersion
          });

          const newTopLevelMakeMethod = await insertRows(db, "makeMethod", {
            itemId: topLevelItemId,
            version: newVersion,
            status: "Draft",
            companyId,
            createdBy: userId
          });

          const inserted = newTopLevelMakeMethod.data[0];
          if (inserted) {
            activeMakeMethodId = inserted.id;
            topLevelSourceMakeMethodId = makeMethodId;
          }
        }
      }

      const existingMakeMethodsByItemId = new Map<string, MakeMethodInfo>(
        existingMakeMethods.data?.map((makeMethod) => [
          makeMethod.itemId!,
          {
            id: makeMethod.id!,
            itemId: makeMethod.itemId!,
            version: Number(makeMethod.version),
            status: makeMethod.status as "Draft" | "Active" | "Archived"
          }
        ]) ?? []
      );

      // Refused sub-assemblies, as `<part number>: <reason>` like the panel.
      const skipped = new Set<string>();

      {
        interface TreeNode {
          data: z.infer<typeof onShapeDataValidator>;
          children: TreeNode[];
          level: number;
        }

        // Sort the data by index to ensure parent nodes come before children
        const sortedData = [...data].sort((a, b) => {
          const aIndices = a.index.toString().split(".");
          const bIndices = b.index.toString().split(".");

          // Compare each level of the index
          for (let i = 0; i < Math.min(aIndices.length, bIndices.length); i++) {
            const aVal = parseInt(aIndices[i]!);
            const bVal = parseInt(bIndices[i]!);
            if (aVal !== bVal) {
              return aVal - bVal;
            }
          }

          // If one index is a prefix of the other, the shorter one comes first
          return aIndices.length - bIndices.length;
        });

        // Build the tree
        const buildTree = (
          d: z.infer<typeof onShapeDataValidator>[]
        ): TreeNode[] => {
          const result: TreeNode[] = [];
          const nodeMap = new Map<string, TreeNode>();

          d.forEach((item) => {
            const indexStr = item.index.toString();
            const node: TreeNode = {
              data: item,
              children: [],
              level: indexStr.split(".").length
            };

            nodeMap.set(indexStr, node);

            // Find parent node
            const lastDotIndex = indexStr.lastIndexOf(".");
            if (lastDotIndex === -1) {
              // This is a root node
              result.push(node);
            } else {
              // This is a child node
              const parentIndex = indexStr.substring(0, lastDotIndex);
              const parentNode = nodeMap.get(parentIndex);
              if (parentNode) {
                parentNode.children.push(node);
              }
            }
          });

          return result;
        };

        const tree = buildTree(sortedData);

        await db
          .transaction()
          .execute(async (trx: Transaction<KyselyDatabase>) => {
            // The statuses read above are read again under the lock, which
            // an activation also takes: a version activated or archived
            // since then is not written into.
            const lockedStatus = new Map(
              (
                await sharedPostings.lockItemMakeMethods(trx, {
                  itemIds: [
                    topLevelItemId,
                    ...existingMakeMethodsByItemId.keys()
                  ],
                  companyId
                })
              ).map((method) => [method.id, method.status])
            );
            if (lockedStatus.get(activeMakeMethodId) !== "Draft") {
              throw new ConflictError({
                message: `${topLevelItem.data?.readableIdWithRevision ?? "This item"}: its make method version changed while the sync ran. Sync again.`
              });
            }
            for (const method of existingMakeMethodsByItemId.values()) {
              method.status = lockedStatus.get(method.id) ?? method.status;
            }

            // If we created a new draft for the top-level, copy operations from the active version
            if (topLevelSourceMakeMethodId) {
              await copyMakeMethodOperations(
                trx,
                topLevelSourceMakeMethodId,
                activeMakeMethodId,
                companyId,
                userId
              );
            }

            // A sync replaces the bill of materials, not the corrections.
            await trx
              .deleteFrom("methodMaterial")
              .where("makeMethodId", "=", activeMakeMethodId)
              .where("companyId", "=", companyId)
              .where("methodCorrectionId", "is", null)
              .execute();

            // Each make method the sync writes is a root: one commit each.
            const writtenMethodIds = new Set([activeMakeMethodId]);
            // Track newly created items and make methods to avoid duplicate inserts
            const newlyCreatedItemsByPartId = new Map<string, string>();
            const newlyCreatedMakeMethodsByItemId = new Map<
              string,
              MakeMethodInfo
            >();

            async function traverseTree(
              node: TreeNode,
              parentMakeMethodId: string,
              index: number
            ) {
              const { data, children } = node;
              const {
                id,
                readableId,
                revision,
                name,
                quantity,
                replenishmentSystem,
                defaultMethodType
              } = data;

              const partId = readableId || name;
              if (!partId) return;

              const externalPartId = getReadableIdWithRevision(
                partId,
                revision
              );

              const isMade = children.length > 0;
              let itemId = id;

              if (itemId) {
                // Update existing item
                await trx
                  .updateTable("item")
                  .set({
                    updatedBy: userId,
                    updatedAt: datetime.timestamp()
                  })
                  .where("id", "=", itemId)
                  .where("companyId", "=", companyId)
                  .execute();

                await trx
                  .deleteFrom("externalIntegrationMapping")
                  .where("entityType", "=", "item")
                  .where("entityId", "=", itemId)
                  .where("integration", "=", "onshapeData")
                  .where("companyId", "=", companyId)
                  .execute();

                await trx
                  .insertInto("externalIntegrationMapping")
                  .values({
                    entityType: "item",
                    entityId: itemId,
                    integration: "onshapeData",
                    externalId: externalPartId,
                    metadata: data.data,
                    companyId,
                    allowDuplicateExternalId: false
                  })
                  .onConflict((oc) =>
                    oc
                      .columns([
                        "integration",
                        "externalId",
                        "entityType",
                        "companyId"
                      ])
                      .where("allowDuplicateExternalId", "=", false)
                      .doUpdateSet({
                        entityId: itemId,
                        metadata: data.data,
                        updatedAt: datetime.timestamp()
                      })
                  )
                  .execute();
              } else {
                // Check if we've already created this part in this transaction
                itemId = newlyCreatedItemsByPartId.get(partId);

                if (!itemId) {
                  // The sync runs as the system: it makes a part only for a
                  // caller who may, and else writes nothing.
                  if (!createParts) {
                    throw new ForbiddenError({
                      message: `${partId} is not a part yet, and creating it needs Create on Parts`,
                      reason: {
                        code: "needsAccess",
                        values: {
                          pages: [{ page: "parts.parts", level: "Create" }],
                          match: "all"
                        }
                      }
                    });
                  }
                  // Create new item and part
                  const item = await trx
                    .insertInto("item")
                    .values({
                      readableId: partId,
                      revision: revision ?? "0",
                      name,
                      type: "Part",
                      unitOfMeasureCode: "EA",
                      itemTrackingType: "Inventory",
                      replenishmentSystem,
                      defaultMethodType,
                      companyId,
                      createdBy: userId
                    })
                    .returning(["id"])
                    .executeTakeFirst();

                  itemId = item?.id;

                  // Create OnShape mapping for the new item
                  if (itemId) {
                    await trx
                      .insertInto("externalIntegrationMapping")
                      .values({
                        entityType: "item",
                        entityId: itemId,
                        integration: "onshapeData",
                        externalId: externalPartId,
                        metadata: data.data,
                        companyId,
                        allowDuplicateExternalId: false
                      })
                      .onConflict((oc) =>
                        oc
                          .columns([
                            "integration",
                            "externalId",
                            "entityType",
                            "companyId"
                          ])
                          .where("allowDuplicateExternalId", "=", false)
                          .doUpdateSet({
                            entityId: itemId,
                            metadata: data.data,
                            updatedAt: datetime.timestamp()
                          })
                      )
                      .execute();
                  }

                  await trx
                    .insertInto("part")
                    .values({
                      id: partId,
                      companyId,
                      createdBy: userId
                    })
                    .onConflict((oc) =>
                      oc.columns(["id", "companyId"]).doUpdateSet({
                        updatedBy: userId,
                        updatedAt: datetime.timestamp()
                      })
                    )
                    .execute();

                  // Store the newly created item to avoid duplicate inserts
                  if (itemId) {
                    newlyCreatedItemsByPartId.set(partId, itemId);
                    // Also update our existing items map for later reference
                    existingItemsByItemId.set(itemId, {
                      id: itemId,
                      readableId: partId,
                      readableIdWithRevision: getReadableIdWithRevision(
                        partId,
                        revision
                      ),
                      revision: revision ?? "0",
                      unitOfMeasureCode: "EA",
                      type: "Part"
                    });
                  }
                }
              }

              if (!itemId) throw new Error("Failed to create item");

              let materialMakeMethodId: string | undefined;
              // Set when the sub-assembly's BOM is not the sync's to write.
              let refusal: string | undefined;
              const existingMakeMethod =
                existingMakeMethodsByItemId.get(itemId) ||
                newlyCreatedMakeMethodsByItemId.get(itemId);

              logger.info("Processing an item", {
                itemId,
                partId,
                isMade,
                defaultMethodType,
                existingMakeMethod: existingMakeMethod ?? null
              });

              if (defaultMethodType === "Make to Order" || isMade) {
                if (existingMakeMethod) {
                  const choice = chooseSyncMethod(
                    existingMakeMethod,
                    refusalByItemId.get(itemId)
                  );
                  if (choice.action === "skip") {
                    // The line still points at the method; its BOM stays.
                    materialMakeMethodId = choice.makeMethodId;
                    refusal = choice.reason;
                    skipped.add(`${externalPartId}: ${choice.reason}`);
                  } else if (choice.action === "write") {
                    // Draft - use existing make method directly
                    materialMakeMethodId = choice.makeMethodId;
                  } else {
                    // Active - check if there's already a Draft we can use
                    const existingDraft = pickSyncDraft(
                      await withoutPendingRelease(
                        trx,
                        await trx
                          .selectFrom("makeMethod")
                          .select(["id", "version", "changeOrderId"])
                          .where("itemId", "=", itemId)
                          .where("status", "=", "Draft")
                          .where("companyId", "=", companyId)
                          .execute(),
                        companyId
                      )
                    );

                    logger.info("Checked for an existing draft make method", {
                      itemId,
                      companyId,
                      existingDraft: existingDraft ?? null
                    });

                    if (existingDraft) {
                      // Use the existing Draft
                      materialMakeMethodId = existingDraft.id;
                      const makeMethodInfo: MakeMethodInfo = {
                        id: existingDraft.id,
                        itemId,
                        version: Number(existingDraft.version),
                        status: "Draft"
                      };
                      newlyCreatedMakeMethodsByItemId.set(
                        itemId,
                        makeMethodInfo
                      );
                      existingMakeMethodsByItemId.set(itemId, makeMethodInfo);
                    } else {
                      // Get max version across ALL make methods for this item
                      const maxVersionRow = await trx
                        .selectFrom("makeMethod")
                        .select(["version"])
                        .where("itemId", "=", itemId)
                        .where("companyId", "=", companyId)
                        .orderBy("version", "desc")
                        .executeTakeFirst();

                      const maxVersion = Number(maxVersionRow?.version ?? 0);
                      const newVersion = maxVersion + 1;

                      logger.info("Creating a child draft make method", {
                        itemId,
                        companyId,
                        maxVersionRow: maxVersionRow ?? null,
                        maxVersion,
                        newVersion
                      });

                      const newMakeMethod = await trx
                        .insertInto("makeMethod")
                        .values({
                          itemId,
                          version: newVersion,
                          status: "Draft",
                          companyId,
                          createdBy: userId
                        })
                        .returning(["id"])
                        .executeTakeFirst();

                      if (newMakeMethod) {
                        materialMakeMethodId = newMakeMethod.id;

                        // Copy operations from active version to new draft
                        await copyMakeMethodOperations(
                          trx,
                          existingMakeMethod.id,
                          newMakeMethod.id,
                          companyId,
                          userId
                        );

                        // Update tracking maps
                        const newMakeMethodInfo: MakeMethodInfo = {
                          id: newMakeMethod.id,
                          itemId,
                          version: newVersion,
                          status: "Draft"
                        };
                        newlyCreatedMakeMethodsByItemId.set(
                          itemId,
                          newMakeMethodInfo
                        );
                        existingMakeMethodsByItemId.set(
                          itemId,
                          newMakeMethodInfo
                        );
                      }
                    }
                  }
                } else {
                  // No existing make method - check if trigger created one, or create new
                  const triggerCreatedMakeMethod = await trx
                    .selectFrom("makeMethod")
                    .select(["id", "version", "status"])
                    .where("itemId", "=", itemId)
                    .executeTakeFirst();

                  if (triggerCreatedMakeMethod) {
                    materialMakeMethodId = triggerCreatedMakeMethod.id;
                    const makeMethodInfo: MakeMethodInfo = {
                      id: triggerCreatedMakeMethod.id,
                      itemId,
                      version: Number(triggerCreatedMakeMethod.version),
                      status: triggerCreatedMakeMethod.status as
                        | "Draft"
                        | "Active"
                        | "Archived"
                    };
                    newlyCreatedMakeMethodsByItemId.set(itemId, makeMethodInfo);
                    existingMakeMethodsByItemId.set(itemId, makeMethodInfo);
                  } else {
                    // Create a new make method if needed
                    const newMakeMethod = await trx
                      .insertInto("makeMethod")
                      .values({
                        itemId,
                        companyId,
                        createdBy: userId
                      })
                      .returning(["id"])
                      .executeTakeFirst();

                    materialMakeMethodId = newMakeMethod?.id;

                    if (materialMakeMethodId) {
                      const makeMethodInfo: MakeMethodInfo = {
                        id: materialMakeMethodId,
                        itemId,
                        version: 1,
                        status: "Draft"
                      };
                      newlyCreatedMakeMethodsByItemId.set(
                        itemId,
                        makeMethodInfo
                      );
                      existingMakeMethodsByItemId.set(itemId, makeMethodInfo);
                    }
                  }
                }
              }

              await trx
                .insertInto("methodMaterial")
                .values({
                  itemId,
                  quantity: quantity ?? 1,
                  makeMethodId: parentMakeMethodId,
                  materialMakeMethodId,
                  methodType: defaultMethodType,
                  order: index,
                  itemType: existingItemsByItemId.get(itemId)?.type ?? "Part",
                  unitOfMeasureCode:
                    existingItemsByItemId.get(itemId)?.unitOfMeasureCode ??
                    "EA",
                  companyId,
                  createdBy: userId
                })
                .execute();

              if (materialMakeMethodId && !refusal) {
                writtenMethodIds.add(materialMakeMethodId);
                await trx
                  .deleteFrom("methodMaterial")
                  .where("makeMethodId", "=", materialMakeMethodId)
                  .where("companyId", "=", companyId)
                  .where("methodCorrectionId", "is", null)
                  .execute();

                for await (const child of children) {
                  const childIndex = children.indexOf(child);
                  await traverseTree(child, materialMakeMethodId, childIndex);
                }
              }
            }

            let index = 0;
            for await (const node of tree) {
              await traverseTree(node, activeMakeMethodId, index);
              index++;
            }
            // The methods are locked above (lockItemMakeMethods), or new in
            // this transaction, so the stamps can come last.
            for (const id of [...writtenMethodIds].sort()) {
              // In id order on the transaction, so two syncs never deadlock.
              // react-doctor-disable-next-line react-doctor/async-await-in-loop
              await stampMethodRevision(trx, {
                root: { type: "make", id },
                source: "Sync",
                message: "Synced from Onshape",
                summary: { op: "sync", source: "onshape", makeMethodId },
                userId,
                companyId
              });
            }
          });
      }

      return {
        success: true,
        makeMethodId: activeMakeMethodId,
        skipped: [...skipped]
      };
    }
  }
}

// ── Service function helpers ────────────────────────────────────────────────

/** The write's result, with the release lock's warning when release control only warns. */
export function withLockNotice<T>(lock: LockCheck, result: T | ServiceError) {
  if (isServiceError(result) || !lock.warn) return result;
  return Object.assign({}, result, { notice: lock.message });
}

/** A change notice write's own refusal, passed through; anything else is internal. */
export function changeNoticeRefusal(
  ctx: ServiceContext,
  error: { message: string; code?: string } | null,
  fallback: string
) {
  if (error?.message === changeNoticeUpdatedElsewhere) {
    return new ConflictError({ message: error.message });
  }
  if (error?.code === SERVICE_RULE_ERROR_CODE) {
    return new RuleError({ message: error.message });
  }
  return new InternalError({ message: fallback, cause: error });
}

/**
 * Why a job cannot be created from these records, or null: every id must be
 * this company's (the job is written with the service role), the item must
 * not be one an unreleased change notice holds (the job would take its draft
 * method), and a Make to Asset item must be able to complete to its asset.
 * The last is checked here, not only at release, so the form says why while
 * the item is still being chosen.
 */
export async function jobCreationRefusal(
  ctx: ServiceContext,
  job: {
    itemId: string;
    quantity?: number;
    locationId?: string | null;
    customerId?: string | null;
    modelUploadId?: string | null;
    fixedAssetClassId?: string | null;
    fixedAssetId?: string | null;
    storageUnitId?: string | null;
    salesOrderId?: string | null;
    salesOrderLineId?: string | null;
    quoteId?: string | null;
    quoteLineId?: string | null;
  }
): Promise<ServiceError | null> {
  const owned = await productionPostings.requireOwnRecords(ctx, [
    ["item", job.itemId, "item"],
    ["location", job.locationId, "location"],
    ["customer", job.customerId, "customer"],
    ["modelUpload", job.modelUploadId, "model"],
    ["fixedAssetClass", job.fixedAssetClassId, "fixed asset class"],
    ["fixedAsset", job.fixedAssetId, "fixed asset"],
    ["storageUnit", job.storageUnitId, "storage unit"],
    ["salesOrder", job.salesOrderId, "sales order"],
    ["salesOrderLine", job.salesOrderLineId, "sales order line"],
    ["quote", job.quoteId, "quote"],
    ["quoteLine", job.quoteLineId, "quote line"]
  ]);
  if (owned) return owned;

  const unreleasedIssue = await getUnreleasedChangeOrderIssue(
    ctx.asSystem.supabase,
    { itemId: job.itemId, companyId: ctx.company.id }
  );
  if (unreleasedIssue) {
    return new RuleError({
      message: `${unreleasedIssue} A job cannot be made for it.`
    });
  }

  if (job.fixedAssetClassId || job.fixedAssetId) {
    const item = await ctx.asSystem.supabase
      .from("item")
      .select("itemTrackingType")
      .eq("id", job.itemId)
      .eq("companyId", ctx.company.id)
      .single();
    const itemError = makeToAssetItemError({
      ...job,
      itemTrackingType: item.data?.itemTrackingType
    });
    if (itemError) return new RuleError({ message: itemError });
  }
  return null;
}

/**
 * Why a job's or quote's method cannot be saved onto `targetId`, or null: what
 * a commit to that version refuses (`methodNotEditable`), and any version of
 * an item an approval rule covers. Only a Draft takes it, outside a locked
 * change notice, a waiting release request and the release control. `targetId` is a make method, or an item whose
 * `activeMakeMethods` version the save writes. `saveBackMethod` checks the
 * release request again under the version's row lock.
 */
export function saveMethodRefusal(ctx: ServiceContext, targetId: string) {
  return methodSaveRefusal(ctx.asSystem.pg, targetId, ctx.company.id);
}

/** {@link saveMethodRefusal}, from a service function's handles. */
export async function methodSaveRefusal(
  db: Kysely<KyselyDatabase>,
  targetId: string,
  companyId: string
) {
  const makeMethodId = await methodTargetId(db, targetId, companyId);
  // No version to write into: the save itself says so.
  if (!makeMethodId) return null;
  const refusal = await versionStateRefusal(db, makeMethodId, companyId);
  if (refusal) return refusal;
  const guarded = await approvalGuardedMethods(db, [makeMethodId], companyId);
  return guarded.length > 0 ? approvalSkippedRefusal(guarded) : null;
}

/** Why an item's version takes no change at all, approved or not, or null (`methodNotEditable`). */
async function versionStateRefusal(
  db: Kysely<KyselyDatabase>,
  makeMethodId: string,
  companyId: string
): Promise<ServiceError | null> {
  const editable = await methodNotEditable(
    db,
    { type: "make", id: makeMethodId },
    companyId
  );
  if (editable.releasePending) {
    return new MethodReleasePending({
      message: RELEASE_PENDING_MESSAGE,
      error: "release_pending"
    });
  }
  return editable.refusal ? new RuleError({ message: editable.refusal }) : null;
}

// Demand projection

export type DemandForecastLike = {
  periodId: string;
  forecastQuantity: number | null;
};

export function mergeDemandProjections<
  TForecast extends DemandForecastLike,
  TProjection extends DemandForecastLike & { id: string }
>(
  forecasts: TForecast[],
  projections: TProjection[],
  periodOrder: string[] = []
): Array<TForecast | Omit<TProjection, "id">> {
  const projectionByPeriod = new Map<string, number>();
  for (const projection of projections) {
    const quantity = projection.forecastQuantity ?? 0;
    if (quantity > 0) {
      projectionByPeriod.set(
        projection.periodId,
        (projectionByPeriod.get(projection.periodId) ?? 0) + quantity
      );
    }
  }

  const mergedPeriodIds = new Set<string>();
  const merged: Array<TForecast | Omit<TProjection, "id">> = forecasts.map(
    (forecast) => {
      const quantity = projectionByPeriod.get(forecast.periodId);
      if (!quantity || mergedPeriodIds.has(forecast.periodId)) return forecast;
      mergedPeriodIds.add(forecast.periodId);
      return {
        ...forecast,
        forecastQuantity: (forecast.forecastQuantity ?? 0) + quantity
      };
    }
  );

  for (const projection of projections) {
    const quantity = projectionByPeriod.get(projection.periodId);
    if (!quantity || mergedPeriodIds.has(projection.periodId)) continue;
    mergedPeriodIds.add(projection.periodId);
    const { id: _id, ...forecastFields } = projection;
    merged.push({ ...forecastFields, forecastQuantity: quantity });
  }

  if (periodOrder.length === 0) return merged;

  const rank = new Map(periodOrder.map((periodId, index) => [periodId, index]));
  const position = (row: DemandForecastLike) =>
    rank.get(row.periodId) ?? periodOrder.length;
  return [...merged].sort((a, b) => position(a) - position(b));
}

// Material properties

// The material properties panel's rules as pure decisions, shared by the
// panel's route, updateMaterial and updateMaterialProperties (MCP). The
// service loads the rows these read and writes what they decide.

export const materialPropertyFields = [
  "materialSubstanceId",
  "materialFormId",
  "materialTypeId",
  "finishId",
  "gradeId",
  "dimensionId"
] as const;

export type MaterialPropertyField = (typeof materialPropertyFields)[number];
export type MaterialPropertyValues = Record<
  MaterialPropertyField,
  string | null
>;

export const noMaterialProperties: MaterialPropertyValues = {
  materialSubstanceId: null,
  materialFormId: null,
  materialTypeId: null,
  finishId: null,
  gradeId: null,
  dimensionId: null
};

export type MaterialPropertyLookups = {
  substance: { name: string; code: string } | null;
  form: { name: string; code: string } | null;
  type: {
    name: string;
    code: string;
    materialSubstanceId: string;
    materialFormId: string;
  } | null;
  finish: { name: string; materialSubstanceId: string } | null;
  grade: { name: string; materialSubstanceId: string } | null;
  dimension: { name: string; materialFormId: string } | null;
};

export const generatedIdsNeedSubstanceAndShape =
  "Generated material IDs need a substance and a shape; set both";

/**
 * The `fields` present on `source`. A present key holding undefined (a
 * cleared form field) counts as sent and clears; an absent key (an API caller
 * editing some fields) is left alone.
 */
export function sentFields<T extends object, K extends keyof T & string>(
  source: T,
  fields: readonly K[]
): SentFields<T, K> {
  const sent: SentFields<T, K> = {};
  for (const field of fields) {
    if (field in source) {
      sent[field] = (source[field] ?? null) as SentFields<T, K>[K];
    }
  }
  return sent;
}

/** A sent field that may be undefined arrives as null, which clears it. */
export type SentFields<T, K extends keyof T> = {
  [P in K]?: undefined extends T[P] ? Exclude<T[P], undefined> | null : T[P];
};

/**
 * The item columns a material update copies from its payload. A call that
 * derives the name (generated IDs, a property changed) writes it to every
 * revision instead, so the name is not copied.
 */
export function materialItemUpdateFields(nameDerived: boolean) {
  return [
    ...(nameDerived ? [] : (["name"] as const)),
    "description",
    "mpn",
    "replenishmentSystem",
    "defaultMethodType",
    "itemTrackingType",
    "unitOfMeasureCode"
  ] as const;
}

/**
 * The itemCost columns a material create or update writes: the item group
 * (posting group) and the unit cost it was sent. A create writes a group only
 * when one is named; an update (`clearsEmptyGroup`) also clears it when the
 * key is present but empty, as a cleared form field is.
 */
export function materialCostFields(
  material: { postingGroupId?: string | null; unitCost?: number | null },
  { clearsEmptyGroup }: { clearsEmptyGroup: boolean }
): { itemPostingGroupId?: string | null; unitCost?: number } {
  const writesGroup = clearsEmptyGroup
    ? "postingGroupId" in material
    : !!material.postingGroupId;
  return {
    ...(writesGroup
      ? { itemPostingGroupId: material.postingGroupId || null }
      : {}),
    ...(typeof material.unitCost === "number"
      ? { unitCost: material.unitCost }
      : {})
  };
}

/** sentFields for the property ids, where an empty string clears like null. */
export function sentMaterialProperties(
  source: Partial<Record<MaterialPropertyField, string | null>>
): Partial<MaterialPropertyValues> {
  const sent: Partial<MaterialPropertyValues> = sentFields(
    source,
    materialPropertyFields
  );
  for (const field of materialPropertyFields) {
    if (sent[field] === "") sent[field] = null;
  }
  return sent;
}

/**
 * Applies `changes` the way the panel's cascading pickers do: a new substance
 * clears finish, grade and type, and a new shape clears dimension and type,
 * unless `changes` sets them too. `changed` holds only the values that differ.
 */
export function resolveMaterialProperties(
  current: MaterialPropertyValues,
  changes: Partial<MaterialPropertyValues>
): {
  next: MaterialPropertyValues;
  changed: Partial<MaterialPropertyValues>;
} {
  const next: MaterialPropertyValues = { ...current, ...changes };

  if (next.materialSubstanceId !== current.materialSubstanceId) {
    for (const field of ["finishId", "gradeId", "materialTypeId"] as const) {
      if (!(field in changes)) next[field] = null;
    }
  }
  if (next.materialFormId !== current.materialFormId) {
    for (const field of ["dimensionId", "materialTypeId"] as const) {
      if (!(field in changes)) next[field] = null;
    }
  }

  const changed: Partial<MaterialPropertyValues> = {};
  for (const field of materialPropertyFields) {
    if (next[field] !== current[field]) changed[field] = next[field];
  }
  return { next, changed };
}

/**
 * With generated material IDs, a substance or shape once set cannot be
 * cleared: the readable id is built from both.
 */
export function clearsSubstanceOrShape(
  current: MaterialPropertyValues,
  next: MaterialPropertyValues
): boolean {
  return (
    (!!current.materialSubstanceId && !next.materialSubstanceId) ||
    (!!current.materialFormId && !next.materialFormId)
  );
}

/**
 * The property panel's pickers as rules: grade and finish come from the
 * substance's list, dimension from the shape's, and type from the pair's.
 * Only checks a value that is new or whose parent changed, so an unrelated
 * edit never trips over an older inconsistency.
 */
export function checkMaterialProperties(
  current: MaterialPropertyValues,
  next: MaterialPropertyValues,
  lookups: MaterialPropertyLookups
): string | null {
  const substanceChanged =
    next.materialSubstanceId !== current.materialSubstanceId;
  const formChanged = next.materialFormId !== current.materialFormId;
  const touched = (field: MaterialPropertyField, parentChanged: boolean) =>
    next[field] !== null && (next[field] !== current[field] || parentChanged);
  const substance = lookups.substance
    ? `substance ${lookups.substance.name} (${next.materialSubstanceId})`
    : "no substance";
  const shape = lookups.form
    ? `shape ${lookups.form.name} (${next.materialFormId})`
    : "no shape";

  if (touched("materialSubstanceId", false) && !lookups.substance) {
    return `Substance ${next.materialSubstanceId} not found`;
  }
  if (touched("materialFormId", false) && !lookups.form) {
    return `Shape ${next.materialFormId} not found`;
  }
  if (touched("gradeId", substanceChanged)) {
    if (!lookups.grade) return `Grade ${next.gradeId} not found`;
    if (lookups.grade.materialSubstanceId !== next.materialSubstanceId) {
      return `Grade ${lookups.grade.name} (${next.gradeId}) is not a grade of ${substance}`;
    }
  }
  if (touched("finishId", substanceChanged)) {
    if (!lookups.finish) return `Finish ${next.finishId} not found`;
    if (lookups.finish.materialSubstanceId !== next.materialSubstanceId) {
      return `Finish ${lookups.finish.name} (${next.finishId}) is not a finish of ${substance}`;
    }
  }
  if (touched("dimensionId", formChanged)) {
    if (!lookups.dimension) return `Dimension ${next.dimensionId} not found`;
    if (lookups.dimension.materialFormId !== next.materialFormId) {
      return `Dimension ${lookups.dimension.name} (${next.dimensionId}) is not a dimension of ${shape}`;
    }
  }
  if (touched("materialTypeId", substanceChanged || formChanged)) {
    if (!lookups.type) return `Type ${next.materialTypeId} not found`;
    if (
      lookups.type.materialSubstanceId !== next.materialSubstanceId ||
      lookups.type.materialFormId !== next.materialFormId
    ) {
      return `Type ${lookups.type.name} (${next.materialTypeId}) is not a type of ${substance} and ${shape}`;
    }
  }
  return null;
}

/**
 * The generated readable id and name, once the material has a substance and a
 * shape; until then it keeps its id, so the panel can set them one at a time.
 */
export function generateMaterialIdentity(
  next: MaterialPropertyValues,
  lookups: MaterialPropertyLookups
): { readableId: string; name: string } | null {
  if (!next.materialSubstanceId || !next.materialFormId) return null;
  const { substance, form, type, finish, grade, dimension } = lookups;
  const naming = {
    substance: substance?.name,
    substanceCode: substance?.code,
    shape: form?.name,
    shapeCode: form?.code,
    materialType: type?.name,
    materialTypeCode: type?.code,
    finish: finish?.name,
    grade: grade?.name,
    dimensions: dimension?.name
  };
  return {
    readableId: getMaterialId(naming),
    name: getMaterialDescription(naming)
  };
}

/**
 * The revisions a new material is created with: one per distinct size, a blank
 * size left out, as an update adds sizes; with no size, the initial revision.
 * A size listed twice would otherwise fail its second insert.
 */
export function newMaterialRevisions(
  sizes: readonly string[] | undefined
): string[] {
  const distinct = [...new Set(sizes ?? [])].filter(Boolean);
  return distinct.length > 0 ? distinct : ["0"];
}

export type NewMaterialIdentity =
  | { readableId: string; name: string }
  | { refusal: "validation" | "rule"; message: string };

/**
 * The ID and name an API caller's new material is created under, as the New
 * Material form decides them. With generated IDs (`generated`) the form has
 * no ID or name field, so a sent one that differs is refused rather than
 * replaced; with typed IDs both are required.
 */
export function newMaterialIdentity(
  generated: { readableId: string; name: string } | null,
  sent: { id?: string; name?: string }
): NewMaterialIdentity {
  if (generated) {
    const otherId = sent.id !== undefined && sent.id !== generated.readableId;
    const otherName = sent.name !== undefined && sent.name !== generated.name;
    if (otherId || otherName) {
      return {
        refusal: "rule",
        message: `Material IDs are generated from the properties: this material is ${generated.readableId}, named ${generated.name}. Leave out id and name, or send these`
      };
    }
    return generated;
  }
  if (!sent.id) {
    return { refusal: "validation", message: "Material ID is required" };
  }
  if (!sent.name) {
    return { refusal: "validation", message: "Short description is required" };
  }
  return { readableId: sent.id, name: sent.name };
}

/**
 * Why an API caller's update of a material with generated IDs is refused, as
 * the properties panel decides it; null when it is not. The panel has no ID
 * field, so a sent ID other than the one the material ends up with is refused.
 * Its name field writes the name, but a call that changes a property derives
 * the name (`generated`), so a sent name that differs is refused there.
 */
export function generatedMaterialUpdateRefusal(
  readableId: string,
  generated: { readableId: string; name: string } | null,
  sent: { readableId?: string | null; name?: string | null }
): string | null {
  const nextId = generated?.readableId ?? readableId;
  const otherId = !!sent.readableId && sent.readableId !== nextId;
  const otherName =
    generated !== null && sent.name != null && sent.name !== generated.name;
  if (!otherId && !otherName) return null;
  return generated
    ? `Material IDs are generated from the properties: this change makes the material ${generated.readableId}, named ${generated.name}. Leave out readableId and name, or send these; change the name in a call that changes no property`
    : `Material IDs are generated from the properties: this material is ${readableId}. Leave out readableId, or send it`;
}

// Method commits: the pure engine (document types, planner, merge) is in items.utils.ts.

/** SHA-256 of the snapshot as JSON with sorted keys: equal content, equal hash. */
export function hashMethodSnapshot(snapshot: MethodSnapshot): string {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === "object" && !(value instanceof Date)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [
                key,
                canonical((value as Record<string, unknown>)[key])
              ])
          )
        : value;
  return createHash("sha256")
    .update(JSON.stringify(canonical(snapshot)))
    .digest("hex");
}

/**
 * A make method's content as a release compares it: its routing, and each of
 * its corrections with that correction's own rows (`readCorrectionDocuments`).
 * Null when the method is not the company's.
 */
export async function readMakeMethodSnapshot(
  db: Kysely<KyselyDatabase>,
  makeMethodId: string,
  companyId: string
): Promise<MethodSnapshot | null> {
  const doc = await readMethodDocument(
    db,
    { type: "make", id: makeMethodId },
    companyId
  );
  if (!doc) return null;
  const correctionDocs = await readCorrectionDocuments(
    db,
    makeMethodId,
    (doc.correctionRows?.correction ?? []).map((c) => c.id),
    companyId
  );
  return buildMethodSnapshot(doc, correctionDocs);
}

/**
 * Records a make method's content as its version snapshot, the base a job or
 * quote copied from it upgrades from. Run it in the activation's transaction:
 * an Active version no longer changes. A second call keeps the first snapshot.
 * @throws NotFoundError when the method is not in the company.
 */
export async function snapshotMakeMethod(
  db: Kysely<KyselyDatabase>,
  args: { makeMethodId: string; companyId: string; userId: string }
): Promise<void> {
  const { makeMethodId, companyId, userId } = args;
  const snapshot = await readMakeMethodSnapshot(db, makeMethodId, companyId);
  if (!snapshot) throw new NotFoundError({ message: "Make method not found" });
  await sql`
    INSERT INTO "methodVersionSnapshot"
      ("companyId", "makeMethodId", "itemId", "version", "revision", "contentHash", "snapshot", "createdBy")
    SELECT m."companyId", m.id, m."itemId", m.version, m.revision,
      ${hashMethodSnapshot(snapshot)}, ${JSON.stringify(snapshot)}::jsonb, ${userId}
    FROM "makeMethod" m
    WHERE m.id = ${makeMethodId} AND m."companyId" = ${companyId}
    ON CONFLICT ("makeMethodId", "companyId") DO NOTHING`.execute(db);
}

/** What a release did: the label the version took and how far it moved from the one it replaced. */
export type MethodRelease = {
  versionLabel: string;
  changeSize: MethodChangeSize;
  /** The Active version this one replaced; null for the item's first release. */
  replaced: { makeMethodId: string; version: number } | null;
};

/**
 * Labels a version made Active, in the activation's transaction, after
 * `snapshotMakeMethod`: the replaced version's label bumped by the largest
 * change between the two snapshots (`changeSizeBetween`). No change at all is
 * a Patch. The item's first release is 1.0.0.
 */
export async function labelReleasedVersion(
  db: Kysely<KyselyDatabase>,
  args: {
    makeMethodId: string;
    replacedMakeMethodId: string | null;
    companyId: string;
  }
): Promise<MethodRelease> {
  const { makeMethodId, replacedMakeMethodId, companyId } = args;
  const ids = [
    makeMethodId,
    ...(replacedMakeMethodId ? [replacedMakeMethodId] : [])
  ];
  const rows = await db
    .selectFrom("makeMethod as m")
    .leftJoin("methodVersionSnapshot as s", (join) =>
      join
        .onRef("s.makeMethodId", "=", "m.id")
        .onRef("s.companyId", "=", "m.companyId")
    )
    .select(["m.id", "m.version", "m.versionLabel", "s.snapshot"])
    .where("m.id", "in", ids)
    .where("m.companyId", "=", companyId)
    .execute();
  const next = rows.find((row) => row.id === makeMethodId);
  if (!next) throw new NotFoundError({ message: "Make method not found" });
  const prev = replacedMakeMethodId
    ? rows.find((row) => row.id === replacedMakeMethodId)
    : undefined;
  const changeSize: MethodChangeSize =
    (prev?.snapshot && next.snapshot
      ? changeSizeBetween(
          prev.snapshot as MethodSnapshot,
          next.snapshot as MethodSnapshot
        )
      : prev
        ? "Major"
        : null) ?? "Patch";
  const versionLabel =
    next.versionLabel ??
    (prev
      ? bumpVersionLabel(
          prev.versionLabel ?? `${Number(prev.version)}.0.0`,
          changeSize
        )
      : "1.0.0");
  if (versionLabel !== next.versionLabel) {
    await db
      .updateTable("makeMethod")
      .set({ versionLabel })
      .where("id", "=", makeMethodId)
      .where("companyId", "=", companyId)
      .execute();
  }
  return {
    versionLabel,
    changeSize,
    replaced: prev
      ? { makeMethodId: prev.id, version: Number(prev.version) }
      : null
  };
}

/**
 * Numbers a released version's operations from the version it replaces: an
 * operation it changed (`changedOperationLineages`) takes that version's
 * number plus one, one it did not change keeps it, and one that version does
 * not have starts at 1. The numbers come from the replaced version, not the
 * Draft's own, so a Draft copied from an older version (a revert) continues
 * the release line. Run it in the activation's transaction, after
 * `snapshotMakeMethod`. Without both snapshots there is nothing to
 * compare, and every operation keeps the replaced version's number.
 */
export async function raiseChangedOperationVersions(
  db: Kysely<KyselyDatabase>,
  args: {
    makeMethodId: string;
    replacedMakeMethodId: string;
    companyId: string;
  }
): Promise<void> {
  const { makeMethodId, replacedMakeMethodId, companyId } = args;
  const snapshots = await db
    .selectFrom("methodVersionSnapshot")
    .select(["makeMethodId", "snapshot"])
    .where("makeMethodId", "in", [makeMethodId, replacedMakeMethodId])
    .where("companyId", "=", companyId)
    .execute();
  const of = (id: string) =>
    snapshots.find((row) => row.makeMethodId === id)?.snapshot as
      | MethodSnapshot
      | undefined;
  const base = of(replacedMakeMethodId);
  const next = of(makeMethodId);
  const changed = base && next ? changedOperationLineages(base, next) : [];
  // Written by the release as the label is, not by an edit: the number is
  // not content, so no revision records it.
  // execution-state write
  await db
    .updateTable("methodOperation as o")
    .set((eb) => ({
      operationVersion: eb.fn.coalesce(
        eb
          .selectFrom("methodOperation as was")
          .select((was) =>
            was(
              "was.operationVersion",
              "+",
              changed.length > 0
                ? was
                    .case()
                    .when("was.lineageId", "in", changed)
                    .then(1)
                    .else(0)
                    .end()
                : 0
            ).as("operationVersion")
          )
          .where("was.makeMethodId", "=", replacedMakeMethodId)
          .where("was.companyId", "=", companyId)
          .whereRef("was.lineageId", "=", "o.lineageId")
          .limit(1),
        eb.lit(1)
      )
    }))
    .where("o.makeMethodId", "=", makeMethodId)
    .where("o.companyId", "=", companyId)
    .execute();
}

/**
 * What making a Draft version Active would release: the label and the size of
 * the change from the item's Active version (`labelReleasedVersion`). Null
 * when the version is not a Draft or not the company's. Read only.
 */
export async function previewVersionRelease(
  db: Kysely<KyselyDatabase>,
  makeMethodId: string,
  companyId: string
): Promise<{ versionLabel: string; changeSize: MethodChangeSize } | null> {
  const draft = await db
    .selectFrom("makeMethod")
    .select(["itemId", "status"])
    .where("id", "=", makeMethodId)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (!draft || draft.status !== "Draft") return null;
  const active = await db
    .selectFrom("makeMethod as m")
    .leftJoin("methodVersionSnapshot as s", (join) =>
      join
        .onRef("s.makeMethodId", "=", "m.id")
        .onRef("s.companyId", "=", "m.companyId")
    )
    .select(["m.version", "m.versionLabel", "s.snapshot"])
    .where("m.itemId", "=", draft.itemId)
    .where("m.companyId", "=", companyId)
    .where("m.status", "=", "Active")
    .orderBy("m.version", "desc")
    .executeTakeFirst();
  if (!active) return { versionLabel: "1.0.0", changeSize: "Major" };
  const next = await readMakeMethodSnapshot(db, makeMethodId, companyId);
  if (!next) return null;
  const changeSize: MethodChangeSize = active.snapshot
    ? (changeSizeBetween(active.snapshot as MethodSnapshot, next) ?? "Patch")
    : "Major";
  return {
    versionLabel: bumpVersionLabel(
      active.versionLabel ?? `${Number(active.version)}.0.0`,
      changeSize
    ),
    changeSize
  };
}

const ROOT_QUERIES: Record<
  MethodRootType,
  (
    ids: string[],
    correctionIds: readonly string[] | undefined,
    companyId: string
  ) => ReturnType<typeof sql>
> = {
  // A correction must be one of this method's; each is a level of its own.
  make: (ids, correctionIds, companyId) => sql`
    SELECT m.id, m.id AS "revisionRootId", m.revision, m.status::text AS status, m."itemId",
      i."readableIdWithRevision" AS "readableId", i.name AS "itemName", m.version::float8 AS version, i.type::text AS "itemType",
      ${correctionIds ? sql`jsonb_build_object('methodCorrectionId', c.id)` : sql`'{}'::jsonb`} AS scope
      ${correctionIds ? sql`, c.id AS "correctionId"` : sql``}
    FROM "makeMethod" m
    JOIN item i ON i.id = m."itemId" AND i."companyId" = m."companyId"
    ${correctionIds ? sql`JOIN "methodCorrection" c ON c.id = ANY(${[...correctionIds]}::text[]) AND c."makeMethodId" = m.id AND c."companyId" = m."companyId"` : sql``}
    WHERE m.id = ANY(${ids}::text[]) AND m."companyId" = ${companyId}`,
  quote: (ids, _, companyId) => sql`
    SELECT m.id, r.id AS "revisionRootId", r.revision, q.status::text AS status, m."itemId",
      q."quoteId" AS "readableId", i.name AS "itemName", NULL::float8 AS version, NULL::text AS "itemType",
      jsonb_build_object('quoteId', m."quoteId", 'quoteLineId', m."quoteLineId") AS scope
    FROM "quoteMakeMethod" m
    LEFT JOIN item i ON i.id = m."itemId" AND i."companyId" = m."companyId"
    JOIN "quoteMakeMethod" r ON r."quoteLineId" = m."quoteLineId"
      AND r."parentMaterialId" IS NULL AND r."companyId" = m."companyId"
    JOIN quote q ON q.id = m."quoteId" AND q."companyId" = m."companyId"
    WHERE m.id = ANY(${ids}::text[]) AND m."companyId" = ${companyId}`,
  job: (ids, _, companyId) => sql`
    SELECT m.id, r.id AS "revisionRootId", r.revision, j.status::text AS status, m."itemId",
      j."jobId" AS "readableId", i.name AS "itemName", NULL::float8 AS version, NULL::text AS "itemType",
      jsonb_build_object('jobId', m."jobId") AS scope
    FROM "jobMakeMethod" m
    LEFT JOIN item i ON i.id = m."itemId" AND i."companyId" = m."companyId"
    JOIN "jobMakeMethod" r ON r."jobId" = m."jobId"
      AND r."parentMaterialId" IS NULL AND r."companyId" = m."companyId"
    JOIN job j ON j.id = m."jobId" AND j."companyId" = m."companyId"
    WHERE m.id = ANY(${ids}::text[]) AND m."companyId" = ${companyId}`
};

/** A make level's rows: its correction's, or only the method's own. */
function correctionFilter(root: MethodRoot, alias: "" | "o." | "r.") {
  return correctionsFilter(
    root.type,
    root.correctionId ? [root.correctionId] : undefined,
    alias
  );
}

/** A make level's rows: those of any of `correctionIds`, or, without them, only the method's own. */
function correctionsFilter(
  type: MethodRootType,
  correctionIds: readonly string[] | undefined,
  alias: "" | "o." | "r."
) {
  if (type !== "make") return sql``;
  const column = sql.raw(`${alias}"methodCorrectionId"`);
  return correctionIds
    ? sql`AND ${column} = ANY(${[...correctionIds]}::text[])`
    : sql`AND ${column} IS NULL`;
}

const OPERATION_COLUMNS = [
  "id",
  "lineageId",
  "order",
  "operationOrder",
  "operationType",
  "description",
  "processId",
  "workCenterId",
  "procedureId",
  "assemblyInstructionId",
  "inspectionDocumentId",
  "setupTime",
  "setupUnit",
  "laborTime",
  "laborUnit",
  "machineTime",
  "machineUnit",
  "operationSupplierProcessId",
  "operationMinimumCost",
  "operationLeadTime",
  "operationUnitCost",
  "workInstruction",
  "tags",
  "customFields",
  "operationVersion"
] as const;
const RATE_COLUMNS = ["laborRate", "machineRate", "overheadRate"] as const;
const STEP_COLUMNS = [
  "id",
  "lineageId",
  "operationId",
  "sortOrder",
  "name",
  "description",
  "type",
  "required",
  "unitOfMeasureCode",
  "minValue",
  "maxValue",
  "listValues",
  "fileTypes",
  "photoCaptures",
  "inspectionSpec",
  "key"
] as const;
const SLIDE_COLUMNS = [
  "id",
  "lineageId",
  "stepId",
  "sortOrder",
  "imagePath",
  "caption",
  "size",
  "annotations",
  "modelUploadId"
] as const;
const PARAMETER_COLUMNS = [
  "id",
  "lineageId",
  "operationId",
  "key",
  "value"
] as const;
const TOOL_COLUMNS = [
  "id",
  "lineageId",
  "operationId",
  "order",
  "toolId",
  "quantity"
] as const;
const MATERIAL_COLUMNS = [
  "id",
  "lineageId",
  "order",
  "itemId",
  "itemType",
  "methodType",
  "kit",
  "quantity",
  "scrapQuantity",
  "unitOfMeasureCode",
  "customFields"
] as const;

/**
 * The columns a method document reads of each row table: what the planner,
 * the snapshot and the editor read. An item method's every content column is
 * read, because its snapshot is the base a job upgrades from.
 */
const DOCUMENT_COLUMNS = {
  methodOperation: [
    ...OPERATION_COLUMNS,
    "makeMethodId",
    "methodCorrectionId",
    // Off: only an item's method has it; jobs and quotes leave the row out.
    "active"
  ],
  quoteOperation: [...OPERATION_COLUMNS, ...RATE_COLUMNS, "quoteMakeMethodId"],
  jobOperation: [...OPERATION_COLUMNS, ...RATE_COLUMNS, "jobMakeMethodId"],
  methodOperationStep: [...STEP_COLUMNS, "assemblyInstructionStepId", "active"],
  quoteOperationStep: STEP_COLUMNS,
  jobOperationStep: [...STEP_COLUMNS, "assemblyInstructionStepId"],
  methodOperationStepSlide: SLIDE_COLUMNS,
  quoteOperationStepSlide: SLIDE_COLUMNS,
  jobOperationStepSlide: SLIDE_COLUMNS,
  methodOperationParameter: PARAMETER_COLUMNS,
  quoteOperationParameter: PARAMETER_COLUMNS,
  jobOperationParameter: PARAMETER_COLUMNS,
  methodOperationTool: TOOL_COLUMNS,
  quoteOperationTool: TOOL_COLUMNS,
  jobOperationTool: TOOL_COLUMNS,
  methodMaterial: [
    ...MATERIAL_COLUMNS,
    "makeMethodId",
    "methodCorrectionId",
    "methodOperationId",
    "materialMakeMethodId",
    "tags",
    "productionQuantity",
    "sourcingType",
    "storageUnitIds"
  ],
  quoteMaterial: [
    ...MATERIAL_COLUMNS,
    "quoteMakeMethodId",
    "quoteOperationId",
    "tags",
    "description",
    "productionQuantity",
    "storageUnitId",
    "unitCost",
    "unitCostSource"
  ],
  jobMaterial: [
    ...MATERIAL_COLUMNS,
    "jobMakeMethodId",
    "jobOperationId",
    "description",
    "estimatedQuantity",
    // The planner refuses to delete or move a part the floor has issued.
    "quantityIssued",
    "requiresBatchTracking",
    "requiresSerialTracking",
    "storageUnitId",
    "unitCost"
  ],
  // An item method's routing document: `correctionRows`.
  methodCorrection: [
    "id",
    "name",
    "description",
    "returnTo",
    "targetMethodOperationId",
    "targetMethodOperationStepId",
    "maxAttempts",
    "order"
  ],
  methodCorrectionTrigger: [
    "id",
    "methodCorrectionId",
    "methodOperationStepId",
    "listValue",
    "measurementCondition"
  ]
} as const;
type DocumentTable = keyof typeof DOCUMENT_COLUMNS;
type ColumnOf<T> = T extends keyof KyselyDatabase
  ? keyof KyselyDatabase[T] & string
  : never;
/**
 * Columns no document reads, besides `companyId` and the audit columns: the
 * ids `root.scope` already holds, and a job's schedule and floor state.
 */
type UnreadColumns = {
  methodCorrection: "makeMethodId";
  quoteOperation: "quoteId" | "quoteLineId";
  quoteMaterial: "quoteId" | "quoteLineId";
  jobOperation:
    | "jobId"
    | "assignee"
    | "conflictReason"
    | "dueDate"
    | "hasConflict"
    | "jobOperationBatchId"
    | "manuallyScheduled"
    | "operationQuantity"
    | "priority"
    | "projectedCompletionAt"
    | "quantityComplete"
    | "quantityReworked"
    | "quantityScrapped"
    | "readyAt"
    | "reworkId"
    | "sourceOperationId"
    | "startDate"
    | "status"
    | "targetQuantity";
  jobOperationStep: "nonConformanceActionId" | "nonConformanceInvestigationId";
  jobMaterial:
    | "jobId"
    | "defaultStorageUnit"
    | "itemScrapPercentage"
    | "quantityToIssue"
    | "substitutedFromItemId"
    | "substitutionFactor";
};
type UndecidedColumn = {
  [T in DocumentTable]:
    | Exclude<
        ColumnOf<T>,
        | (typeof DOCUMENT_COLUMNS)[T][number]
        | "companyId"
        | "createdAt"
        | "createdBy"
        | "updatedAt"
        | "updatedBy"
        | (T extends keyof UnreadColumns ? UnreadColumns[T] : never)
      >
    | Exclude<(typeof DOCUMENT_COLUMNS)[T][number], ColumnOf<T>>;
}[DocumentTable];
// A column added to a method table fails the typecheck here until it is read
// or listed in UnreadColumns, so a snapshot never silently loses content.
void ([] as UndecidedColumn[] satisfies never[]);

type MethodLabelKind = Exclude<keyof MethodLabels, "storageUnits">;

/** The columns of each row entity that name another record, and the labels they fill. */
const LABELLED_COLUMNS: Partial<
  Record<MethodRowEntity, readonly (readonly [string, MethodLabelKind])[]>
> = {
  operation: [
    ["processId", "processes"],
    ["workCenterId", "workCenters"],
    ["procedureId", "procedures"],
    ["operationSupplierProcessId", "supplierProcesses"]
  ],
  tool: [["toolId", "items"]],
  material: [["itemId", "items"]]
};

const LABEL_TABLES = {
  processes: "process",
  workCenters: "workCenter",
  procedures: "procedure"
} as const;

/**
 * The label of the record `id` names, as a scalar subquery on its primary key:
 * it runs in the statement that reads the row, not as a query of its own.
 */
function labelOf(
  kind: MethodLabelKind,
  id: RawBuilder<unknown>,
  companyId: RawBuilder<unknown>
) {
  if (kind === "items") {
    return sql`(SELECT jsonb_build_object('readableIdWithRevision', lbl."readableIdWithRevision", 'name', lbl.name, 'unitOfMeasureCode', lbl."unitOfMeasureCode", 'itemTrackingType', lbl."itemTrackingType", 'looseKit', lbl."looseKit",
        'makeMethodId', (SELECT amm.id FROM "activeMakeMethods" amm WHERE amm."itemId" = lbl.id AND amm."companyId" = lbl."companyId" LIMIT 1))
      FROM item lbl WHERE lbl.id = ${id} AND lbl."companyId" = ${companyId})`;
  }
  if (kind === "supplierProcesses") {
    return sql`(SELECT s.name FROM "supplierProcess" lbl
      JOIN supplier s ON s.id = lbl."supplierId" AND s."companyId" = lbl."companyId"
      WHERE lbl.id = ${id} AND lbl."companyId" = ${companyId})`;
  }
  return sql`(SELECT lbl.name FROM ${sql.table(LABEL_TABLES[kind])} lbl WHERE lbl.id = ${id} AND lbl."companyId" = ${companyId})`;
}

const emptyMethodLabels = (): MethodLabels => ({
  items: {},
  processes: {},
  workCenters: {},
  procedures: {},
  supplierProcesses: {},
  storageUnits: {}
});

/**
 * One entity's rows of one company where `column` is in `ids`, with the
 * document's columns and a label for each record a row names, which goes into
 * `labels`.
 */
async function readMethodRows(
  db: Kysely<KyselyDatabase>,
  type: MethodRootType,
  entity: MethodRowEntity,
  where: { column: string; ids: readonly string[]; and?: RawBuilder<unknown> },
  orderBy: string,
  companyId: string,
  labels: MethodLabels
): Promise<MethodRow[]> {
  if (where.ids.length === 0) return [];
  const table = METHOD_ROOT_TABLES[type].rows[entity] as DocumentTable;
  const labelled = LABELLED_COLUMNS[entity] ?? [];
  const { rows } = await sql<MethodRow>`
    SELECT ${sql.join([
      ...DOCUMENT_COLUMNS[table].map((column) => sql.ref(`r.${column}`)),
      ...labelled.map(
        ([column, kind]) =>
          sql`${labelOf(kind, sql.ref(`r.${column}`), sql.ref("r.companyId"))} AS ${sql.id(`label:${column}`)}`
      )
    ])}
    FROM ${sql.table(table)} r
    WHERE ${sql.ref(`r.${where.column}`)} = ANY(${[...where.ids]}::text[])
      AND r."companyId" = ${companyId} ${where.and ?? sql``}
    ORDER BY ${sql.ref(`r.${orderBy}`)}, r.id
  `.execute(db);
  for (const row of rows) {
    for (const [column, kind] of labelled) {
      const label = row[`label:${column}`];
      delete row[`label:${column}`];
      if (label != null) labels[kind][row[column] as string] = label as never;
    }
  }
  return rows;
}

/**
 * One make-method level with every row a commit can touch: operations, steps,
 * slides, parameters, tools, materials, and their links and points of use.
 * A job document also carries what the floor has recorded, and every document
 * the contents of its kit lines and the labels of what its rows name. A
 * bounded number of queries, none per row.
 */
export async function readMethodDocument(
  db: Kysely<KyselyDatabase>,
  root: MethodRoot,
  companyId: string
): Promise<MethodDocument | null> {
  const docs = await readMethodDocuments(
    db,
    root.type,
    [root.id],
    companyId,
    root.correctionId
  );
  return docs.get(root.id) ?? null;
}

/**
 * Many levels of one root type, in the queries one level takes: each table is
 * read once for every level and its rows grouped by level in memory. A
 * level of another company is absent from the result. `recorded`,
 * `kitContents` and `labels` hold the whole batch's, keyed by id, so a
 * document reads only its own.
 */
export async function readMethodDocuments(
  db: Kysely<KyselyDatabase>,
  type: MethodRootType,
  ids: readonly string[],
  companyId: string,
  correctionId?: string
): Promise<Map<string, MethodDocument>> {
  if (!correctionId) return readDocuments(db, type, ids, companyId);
  const byCorrection = await readDocuments(db, type, ids, companyId, [
    correctionId
  ]);
  return new Map([...byCorrection.values()].map((doc) => [doc.root.id, doc]));
}

/**
 * The own documents of corrections of one item method, by correction id, in
 * the queries one level takes. A correction of another method is absent.
 */
export async function readCorrectionDocuments(
  db: Kysely<KyselyDatabase>,
  makeMethodId: string,
  correctionIds: readonly string[],
  companyId: string
): Promise<Map<string, MethodDocument>> {
  if (correctionIds.length === 0) return new Map();
  return readDocuments(db, "make", [makeMethodId], companyId, correctionIds);
}

/**
 * The documents of `ids`, keyed by level id; with `correctionIds`, the own
 * documents of those corrections of the make methods `ids`, keyed by
 * correction id.
 */
async function readDocuments(
  db: Kysely<KyselyDatabase>,
  type: MethodRootType,
  ids: readonly string[],
  companyId: string,
  correctionIds?: readonly string[]
): Promise<Map<string, MethodDocument>> {
  const documents = new Map<string, MethodDocument>();
  if (ids.length === 0) return documents;
  const t = METHOD_ROOT_TABLES[type];
  const head = await ROOT_QUERIES[type](
    [...ids],
    correctionIds,
    companyId
  ).execute(db);
  const roots = head.rows as (Omit<MethodDocument["root"], "type"> & {
    correctionId?: string;
  })[];
  if (roots.length === 0) return documents;
  const levelIds = [...new Set(roots.map((row) => row.id))];
  const labels = emptyMethodLabels();
  const rowsOf = (
    entity: MethodRowEntity,
    column: string,
    parentIds: readonly string[],
    orderBy: string,
    and?: RawBuilder<unknown>
  ) =>
    readMethodRows(
      db,
      type,
      entity,
      { column, ids: parentIds, and },
      orderBy,
      companyId,
      labels
    );

  const correction = correctionsFilter(type, correctionIds, "r.");
  const [operations, materials] = await Promise.all([
    rowsOf("operation", t.level, levelIds, "order", correction),
    rowsOf("material", t.level, levelIds, "order", correction)
  ]);
  const operationIds = operations.map((row) => row.id);
  const materialIds = materials.map((row) => row.id);

  const [
    steps,
    parameters,
    tools,
    materialSteps,
    materialUses,
    corrections,
    rework,
    childMethods
  ] = await Promise.all([
    rowsOf("step", "operationId", operationIds, "sortOrder"),
    rowsOf("parameter", "operationId", operationIds, "key"),
    rowsOf("tool", "operationId", operationIds, "order"),
    materialIds.length === 0
      ? []
      : sql<MethodDocument["materialSteps"][number]>`
            SELECT ${sql.ref(t.materialStep.material)} AS "materialId",
              ${sql.ref(t.materialStep.step)} AS "stepId", quantity
            FROM ${sql.table(t.materialStep.table)}
            WHERE ${sql.ref(t.materialStep.material)} = ANY(${materialIds}::text[])`
          .execute(db)
          .then((r) => r.rows),
    materialIds.length === 0
      ? []
      : sql<
          MethodDocument["materialUses"][number] & {
            label: MethodLabels["items"][string] | null;
          }
        >`
            SELECT u.id, u."kitMaterialId", u."itemId",
              ${sql.ref(`u.${t.materialUse.step}`)} AS "stepId", u.quantity,
              ${labelOf("items", sql.ref("u.itemId"), sql.ref("u.companyId"))} AS label
            FROM ${sql.table(t.materialUse.table)} u
            WHERE u."kitMaterialId" = ANY(${materialIds}::text[]) AND u."companyId" = ${companyId}`
          .execute(db)
          .then((r) => r.rows),
    // A correction's own document and a quote carry no corrections.
    correctionIds || type === "quote"
      ? { flows: new Map<string, MethodFlowCorrection[]>(), rows: undefined }
      : type === "make"
        ? readMakeCorrections(db, levelIds, companyId, labels)
        : readJobCorrections(db, levelIds, companyId, labels).then((flows) => ({
            flows,
            rows: undefined
          })),
    type === "job"
      ? readJobRework(db, operationIds, companyId)
      : ([] as MethodReworkRun[]),
    readChildMethods(db, type, materialIds, companyId)
  ]);
  const stepIds = steps.map((row) => row.id);
  const toolIds = tools.map((row) => row.id);
  const [slides, toolSteps, kitContents, recorded] = await Promise.all([
    rowsOf("slide", "stepId", stepIds, "sortOrder"),
    toolIds.length === 0
      ? []
      : sql<MethodDocument["toolSteps"][number]>`
          SELECT ${sql.ref(t.toolStep.tool)} AS "toolId", ${sql.ref(t.toolStep.step)} AS "stepId"
          FROM ${sql.table(t.toolStep.table)}
          WHERE ${sql.ref(t.toolStep.tool)} = ANY(${toolIds}::text[])`
          .execute(db)
          .then((r) => r.rows),
    readKitContents(db, type, materials, companyId, labels),
    type === "job"
      ? readJobRecorded(db, operationIds, stepIds, materials, companyId)
      : Promise.resolve(undefined),
    readStorageUnitLabels(db, materials, companyId, labels)
  ]);

  for (const { correctionId, ...root } of roots) {
    documents.set(correctionId ?? root.id, {
      root: { ...root, type, revision: Number(root.revision) },
      rows: {
        operation: [],
        step: [],
        slide: [],
        parameter: [],
        tool: [],
        material: []
      },
      toolSteps: [],
      materialSteps: [],
      materialUses: [],
      recorded,
      kitContents,
      labels,
      corrections: corrections.flows.get(root.id) ?? [],
      ...(corrections.rows && {
        correctionRows: corrections.rows.get(root.id) ?? {
          correction: [],
          correctionTrigger: []
        }
      }),
      rework: [],
      childMethods: {}
    });
  }
  // Each row's level, through its parent: rows arrive in read order, so each
  // level's arrays keep the order one level's read gives.
  const levelOf = new Map<string, MethodDocument>();
  const place = (
    entity: MethodRowEntity,
    rows: MethodRow[],
    parentOf: (row: MethodRow) => MethodDocument | undefined
  ) => {
    for (const row of rows) {
      const doc = parentOf(row);
      if (!doc) continue;
      doc.rows[entity].push(row);
      levelOf.set(row.id, doc);
    }
  };
  const byLevel = (row: MethodRow) =>
    documents.get(
      (correctionIds ? row.methodCorrectionId : row[t.level]) as string
    );
  const byParent = (column: string) => (row: MethodRow) =>
    levelOf.get(row[column] as string);
  place("operation", operations, byLevel);
  place("material", materials, byLevel);
  place("step", steps, byParent("operationId"));
  place("parameter", parameters, byParent("operationId"));
  place("tool", tools, byParent("operationId"));
  place("slide", slides, byParent("stepId"));

  for (const link of toolSteps) levelOf.get(link.toolId)?.toolSteps.push(link);
  for (const link of materialSteps) {
    levelOf.get(link.materialId)?.materialSteps.push({
      ...link,
      quantity: link.quantity === null ? null : Number(link.quantity)
    });
  }
  for (const { label, ...use } of materialUses) {
    if (label) labels.items[use.itemId] = label;
    levelOf
      .get(use.kitMaterialId)
      ?.materialUses.push({ ...use, quantity: Number(use.quantity) });
  }
  for (const run of rework)
    levelOf.get(run.triggeredAtOperationId)?.rework.push(run);
  for (const [materialId, levelId] of Object.entries(childMethods)) {
    const doc = levelOf.get(materialId);
    if (doc) doc.childMethods[materialId] = levelId;
  }
  return documents;
}

/**
 * The names of the bins the material lines pull from, into `labels`: a make
 * method line holds a bin per location (`storageUnitIds`), a quote or job
 * line one (`storageUnitId`).
 */
async function readStorageUnitLabels(
  db: Kysely<KyselyDatabase>,
  materials: readonly MethodRow[],
  companyId: string,
  labels: MethodLabels
): Promise<void> {
  const ids = new Set<string>();
  for (const material of materials) {
    const many = material.storageUnitIds;
    if (many && typeof many === "object")
      for (const id of Object.values(many)) if (id) ids.add(String(id));
    if (material.storageUnitId) ids.add(String(material.storageUnitId));
  }
  if (ids.size === 0) return;
  const rows = await db
    .selectFrom("storageUnit")
    .select(["id", "name"])
    .where("id", "in", [...ids])
    .where("companyId", "=", companyId)
    .execute();
  for (const row of rows) labels.storageUnits[row.id] = row.name;
}

/**
 * The labels of the records a draft's changes name. The head's labels cover
 * only saved rows, so without these a reopened draft shows a line it added as
 * an empty pick instead of by its item.
 */
async function labelMethodChanges(
  db: Kysely<KyselyDatabase>,
  changes: readonly MethodChange[],
  companyId: string
): Promise<MethodLabels> {
  const labels = emptyMethodLabels();
  const idsOf = new Map<MethodLabelKind, Set<string>>();
  const materials: MethodRow[] = [];
  for (const change of changes) {
    if (change.op !== "create" && change.op !== "update") continue;
    const fields = change.fields as Record<string, unknown>;
    const entity = change.entity as MethodRowEntity;
    for (const [column, kind] of LABELLED_COLUMNS[entity] ?? []) {
      const id = fields[column];
      if (typeof id !== "string" || id === "") continue;
      const ids = idsOf.get(kind) ?? new Set<string>();
      ids.add(id);
      idsOf.set(kind, ids);
    }
    if (entity === "material") materials.push(fields as MethodRow);
  }
  // One statement per kind of record, whatever the number of changes.
  await Promise.all([
    ...[...idsOf].map(async ([kind, ids]) => {
      const { rows } = await sql<{ id: string; label: unknown }>`
        SELECT x.id, ${labelOf(kind, sql`x.id`, sql`${companyId}`)} AS label
        FROM unnest(${[...ids]}::text[]) AS x(id)`.execute(db);
      const into = labels[kind] as Record<string, unknown>;
      for (const row of rows) if (row.label !== null) into[row.id] = row.label;
    }),
    readStorageUnitLabels(db, materials, companyId, labels)
  ]);
  return labels;
}

type CorrectionTrigger = MethodFlowCorrection["triggers"][number];

const groupBy = <T>(rows: readonly T[], keyOf: (row: T) => string) => {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
};

/**
 * The corrections of make-method levels, with their operations, steps, tools,
 * materials and triggers, by level id. Their operations and materials share
 * the method's tables, so each is read by `methodCorrectionId`.
 */
async function readMakeCorrections(
  db: Kysely<KyselyDatabase>,
  levelIds: readonly string[],
  companyId: string,
  labels: MethodLabels
): Promise<{
  flows: Map<string, MethodFlowCorrection[]>;
  /** The rows a routing commit plans on (`correctionRows`). */
  rows: Map<string, MethodCorrectionRows>;
}> {
  const byLevel = new Map<string, MethodFlowCorrection[]>();
  const rowsByLevel = new Map<string, MethodCorrectionRows>();
  if (levelIds.length === 0) return { flows: byLevel, rows: rowsByLevel };
  const corrections = await db
    .selectFrom("methodCorrection")
    .select([...DOCUMENT_COLUMNS.methodCorrection, "makeMethodId"])
    .where("makeMethodId", "in", levelIds)
    .where("companyId", "=", companyId)
    .orderBy("order")
    .orderBy("id")
    .execute();
  if (corrections.length === 0) return { flows: byLevel, rows: rowsByLevel };
  const correctionIds = corrections.map((row) => row.id);
  const rowsOf = (
    entity: MethodRowEntity,
    column: string,
    ids: readonly string[],
    orderBy: string
  ) =>
    readMethodRows(
      db,
      "make",
      entity,
      { column, ids },
      orderBy,
      companyId,
      labels
    );

  const [triggers, operations, materials] = await Promise.all([
    db
      .selectFrom("methodCorrectionTrigger")
      .select(DOCUMENT_COLUMNS.methodCorrectionTrigger)
      .where("methodCorrectionId", "in", correctionIds)
      .where("companyId", "=", companyId)
      .orderBy("id")
      .execute(),
    rowsOf("operation", "methodCorrectionId", correctionIds, "order"),
    rowsOf("material", "methodCorrectionId", correctionIds, "order")
  ]);
  const operationIds = operations.map((row) => row.id);
  const [steps, tools] = await Promise.all([
    rowsOf("step", "operationId", operationIds, "sortOrder"),
    rowsOf("tool", "operationId", operationIds, "toolId")
  ]);

  const stepsOf = groupBy(steps, (row) => row.operationId as string);
  const toolsOf = groupBy(tools, (row) => row.operationId as string);
  const operationsOf = groupBy(
    operations,
    (row) => row.methodCorrectionId as string
  );
  const materialsOf = groupBy(
    materials,
    (row) => row.methodCorrectionId as string
  );
  const triggersOf = groupBy(triggers, (row) => row.methodCorrectionId);

  for (const correction of corrections) {
    const flow: MethodFlowCorrection = {
      id: correction.id,
      name: correction.name,
      returnTo: correction.returnTo,
      targetOperationKey: correction.targetMethodOperationId,
      targetStepKey: correction.targetMethodOperationStepId,
      maxAttempts: correction.maxAttempts,
      operations: (operationsOf.get(correction.id) ?? []).map((row) => ({
        key: row.id,
        order: Number(row.order),
        operationOrder:
          row.operationOrder as MethodFlowCorrection["operations"][number]["operationOrder"],
        operationType:
          row.operationType as MethodFlowCorrection["operations"][number]["operationType"],
        description: (row.description as string | null) ?? null,
        processId: (row.processId as string | null) ?? null,
        workCenterId: (row.workCenterId as string | null) ?? null,
        operationSupplierProcessId:
          (row.operationSupplierProcessId as string | null) ?? null,
        steps: (stepsOf.get(row.id) ?? []).map((step) => ({
          name: step.name as string,
          type: step.type as MethodFlowCorrection["operations"][number]["steps"][number]["type"]
        })),
        toolCount: toolsOf.get(row.id)?.length ?? 0
      })),
      materials: (materialsOf.get(correction.id) ?? []).map((row) => ({
        itemId: row.itemId as string,
        quantity: Number(row.quantity),
        operationKey: (row.methodOperationId as string | null) ?? null
      })),
      triggers: (triggersOf.get(correction.id) ?? []).map(
        (trigger): CorrectionTrigger => ({
          stepId: trigger.methodOperationStepId,
          listValue: trigger.listValue,
          measurementCondition: trigger.measurementCondition
        })
      )
    };
    const list = byLevel.get(correction.makeMethodId);
    if (list) list.push(flow);
    else byLevel.set(correction.makeMethodId, [flow]);
    const { makeMethodId, ...row } = correction;
    const levelRows = rowsByLevel.get(makeMethodId) ?? {
      correction: [],
      correctionTrigger: []
    };
    levelRows.correction.push({
      ...row,
      maxAttempts: row.maxAttempts === null ? null : Number(row.maxAttempts),
      order: Number(row.order)
    });
    levelRows.correctionTrigger.push(...(triggersOf.get(correction.id) ?? []));
    rowsByLevel.set(makeMethodId, levelRows);
  }
  return { flows: byLevel, rows: rowsByLevel };
}

/**
 * The correction snapshots of job make-method levels, by level id. A job
 * correction holds its operations and materials as a `definition`, so the
 * names of what it names are read here, apart from the job's own rows.
 */
async function readJobCorrections(
  db: Kysely<KyselyDatabase>,
  levelIds: readonly string[],
  companyId: string,
  labels: MethodLabels
): Promise<Map<string, MethodFlowCorrection[]>> {
  const byLevel = new Map<string, MethodFlowCorrection[]>();
  if (levelIds.length === 0) return byLevel;
  const corrections = await db
    .selectFrom("jobCorrection")
    .select([
      "id",
      "jobMakeMethodId",
      "name",
      "returnTo",
      "targetJobOperationId",
      "targetJobOperationStepId",
      "maxAttempts",
      "order",
      "definition"
    ])
    .where("jobMakeMethodId", "in", levelIds)
    .where("companyId", "=", companyId)
    .orderBy("order")
    .orderBy("id")
    .execute();
  if (corrections.length === 0) return byLevel;
  const triggers = await db
    .selectFrom("jobCorrectionTrigger")
    .select([
      "jobCorrectionId",
      "jobOperationStepId",
      "listValue",
      "measurementCondition"
    ])
    .where(
      "jobCorrectionId",
      "in",
      corrections.map((row) => row.id)
    )
    .where("companyId", "=", companyId)
    .orderBy("id")
    .execute();
  const triggersOf = groupBy(triggers, (row) => row.jobCorrectionId);

  const text = (value: unknown) => (typeof value === "string" ? value : null);
  const processIds = new Set<string>();
  const workCenterIds = new Set<string>();
  const itemIds = new Set<string>();
  for (const correction of corrections) {
    const definition = correction.definition as JobCorrectionDefinition;
    const list = byLevel.get(correction.jobMakeMethodId) ?? [];
    byLevel.set(correction.jobMakeMethodId, list);
    const operations = (definition.operations ?? []).map((entry, index) => {
      const operation = entry.operation;
      const processId = text(operation.processId);
      const workCenterId = text(operation.workCenterId);
      if (processId && !labels.processes[processId]) processIds.add(processId);
      if (workCenterId && !labels.workCenters[workCenterId]) {
        workCenterIds.add(workCenterId);
      }
      return {
        key: entry.key,
        order: index + 1,
        operationOrder:
          operation.operationOrder as MethodFlowCorrection["operations"][number]["operationOrder"],
        operationType:
          operation.operationType as MethodFlowCorrection["operations"][number]["operationType"],
        description: text(operation.description),
        processId,
        workCenterId,
        operationSupplierProcessId: text(operation.operationSupplierProcessId),
        steps: (entry.steps ?? []).map((step) => ({
          name: step.row.name as string,
          type: step.row
            .type as MethodFlowCorrection["operations"][number]["steps"][number]["type"]
        })),
        toolCount: entry.tools?.length ?? 0
      };
    });
    const materials = (definition.materials ?? []).map((material) => {
      if (!labels.items[material.itemId]) itemIds.add(material.itemId);
      return {
        itemId: material.itemId,
        quantity: Number(material.quantity),
        operationKey: material.operationKey ?? null
      };
    });
    list.push({
      id: correction.id,
      name: correction.name,
      returnTo: correction.returnTo,
      targetOperationKey: correction.targetJobOperationId,
      targetStepKey: correction.targetJobOperationStepId,
      maxAttempts: correction.maxAttempts,
      operations,
      materials,
      triggers: (triggersOf.get(correction.id) ?? []).map(
        (trigger): CorrectionTrigger => ({
          stepId: trigger.jobOperationStepId,
          listValue: trigger.listValue,
          measurementCondition: trigger.measurementCondition
        })
      )
    });
  }

  const [processes, workCenters, items] = await Promise.all([
    processIds.size === 0
      ? []
      : db
          .selectFrom("process")
          .select(["id", "name"])
          .where("id", "in", [...processIds])
          .where("companyId", "=", companyId)
          .execute(),
    workCenterIds.size === 0
      ? []
      : db
          .selectFrom("workCenter")
          .select(["id", "name"])
          .where("id", "in", [...workCenterIds])
          .where("companyId", "=", companyId)
          .execute(),
    itemIds.size === 0
      ? []
      : db
          .selectFrom("item")
          .select([
            "id",
            "readableIdWithRevision",
            "name",
            "unitOfMeasureCode",
            "itemTrackingType",
            "looseKit"
          ])
          .where("id", "in", [...itemIds])
          .where("companyId", "=", companyId)
          .execute()
  ]);
  for (const row of processes) labels.processes[row.id] = row.name;
  for (const row of workCenters) labels.workCenters[row.id] = row.name;
  for (const row of items) {
    // A generated column, so never null in practice; with none, the flow shows the item id.
    if (row.readableIdWithRevision === null) continue;
    labels.items[row.id] = {
      readableIdWithRevision: row.readableIdWithRevision,
      name: row.name,
      unitOfMeasureCode: row.unitOfMeasureCode,
      itemTrackingType: row.itemTrackingType,
      looseKit: row.looseKit
    };
  }
  return byLevel;
}

/** The rework that ran from a job's operations, oldest first, with the operations each added. */
async function readJobRework(
  db: Kysely<KyselyDatabase>,
  operationIds: readonly string[],
  companyId: string
): Promise<MethodReworkRun[]> {
  if (operationIds.length === 0) return [];
  const runs = await db
    .selectFrom("rework")
    .select([
      "id",
      "triggeredAtJobOperationId",
      "targetJobOperationId",
      "jobCorrectionId",
      "quantity",
      "reason"
    ])
    .where("triggeredAtJobOperationId", "in", operationIds)
    .where("companyId", "=", companyId)
    .orderBy("createdAt")
    .orderBy("id")
    .execute();
  if (runs.length === 0) return [];
  const added = await db
    .selectFrom("jobOperation")
    .select(["id", "reworkId"])
    .where(
      "reworkId",
      "in",
      runs.map((run) => run.id)
    )
    .where("companyId", "=", companyId)
    .orderBy("order")
    .orderBy("id")
    .execute();
  const addedOf = groupBy(added, (row) => row.reworkId as string);
  return runs.map((run) => ({
    id: run.id,
    triggeredAtOperationId: run.triggeredAtJobOperationId,
    targetOperationId: run.targetJobOperationId,
    correctionId: run.jobCorrectionId,
    quantity: Number(run.quantity),
    reason: run.reason,
    operationIds: (addedOf.get(run.id) ?? []).map((row) => row.id)
  }));
}

/**
 * The child make-method level of each Make part, by material id. A make
 * method's material row already holds it as `materialMakeMethodId`.
 */
async function readChildMethods(
  db: Kysely<KyselyDatabase>,
  type: MethodRootType,
  materialIds: readonly string[],
  companyId: string
): Promise<Record<string, string>> {
  if (type === "make" || materialIds.length === 0) return {};
  const children =
    type === "quote"
      ? await db
          .selectFrom("quoteMakeMethod")
          .select(["id", "parentMaterialId"])
          .where("parentMaterialId", "in", materialIds)
          .where("companyId", "=", companyId)
          .execute()
      : await db
          .selectFrom("jobMakeMethod")
          .select(["id", "parentMaterialId"])
          .where("parentMaterialId", "in", materialIds)
          .where("companyId", "=", companyId)
          .execute();
  const childOf: Record<string, string> = {};
  for (const child of children) {
    if (child.parentMaterialId) childOf[child.parentMaterialId] = child.id;
  }
  return childOf;
}

type KitRow = {
  kitId: string;
  itemId: string;
  quantity: string;
  label: MethodLabels["items"][string] | null;
};

/**
 * The parts inside each kit line, with their labels put into `labels`. A BOM
 * kit's parts are its child method's materials; a loose kit's are its item's
 * active method's. One query each.
 */
async function readKitContents(
  db: Kysely<KyselyDatabase>,
  type: MethodRootType,
  materials: MethodRow[],
  companyId: string,
  labels: MethodLabels
): Promise<Map<string, Map<string, number>>> {
  const contents = new Map<string, Map<string, number>>();
  const add = (row: KitRow) => {
    if (row.label) labels.items[row.itemId] = row.label;
    const parts = contents.get(row.kitId) ?? new Map<string, number>();
    parts.set(row.itemId, (parts.get(row.itemId) ?? 0) + Number(row.quantity));
    contents.set(row.kitId, parts);
  };
  const kitIds = materials.filter((m) => m.kit === true).map((m) => m.id);
  // Every line, kit lines too: a kit line picked from stock has no method of
  // its own, so a loose kit item's parts are its only contents.
  const others = materials.map((m) => ({ id: m.id, itemId: m.itemId }));
  const t = METHOD_ROOT_TABLES[type];
  const label = labelOf("items", sql.ref("c.itemId"), sql.ref("c.companyId"));

  const [bom, loose] = await Promise.all([
    kitIds.length === 0
      ? { rows: [] as KitRow[] }
      : type === "make"
        ? sql<KitRow>`
            SELECT k.id AS "kitId", c."itemId", c.quantity, ${label} AS label
            FROM "methodMaterial" k
            JOIN "methodMaterial" c ON c."makeMethodId" = k."materialMakeMethodId"
              AND c."companyId" = k."companyId" AND c."methodCorrectionId" IS NULL
            WHERE k.id = ANY(${kitIds}::text[]) AND k."companyId" = ${companyId}`.execute(
            db
          )
        : sql<KitRow>`
            SELECT mm."parentMaterialId" AS "kitId", c."itemId", c.quantity, ${label} AS label
            FROM ${sql.table(t.root)} mm
            JOIN ${sql.table(t.rows.material)} c
              ON c.${sql.ref(t.level)} = mm.id AND c."companyId" = mm."companyId"
            WHERE mm."parentMaterialId" = ANY(${kitIds}::text[]) AND mm."companyId" = ${companyId}`.execute(
            db
          ),
    // A loose kit holds the parts of its item's newest Active method.
    others.length === 0
      ? { rows: [] as KitRow[] }
      : sql<KitRow>`
          SELECT l.id AS "kitId", c."itemId", c.quantity, ${label} AS label
          FROM jsonb_to_recordset(${JSON.stringify(others)}::jsonb) AS l(id text, "itemId" text)
          JOIN item i ON i.id = l."itemId" AND i."companyId" = ${companyId} AND i."looseKit"
          JOIN LATERAL (
            SELECT id FROM "makeMethod"
            WHERE "itemId" = i.id AND "companyId" = ${companyId} AND status = 'Active'
            ORDER BY version DESC LIMIT 1
          ) am ON true
          JOIN "methodMaterial" c ON c."makeMethodId" = am.id
            AND c."companyId" = ${companyId} AND c."methodCorrectionId" IS NULL`.execute(
          db
        )
  ]);
  for (const row of bom.rows) add(row);
  const fromBom = new Set(contents.keys());
  for (const row of loose.rows) if (!fromBom.has(row.kitId)) add(row);
  return contents;
}

type TrackedIssuedRow = {
  materialId: string;
  readableId: string;
  quantity: number;
};

async function readJobRecorded(
  db: Kysely<KyselyDatabase>,
  operationIds: string[],
  stepIds: string[],
  materials: MethodRow[],
  companyId: string
): Promise<MethodRecorded> {
  const materialIds = materials.map((m) => m.id);
  const [events, records, tracked] = await Promise.all([
    operationIds.length === 0
      ? { rows: [] as { id: string }[] }
      : sql<{ id: string }>`
          SELECT DISTINCT "jobOperationId" AS id FROM "productionEvent"
          WHERE "jobOperationId" = ANY(${operationIds}::text[]) AND "companyId" = ${companyId}
          UNION
          SELECT DISTINCT "jobOperationId" FROM "productionQuantity"
          WHERE "jobOperationId" = ANY(${operationIds}::text[]) AND "companyId" = ${companyId}`.execute(
          db
        ),
    stepIds.length === 0
      ? { rows: [] as { id: string }[] }
      : sql<{ id: string }>`
          SELECT DISTINCT "jobOperationStepId" AS id FROM "jobOperationStepRecord"
          WHERE "jobOperationStepId" = ANY(${stepIds}::text[]) AND "companyId" = ${companyId}`.execute(
          db
        ),
    // What a Consume scanned into each line, less what an Unconsume gave
    // back; a scrapped lot or serial is no longer in the unit. Each activity
    // names its line in the "Job Material" attribute (GIN-indexed).
    materialIds.length === 0
      ? { rows: [] as TrackedIssuedRow[] }
      : sql<TrackedIssuedRow>`
          WITH line AS (SELECT unnest(${materialIds}::text[]) AS id),
          moved AS (
            SELECT line.id AS "materialId", i."trackedEntityId", i.quantity
            FROM line
            JOIN "trackedActivity" ta ON ta."companyId" = ${companyId} AND ta.type = 'Consume'
              AND ta.attributes @> jsonb_build_object('Job Material', line.id)
            JOIN "trackedActivityInput" i ON i."trackedActivityId" = ta.id AND i."companyId" = ta."companyId"
            UNION ALL
            SELECT line.id, o."trackedEntityId", -o.quantity
            FROM line
            JOIN "trackedActivity" ta ON ta."companyId" = ${companyId} AND ta.type = 'Unconsume'
              AND ta.attributes @> jsonb_build_object('Job Material', line.id)
            JOIN "trackedActivityOutput" o ON o."trackedActivityId" = ta.id AND o."companyId" = ta."companyId"
          )
          SELECT m."materialId", COALESCE(te."readableId", te.id) AS "readableId",
            SUM(m.quantity)::float8 AS quantity
          FROM moved m
          JOIN "trackedEntity" te ON te.id = m."trackedEntityId" AND te."companyId" = ${companyId}
          WHERE te.status <> 'Scrapped'
          GROUP BY m."materialId", te.id, te."readableId"
          HAVING SUM(m.quantity) > 0
          ORDER BY m."materialId", 2, te.id`.execute(db)
  ]);
  const trackedIssued = new Map(
    [...groupBy(tracked.rows, (row) => row.materialId)].map(([id, rows]) => [
      id,
      rows.map((row) => ({
        readableId: row.readableId,
        quantity: Number(row.quantity)
      }))
    ])
  );
  return {
    operationIdsWithEvents: new Set(events.rows.map((row) => row.id)),
    stepIdsWithRecords: new Set(records.rows.map((row) => row.id)),
    materialIssued: new Map(
      materials
        .filter((m) => Number(m.quantityIssued ?? 0) > 0)
        .map((m) => [m.id, Number(m.quantityIssued)])
    ),
    trackedIssued
  };
}

/**
 * Lock the rows a changeset touches, in id order, one statement per table.
 * Taken after the root lock and before the document read, so the planner
 * decides on committed values: a floor writer (a step record, an issue) that
 * holds one of these rows finishes first, and its row is then read.
 */
export async function lockMethodRows(
  tx: Kysely<KyselyDatabase>,
  root: MethodRoot,
  changes: readonly MethodChange[],
  companyId: string
): Promise<void> {
  const t = METHOD_ROOT_TABLES[root.type];
  const lineages = new Map<MethodRowEntity, Set<string>>();
  for (const change of changes) {
    if (change.op === "create") continue;
    const entity =
      change.entity === "workInstruction" ? "operation" : change.entity;
    if (!(METHOD_ROW_ENTITIES as readonly string[]).includes(entity)) continue;
    const set = lineages.get(entity as MethodRowEntity) ?? new Set<string>();
    set.add(change.lineageId);
    lineages.set(entity as MethodRowEntity, set);
  }
  const correction = correctionFilter(root, "o.");
  const levelOperations = sql`SELECT o.id FROM ${sql.table(t.rows.operation)} o
    WHERE o.${sql.ref(t.level)} = ${root.id} AND o."companyId" = ${companyId} ${correction}`;
  const scope: Record<MethodRowEntity, ReturnType<typeof sql>> = {
    operation: sql`r.id IN (${levelOperations})`,
    material: sql`r.${sql.ref(t.level)} = ${root.id} ${correctionFilter(root, "r.")}`,
    step: sql`r."operationId" IN (${levelOperations})`,
    parameter: sql`r."operationId" IN (${levelOperations})`,
    tool: sql`r."operationId" IN (${levelOperations})`,
    slide: sql`r."stepId" IN (SELECT s.id FROM ${sql.table(t.rows.step)} s
      WHERE s."operationId" IN (${levelOperations}))`
  };
  for (const entity of METHOD_ROW_ENTITIES) {
    const ids = lineages.get(entity);
    if (!ids) continue;
    await sql`
      SELECT r.id FROM ${sql.table(t.rows[entity])} r
      WHERE r."lineageId" = ANY(${[...ids]}::text[]) AND r."companyId" = ${companyId}
        AND ${scope[entity]}
      ORDER BY r.id
      FOR UPDATE
    `.execute(tx);
  }
}

/**
 * The open jobs of a released version's item that run an older version, or
 * name none, one page at a time by job method id, each with the merge an
 * upgrade would apply. Reads the page's methods in one batch and the
 * snapshots once. Null when the version has no snapshot.
 */
export async function getMethodRollout(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  {
    makeMethodId,
    after,
    limit
  }: { makeMethodId: string; after?: string; limit: number }
): Promise<{
  target: {
    makeMethodId: string;
    itemId: string;
    version: number;
    versionLabel: string | null;
  };
  jobs: MethodRolloutJob[];
  nextAfter: string | null;
} | null> {
  const target = await db
    .selectFrom("methodVersionSnapshot as s")
    .innerJoin("makeMethod as m", (join) =>
      join
        .onRef("m.id", "=", "s.makeMethodId")
        .onRef("m.companyId", "=", "s.companyId")
    )
    .select(["s.id", "s.itemId", "s.version", "s.snapshot", "m.versionLabel"])
    .where("s.makeMethodId", "=", makeMethodId)
    .where("s.companyId", "=", companyId)
    .executeTakeFirst();
  if (!target) return null;

  const { rows } = await sql<{
    jobMakeMethodId: string;
    jobId: string;
    readableId: string;
    status: string;
    revision: number;
    baseSnapshotId: string | null;
    fromVersion: number | null;
    fromVersionLabel: string | null;
  }>`
    SELECT jm.id AS "jobMakeMethodId", jm."jobId", j."jobId" AS "readableId",
      j.status::text AS status, jm.revision,
      s.id AS "baseSnapshotId", s.version AS "fromVersion",
      fm."versionLabel" AS "fromVersionLabel"
    FROM "jobMakeMethod" jm
    JOIN job j ON j.id = jm."jobId" AND j."companyId" = jm."companyId"
    LEFT JOIN "methodVersionSnapshot" s ON s.id = jm."sourceSnapshotId"
      AND s."companyId" = jm."companyId" AND s."itemId" = jm."itemId"
    LEFT JOIN "makeMethod" fm ON fm.id = s."makeMethodId" AND fm."companyId" = s."companyId"
    WHERE jm."companyId" = ${companyId} AND jm."itemId" = ${target.itemId}
      AND jm."parentMaterialId" IS NULL
      AND j.status::text <> ALL(${[...jobStatus.sets.locked]}::text[])
      AND (s.id IS NULL OR s.version < ${target.version})
      ${after ? sql`AND jm.id > ${after}` : sql``}
    ORDER BY jm.id
    LIMIT ${limit + 1}
  `.execute(db);
  const page = rows.slice(0, limit);
  const baseIds = [...new Set(page.flatMap((row) => row.baseSnapshotId ?? []))];
  const [bases, documents] = await Promise.all([
    baseIds.length === 0
      ? []
      : db
          .selectFrom("methodVersionSnapshot")
          .select(["id", "snapshot"])
          .where("id", "in", baseIds)
          .where("companyId", "=", companyId)
          .execute(),
    readMethodDocuments(
      db,
      "job",
      page.map((row) => row.jobMakeMethodId),
      companyId
    )
  ]);
  const baseOf = new Map(
    bases.map((row) => [row.id, row.snapshot as MethodSnapshot])
  );
  const theirs = target.snapshot as MethodSnapshot;

  const jobs = page.flatMap((row): MethodRolloutJob[] => {
    const doc = documents.get(row.jobMakeMethodId);
    if (!doc) return [];
    const base = row.baseSnapshotId
      ? baseOf.get(row.baseSnapshotId)
      : undefined;
    const merge = base ? mergeMethodUpgrade(base, theirs, doc) : null;
    return [
      {
        jobId: row.jobId,
        readableId: row.readableId,
        status: row.status,
        jobMakeMethodId: row.jobMakeMethodId,
        revision: Number(row.revision),
        fromVersion: base ? Number(row.fromVersion) : null,
        fromVersionLabel: base ? row.fromVersionLabel : null,
        state: methodRolloutState(doc, merge),
        changeCount: merge?.changes.length ?? 0,
        conflicts: merge?.conflicts ?? []
      }
    ];
  });
  return {
    target: {
      makeMethodId,
      itemId: target.itemId,
      version: Number(target.version),
      versionLabel: target.versionLabel
    },
    jobs,
    nextAfter:
      rows.length > limit ? page[page.length - 1]!.jobMakeMethodId : null
  };
}

/**
 * Queues one upgrade per job to a released version, the jobs of the version's
 * item only, and returns at once. `upgradeJobMethods` and the rollout of a
 * Patch release both queue through it.
 */
export async function queueJobMethodUpgrades(
  db: Kysely<KyselyDatabase>,
  input: {
    makeMethodId: string;
    jobs: { jobId: string; expectedRevision: number }[];
    keepJobOnConflict: boolean;
    userId: string;
    companyId: string;
  }
): Promise<{ queued: string[]; notFound: string[] }> {
  if (input.jobs.length === 0) return { queued: [], notFound: [] };
  const found = await db
    .selectFrom("jobMakeMethod as jm")
    .innerJoin("methodVersionSnapshot as s", (join) =>
      join
        .onRef("s.itemId", "=", "jm.itemId")
        .onRef("s.companyId", "=", "jm.companyId")
        .on("s.makeMethodId", "=", input.makeMethodId)
    )
    .select(["jm.jobId", "s.id as snapshotId"])
    .where(
      "jm.jobId",
      "in",
      input.jobs.map((j) => j.jobId)
    )
    .where("jm.parentMaterialId", "is", null)
    .where("jm.companyId", "=", input.companyId)
    .execute();
  const snapshotOf = new Map(found.map((r) => [r.jobId, r.snapshotId]));
  const queued = input.jobs.filter((j) => snapshotOf.has(j.jobId));
  if (queued.length > 0) {
    // Each attempt is its own event; the commit's key, the job and the
    // version, makes sure only one of them upgrades the job.
    await inngest.send(
      queued.map((job) => ({
        id: `method-upgrade:${job.jobId}:${snapshotOf.get(job.jobId)}:${job.expectedRevision}:${input.keepJobOnConflict}`,
        name: "carbon/method-upgrade" as const,
        data: {
          ...job,
          makeMethodId: input.makeMethodId,
          keepJobOnConflict: input.keepJobOnConflict,
          userId: input.userId,
          companyId: input.companyId
        }
      }))
    );
  }
  return {
    queued: queued.map((j) => j.jobId),
    notFound: input.jobs
      .filter((j) => !snapshotOf.has(j.jobId))
      .map((j) => j.jobId)
  };
}

/**
 * After a Patch release, upgrades the open jobs made from the version it
 * replaced that take it as it is (`ready`, `ready_unstarted`). A job that
 * needs review, or names no version, is left for Roll Out to Jobs. Answers
 * how many were queued and how many need review.
 */
export async function rollOutPatchRelease(
  db: Kysely<KyselyDatabase>,
  input: {
    makeMethodId: string;
    replacedVersion: number;
    userId: string;
    companyId: string;
  }
): Promise<{ upgraded: number; needsReview: number }> {
  const ready: { jobId: string; expectedRevision: number }[] = [];
  let needsReview = 0;
  let after: string | undefined;
  do {
    const page = await getMethodRollout(db, input.companyId, {
      makeMethodId: input.makeMethodId,
      after,
      limit: 100
    });
    if (!page) break;
    for (const job of page.jobs) {
      if (job.fromVersion !== input.replacedVersion) continue;
      if (job.state === "ready" || job.state === "ready_unstarted") {
        ready.push({ jobId: job.jobId, expectedRevision: job.revision });
      } else if (job.state === "needs_review") {
        needsReview += 1;
      }
    }
    after = page.nextAfter ?? undefined;
  } while (after);
  let upgraded = 0;
  for (let i = 0; i < ready.length; i += 100) {
    const { queued } = await queueJobMethodUpgrades(db, {
      makeMethodId: input.makeMethodId,
      jobs: ready.slice(i, i + 100),
      keepJobOnConflict: false,
      userId: input.userId,
      companyId: input.companyId
    });
    upgraded += queued.length;
  }
  return { upgraded, needsReview };
}

/** Why a job cannot take a released version as it is. */
export type MethodUpgradeRefusal =
  | { ok: false; error: "no_base"; message: string }
  | { ok: false; error: "stale"; head: number }
  | { ok: false; error: "needs_review"; conflicts: UpgradeConflict[] };

/**
 * Brings an open job's method up to a released version of its item: a
 * three-way merge from the version it was copied from, committed as one
 * `Upgrade` revision that keeps every row the two share. Conflicts refuse the
 * upgrade unless `keepJobOnConflict`, which keeps the job's side and records
 * each as an exception. Safe to retry: the key is the job and the version.
 */
export async function upgradeJobMethod(
  db: Kysely<KyselyDatabase>,
  input: {
    jobId: string;
    makeMethodId: string;
    expectedRevision: number;
    keepJobOnConflict: boolean;
    userId: string;
    companyId: string;
  }
): Promise<MethodCommitResult | MethodUpgradeRefusal> {
  const { companyId } = input;
  const row = await db
    .selectFrom("jobMakeMethod as jm")
    .innerJoin("methodVersionSnapshot as to", (join) =>
      join
        .onRef("to.itemId", "=", "jm.itemId")
        .onRef("to.companyId", "=", "jm.companyId")
        .on("to.makeMethodId", "=", input.makeMethodId)
    )
    .leftJoin("methodVersionSnapshot as from", (join) =>
      join
        .onRef("from.id", "=", "jm.sourceSnapshotId")
        .onRef("from.companyId", "=", "jm.companyId")
        .onRef("from.itemId", "=", "jm.itemId")
    )
    .select([
      "jm.id as rootId",
      "to.id as toSnapshotId",
      "to.version as toVersion",
      "to.snapshot as theirs",
      "from.id as fromSnapshotId",
      "from.snapshot as base"
    ])
    .where("jm.jobId", "=", input.jobId)
    .where("jm.parentMaterialId", "is", null)
    .where("jm.companyId", "=", companyId)
    .executeTakeFirst();
  if (!row) return { ok: false, error: "not_found" };
  const idempotencyKey = `upgrade:${input.jobId}:${row.toSnapshotId}`;
  // A retry after the commit finds it by its key, before the job is read again.
  const done = await revisionByKey(db, companyId, idempotencyKey);
  if (done) {
    return {
      ok: true,
      revision: done.revision,
      changes: done.changes,
      created: {},
      replayed: true
    };
  }
  if (!row.fromSnapshotId || !row.base) {
    return {
      ok: false,
      error: "no_base",
      message: "This job names no released version to upgrade from"
    };
  }

  const root: MethodRoot = { type: "job", id: row.rootId };
  const doc = await readMethodDocument(db, root, companyId);
  if (!doc) return { ok: false, error: "not_found" };
  if (doc.root.revision !== input.expectedRevision) {
    return { ok: false, error: "stale", head: doc.root.revision };
  }
  const merge = mergeMethodUpgrade(
    row.base as MethodSnapshot,
    row.theirs as MethodSnapshot,
    doc
  );
  if (merge.conflicts.length > 0 && !input.keepJobOnConflict) {
    return { ok: false, error: "needs_review", conflicts: merge.conflicts };
  }
  const fromSnapshotId = row.fromSnapshotId;
  return withTransaction(db, async (trx) => {
    const committed = await commitMethodChange(trx, {
      root,
      baseRevision: input.expectedRevision,
      changes: merge.changes,
      message: `Upgrade to version ${row.toVersion}`,
      source: "Upgrade",
      idempotencyKey,
      userId: input.userId,
      companyId,
      upgrade: {
        fromSnapshotId,
        toSnapshotId: row.toSnapshotId,
        exceptions: merge.conflicts.map((c) => c.message)
      }
    });
    if (!committed.ok) return committed;
    // A snapshot does not hold the operation versions: the job takes them
    // from the released method, operation by operation.
    await trx
      .updateTable("jobOperation as jo")
      .from("methodOperation as mo")
      .set((eb) => ({ operationVersion: eb.ref("mo.operationVersion") }))
      .whereRef("mo.lineageId", "=", "jo.lineageId")
      .whereRef("mo.companyId", "=", "jo.companyId")
      .where("mo.makeMethodId", "=", input.makeMethodId)
      .where("jo.jobMakeMethodId", "=", row.rootId)
      .where("jo.companyId", "=", companyId)
      .execute();
    return committed;
  });
}

export type MethodCommitResult =
  | {
      ok: true;
      revision: number;
      changes: RevisionChange[];
      created: MethodPlan["created"];
      /** True when an earlier call with the same idempotency key made the commit. */
      replayed: boolean;
      /** The release-control warning, when the company warns rather than refuses. */
      warning?: string;
    }
  | {
      ok: false;
      error: "revision_conflict";
      head: number;
      commits: MethodCommitSummary[];
      conflicts: MethodConflict[];
    }
  | { ok: false; error: "change_refused"; refusals: MethodRefusal[] }
  | { ok: false; error: "method_not_editable"; message: string }
  /** A release request waits on the version: withdraw it to change the version. */
  | { ok: false; error: "release_pending"; message: string }
  | { ok: false; error: "idempotency_key_reused" }
  | { ok: false; error: "not_found" };

/** Carries a refused commit out of its savepoint, so the revision bump rolls back. */
class MethodCommitRefused extends Error {
  constructor(readonly result: Extract<MethodCommitResult, { ok: false }>) {
    super(result.error);
  }
}

/**
 * Run `fn` in its own transaction, or in a savepoint of the caller's: a throw
 * then undoes only this commit, and the caller's transaction goes on.
 */
async function inSavepoint<T>(
  db: Kysely<KyselyDatabase>,
  fn: (tx: Kysely<KyselyDatabase>) => Promise<T>
): Promise<T> {
  if (!db.isTransaction) return db.transaction().execute(fn);
  await sql`SAVEPOINT method_commit`.execute(db);
  try {
    const result = await fn(db);
    await sql`RELEASE SAVEPOINT method_commit`.execute(db);
    return result;
  } catch (error) {
    await sql`ROLLBACK TO SAVEPOINT method_commit`.execute(db);
    throw error;
  }
}

/**
 * Lock the method's parent `FOR SHARE` (the job, the quote, or the item of a
 * make method) so its status cannot move while the commit runs. It is taken
 * before the revision root, the order a method import takes the item and its
 * make methods in, so the two never wait on each other.
 */
async function lockMethodParent(
  tx: Kysely<KyselyDatabase>,
  root: MethodRoot,
  companyId: string
) {
  const parent =
    root.type === "job" ? "job" : root.type === "quote" ? "quote" : "item";
  const fk = `${parent}Id`;
  await sql`
    SELECT 1 FROM ${sql.table(METHOD_ROOT_TABLES[root.type].root)} m
    JOIN ${sql.table(parent)} p ON p.id = m.${sql.ref(fk)} AND p."companyId" = m."companyId"
    WHERE m.id = ${root.id} AND m."companyId" = ${companyId}
    FOR SHARE OF p`.execute(tx);
}

/**
 * Why the method may not take commits, or null, read under the parent and
 * root locks the commit already holds. An item method
 * takes commits while Draft, outside a locked change notice, and past the
 * release control; a quote's while the quote is Draft; a job's until it is
 * Completed, Cancelled or Closed.
 */
async function methodNotEditable(
  tx: Kysely<KyselyDatabase>,
  root: MethodRoot,
  companyId: string
): Promise<{
  refusal: string | null;
  warning?: string;
  releasePending?: true;
}> {
  if (root.type === "quote" || root.type === "job") {
    const parent = root.type === "job" ? "job" : "quote";
    const { rows } = await sql<{ status: string }>`
      SELECT p.status::text AS status
      FROM ${sql.table(METHOD_ROOT_TABLES[root.type].root)} m
      JOIN ${sql.table(parent)} p ON p.id = m.${sql.ref(`${parent}Id`)} AND p."companyId" = m."companyId"
      WHERE m.id = ${root.id} AND m."companyId" = ${companyId}`.execute(tx);
    const status = rows[0]?.status;
    if (root.type === "quote") {
      return {
        refusal:
          status === "Draft"
            ? null
            : "A quote's method changes only while the quote is Draft"
      };
    }
    return {
      refusal:
        status && !jobStatus.is("locked", status as never)
          ? null
          : "A job's method does not change once the job is Completed, Cancelled or Closed"
    };
  }

  return (
    (await makeMethodsNotEditable(tx, [root.id], companyId)).get(root.id) ?? {
      refusal: "The method is not found"
    }
  );
}

/**
 * Why an item make method takes no commits: `status` (Active or Archived),
 * `releasePending`, `changeNoticeApproval` (its notice waits on approval at
 * Engineering Complete), `changeNoticeLocked` (its notice is in
 * Implementation or closed), `changeNoticeUnreadable` (its notice could not
 * be read: fail closed) or `revisionLock` (a Production revision under
 * `enforce`).
 */
export type MethodLockReason =
  | "status"
  | "releasePending"
  | "changeNoticeApproval"
  | "changeNoticeLocked"
  | "changeNoticeUnreadable"
  | "revisionLock";

type MethodEditability = {
  refusal: string | null;
  reason?: MethodLockReason;
  warning?: string;
  releasePending?: true;
  /** The change notice that owns the Draft, locked or not. */
  changeNotice?: {
    id: string;
    readableId: string | null;
    status: string | null;
  };
};

/**
 * `methodNotEditable` for several item make methods, in a fixed number of
 * reads: make method id -> why it may not take a write, or null. A version
 * takes writes while Draft, not waiting on its release, outside a locked
 * change notice, and past the release control. A missing id has no entry.
 * Read it under the versions' row locks: a release request is inserted under
 * them, so it lands before the read or after the write.
 */
export async function makeMethodsNotEditable(
  tx: Kysely<KyselyDatabase>,
  makeMethodIds: readonly string[],
  companyId: string
): Promise<Map<string, MethodEditability>> {
  const ids = [...new Set(makeMethodIds)];
  const result = new Map<string, MethodEditability>();
  if (ids.length === 0) return result;
  const { rows } = await sql<{
    id: string;
    status: string;
    changeOrderId: string | null;
    changeOrderStatus: string | null;
    changeOrderReadableId: string | null;
    revisionStatus: ItemRevisionStatus | null;
    releaseControl: ReleaseControl | null;
  }>`
    SELECT m.id, m.status::text AS status, m."changeOrderId", co.status::text AS "changeOrderStatus",
      co."changeOrderId" AS "changeOrderReadableId",
      i."revisionStatus", cs."plmReleaseControl"::text AS "releaseControl"
    FROM "makeMethod" m
    JOIN item i ON i.id = m."itemId" AND i."companyId" = m."companyId"
    LEFT JOIN "changeOrder" co ON co.id = m."changeOrderId" AND co."companyId" = m."companyId"
    LEFT JOIN "companySettings" cs ON cs.id = m."companyId"
    WHERE m.id IN (${sql.join(ids)}) AND m."companyId" = ${companyId}`.execute(
    tx
  );
  const drafts = rows.filter((method) => method.status === "Draft");
  // The approver approves the version they reviewed: it holds still until
  // they decide or the author withdraws.
  const pending = new Set(
    (
      await pendingMethodReleases(
        tx,
        drafts.map((method) => method.id),
        companyId
      )
    ).map((method) => method.makeMethodId)
  );
  const noticeLocks = await getChangeNoticeEngineeringLocks(
    companyId,
    drafts.flatMap((method) =>
      method.changeOrderId
        ? [{ id: method.changeOrderId, status: method.changeOrderStatus }]
        : []
    )
  );
  for (const method of rows) {
    if (method.status !== "Draft") {
      result.set(method.id, {
        refusal:
          "An Active or Archived version does not change: make a new version",
        reason: "status"
      });
      continue;
    }
    const changeNotice = method.changeOrderId
      ? {
          id: method.changeOrderId,
          readableId: method.changeOrderReadableId,
          status: method.changeOrderStatus
        }
      : undefined;
    if (pending.has(method.id)) {
      result.set(method.id, {
        refusal: RELEASE_PENDING_MESSAGE,
        reason: "releasePending",
        releasePending: true,
        changeNotice
      });
      continue;
    }
    if (changeNotice && !changeNotice.status) {
      // Fail closed: a notice that cannot be read cannot prove the Draft free.
      result.set(method.id, {
        refusal: "The change notice that owns this Draft could not be read",
        reason: "changeNoticeUnreadable",
        changeNotice
      });
      continue;
    }
    const locked = changeNotice ? noticeLocks.get(changeNotice.id) : null;
    if (changeNotice && locked) {
      result.set(method.id, {
        refusal: locked,
        // Past engineering, or waiting on its approval at Engineering Complete.
        reason: canEditChangeNoticeEngineering(changeNotice.status)
          ? "changeNoticeApproval"
          : "changeNoticeLocked",
        changeNotice
      });
      continue;
    }
    const verdict = getLockVerdict({
      isLocked: method.revisionStatus === "Production",
      releaseControl: method.releaseControl ?? "enforce"
    });
    result.set(
      method.id,
      verdict.ok
        ? {
            refusal: null,
            warning: verdict.warn ? verdict.message : undefined,
            changeNotice
          }
        : {
            refusal: verdict.message ?? LOCKED_REVISION_MESSAGE,
            reason: "revisionLock",
            changeNotice
          }
    );
  }
  return result;
}

/** The version a write into `targetId` takes: the make method itself, or the item's `activeMakeMethods` version. */
async function methodTargetId(
  db: Kysely<KyselyDatabase>,
  targetId: string,
  companyId: string
): Promise<string | null> {
  if (isMakeMethodId(targetId)) return targetId;
  const active = await db
    .selectFrom("activeMakeMethods")
    .select("id")
    .where("itemId", "=", targetId)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  return active?.id ?? null;
}

/**
 * Why a get-method may not write into an item's make method version, or null:
 * the commit's own predicate (`methodNotEditable`), so an Active or Archived
 * version and a Draft waiting on its release are refused as a commit is. The
 * target is `targetId` itself, or the version an item target's copy writes
 * (`activeMakeMethods`). Run it in the copy's transaction: it takes the
 * version's row lock first, as a commit's revision bump does, so a release
 * request lands before the check or after the copy.
 */
export async function methodCopyTargetRefusal(
  tx: Kysely<KyselyDatabase>,
  targetId: string,
  companyId: string
): Promise<string | null> {
  const makeMethodId = await methodTargetId(tx, targetId, companyId);
  // No version to write into: the copy itself says so.
  if (!makeMethodId) return null;
  await tx
    .selectFrom("makeMethod")
    .select("id")
    .where("id", "=", makeMethodId)
    .where("companyId", "=", companyId)
    .forUpdate()
    .execute();
  const editable = await methodNotEditable(
    tx,
    { type: "make", id: makeMethodId },
    companyId
  );
  return editable.refusal;
}

/**
 * Whether an item make method takes commits, for the method editor to show
 * the lock a commit enforces: the commit's own rule (`makeMethodsNotEditable`),
 * read without the row locks, so a hint; the commit decides. Null when the
 * version is not found.
 */
export async function getMakeMethodEditability(
  db: Kysely<KyselyDatabase>,
  makeMethodId: string,
  companyId: string
) {
  const verdict = (
    await makeMethodsNotEditable(db, [makeMethodId], companyId)
  ).get(makeMethodId);
  if (!verdict) return null;
  return {
    editable: verdict.refusal === null,
    reason: verdict.reason ?? null,
    message: verdict.refusal,
    warning: verdict.warning ?? null,
    changeNotice: verdict.changeNotice ?? null
  };
}

/**
 * The backstop of a get-method into an item make method version, whoever
 * calls it: under the version's row lock, an Active or Archived version, a
 * Draft waiting on its release and a Draft its change notice locks take no
 * copy (`makeMethodsNotEditable`), nor does one with content whose item an
 * approval rule covers: a new version and an empty one take it. The revision lock stays the operation's
 * (`checkRevisionLock` in `copyMethod`): release control `warn` lets a copy
 * through with a notice, and a new version is drafted from a released one.
 */
export async function requireMethodCopyTarget(
  trx: Kysely<KyselyDatabase>,
  makeMethodId: string,
  companyId: string
) {
  await trx
    .selectFrom("makeMethod")
    .select("id")
    .where("id", "=", makeMethodId)
    .where("companyId", "=", companyId)
    .forUpdate()
    .execute();
  const verdict = (
    await makeMethodsNotEditable(trx, [makeMethodId], companyId)
  ).get(makeMethodId);
  if (!verdict) throw new NotFoundError({ message: "Method not found" });
  if (!verdict.refusal || verdict.reason === "revisionLock") {
    const guarded = await approvalGuardedMethods(
      trx,
      [makeMethodId],
      companyId,
      { withContent: true }
    );
    if (guarded.length > 0) throw approvalSkippedRefusal(guarded);
    return;
  }
  if (verdict.releasePending) {
    throw new MethodReleasePending({
      message: verdict.refusal,
      error: "release_pending"
    });
  }
  throw new RuleError({ message: verdict.refusal });
}

/**
 * Of item make methods, the ones whose item an approval rule covers, with the
 * item's part number: no write reaches them but an approved request. With
 * `withContent`, only those that hold an operation or a part: a copy or an
 * import may fill an empty version, whose release is still approved. Read it
 * under the versions' row locks, so the content is what the write would meet.
 */
export async function approvalGuardedMethods(
  db: Kysely<KyselyDatabase>,
  makeMethodIds: readonly string[],
  companyId: string,
  { withContent = false }: { withContent?: boolean } = {}
): Promise<{ makeMethodId: string; itemId: string; readableId: string }[]> {
  if (makeMethodIds.length === 0) return [];
  const { rows } = await sql<{
    makeMethodId: string;
    itemId: string;
    readableId: string;
    hasContent: boolean;
  }>`
    SELECT m.id AS "makeMethodId", m."itemId",
      coalesce(i."readableIdWithRevision", i."readableId") AS "readableId",
      (EXISTS (SELECT 1 FROM "methodOperation" o
         WHERE o."makeMethodId" = m.id AND o."companyId" = m."companyId")
       OR EXISTS (SELECT 1 FROM "methodMaterial" l
         WHERE l."makeMethodId" = m.id AND l."companyId" = m."companyId")) AS "hasContent"
    FROM "makeMethod" m
    JOIN item i ON i.id = m."itemId" AND i."companyId" = m."companyId"
    WHERE m.id = ANY(${[...new Set(makeMethodIds)]}::text[])
      AND m."companyId" = ${companyId}
    ORDER BY m.id`.execute(db);
  const candidates = withContent ? rows.filter((m) => m.hasContent) : rows;
  const covered = await itemsUnderMethodChangeRule(
    getCarbonServiceRole(),
    companyId,
    candidates.map((method) => method.itemId)
  );
  if (covered.error) {
    throw new InternalError({
      message: "Failed to read the method approval rule",
      cause: covered.error
    });
  }
  return candidates
    .filter((method) => covered.data.has(method.itemId))
    .map(({ hasContent: _, ...method }) => method);
}

/** Why a write that would skip a change request is refused: the items it meets, and the way to do it. */
export const approvalSkippedMessage = (
  guarded: readonly { readableId: string }[]
) =>
  `Changes to ${[...new Set(guarded.map((m) => m.readableId))].join(", ")} need approval. Make the change in the method editor and submit it for approval.`;

export const approvalSkippedRefusal = (
  guarded: readonly { readableId: string }[]
) =>
  new MethodApprovalRequired({
    message: approvalSkippedMessage(guarded),
    error: "approval_required"
  });

/** The (entity, lineage, field) each change writes, to match against later commits. */
function touchedFields(changes: readonly MethodChange[]) {
  const touched: { entity: MethodEntity; lineageId: string; field: string }[] =
    [];
  for (const change of changes) {
    if (change.op === "create") {
      if (change.parent && "lineageId" in change.parent) {
        const parentEntity =
          change.entity === "slide"
            ? "step"
            : change.entity === "material"
              ? "operation"
              : change.entity === "operation"
                ? null
                : change.entity === "materialUse" ||
                    change.entity === "toolStep" ||
                    change.entity === "materialStep" ||
                    change.entity === "correctionTrigger"
                  ? "step"
                  : "operation";
        if (parentEntity)
          touched.push({
            entity: parentEntity,
            lineageId: change.parent.lineageId,
            field: "*"
          });
      }
      continue;
    }
    const entity =
      change.entity === "workInstruction" ? "operation" : change.entity;
    if (change.op === "update") {
      for (const field of Object.keys(change.fields))
        touched.push({
          entity,
          lineageId: change.lineageId,
          field: conflictField(entity, field)
        });
    } else
      touched.push({
        entity,
        lineageId: change.lineageId,
        field: change.op === "move" ? "position" : "*"
      });
  }
  return touched;
}

/**
 * The changes of a changeset that commits after its base also made: the
 * same field of the same row, or any change to a row a later commit deleted.
 */
export function conflictsSince(
  changes: readonly MethodChange[],
  later: readonly { revision: number; changes: RevisionChange[] }[]
): MethodConflict[] {
  const written = new Map<string, number>();
  const deleted = new Map<string, number>();
  for (const commit of later) {
    for (const entry of commit.changes) {
      const entity =
        entry.entity === "workInstruction" ? "operation" : entry.entity;
      const row = `${entity}:${entry.lineageId}`;
      if (entry.op === "delete") deleted.set(row, commit.revision);
      else if (entry.op === "move")
        written.set(`${row}:position`, commit.revision);
      else
        for (const field of Object.keys(entry.fields ?? {}))
          written.set(`${row}:${field}`, commit.revision);
    }
  }
  const conflicts: MethodConflict[] = [];
  const seen = new Set<string>();
  for (const { entity, lineageId, field } of touchedFields(changes)) {
    const row = `${entity}:${lineageId}`;
    const deletedAt = deleted.get(row);
    const writtenAt =
      field === "*"
        ? [...written].find(([key]) => key.startsWith(`${row}:`))?.[1]
        : written.get(`${row}:${field}`);
    const key = deletedAt !== undefined ? row : `${row}:${field}`;
    if (seen.has(key)) continue;
    if (deletedAt !== undefined) {
      seen.add(key);
      conflicts.push({ entity, lineageId, revision: deletedAt });
    } else if (writtenAt !== undefined && field !== "*") {
      seen.add(key);
      conflicts.push({ entity, lineageId, field, revision: writtenAt });
    }
  }
  return conflicts;
}

/** Insert rows that share their columns in one statement each: `insertRows` writes NULL, not the default, for a key a row leaves out. */
async function insertByShape(
  tx: Kysely<KyselyDatabase>,
  table: MethodTableName,
  rows: Record<string, unknown>[]
) {
  const shapes = new Map<string, Record<string, unknown>[]>();
  for (const row of rows) {
    const key = Object.keys(row)
      .filter((k) => row[k] !== undefined)
      .sort()
      .join(",");
    shapes.set(key, [...(shapes.get(key) ?? []), row]);
  }
  for (const group of shapes.values())
    // One transaction connection: its writes run one at a time.
    // react-doctor-disable-next-line react-doctor/async-await-in-loop
    await insertRows(tx, table, group as never);
}

/**
 * Fills material lines from their items (`withItemDefaults`): one read of the
 * items, their cost and, on a job, their storage unit at the job's location.
 */
async function withMaterialItemDefaults(
  tx: Kysely<KyselyDatabase>,
  doc: MethodDocument,
  changes: readonly MethodChange[],
  companyId: string
): Promise<readonly MethodChange[]> {
  const lineItems = new Map<string, unknown>(
    doc.rows.material.map((row) => [row.lineageId, row.itemId])
  );
  // A line made earlier in the same changes, by the lineage it was given.
  for (const change of changes)
    if (
      change.op === "create" &&
      change.entity === "material" &&
      change.lineageId &&
      !lineItems.has(change.lineageId)
    )
      lineItems.set(change.lineageId, change.fields.itemId);
  const itemIdOf = (lineageId: string) => {
    const itemId = lineItems.get(lineageId);
    return typeof itemId === "string" ? itemId : undefined;
  };
  const itemIds = materialItemIds(changes, itemIdOf);
  if (itemIds.length === 0) return changes;
  const jobId = doc.root.type === "job" ? doc.root.scope.jobId : undefined;
  const rows = await tx
    .selectFrom("item")
    .leftJoin("itemCost", (join) =>
      join
        .onRef("itemCost.itemId", "=", "item.id")
        .onRef("itemCost.companyId", "=", "item.companyId")
    )
    .leftJoin("pickMethod", (join) =>
      join
        .onRef("pickMethod.itemId", "=", "item.id")
        .onRef("pickMethod.companyId", "=", "item.companyId")
        .on("pickMethod.locationId", "=", (eb) =>
          eb
            .selectFrom("job")
            .select("job.locationId")
            .where("job.id", "=", jobId ?? null)
            .where("job.companyId", "=", companyId)
        )
    )
    .select([
      "item.id",
      "item.itemTrackingType",
      "item.defaultMethodType",
      "itemCost.unitCost",
      "pickMethod.defaultStorageUnitId",
      (eb) =>
        eb
          .selectFrom("activeMakeMethods")
          .select("activeMakeMethods.id")
          .whereRef("activeMakeMethods.itemId", "=", "item.id")
          .whereRef("activeMakeMethods.companyId", "=", "item.companyId")
          .as("makeMethodId")
    ])
    .where("item.companyId", "=", companyId)
    .where("item.id", "in", itemIds)
    .execute();
  return withItemDefaults(
    doc.root.type,
    changes,
    new Map(
      rows.map((row) => [
        row.id,
        {
          itemTrackingType: row.itemTrackingType,
          defaultMethodType: row.defaultMethodType,
          unitCost: row.unitCost == null ? null : Number(row.unitCost),
          storageUnitId: row.defaultStorageUnitId,
          makeMethodId: row.makeMethodId ?? null
        }
      ])
    ),
    itemIdOf
  );
}

/**
 * What a plan reads beyond its documents (`MethodPlanContext`): the processes
 * of each work center the changeset names or an operation keeps, and the
 * parts in each kit line the changeset creates, as `readKitContents` would
 * read them once saved: an item method's kit its chosen version
 * (`materialMakeMethodId`), a quote's or job's the item's `activeMakeMethods`
 * version its child method copies; else a loose kit item's newest Active
 * method. Two queries at most.
 */
async function readPlanContext(
  db: Kysely<KyselyDatabase>,
  docs: readonly MethodDocument[],
  changes: readonly MethodChange[],
  companyId: string
): Promise<Omit<MethodPlanContext, "newId">> {
  const copiesItemMethod = docs[0]?.root.type !== "make";
  const workCenterIds = new Set<string>();
  for (const doc of docs)
    for (const row of doc.rows.operation)
      if (typeof row.workCenterId === "string")
        workCenterIds.add(row.workCenterId);
  const kits: {
    ref: string;
    itemId: string;
    kit: boolean;
    methodId: string | null;
  }[] = [];
  for (const change of changes) {
    if (change.op !== "create" && change.op !== "update") continue;
    const { workCenterId } = change.fields;
    if (change.entity === "operation" && typeof workCenterId === "string")
      workCenterIds.add(workCenterId);
    if (
      change.op === "create" &&
      change.entity === "material" &&
      typeof change.fields.itemId === "string"
    )
      kits.push({
        ref: change.ref,
        itemId: change.fields.itemId,
        kit: change.fields.kit === true,
        methodId:
          typeof change.fields.materialMakeMethodId === "string"
            ? change.fields.materialMakeMethodId
            : null
      });
  }

  const [processes, contents] = await Promise.all([
    workCenterIds.size === 0
      ? []
      : db
          .selectFrom("workCenterProcess")
          .select(["workCenterId", "processId"])
          .where("companyId", "=", companyId)
          .where("workCenterId", "in", [...workCenterIds])
          .execute(),
    kits.length === 0
      ? []
      : sql<{ ref: string; itemId: string; quantity: number }>`
          SELECT k.ref, c."itemId", c.quantity
          FROM jsonb_to_recordset(${JSON.stringify(kits)}::jsonb)
            AS k(ref text, "itemId" text, kit boolean, "methodId" text)
          JOIN item i ON i.id = k."itemId" AND i."companyId" = ${companyId}
          JOIN LATERAL (
            SELECT COALESCE(
              (SELECT mm.id FROM "makeMethod" mm
                WHERE k.kit AND mm.id = k."methodId" AND mm."companyId" = ${companyId}),
              (SELECT am.id FROM "activeMakeMethods" am
                WHERE k.kit AND k."methodId" IS NULL AND ${copiesItemMethod}
                  AND am."itemId" = i.id AND am."companyId" = ${companyId}),
              (SELECT mm.id FROM "makeMethod" mm
                WHERE i."looseKit" AND mm."itemId" = i.id
                  AND mm."companyId" = ${companyId} AND mm.status = 'Active'
                ORDER BY mm.version DESC LIMIT 1)
            ) AS id
          ) m ON m.id IS NOT NULL
          JOIN "methodMaterial" c ON c."makeMethodId" = m.id
            AND c."companyId" = ${companyId} AND c."methodCorrectionId" IS NULL`
          .execute(db)
          .then((r) => r.rows)
  ]);

  const workCenterProcesses = new Map<string, Set<string>>(
    [...workCenterIds].map((id) => [id, new Set<string>()])
  );
  for (const row of processes)
    workCenterProcesses.get(row.workCenterId)?.add(row.processId);
  const newKitContents = new Map<string, Map<string, number>>();
  for (const row of contents) {
    const parts = newKitContents.get(row.ref) ?? new Map<string, number>();
    parts.set(row.itemId, (parts.get(row.itemId) ?? 0) + Number(row.quantity));
    newKitContents.set(row.ref, parts);
  }
  return { workCenterProcesses, newKitContents };
}

/** Write a plan: inserts parents first, then updates, then deletes children first. */
async function applyMethodWrites(
  tx: Kysely<KyselyDatabase>,
  type: MethodRootType,
  plan: MethodPlan,
  audit: { companyId: string; userId: string; now: string }
) {
  const t = METHOD_ROOT_TABLES[type];
  const createdBy = { companyId: audit.companyId, createdBy: audit.userId };
  for (const entity of [
    "operation",
    "material",
    "step",
    "parameter",
    "tool",
    "slide"
  ] as const) {
    const inserts = plan.rows[entity].inserts;
    if (inserts.length > 0)
      // Parents first: a child row's foreign key names a row written before it.
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      await insertByShape(
        tx,
        t.rows[entity],
        inserts.map((row) => ({ ...row, ...createdBy }))
      );
  }
  if (plan.toolSteps.inserts.length > 0) {
    await insertRows(
      tx,
      t.toolStep.table,
      plan.toolSteps.inserts.map((l) => ({
        [t.toolStep.tool]: l.toolId,
        [t.toolStep.step]: l.stepId
      })) as never
    );
  }
  if (plan.materialSteps.inserts.length > 0) {
    await insertRows(
      tx,
      t.materialStep.table,
      plan.materialSteps.inserts.map((l) => ({
        [t.materialStep.material]: l.materialId,
        [t.materialStep.step]: l.stepId,
        quantity: l.quantity
      })) as never
    );
  }
  if (plan.materialUses.inserts.length > 0) {
    await insertRows(
      tx,
      t.materialUse.table,
      plan.materialUses.inserts.map((u) => ({
        id: u.id,
        kitMaterialId: u.kitMaterialId,
        itemId: u.itemId,
        [t.materialUse.step]: u.stepId,
        quantity: u.quantity,
        ...createdBy
      })) as never
    );
  }

  const stamp = { updatedBy: audit.userId, updatedAt: audit.now };
  for (const entity of METHOD_ROW_ENTITIES) {
    const updates = plan.rows[entity].updates;
    if (updates.length > 0) {
      // One transaction connection: its writes run one at a time.
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      await updateRowsById(
        tx,
        t.rows[entity],
        audit.companyId,
        updates.map((u) => ({
          id: u.id,
          data: { ...u.data, ...stamp }
        })) as never
      );
    }
  }
  if (plan.materialUses.updates.length > 0) {
    await updateRowsById(
      tx,
      t.materialUse.table,
      audit.companyId,
      plan.materialUses.updates.map((u) => ({
        id: u.id,
        data: { quantity: u.quantity, ...stamp }
      })) as never
    );
  }
  if (plan.materialSteps.updates.length > 0) {
    await sql`
      UPDATE ${sql.table(t.materialStep.table)} AS l SET quantity = v.quantity
      FROM jsonb_to_recordset(${JSON.stringify(plan.materialSteps.updates)}::jsonb)
        AS v("materialId" text, "stepId" text, quantity numeric)
      WHERE l.${sql.ref(t.materialStep.material)} = v."materialId" AND l.${sql.ref(t.materialStep.step)} = v."stepId"
        AND l.${sql.ref(t.materialStep.material)} IN (
          SELECT id FROM ${sql.table(t.rows.material)} WHERE "companyId" = ${audit.companyId})`.execute(
      tx
    );
  }

  if (plan.materialUses.deletes.length > 0) {
    await sql`DELETE FROM ${sql.table(t.materialUse.table)}
      WHERE id = ANY(${plan.materialUses.deletes}::text[]) AND "companyId" = ${audit.companyId}`.execute(
      tx
    );
  }
  for (const [links, spec, a] of [
    [
      plan.toolSteps.deletes.map((l) => [l.toolId, l.stepId]),
      t.toolStep,
      t.toolStep.tool
    ],
    [
      plan.materialSteps.deletes.map((l) => [l.materialId, l.stepId]),
      t.materialStep,
      t.materialStep.material
    ]
  ] as const) {
    if (links.length === 0) continue;
    const parent = a === t.toolStep.tool ? t.rows.tool : t.rows.material;
    await sql`
      DELETE FROM ${sql.table(spec.table)} AS l
      USING jsonb_to_recordset(${JSON.stringify(links.map(([x, y]) => ({ a: x, b: y })))}::jsonb) AS v(a text, b text)
      WHERE l.${sql.ref(a)} = v.a AND l.${sql.ref(spec.step)} = v.b
        AND l.${sql.ref(a)} IN (SELECT id FROM ${sql.table(parent)} WHERE "companyId" = ${audit.companyId})`.execute(
      tx
    );
  }
  for (const entity of [
    "slide",
    "step",
    "parameter",
    "tool",
    "material",
    "operation"
  ] as const) {
    const ids = plan.rows[entity].deletes;
    if (ids.length === 0) continue;
    await sql`DELETE FROM ${sql.table(t.rows[entity])}
      WHERE id = ANY(${ids}::text[]) AND "companyId" = ${audit.companyId}`.execute(
      tx
    );
  }
}

/**
 * Write a save that spans a routing and its corrections' own rows: the
 * routing's rows, then the corrections it makes or changes, then each
 * correction level's rows (a new correction's first operations need its
 * row), then the triggers (deletes first, so a result can move to another
 * correction), then the corrections it deletes.
 */
async function applyLevelWrites(
  tx: Kysely<KyselyDatabase>,
  type: MethodRootType,
  makeMethodId: string,
  plan: MethodLevelsPlan,
  audit: { companyId: string; userId: string; now: string }
) {
  const [routing, ...levels] = plan.levels;
  const { corrections, correctionTriggers: triggers } = routing!.plan;
  const createdBy = { companyId: audit.companyId, createdBy: audit.userId };
  const stamp = { updatedBy: audit.userId, updatedAt: audit.now };
  await applyMethodWrites(tx, type, routing!.plan, audit);
  if (corrections.inserts.length > 0)
    await insertRows(
      tx,
      "methodCorrection",
      corrections.inserts.map((row) => ({ ...row, makeMethodId, ...createdBy }))
    );
  if (corrections.updates.length > 0)
    await updateRowsById(
      tx,
      "methodCorrection",
      audit.companyId,
      corrections.updates.map((u) => ({
        id: u.id,
        data: { ...u.data, ...stamp }
      }))
    );
  for (const level of levels)
    await applyMethodWrites(tx, type, level.plan, audit);
  if (triggers.deletes.length > 0)
    await sql`DELETE FROM "methodCorrectionTrigger"
      WHERE id = ANY(${triggers.deletes}::text[]) AND "companyId" = ${audit.companyId}`.execute(
      tx
    );
  if (triggers.inserts.length > 0)
    await insertRows(
      tx,
      "methodCorrectionTrigger",
      triggers.inserts.map((row) => ({ ...row, ...createdBy }))
    );
  if (triggers.updates.length > 0)
    await updateRowsById(
      tx,
      "methodCorrectionTrigger",
      audit.companyId,
      triggers.updates.map((u) => ({ id: u.id, data: { ...u.data, ...stamp } }))
    );
  if (corrections.deletes.length > 0)
    await sql`DELETE FROM "methodCorrection"
      WHERE id = ANY(${corrections.deletes}::text[]) AND "makeMethodId" = ${makeMethodId}
        AND "companyId" = ${audit.companyId}`.execute(tx);
}

/**
 * Lock the rows a changeset changes on each level it names: the routing's
 * (or the root's own level), and each existing correction's.
 */
async function lockLevelRows(
  tx: Kysely<KyselyDatabase>,
  root: MethodRoot,
  changes: readonly MethodChange[],
  companyId: string
) {
  const byLevel = new Map<string, MethodChange[]>();
  for (const change of changes) {
    if (change.level && !("lineageId" in change.level)) continue;
    const key = change.level?.lineageId ?? "";
    byLevel.set(key, [...(byLevel.get(key) ?? []), change]);
  }
  for (const [correctionId, levelChanges] of [...byLevel].sort(([a], [b]) =>
    a.localeCompare(b)
  ))
    await lockMethodRows(
      tx,
      correctionId ? { ...root, correctionId } : root,
      levelChanges,
      companyId
    );
}

/** One make-method level's commits after `baseRevision`, oldest first. */
async function commitsSince(
  db: Kysely<KyselyDatabase>,
  type: MethodRootType,
  revisionRootId: string,
  baseRevision: number,
  companyId: string
) {
  const { rows } = await sql<
    MethodCommitSummary & { changes: RevisionChange[] }
  >`
    SELECT revision, "createdBy", "createdAt", message, source::text AS source, changes
    FROM "methodRevision"
    WHERE ${sql.ref(ROOT_COLUMN[type])} = ${revisionRootId} AND "companyId" = ${companyId}
      AND revision > ${baseRevision}
    ORDER BY revision`.execute(db);
  return rows;
}

/** The commit an idempotency key made, with the method and user it was for. */
async function revisionByKey(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  key: string
) {
  const { rows } = await sql<{
    revision: number;
    changes: RevisionChange[];
    createdBy: string;
    makeMethodId: string | null;
    quoteMakeMethodId: string | null;
    jobMakeMethodId: string | null;
  }>`
    SELECT revision, changes, "createdBy", "makeMethodId", "quoteMakeMethodId", "jobMakeMethodId"
    FROM "methodRevision"
    WHERE "companyId" = ${companyId} AND "idempotencyKey" = ${key}`.execute(db);
  return rows[0];
}

/**
 * Refusals for ids a changeset names that are not rows of the company, read
 * in one statement. The engine writes without row-level security.
 */
async function foreignReferences(
  db: Kysely<KyselyDatabase>,
  changes: readonly MethodChange[],
  companyId: string
): Promise<MethodRefusal[]> {
  const wanted = methodReferences(changes);
  if (wanted.size === 0) return [];
  const { rows } = await sql<{ t: string; id: string }>`${sql.join(
    [...wanted].map(
      ([
        table,
        ids
      ]) => sql`SELECT ${table}::text AS t, id FROM ${sql.table(table)}
        WHERE id = ANY(${[...ids.keys()]}::text[]) AND "companyId" = ${companyId}`
    ),
    sql` UNION ALL `
  )}`.execute(db);
  const found = new Set(rows.map((r) => `${r.t}:${r.id}`));
  const refusals: MethodRefusal[] = [];
  for (const [table, ids] of wanted)
    for (const [id, at] of ids)
      if (!found.has(`${table}:${id}`))
        refusals.push({
          code: "foreign_reference",
          entity: at.entity,
          key: at.key,
          message: `The ${at.field} ${id} is not found`
        });
  return refusals;
}

/** The own documents of the corrections a save to an item method's routing edits or deletes. */
function readLevelDocuments(
  db: Kysely<KyselyDatabase>,
  doc: MethodDocument,
  changes: readonly MethodChange[],
  companyId: string
) {
  return doc.correctionRows
    ? readCorrectionDocuments(
        db,
        doc.root.id,
        correctionLevelIds(changes),
        companyId
      )
    : Promise.resolve(new Map<string, MethodDocument>());
}

/**
 * The one way a method's rows change (spec section 2). Locks the revision
 * parent `FOR SHARE`, then locks the revision root and checks the base in one
 * UPDATE, then the touched rows `FOR UPDATE` in id order, plans against rows
 * read under those locks, and writes the rows and one `methodRevision` row. A
 * refusal or conflict writes nothing. The same idempotency key returns the
 * first commit when it was for the same method and user, and is refused when
 * it was not. Lock order: parent, root, rows by id.
 */
export async function commitMethodChange(
  db: Kysely<KyselyDatabase>,
  input: {
    root: MethodRoot;
    baseRevision: number;
    changes: readonly MethodChange[];
    message: string;
    source: MethodRevisionSource;
    idempotencyKey: string;
    userId: string;
    companyId: string;
    upgrade?: {
      fromSnapshotId: string;
      toSnapshotId: string;
      exceptions: string[];
    };
    approval?: { changeRequestId: string; approvedBy: string };
  }
): Promise<MethodCommitResult> {
  const { root, companyId } = input;
  const replay = async (): Promise<MethodCommitResult | null> => {
    const done = await revisionByKey(db, companyId, input.idempotencyKey);
    if (!done) return null;
    const revisionRootId = await getRevisionRootId(db, root, companyId);
    const level = root.id === revisionRootId ? undefined : root.id;
    const same =
      done[ROOT_COLUMN[root.type]] === revisionRootId &&
      done.createdBy === input.userId &&
      done.changes[0]?.methodId === level;
    return same
      ? {
          ok: true,
          revision: done.revision,
          changes: done.changes,
          created: {},
          replayed: true
        }
      : { ok: false, error: "idempotency_key_reused" };
  };
  const first = await replay();
  if (first) return first;

  try {
    return await inSavepoint(db, async (tx) => {
      const revisionRootId = await getRevisionRootId(tx, root, companyId);
      if (!revisionRootId)
        throw new MethodCommitRefused({ ok: false, error: "not_found" });
      const t = METHOD_ROOT_TABLES[root.type];

      const foreign = await foreignReferences(tx, input.changes, companyId);
      if (foreign.length > 0) {
        throw new MethodCommitRefused({
          ok: false,
          error: "change_refused",
          refusals: foreign
        });
      }
      await lockMethodParent(tx, root, companyId);

      const { rows: bumped } = await sql<{ revision: number }>`
        UPDATE ${sql.table(t.root)} SET revision = revision + 1
        WHERE id = ${revisionRootId} AND "companyId" = ${companyId} AND revision = ${input.baseRevision}
        RETURNING revision`.execute(tx);
      if (bumped.length === 0) {
        const { rows: head } = await sql<{ revision: number }>`
          SELECT revision FROM ${sql.table(t.root)}
          WHERE id = ${revisionRootId} AND "companyId" = ${companyId}`.execute(
          tx
        );
        const later = await commitsSince(
          tx,
          root.type,
          revisionRootId,
          input.baseRevision,
          companyId
        );
        throw new MethodCommitRefused({
          ok: false,
          error: "revision_conflict",
          head: head[0]?.revision ?? input.baseRevision,
          commits: later.map(({ changes: _, ...summary }) => summary),
          conflicts: conflictsSince(input.changes, later)
        });
      }
      const revision = bumped[0]!.revision;

      const editable = await methodNotEditable(tx, root, companyId);
      if (editable.refusal) {
        throw new MethodCommitRefused({
          ok: false,
          error: editable.releasePending
            ? "release_pending"
            : "method_not_editable",
          message: editable.refusal
        });
      }
      await lockLevelRows(tx, root, input.changes, companyId);
      const doc = await readMethodDocument(tx, root, companyId);
      if (!doc)
        throw new MethodCommitRefused({ ok: false, error: "not_found" });

      const changes = await withMaterialItemDefaults(
        tx,
        doc,
        input.changes,
        companyId
      );
      const levels = await readLevelDocuments(tx, doc, changes, companyId);
      const plan = planMethodLevels(doc, changes, {
        newId: (prefix) => `${prefix}_${nanoid(22)}`,
        levels,
        ...(await readPlanContext(
          tx,
          [doc, ...levels.values()],
          changes,
          companyId
        ))
      });
      if (plan.refusals.length > 0) {
        throw new MethodCommitRefused({
          ok: false,
          error: "change_refused",
          refusals: plan.refusals
        });
      }

      const now = datetime.timestamp();
      await applyLevelWrites(tx, root.type, root.id, plan, {
        companyId,
        userId: input.userId,
        now
      });
      const level = {
        ...(root.id !== revisionRootId && { methodId: root.id }),
        ...(root.correctionId && { correctionId: root.correctionId })
      };
      const recorded =
        Object.keys(level).length === 0
          ? plan.changes
          : plan.changes.map((c) => ({ ...c, ...level }));
      await insertMethodRevision(tx, {
        type: root.type,
        revisionRootId,
        revision,
        baseRevision: input.baseRevision,
        source: input.source,
        message: input.message,
        changes: recorded,
        idempotencyKey: input.idempotencyKey,
        userId: input.userId,
        companyId,
        upgrade: input.upgrade,
        approval: input.approval,
        changeSize: changeSizeOf(recorded)
      });
      // The version an upgraded job or quote now runs, so its next upgrade merges from it.
      if (input.upgrade && root.type !== "make") {
        // Its version number moves with it: the job page and the shop floor
        // name the version by that number.
        await sql`UPDATE ${sql.table(t.root)} SET
            "sourceSnapshotId" = ${input.upgrade.toSnapshotId},
            "version" = (SELECT s.version FROM "methodVersionSnapshot" s
              WHERE s.id = ${input.upgrade.toSnapshotId} AND s."companyId" = ${companyId})
          WHERE id = ${revisionRootId} AND "companyId" = ${companyId}`.execute(
          tx
        );
      }
      if (input.source === "Editor") {
        await sql`DELETE FROM "methodDraft"
          WHERE "userId" = ${input.userId} AND "companyId" = ${companyId}
            AND ${sql.ref(ROOT_COLUMN[root.type])} = ${root.id}`.execute(tx);
      }
      return {
        ok: true,
        revision,
        changes: recorded,
        created: plan.created,
        replayed: false,
        warning: editable.warning
      } as const;
    });
  } catch (error) {
    if (!(error instanceof MethodCommitRefused)) {
      // A retry that lost the race to its own first attempt: the key holds its commit.
      if (classify(error)?.kind === "duplicate") {
        const again = await replay();
        if (again) return again;
      }
      throw error;
    }
    if (error.result.error === "revision_conflict") {
      const again = await replay();
      if (again) return again;
    }
    return error.result;
  }
}

// ---------------------------------------------------------------------------
// Waiting requests: an author keeps editing on top of the changes they sent
// for approval, so their editor and its dry run read the method with those
// changes in place. Nothing here writes.
// ---------------------------------------------------------------------------

type WaitingChange = {
  id: string;
  readableId: string;
  message: string;
  submittedAt: string;
  changes: MethodRequestChanges;
};

/** An author's Open requests on one method, oldest first: all of them, or those sent before `before`. */
async function readWaitingChanges(
  db: Kysely<KyselyDatabase>,
  input: {
    root: MethodRequestRoot;
    createdBy: string;
    before?: string;
    companyId: string;
  }
): Promise<WaitingChange[]> {
  const { root, before, companyId } = input;
  let query = db
    .selectFrom("methodChangeRequest")
    .select(["id", "readableId", "message", "submittedAt", "changes"])
    .where("companyId", "=", companyId)
    .where("createdBy", "=", input.createdBy)
    .where("status", "=", "Open")
    .where(
      root.type === "job" ? "jobMakeMethodId" : "makeMethodId",
      "=",
      root.id
    );
  if (before)
    query = query.where(
      sql<boolean>`("submittedAt", "id") < (SELECT "submittedAt", "id" FROM "methodChangeRequest" WHERE "id" = ${before} AND "companyId" = ${companyId})`
    );
  const rows = await query
    .orderBy("submittedAt", "asc")
    .orderBy("id", "asc")
    .execute();
  return rows as unknown as WaitingChange[];
}

type LaidRequest = {
  request: WaitingChange;
  /** The method with this request and those before it in place. */
  after: MethodLevels;
  /** The rows it touches; empty when it is not in place. */
  rows: string[];
  problem: WaitingRequest["problem"];
};

/**
 * Lay requests over a method, oldest first, each planned on the one before as
 * approving them in turn would plan it. One the method no longer has the rows
 * for, or that a rule refuses, is left out. `levels` holds the own documents
 * of the corrections the requests name.
 */
async function layRequests(
  db: Kysely<KyselyDatabase>,
  method: MethodLevels,
  requests: readonly WaitingChange[],
  companyId: string
): Promise<LaidRequest[]> {
  if (requests.length === 0) return [];
  // One read for every request: a create's ref is its own request's, so each
  // is told apart by its request's place.
  const all = requests.flatMap((r) => r.changes.changes);
  const filled = await withMaterialItemDefaults(db, method.doc, all, companyId);
  const lists: MethodChange[][] = [];
  let from = 0;
  for (const { changes } of requests) {
    lists.push(filled.slice(from, from + changes.changes.length));
    from += changes.changes.length;
  }
  const context = await readPlanContext(
    db,
    [method.doc, ...method.levels.values()],
    lists.flatMap((changes, i) =>
      changes.map((change) =>
        change.op === "create"
          ? { ...change, ref: `${i}/${change.ref}` }
          : change
      )
    ),
    companyId
  );

  let made = 0;
  let current = method;
  return requests.map((request, i): LaidRequest => {
    const changes = lists[i]!;
    const prefix = `${i}/`;
    const newKitContents = new Map(
      [...(context.newKitContents ?? [])].flatMap(([ref, contents]) =>
        ref.startsWith(prefix)
          ? [[ref.slice(prefix.length), contents] as const]
          : []
      )
    );
    const obstacles = requestObstacles(current, {
      changes,
      baseValues: request.changes.baseValues
    });
    const plan = planMethodLevels(current.doc, changes, {
      ...context,
      newKitContents,
      levels: current.levels,
      newId: (idPrefix) => waitingId(idPrefix, ++made)
    });
    // An obstacle with no field is a row the method does not have.
    const isMissingRow = [...obstacles].some((key) => key.endsWith(":"));
    if (plan.refusals.length > 0 || isMissingRow)
      return { request, after: current, rows: [], problem: "unplaced" };
    current = plannedMethod(current, plan, newKitContents);
    return {
      request,
      after: current,
      rows: touchedRowKeys(plan.changes, current.doc),
      problem: obstacles.size > 0 ? "changed" : null
    };
  });
}

/** What a request builds on that no approver has decided yet. */
type RequestBase = {
  /** The author's earlier Open requests it cannot be approved before, oldest first. */
  waitsFor: { id: string; readableId: string }[];
  /** The method the request was made on: with its author's earlier requests in place when it waits for one. */
  method: MethodLevels;
};

/**
 * The requests that must be approved before this one: those whose changes,
 * once in place, clear what stands between it and the method. Two requests
 * that do not touch are approved in any order.
 */
async function readRequestBase(
  db: Kysely<KyselyDatabase>,
  input: {
    doc: MethodDocument;
    root: MethodRequestRoot;
    requestId: string;
    createdBy: string;
    changes: MethodRequestChanges;
    companyId: string;
  }
): Promise<RequestBase> {
  const { doc, changes, companyId } = input;
  const earlier = await readWaitingChanges(db, {
    root: input.root,
    createdBy: input.createdBy,
    before: input.requestId,
    companyId
  });
  const levels = await readLevelDocuments(
    db,
    doc,
    [...earlier.flatMap((r) => r.changes.changes), ...changes.changes],
    companyId
  );
  const method = { doc, levels };
  let left = requestObstacles(method, changes);
  if (earlier.length === 0 || left.size === 0) return { waitsFor: [], method };
  const waitsFor: RequestBase["waitsFor"] = [];
  const laid = await layRequests(db, method, earlier, companyId);
  for (const { request, after } of laid) {
    const now = requestObstacles(after, changes);
    if ([...left].some((key) => !now.has(key)))
      waitsFor.push({ id: request.id, readableId: request.readableId });
    left = now;
  }
  return {
    waitsFor,
    method: waitsFor.length > 0 ? laid.at(-1)!.after : method
  };
}

/** Every correction's own document of an item method: what the editor opens beside its routing. */
const readAllLevels = (
  db: Kysely<KyselyDatabase>,
  doc: MethodDocument,
  companyId: string
) =>
  readCorrectionDocuments(
    db,
    doc.root.id,
    (doc.correctionRows?.correction ?? []).map((c) => c.id),
    companyId
  );

/**
 * A method with waiting requests in place: the caller's own, or, with
 * `request`, those that request waits for. Null when there are none, so the
 * reader shows the saved method.
 */
export async function readWaitingMethod(
  db: Kysely<KyselyDatabase>,
  input: {
    root: MethodRequestRoot;
    userId: string;
    request?: {
      id: string;
      createdBy: string;
      changes: MethodRequestChanges;
    };
    companyId: string;
  }
): Promise<WaitingMethod | null> {
  const { root, request, companyId } = input;
  const read = async (
    tx: Kysely<KyselyDatabase>
  ): Promise<WaitingMethod | null> => {
    const waiting = await readWaitingChanges(tx, {
      root,
      createdBy: request?.createdBy ?? input.userId,
      before: request?.id,
      companyId
    });
    if (waiting.length === 0) return null;
    const doc = await readMethodDocument(tx, root, companyId);
    if (!doc) return null;
    if (request) {
      const base = await readRequestBase(tx, {
        doc,
        root,
        requestId: request.id,
        createdBy: request.createdBy,
        changes: request.changes,
        companyId
      });
      if (base.waitsFor.length === 0) return null;
    }
    const levels = await readAllLevels(tx, doc, companyId);
    const laid = await layRequests(tx, { doc, levels }, waiting, companyId);
    const { doc: laidDoc, levels: laidLevels } = laid.at(-1)!.after;
    const names = await labelMethodChanges(
      tx,
      waiting.flatMap((r) => r.changes.changes),
      companyId
    );
    const labels = Object.fromEntries(
      Object.entries(names).map(([name, byId]) => [
        name,
        { ...byId, ...laidDoc.labels[name as keyof MethodLabels] }
      ])
    ) as MethodLabels;
    return {
      document: methodDocumentJson({ ...laidDoc, labels }),
      correctionDocuments: Object.fromEntries(
        [...laidLevels].map(([id, own]) => [id, methodDocumentJson(own)])
      ),
      requests: laid.map(({ request: r, rows, problem }) => ({
        id: r.id,
        readableId: r.readableId,
        message: r.message,
        submittedAt: r.submittedAt,
        rows,
        problem
      }))
    };
  };
  // One snapshot, so no request is both waiting and already in the method.
  return db
    .transaction()
    .setIsolationLevel("repeatable read")
    .setAccessMode("read only")
    .execute(read);
}

/** The method a dry run plans on, with the own documents of the corrections it needs. */
async function methodWithWaiting(
  tx: Kysely<KyselyDatabase>,
  input: {
    doc: MethodDocument;
    root: MethodRoot;
    changes: readonly MethodChange[];
    waitingOf?: string;
    companyId: string;
  }
): Promise<MethodLevels> {
  const { doc, root, changes, waitingOf, companyId } = input;
  const waiting =
    waitingOf && root.type !== "quote"
      ? await readWaitingChanges(tx, {
          root: { type: root.type, id: root.id },
          createdBy: waitingOf,
          companyId
        })
      : [];
  const levels = await readLevelDocuments(
    tx,
    doc,
    [...waiting.flatMap((r) => r.changes.changes), ...changes],
    companyId
  );
  const laid = await layRequests(tx, { doc, levels }, waiting, companyId);
  return laid.at(-1)?.after ?? { doc, levels };
}

/**
 * What `commitMethodChange` would do with the changeset, without its locks or
 * writes: the plan against the head revision, every refusal, and each field a
 * commit after the base also changed. It reads one snapshot in a read-only
 * transaction, so it writes nothing and is safe to repeat. With `waitingOf`,
 * the plan is made on the method with that author's Open requests in place,
 * and the approval of one of them is no one else's change.
 */
export async function previewMethodCommit(
  db: Kysely<KyselyDatabase>,
  input: {
    root: MethodRoot;
    baseRevision: number;
    changes: readonly MethodChange[];
    proposal?: boolean;
    waitingOf?: string;
    /** The method to plan on, when the caller has it. */
    method?: MethodLevels;
  },
  companyId: string
): Promise<
  | MethodCommitPreview
  | Extract<MethodCommitResult, { error: "not_found" | "method_not_editable" }>
> {
  const { root, baseRevision, changes, waitingOf, proposal = false } = input;
  const read = async (tx: Kysely<KyselyDatabase>) => {
    const saved =
      input.method?.doc ?? (await readMethodDocument(tx, root, companyId));
    if (!saved) return { ok: false, error: "not_found" } as const;
    const base =
      input.method ??
      (await methodWithWaiting(tx, {
        doc: saved,
        root,
        changes,
        waitingOf,
        companyId
      }));
    const { doc } = base;
    const [editable, foreign, commits] = await Promise.all([
      methodNotEditable(tx, root, companyId),
      foreignReferences(tx, changes, companyId),
      commitsSince(
        tx,
        root.type,
        doc.root.revisionRootId,
        baseRevision,
        companyId
      )
    ]);
    if (editable.refusal && !proposal) {
      return {
        ok: false,
        error: "method_not_editable",
        message: editable.refusal
      } as const;
    }
    const withDefaults = await withMaterialItemDefaults(
      tx,
      doc,
      changes,
      companyId
    );
    const { levels } = base;
    const later = commits.filter(
      (c) => c.source !== "Approval" || c.createdBy !== waitingOf
    );
    const plan = planMethodLevels(doc, withDefaults, {
      newId: (prefix) => `${prefix}_${nanoid(22)}`,
      levels,
      ...(await readPlanContext(
        tx,
        [doc, ...levels.values()],
        withDefaults,
        companyId
      ))
    });
    return {
      head: doc.root.revision,
      diff: plan.changes,
      refusals: [...foreign, ...plan.refusals],
      conflicts: methodConflictValues(
        changes,
        later,
        conflictsSince(changes, later)
      ),
      ...(editable.warning && { warning: editable.warning })
    };
  };
  // One snapshot for the document, the later commits and the references,
  // so the review never pairs a plan with conflicts from another moment.
  return db.isTransaction
    ? read(db)
    : db
        .transaction()
        .setIsolationLevel("repeatable read")
        .setAccessMode("read only")
        .execute(read);
}

/**
 * What approving a request would do to `target`: the plan of its changes (or
 * the ticked `rows`) on the target's head, and each field the target changed
 * under the request, which would return it to its author. A request that
 * builds on earlier ones of its author still waiting (`waitsFor`) is planned
 * with those in place. One read-only snapshot, so the plan and the conflicts
 * are of one moment.
 */
export async function previewMethodChangeRequest(
  db: Kysely<KyselyDatabase>,
  input: {
    target: MethodRequestRoot;
    requestId: string;
    createdBy: string;
    changes: MethodRequestChanges;
    rows?: readonly string[];
  },
  companyId: string
): Promise<
  | (MethodCommitPreview & {
      requestConflicts: RequestConflict[];
      waitsFor: RequestBase["waitsFor"];
    })
  | Extract<MethodCommitResult, { error: "not_found" | "method_not_editable" }>
> {
  const read = async (tx: Kysely<KyselyDatabase>) => {
    const saved = await readMethodDocument(tx, input.target, companyId);
    if (!saved) return { ok: false, error: "not_found" } as const;
    const { changes, baseValues } = input.changes;
    const { waitsFor, method } = await readRequestBase(tx, {
      doc: saved,
      root: input.target,
      requestId: input.requestId,
      createdBy: input.createdBy,
      changes: input.changes,
      companyId
    });
    const { doc, levels } = method;
    const { approved } = input.rows
      ? selectRequestRows(doc, changes, new Set(input.rows), levels)
      : { approved: changes };
    const preview = await previewMethodCommit(
      tx,
      {
        root: input.target,
        baseRevision: doc.root.revision,
        changes: approved,
        proposal: true,
        method
      },
      companyId
    );
    if (!("diff" in preview)) return preview;
    return {
      ...preview,
      waitsFor,
      requestConflicts: requestConflicts(doc, approved, baseValues, levels)
    };
  };
  return db
    .transaction()
    .setIsolationLevel("repeatable read")
    .setAccessMode("read only")
    .execute(read);
}

/** A commit to a Draft version whose release waits on an approver; `error` tells the client why. */
export class MethodReleasePending extends defineServiceError(
  "MethodReleasePending",
  "rule"
)<{ error: "release_pending" }> {}

export const RELEASE_PENDING_MESSAGE =
  "This version is waiting for release approval. Withdraw the request to change it.";

/** A direct commit to a method an approval rule covers; `error` tells the client to submit a request. */
export class MethodApprovalRequired extends defineServiceError(
  "MethodApprovalRequired",
  "rule"
)<{ error: "approval_required" }> {}

/**
 * The refusal of a direct commit to a method an approval rule covers: every
 * path that commits on a caller's behalf asks this first, so no change skips
 * the request.
 */
async function approvalRequiredRefusal(
  ctx: ServiceContext,
  root: MethodRoot
): Promise<ServiceError | null> {
  const covered = await methodApprovalRule(
    ctx.asSystem.supabase,
    ctx.asSystem.pg,
    root,
    ctx.company.id
  );
  if (!covered) return null;
  // A version that takes no change takes no request either: say that instead.
  const state =
    root.type === "make"
      ? await versionStateRefusal(ctx.asSystem.pg, root.id, ctx.company.id)
      : null;
  return (
    state ??
    new MethodApprovalRequired({
      message: "This method needs approval. Submit the change for approval.",
      error: "approval_required"
    })
  );
}

/** Commit through the engine as a service function: the caller's user, a generated key when none is sent. */
export async function runMethodCommit(
  ctx: ServiceContext,
  root: MethodRoot,
  input: {
    baseRevision: number;
    message: string;
    changes: MethodChange[];
    source: "Editor" | "API";
    idempotencyKey?: string;
  }
) {
  const refused = await approvalRequiredRefusal(ctx, root);
  if (refused) return refused;
  const result = await commitMethodChange(ctx.asSystem.pg, {
    root,
    baseRevision: input.baseRevision,
    changes: input.changes,
    message: input.message,
    source: input.source,
    // A caller's key never meets a key the server makes (`approval:`, `upgrade:`).
    idempotencyKey: input.idempotencyKey
      ? `user:${input.idempotencyKey}`
      : `api:${nanoid()}`,
    userId: ctx.auditUserId,
    companyId: ctx.company.id
  });
  return methodCommitOutcome(ctx, result);
}

// ---------------------------------------------------------------------------
// Method change requests: a proposed changeset an approver merges (spec
// `.ai/specs/implemented/2026-12-10-method-change-requests.md`). Every block below runs in
// the caller's transaction and locks the request row first; notifications are
// the caller's, after commit.

/** What a request carries: its changes and the values its author edited from. */
export type MethodRequestChanges = {
  changes: MethodChange[];
  baseValues: Record<string, unknown>;
};

type MethodChangeRequestStatus =
  Database["public"]["Enums"]["methodChangeRequestStatus"];

/** The roots a request can name: an item's make method, or a job's. */
export type MethodRequestRoot = { type: "make" | "job"; id: string };

/** The method a request names; an item request whose version was deleted names none. */
export function methodRequestRootOf(request: {
  makeMethodId: string | null;
  jobMakeMethodId: string | null;
}): MethodRequestRoot {
  return request.jobMakeMethodId
    ? { type: "job", id: request.jobMakeMethodId }
    : { type: "make", id: request.makeMethodId ?? "" };
}

/**
 * What an API key needs to propose or decide a method change: Edit on the
 * method's page, or on any method page when the request is not read yet.
 */
export function methodRequestKeyGate(
  type?: MethodRequestRoot["type"]
): PageGate | AnyOfGate {
  const items = ITEM_PAGES.map((page) => ({ [page]: "Edit" }) as PageGate);
  if (type === "job") return Permissions.Production.Jobs.Edit;
  if (type === "make") return { anyOf: items };
  return { anyOf: [...items, Permissions.Production.Jobs.Edit] };
}

/**
 * Run request blocks in one transaction, joining the caller's. The refusal a
 * block throws rolls it back and comes back as the result.
 */
export async function inMethodRequestTransaction<R>(
  ctx: ServiceContext,
  fn: (tx: Kysely<KyselyDatabase>) => Promise<R>
): Promise<R | ServiceError> {
  try {
    return await withTransaction(ctx.asSystem.pg, fn);
  } catch (error) {
    if (isServiceError(error)) return error;
    throw error;
  }
}

/**
 * Tell people about a request, after its transaction commits. The link opens
 * the method, so the document id names the root as well as the request.
 */
export async function notifyMethodChangeRequest(input: {
  event:
    | NotificationEvent.ApprovalRequested
    | NotificationEvent.ApprovalApproved
    | NotificationEvent.ApprovalRejected;
  companyId: string;
  root: MethodRequestRoot;
  requestId: string;
  userIds: readonly string[];
  from: string;
}): Promise<void> {
  const userIds = input.userIds.filter((id) => id !== input.from);
  if (userIds.length === 0) return;
  await trigger("notify", {
    event: input.event,
    companyId: input.companyId,
    documentId: `${input.root.type}:${input.root.id}:${input.requestId}`,
    documentType: "methodChangeRequest",
    recipient: { type: "users", userIds },
    from: input.from
  }).catch((error) =>
    logger.error("Failed to notify about a method change request", {
      companyId: input.companyId,
      requestId: input.requestId,
      error
    })
  );
}

/** The approvers a request waits on, from the rule that covers its item. */
export async function methodChangeApproverIds(
  client: SupabaseClient<Database>,
  companyId: string,
  itemId: string
): Promise<string[]> {
  const rule = await getMethodChangeRule(client, companyId, itemId);
  if (rule.error || !rule.data) {
    if (rule.error) {
      logger.error("Failed to read the method change rule", {
        companyId,
        itemId,
        error: rule.error
      });
    }
    return [];
  }
  return getApproverUserIdsForRule(client, rule.data);
}

/** Refused unless the caller may view the request's method: its job, or its item. */
export function methodRequestViewRefusal(
  ctx: ServiceContext,
  request: { jobMakeMethodId: string | null; itemId: string }
) {
  return request.jobMakeMethodId
    ? ctx.check(methodRootRule("View", "job"), {
        id: request.jobMakeMethodId
      })
    : ctx.check(itemRule("View", { id: "itemId" }), {
        itemId: request.itemId
      });
}

/** Whether the user approves this request's item; one rule covers every request of an item. */
export function canApproveMethodChange(
  client: SupabaseClient<Database>,
  companyId: string,
  requestId: string,
  userId: string
) {
  return canApproveRequest(
    client,
    {
      amount: null,
      documentType: "methodChangeRequest",
      companyId,
      documentId: requestId
    },
    userId
  );
}

/** The item whose rule covers a method: a make method's own, a job's item for a job. */
export async function methodRequestScope(
  db: Kysely<KyselyDatabase>,
  root: MethodRequestRoot,
  companyId: string
): Promise<{ itemId: string; itemReadableId: string } | null> {
  const row =
    root.type === "make"
      ? await db
          .selectFrom("makeMethod as m")
          .innerJoin("item as i", "i.id", "m.itemId")
          .select(["i.id as itemId", "i.readableId as itemReadableId"])
          .where("m.id", "=", root.id)
          .where("m.companyId", "=", companyId)
          .executeTakeFirst()
      : await db
          .selectFrom("jobMakeMethod as jm")
          .innerJoin("job as j", "j.id", "jm.jobId")
          .innerJoin("item as i", "i.id", "j.itemId")
          .select(["i.id as itemId", "i.readableId as itemReadableId"])
          .where("jm.id", "=", root.id)
          .where("jm.companyId", "=", companyId)
          .executeTakeFirst();
  return row ?? null;
}

/**
 * The rule a change to a method waits on, with its item; null when it saves
 * directly. It covers an item's Draft, its corrections too, and a job's
 * method; an approver's own change waits as anyone's does. A quote's method
 * takes no rule.
 */
export async function methodApprovalRule(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  root: MethodRoot,
  companyId: string
) {
  if (root.type === "quote") return null;
  return methodRuleOf(client, db, { type: root.type, id: root.id }, companyId);
}

/**
 * The refusal of a decision only a person makes, for a caller that is not one
 * in the app: an AI connected as an approver drafts and submits, and the
 * person approves.
 */
export function refuseUnlessInPerson(
  ctx: Pick<ServiceContext, "inPerson">
): ForbiddenError | null {
  return ctx.inPerson
    ? null
    : new ForbiddenError({
        message:
          "Only a person signed in to Carbon approves this. Ask an approver to decide it in the app."
      });
}

/** The rule that approves making a version of an item Active, with its item; null when anyone with Edit may. */
export function methodReleaseRule(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  makeMethodId: string,
  companyId: string
) {
  return methodRuleOf(
    client,
    db,
    { type: "make", id: makeMethodId },
    companyId
  );
}

async function methodRuleOf(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  root: MethodRequestRoot,
  companyId: string
) {
  const scope = await methodRequestScope(
    db,
    { type: root.type, id: root.id },
    companyId
  );
  if (!scope) return null;
  const rule = await getMethodChangeRule(client, companyId, scope.itemId);
  if (rule.error) {
    throw new InternalError({ message: rule.error.message, cause: rule });
  }
  return rule.data ? { scope, rule: rule.data } : null;
}

/**
 * Lock the item version a request names, before anything reads it: a release
 * reads the version's Open requests under the same lock, so a request lands
 * before the release sees it or is refused after. A job's method has none.
 */
async function lockRequestVersion(
  tx: Kysely<KyselyDatabase>,
  root: MethodRequestRoot,
  companyId: string
) {
  if (root.type !== "make") return;
  await tx
    .selectFrom("makeMethod")
    .select("id")
    .where("id", "=", root.id)
    .where("companyId", "=", companyId)
    .forUpdate()
    .execute();
}

/** Refuse a request on an item version that takes no commits: no approval could merge it. */
async function requireRequestVersion(
  tx: Kysely<KyselyDatabase>,
  root: MethodRequestRoot,
  companyId: string
) {
  if (root.type !== "make") return;
  const verdict = (await makeMethodsNotEditable(tx, [root.id], companyId)).get(
    root.id
  );
  if (!verdict) throw new NotFoundError({ message: "Method not found" });
  if (verdict.releasePending) {
    throw new MethodReleasePending({
      message: RELEASE_PENDING_MESSAGE,
      error: "release_pending"
    });
  }
  if (verdict.refusal) throw new RuleError({ message: verdict.refusal });
}

/** A request's changes to one correction's own rows, each naming it: the request keeps no level of its own. */
export const onRootLevel = (
  root: { correctionId?: string },
  changes: MethodChange[]
): MethodChange[] => {
  const { correctionId } = root;
  return correctionId
    ? changes.map((change) => ({
        ...change,
        level: { lineageId: correctionId }
      }))
    : changes;
};

/** A request's changes as it keeps them: each new row has its lineage from here on. */
const requestChanges = (input: MethodRequestChanges): MethodRequestChanges => ({
  ...input,
  changes: withCreatedLineages(
    input.changes,
    () => `lin_${crypto.randomUUID().replaceAll("-", "")}`
  )
});

/**
 * Insert an Open request and its Pending approval request. The readable id
 * `<item>-CR-<n>` counts across every item that shares the item's readable id
 * (its revisions, another type), as the unique index does, under a lock on
 * that readable id. A retry with the same `idempotencyKey` finds the request
 * the first call opened, read under the same lock, and inserts nothing.
 */
export async function insertMethodChangeRequest(
  tx: Kysely<KyselyDatabase>,
  input: {
    root: MethodRequestRoot;
    scope: { itemId: string; itemReadableId: string };
    baseRevision: number;
    changes: MethodRequestChanges;
    message: string;
    idempotencyKey?: string;
    userId: string;
    companyId: string;
  }
): Promise<{ id: string; readableId: string; replayed: boolean }> {
  const { scope, companyId } = input;
  await lockRequestVersion(tx, input.root, companyId);
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`mcr:${companyId}:${scope.itemReadableId}`}, 0))`.execute(
    tx
  );
  if (input.idempotencyKey) {
    const first = await tx
      .selectFrom("methodChangeRequest")
      .select(["id", "readableId"])
      .where("companyId", "=", companyId)
      .where("createdBy", "=", input.userId)
      .where("idempotencyKey", "=", input.idempotencyKey)
      .executeTakeFirst();
    if (first) return { ...first, replayed: true };
  }
  await requireRequestVersion(tx, input.root, companyId);
  const last = await tx
    .selectFrom("methodChangeRequest")
    .select(
      sql<number>`coalesce(max((regexp_match("readableId", '-CR-(\\d+)$'))[1]::int), 0)`.as(
        "n"
      )
    )
    .where("companyId", "=", companyId)
    .where("itemId", "in", (eb) =>
      eb
        .selectFrom("item")
        .select("id")
        .where("readableId", "=", scope.itemReadableId)
        .where("companyId", "=", companyId)
    )
    .executeTakeFirstOrThrow();
  const request = await tx
    .insertInto("methodChangeRequest")
    .values({
      companyId,
      readableId: `${scope.itemReadableId}-CR-${last.n + 1}`,
      itemId: scope.itemId,
      makeMethodId: input.root.type === "make" ? input.root.id : null,
      jobMakeMethodId: input.root.type === "job" ? input.root.id : null,
      baseRevision: input.baseRevision,
      changes: toJson(requestChanges(input.changes)),
      message: input.message,
      idempotencyKey: input.idempotencyKey ?? null,
      createdBy: input.userId
    })
    .returning(["id", "readableId"])
    .executeTakeFirstOrThrow();
  await openMethodChangeApproval(tx, {
    requestId: request.id,
    userId: input.userId,
    companyId
  });
  return { ...request, replayed: false };
}

/** A Pending approval request for a change request, in the caller's transaction. */
export function openMethodChangeApproval(
  tx: Kysely<KyselyDatabase>,
  input: { requestId: string; userId: string; companyId: string }
) {
  return tx
    .insertInto("approvalRequest")
    .values({
      documentType: "methodChangeRequest",
      documentId: input.requestId,
      requestedBy: input.userId,
      createdBy: input.userId,
      companyId: input.companyId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
}

/** Lock a request for a status move; refused when it is not in the company or cannot move to `to`. */
async function lockMethodChangeRequest(
  tx: Kysely<KyselyDatabase>,
  requestId: string,
  companyId: string,
  to: MethodChangeRequestStatus
) {
  const request = await tx
    .selectFrom("methodChangeRequest")
    .selectAll()
    .where("id", "=", requestId)
    .where("companyId", "=", companyId)
    .forUpdate()
    .executeTakeFirst();
  if (!request) {
    throw new NotFoundError({ message: "The change request is not found" });
  }
  // `can` allows a move to the state a row is in; a request never moves in place.
  if (
    request.status === to ||
    !methodChangeRequestStatus.can(request.status, to)
  ) {
    throw new RuleError({
      message: methodChangeRequestStatus.refusal(request.status, to)
    });
  }
  return {
    ...request,
    changes: request.changes as unknown as MethodRequestChanges
  };
}

/** The request's Pending approval request, locked; refused when it has none. */
async function lockPendingApproval(
  tx: Kysely<KyselyDatabase>,
  requestId: string,
  companyId: string
): Promise<string> {
  const pending = await tx
    .selectFrom("approvalRequest")
    .select("id")
    .where("documentType", "=", "methodChangeRequest")
    .where("documentId", "=", requestId)
    .where("companyId", "=", companyId)
    .where("status", "=", "Pending")
    .orderBy("requestedAt", "desc")
    .limit(1)
    .forUpdate()
    .executeTakeFirst();
  if (!pending) {
    throw new RuleError({
      message: "The change request has no pending approval"
    });
  }
  return pending.id;
}

/** Record the approver's decision on the request's approval request; refused when they may not decide it. */
async function decideMethodChangeApproval(
  tx: Kysely<KyselyDatabase>,
  input: {
    requestId: string;
    approvalRequestId: string;
    approverId: string;
    companyId: string;
    decision: "Approved" | "Rejected";
    notes?: string;
  }
) {
  const decided = await decideApprovalRequest(getCarbonServiceRole(), tx, {
    documentType: "methodChangeRequest",
    documentId: input.requestId,
    companyId: input.companyId,
    userId: input.approverId,
    approvalRequestId: input.approvalRequestId,
    decision: input.decision,
    notes: input.notes
  });
  if (decided.error) {
    throw refusal(
      decided.error.code === "forbidden"
        ? "forbidden"
        : decided.error.code === "not-found"
          ? "notFound"
          : "internal",
      { message: decided.error.message, cause: decided.error }
    );
  }
}

/**
 * Merge a request, or the rows an approver ticked, into its method. A
 * conflict with the method returns the request to its author and commits
 * nothing, unless the approver picked, per conflict, the method's value or
 * the request's (`resolutions`). Rows not ticked go back to the author too.
 * One that builds on an earlier request of its author still Open is refused,
 * naming it, and stays Open.
 * The revision is the author's, with the approver on it. An item request
 * merges into the version it names, while that is a Draft.
 */
export async function approveMethodChangeRequest(
  tx: Kysely<KyselyDatabase>,
  input: {
    requestId: string;
    rows?: readonly string[];
    /**
     * The approver's pick for each conflict, by `requestConflictKey`. Absent:
     * a conflict returns the request to its author.
     */
    resolutions?: Readonly<Record<string, ConflictResolution>>;
    approverId: string;
    companyId: string;
  }
): Promise<
  | { outcome: "conflict"; conflicts: RequestConflict[] }
  | {
      outcome: "approved" | "partial";
      revision: number;
      /** The method merged into. */
      makeMethodId: string;
    }
> {
  const { requestId, companyId } = input;
  const request = await lockMethodChangeRequest(
    tx,
    requestId,
    companyId,
    "Approved"
  );
  const approvalRequestId = await lockPendingApproval(tx, requestId, companyId);

  const root = methodRequestRootOf(request);
  if (!root.id) {
    throw new RuleError({
      message: "The version this request names was deleted. Reject it."
    });
  }
  const target: MethodRoot = root;

  const doc = await readMethodDocument(tx, target, companyId);
  if (!doc) throw new NotFoundError({ message: "The method is not found" });

  const { changes, baseValues } = request.changes;
  const levels = await readLevelDocuments(tx, doc, changes, companyId);
  const { approved, remaining } = input.rows
    ? selectRequestRows(doc, changes, new Set(input.rows), levels)
    : { approved: changes, remaining: [] };
  if (approved.length === 0) {
    throw new ValidationError({
      message: "Tick at least one row to approve"
    });
  }
  // Before the conflicts: one an earlier request of the author clears is not
  // someone else's change, and would send this request back for nothing.
  const { waitsFor } = await readRequestBase(tx, {
    doc,
    root,
    requestId,
    createdBy: request.createdBy,
    changes: { changes: approved, baseValues },
    companyId
  });
  if (waitsFor.length > 0) {
    throw new RuleError({
      message: `Approve ${waitsFor.map((r) => r.readableId).join(", ")} first: ${request.readableId} builds on it.`
    });
  }

  let merged = approved;
  if (input.resolutions) {
    const resolved = resolveRequestConflicts(
      doc,
      approved,
      baseValues,
      input.resolutions,
      levels
    );
    if ("error" in resolved) {
      throw new ValidationError({ message: resolved.error });
    }
    if (resolved.changes.length === 0) {
      throw new ValidationError({
        message:
          "Every change keeps the current value: reject the request instead"
      });
    }
    merged = resolved.changes;
  }

  const conflicts = input.resolutions
    ? []
    : requestConflicts(doc, approved, baseValues, levels);
  if (conflicts.length > 0) {
    await tx
      .updateTable("methodChangeRequest")
      .set({
        status: "Returned",
        conflicts: toJson(conflicts),
        updatedBy: input.approverId,
        updatedAt: sql`now()`
      })
      .where("id", "=", requestId)
      .where("companyId", "=", companyId)
      .where("status", "in", methodChangeRequestStatus.from("Returned"))
      .execute();
    await tx
      .updateTable("approvalRequest")
      .set({
        status: "Cancelled",
        updatedBy: input.approverId,
        updatedAt: sql`now()`
      })
      .where("id", "=", approvalRequestId)
      .where("companyId", "=", companyId)
      .where("status", "in", approvalRequestStatus.from("Cancelled"))
      .execute();
    return { outcome: "conflict", conflicts };
  }

  const result = await commitMethodChange(tx, {
    root: target,
    baseRevision: doc.root.revision,
    changes: merged,
    message: request.message,
    source: "Approval",
    idempotencyKey: `approval:${requestId}:${approvalRequestId}`,
    userId: request.createdBy,
    companyId,
    approval: { changeRequestId: requestId, approvedBy: input.approverId }
  });
  if (!result.ok) {
    if (result.error === "revision_conflict") {
      throw new ConflictError({
        message: "The method changed while you approved. Try again.",
        cause: result
      });
    }
    throw refusal(result.error === "not_found" ? "notFound" : "rule", {
      message:
        result.error === "change_refused"
          ? result.refusals.map((r) => r.message).join("; ")
          : result.error === "method_not_editable" ||
              result.error === "release_pending"
            ? result.message
            : "The change cannot be merged",
      cause: result
    });
  }

  const to = remaining.length > 0 ? "Returned" : "Approved";
  await tx
    .updateTable("methodChangeRequest")
    .set({
      status: to,
      ...(remaining.length > 0
        ? {
            changes: toJson({
              changes: resolveCreatedRefs(remaining, result.created),
              baseValues
            })
          }
        : {}),
      conflicts: null,
      decidedBy: input.approverId,
      decidedAt: sql`now()`,
      updatedBy: input.approverId,
      updatedAt: sql`now()`
    })
    .where("id", "=", requestId)
    .where("companyId", "=", companyId)
    .where("status", "in", methodChangeRequestStatus.from(to))
    .execute();
  await decideMethodChangeApproval(tx, {
    requestId,
    approvalRequestId,
    approverId: input.approverId,
    companyId,
    decision: "Approved"
  });
  return {
    outcome: remaining.length > 0 ? "partial" : "approved",
    revision: result.revision,
    makeMethodId: target.id
  };
}

/** Reject a request; nothing merges. */
export async function rejectMethodChangeRequest(
  tx: Kysely<KyselyDatabase>,
  input: {
    requestId: string;
    notes?: string;
    approverId: string;
    companyId: string;
  }
): Promise<{ requestedBy: string; root: MethodRequestRoot }> {
  const { requestId, companyId } = input;
  const request = await lockMethodChangeRequest(
    tx,
    requestId,
    companyId,
    "Rejected"
  );
  const approvalRequestId = await lockPendingApproval(tx, requestId, companyId);
  await tx
    .updateTable("methodChangeRequest")
    .set({
      status: "Rejected",
      decisionNotes: input.notes ?? null,
      decidedBy: input.approverId,
      decidedAt: sql`now()`,
      updatedBy: input.approverId,
      updatedAt: sql`now()`
    })
    .where("id", "=", requestId)
    .where("companyId", "=", companyId)
    .where("status", "in", methodChangeRequestStatus.from("Rejected"))
    .execute();
  await decideMethodChangeApproval(tx, {
    requestId,
    approvalRequestId,
    approverId: input.approverId,
    companyId,
    decision: "Rejected",
    notes: input.notes
  });
  return { requestedBy: request.createdBy, root: methodRequestRootOf(request) };
}

/**
 * Whether the caller may withdraw another person's request because no one can
 * decide it: no rule covers its method any more, and they may edit the method.
 * An Open request would else block the version's release for good.
 */
export async function mayWithdrawUndecidable(
  ctx: ServiceContext,
  request: { makeMethodId: string | null; jobMakeMethodId: string | null }
): Promise<boolean> {
  const root = methodRequestRootOf(request);
  if (!root.id) return false;
  const covered = await methodApprovalRule(
    ctx.asSystem.supabase,
    ctx.asSystem.pg,
    root,
    ctx.company.id
  );
  if (covered) return false;
  return !(await ctx.check(methodRootRule("Edit", root.type), root));
}

/** The author, or one who may (`othersMay`), takes a request back; its pending approval is cancelled. */
export async function withdrawMethodChangeRequest(
  tx: Kysely<KyselyDatabase>,
  input: {
    requestId: string;
    userId: string;
    /** No rule covers the method any more, and the caller may edit it. */
    othersMay?: boolean;
    companyId: string;
  }
): Promise<void> {
  const { requestId, companyId, userId } = input;
  const request = await lockMethodChangeRequest(
    tx,
    requestId,
    companyId,
    "Withdrawn"
  );
  if (request.createdBy !== userId && !input.othersMay) {
    throw new ForbiddenError({ message: "Only the author can withdraw it" });
  }
  await tx
    .updateTable("methodChangeRequest")
    .set({ status: "Withdrawn", updatedBy: userId, updatedAt: sql`now()` })
    .where("id", "=", requestId)
    .where("companyId", "=", companyId)
    .where("status", "in", methodChangeRequestStatus.from("Withdrawn"))
    .execute();
  await tx
    .updateTable("approvalRequest")
    .set({ status: "Cancelled", updatedBy: userId, updatedAt: sql`now()` })
    .where("documentType", "=", "methodChangeRequest")
    .where("documentId", "=", requestId)
    .where("companyId", "=", companyId)
    .where("status", "in", approvalRequestStatus.from("Cancelled"))
    .execute();
}

/** The author sends a returned request again, with new changes; it opens a new approval. */
export async function resubmitMethodChangeRequest(
  tx: Kysely<KyselyDatabase>,
  input: {
    requestId: string;
    baseRevision: number;
    changes: MethodRequestChanges;
    message: string;
    userId: string;
    companyId: string;
  }
): Promise<{ itemId: string; root: MethodRequestRoot }> {
  const { requestId, companyId, userId } = input;
  const request = await lockMethodChangeRequest(
    tx,
    requestId,
    companyId,
    "Open"
  );
  if (request.createdBy !== userId) {
    throw new ForbiddenError({ message: "Only the author can resubmit it" });
  }
  const root = methodRequestRootOf(request);
  await lockRequestVersion(tx, root, companyId);
  await requireRequestVersion(tx, root, companyId);
  await tx
    .updateTable("methodChangeRequest")
    .set({
      status: "Open",
      baseRevision: input.baseRevision,
      changes: toJson(requestChanges(input.changes)),
      message: input.message,
      conflicts: null,
      submittedAt: sql`now()`,
      updatedBy: userId,
      updatedAt: sql`now()`
    })
    .where("id", "=", requestId)
    .where("companyId", "=", companyId)
    .where("status", "in", methodChangeRequestStatus.from("Open"))
    .execute();
  await openMethodChangeApproval(tx, { requestId, userId, companyId });
  return { itemId: request.itemId, root };
}

/**
 * A method's requests, oldest first, one page at a time: an item's (its make
 * methods') or a job method's. `after` is the last id of the previous page.
 * The changes stay on the server; a row carries their count and their size.
 */
export async function getMethodChangeRequestPage(
  db: Kysely<KyselyDatabase>,
  input: {
    companyId: string;
    root: { type: "make"; itemId: string } | { type: "job"; id: string };
    statuses: readonly MethodChangeRequestStatus[];
    after?: string;
    limit: number;
  }
) {
  let query = db
    .selectFrom("methodChangeRequest as r")
    .leftJoin("user as u", "u.id", "r.createdBy")
    .select([
      "r.id",
      "r.readableId",
      "r.status",
      "r.message",
      "r.submittedAt",
      "r.createdBy",
      "u.fullName as createdByName",
      "r.makeMethodId",
      "r.jobMakeMethodId",
      "r.decidedBy",
      "r.decidedAt",
      sql<number>`jsonb_array_length(r."changes"->'changes')`.as("changeCount"),
      sql<MethodChange[]>`r."changes"->'changes'`.as("changeset")
    ])
    .where("r.companyId", "=", input.companyId)
    .where("r.status", "in", [...input.statuses]);
  query =
    input.root.type === "make"
      ? query
          .where("r.itemId", "=", input.root.itemId)
          .where("r.jobMakeMethodId", "is", null)
      : query.where("r.jobMakeMethodId", "=", input.root.id);
  if (input.after) {
    const after = input.after;
    query = query.where(
      sql<boolean>`(r."submittedAt", r."id") > (SELECT "submittedAt", "id" FROM "methodChangeRequest" WHERE "id" = ${after} AND "companyId" = ${input.companyId})`
    );
  }
  const rows = await query
    .orderBy("r.submittedAt", "asc")
    .orderBy("r.id", "asc")
    .limit(input.limit)
    .execute();
  return rows.map(({ changeset, ...row }) => ({
    ...row,
    changeSize: changeSizeOfChangeset(changeset ?? [])
  }));
}

/** One request with its changes, its pending approval and the names a review shows. */
export function getMethodChangeRequestById(
  db: Kysely<KyselyDatabase>,
  input: { companyId: string; requestId: string }
) {
  return db
    .selectFrom("methodChangeRequest as r")
    .leftJoin("user as a", "a.id", "r.createdBy")
    .leftJoin("user as d", "d.id", "r.decidedBy")
    .leftJoin("approvalRequest as p", (join) =>
      join
        .onRef("p.documentId", "=", "r.id")
        .onRef("p.companyId", "=", "r.companyId")
        .on("p.documentType", "=", "methodChangeRequest")
        .on("p.status", "=", "Pending")
    )
    .selectAll("r")
    .select([
      "a.fullName as createdByName",
      "d.fullName as decidedByName",
      "p.id as approvalRequestId"
    ])
    .where("r.id", "=", input.requestId)
    .where("r.companyId", "=", input.companyId)
    .executeTakeFirst();
}

/** The method's revision root, when the method is in the company. */
async function historyRootOf(
  db: Kysely<KyselyDatabase>,
  root: MethodRoot,
  companyId: string
): Promise<string | null> {
  // getRevisionRootId trusts a make method id; a read must not.
  if (root.type !== "make") return getRevisionRootId(db, root, companyId);
  const method = await db
    .selectFrom("makeMethod")
    .select("id")
    .where("id", "=", root.id)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  return method?.id ?? null;
}

function methodCommitsQuery(
  db: Kysely<KyselyDatabase>,
  type: MethodRoot["type"],
  revisionRootId: string,
  companyId: string
) {
  return db
    .selectFrom("methodRevision as r")
    .leftJoin("user as u", "u.id", "r.createdBy")
    .leftJoin("user as ap", "ap.id", "r.approvedBy")
    .leftJoin("methodChangeRequest as cr", (join) =>
      join
        .onRef("cr.id", "=", "r.changeRequestId")
        .onRef("cr.companyId", "=", "r.companyId")
    )
    .select([
      "r.revision",
      "r.baseRevision",
      "r.source",
      "r.message",
      "r.createdBy",
      "u.fullName as createdByName",
      "r.createdAt",
      "r.fromSnapshotId",
      "r.toSnapshotId",
      "r.changeRequestId",
      "cr.readableId as changeRequestReadableId",
      "r.approvedBy",
      "ap.fullName as approvedByName",
      "r.changeSize"
    ])
    .where(`r.${ROOT_COLUMN[type]}`, "=", revisionRootId)
    .where("r.companyId", "=", companyId);
}

/**
 * A method's commits, newest first, one page at a time. `before` is the last
 * revision of the previous page. Null when the method is not in the company.
 */
export async function getMethodCommits(
  db: Kysely<KyselyDatabase>,
  root: MethodRoot,
  companyId: string,
  page: { before?: number; limit: number }
): Promise<{ commits: MethodCommitEntry[]; nextBefore: number | null } | null> {
  const revisionRootId = await historyRootOf(db, root, companyId);
  if (!revisionRootId) return null;
  const rows = (await methodCommitsQuery(
    db,
    root.type,
    revisionRootId,
    companyId
  )
    .$if(page.before !== undefined, (query) =>
      query.where("r.revision", "<", page.before!)
    )
    .orderBy("r.revision", "desc")
    .limit(page.limit + 1)
    .execute()) as unknown as MethodCommitEntry[];
  const commits = rows.slice(0, page.limit);
  return {
    commits,
    nextBefore: rows.length > page.limit ? commits.at(-1)!.revision : null
  };
}

/** One commit with its changes and upgrade exceptions; null when there is none. */
export async function getMethodCommit(
  db: Kysely<KyselyDatabase>,
  root: MethodRoot,
  companyId: string,
  revision: number
): Promise<
  (MethodCommitEntry & { changes: unknown[]; exceptions: unknown }) | null
> {
  const revisionRootId = await historyRootOf(db, root, companyId);
  if (!revisionRootId) return null;
  const row = await methodCommitsQuery(db, root.type, revisionRootId, companyId)
    .select(["r.changes", "r.exceptions"])
    .where("r.revision", "=", revision)
    .executeTakeFirst();
  return (row ?? null) as
    | (MethodCommitEntry & { changes: unknown[]; exceptions: unknown })
    | null;
}

/**
 * The diff between two released versions of one item, paired by lineage.
 * Null when either version has no snapshot or they are of different items.
 */
export async function diffMethodVersions(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  versions: { fromMakeMethodId: string; toMakeMethodId: string }
): Promise<DiffMethodResult | null> {
  const rows = await db
    .selectFrom("methodVersionSnapshot")
    .select(["makeMethodId", "itemId", "snapshot"])
    .where("makeMethodId", "in", [
      versions.fromMakeMethodId,
      versions.toMakeMethodId
    ])
    .where("companyId", "=", companyId)
    .execute();
  const of = (id: string) => rows.find((row) => row.makeMethodId === id);
  const from = of(versions.fromMakeMethodId);
  const to = of(versions.toMakeMethodId);
  if (!from || !to || from.itemId !== to.itemId) return null;
  const base = snapshotDiffRows(from.snapshot as MethodSnapshot);
  const target = snapshotDiffRows(to.snapshot as MethodSnapshot);
  return diffMethod({
    pairBy: "lineageId",
    baseMaterials: base.materials,
    targetMaterials: target.materials,
    baseOperations: base.operations,
    targetOperations: target.operations,
    baseOperationChildren: base.children,
    targetOperationChildren: target.children
  });
}

/** A snapshot as the diff's rows: a lineage stands in for each row's id. */
function snapshotDiffRows(snapshot: MethodSnapshot) {
  const asRow = (row: Record<string, unknown>) => ({
    ...row,
    id: row.lineage,
    lineageId: row.lineage
  });
  const operations = snapshot.rows.operation.map(asRow);
  const children: ChildrenByOperationId = Object.fromEntries(
    operations.map((op) => [
      op.id as string,
      { steps: [], parameters: [], tools: [] } as OperationChildren
    ])
  );
  for (const [entity, kind] of [
    ["step", "steps"],
    ["parameter", "parameters"],
    ["tool", "tools"]
  ] as const) {
    for (const row of snapshot.rows[entity]) {
      children[row.operation as string]?.[kind].push(asRow(row));
    }
  }
  return {
    materials: snapshot.rows.material.map(asRow),
    operations,
    children
  };
}

/** The gate of a method root at `level`: its item's page, or the quote or job page. */
export function methodRootRule<const L extends GateLevel>(
  level: L,
  type: MethodRoot["type"]
) {
  if (type === "quote") return { "sales.quotes": level } as const;
  if (type === "job") return { "production.jobs": level } as const;
  return itemRule(level, {
    id: "id",
    from: "makeMethod",
    path: [["itemId", "item"]]
  });
}

/**
 * Saves the user's draft of a method, replacing the one before. A draft is
 * private and is not a commit. Null when the method is not in the company.
 */
export async function saveMethodDraft(
  db: Kysely<KyselyDatabase>,
  input: MethodDraftInput,
  userId: string,
  companyId: string
): Promise<{ updatedAt: string } | null> {
  if (!(await historyRootOf(db, input.root, companyId))) return null;
  const { rows } = await sql<{ updatedAt: string }>`
    INSERT INTO "methodDraft"
      ("companyId", "userId", ${sql.ref(ROOT_COLUMN[input.root.type])}, "baseRevision", "changes", "updatedAt")
    VALUES (${companyId}, ${userId}, ${input.root.id}, ${input.baseRevision},
      ${JSON.stringify({ changes: input.changes, baseValues: input.baseValues })}::jsonb, NOW())
    ON CONFLICT ("userId", COALESCE("makeMethodId", "quoteMakeMethodId", "jobMakeMethodId"))
    DO UPDATE SET "baseRevision" = EXCLUDED."baseRevision",
      "changes" = EXCLUDED."changes", "updatedAt" = NOW()
    RETURNING "updatedAt"`.execute(db);
  return rows[0] ?? null;
}

/** Deletes the user's draft of a method. True when there was one. */
export async function discardMethodDraft(
  db: Kysely<KyselyDatabase>,
  root: MethodRoot,
  userId: string,
  companyId: string
): Promise<boolean> {
  const { rows } = await sql<{ id: string }>`
    DELETE FROM "methodDraft"
    WHERE "userId" = ${userId} AND "companyId" = ${companyId}
      AND ${sql.ref(ROOT_COLUMN[root.type])} = ${root.id}
    RETURNING id`.execute(db);
  return rows.length > 0;
}

/** The user's draft of a method and its other recent editors, in one read. */
export async function getMethodDraft(
  db: Kysely<KyselyDatabase>,
  root: MethodRoot,
  userId: string,
  companyId: string
): Promise<MethodDraftState> {
  const { rows } = await sql<{
    userId: string;
    name: string | null;
    baseRevision: number;
    changes: { changes: MethodChange[]; baseValues: Record<string, unknown> };
    updatedAt: string;
  }>`
    SELECT d."userId", u."fullName" AS name, d."baseRevision", d."changes", d."updatedAt"
    FROM "methodDraft" d
    LEFT JOIN "user" u ON u.id = d."userId"
    WHERE d."companyId" = ${companyId}
      AND ${sql.ref(`d.${ROOT_COLUMN[root.type]}`)} = ${root.id}
      AND (d."userId" = ${userId} OR d."updatedAt" > NOW() - INTERVAL '15 minutes')
    ORDER BY d."updatedAt" DESC`.execute(db);
  const own = rows.find((row) => row.userId === userId);
  return {
    draft: own
      ? {
          baseRevision: own.baseRevision,
          changes: own.changes.changes,
          baseValues: own.changes.baseValues,
          updatedAt: own.updatedAt,
          labels: await labelMethodChanges(db, own.changes.changes, companyId)
        }
      : null,
    editors: rows
      .filter((row) => row.userId !== userId)
      .map(({ userId, name, updatedAt }) => ({ userId, name, updatedAt }))
  };
}

/** One method level at a glance: what a summary card shows, not the document. */
export type MethodSummary = {
  /** The status that locks the method: the make method's, the quote's or the job's. */
  status: string;
  itemId: string;
  operations: {
    id: string;
    order: number;
    description: string | null;
    processName: string | null;
    workCenterName: string | null;
    stepCount: number;
  }[];
  materialCount: number;
  /** Changes in the user's unsaved draft of this level; 0 without one. */
  draftChangeCount: number;
};

/**
 * One method level's operations with their step counts, its material count
 * and the size of the user's draft, in one statement. Null when the level is
 * not in the company, or the correction is not one of its method's.
 */
export async function getMethodSummary(
  db: Kysely<KyselyDatabase>,
  root: MethodRoot,
  userId: string,
  companyId: string
): Promise<MethodSummary | null> {
  const t = METHOD_ROOT_TABLES[root.type];
  const { rows } = await sql<MethodSummary>`
    WITH head AS (${ROOT_QUERIES[root.type]([root.id], root.correctionId ? [root.correctionId] : undefined, companyId)})
    SELECT head.status, head."itemId",
      COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'id', o.id, 'order', o."order", 'description', o.description,
          'processName', p.name, 'workCenterName', w.name,
          'stepCount', (
            SELECT count(*)::int FROM ${sql.table(t.rows.step)} s
            WHERE s."operationId" = o.id AND s."companyId" = o."companyId")
        ) ORDER BY o."order", o.id)
        FROM ${sql.table(t.rows.operation)} o
        LEFT JOIN "process" p ON p.id = o."processId" AND p."companyId" = o."companyId"
        LEFT JOIN "workCenter" w ON w.id = o."workCenterId" AND w."companyId" = o."companyId"
        WHERE ${sql.ref(`o.${t.level}`)} = head.id AND o."companyId" = ${companyId}
          ${correctionFilter(root, "o.")}
      ), '[]'::jsonb) AS operations,
      (SELECT count(*)::int FROM ${sql.table(t.rows.material)} r
        WHERE ${sql.ref(`r.${t.level}`)} = head.id AND r."companyId" = ${companyId}
          ${correctionFilter(root, "r.")}) AS "materialCount",
      COALESCE((
        SELECT jsonb_array_length(d.changes->'changes') FROM "methodDraft" d
        WHERE ${sql.ref(`d.${ROOT_COLUMN[root.type]}`)} = head.id
          AND d."userId" = ${userId} AND d."companyId" = ${companyId}
      ), 0) AS "draftChangeCount"
    FROM head`.execute(db);
  return rows[0] ?? null;
}

type RevisionConflictResult = Extract<
  MethodCommitResult,
  { error: "revision_conflict" }
>;

/** A commit made against an older revision; its fields are the later commits to review. */
export class MethodRevisionConflict extends defineServiceError(
  "MethodRevisionConflict",
  "conflict"
)<Pick<RevisionConflictResult, "head" | "commits" | "conflicts">> {}

/** A commit whose changes the planner refused, each with its reason. */
export class MethodChangesRefused extends defineServiceError(
  "MethodChangesRefused",
  "rule"
)<{ refusals: MethodRefusal[] }> {}

/** A commit's result as a service function returns it: the revision, or a refusal whose cause holds the details. */
export function methodCommitOutcome(
  ctx: ServiceContext,
  result: MethodCommitResult
) {
  if (result.ok) return result;
  switch (result.error) {
    case "revision_conflict": {
      const { head, commits, conflicts } = result;
      return new MethodRevisionConflict({
        message: `The method changed since revision ${head - commits.length}: review the later commits`,
        cause: result,
        head,
        commits,
        conflicts
      });
    }
    case "change_refused":
      return new MethodChangesRefused({
        message: result.refusals.map((r) => r.message).join("; "),
        cause: result,
        refusals: result.refusals
      });
    case "method_not_editable":
      return new RuleError({ message: result.message, cause: result });
    case "release_pending":
      return new MethodReleasePending({
        message: result.message,
        cause: result,
        error: "release_pending"
      });
    case "idempotency_key_reused":
      return new ValidationError({
        message:
          "This idempotency key was used for another method or user: send a new key",
        cause: result
      });
    case "not_found":
      return new NotFoundError({
        message: "The method is not found",
        cause: result
      });
  }
}

/** A row named by id, or a row created earlier in the same changeset. */
type MethodRowRef = { id: string } | { ref: string };

/**
 * A change that names rows by id, as the per-row operations' callers do. A
 * link (`toolStep`, `materialStep`, `materialUse`) is named by its two row ids
 * joined with `:` (a use: kit line, item, step).
 */
export type MethodRowChange =
  | {
      op: "create";
      entity: MethodEntity;
      ref: string;
      /** A chosen id: an update when the row exists (an upsert), else the new row's id. */
      id?: string;
      parent?: MethodRowRef;
      position?: { after: MethodRowRef | null };
      fields: Record<string, unknown>;
    }
  | {
      op: "update";
      entity: MethodEntity;
      id: string;
      fields: Record<string, unknown>;
    }
  | {
      op: "move";
      entity: "operation" | "step" | "material" | "tool";
      id: string;
      to: { operation?: MethodRowRef | null };
      position?: { after: MethodRowRef | null };
    }
  | { op: "delete"; entity: MethodEntity; id: string };

const LINK_ENTITIES = new Set<MethodEntity>([
  "toolStep",
  "materialStep",
  "materialUse"
]);

/** Every row id a row change names, in its ids, refs and link keys. */
function rowIdsOf(changes: readonly MethodRowChange[]): Set<string> {
  const ids = new Set<string>();
  const visit = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    if (typeof record.id === "string" && Object.keys(record).length === 1) {
      ids.add(record.id);
      return;
    }
    Object.values(record).forEach(visit);
  };
  for (const change of changes) {
    if (change.op === "create") {
      if (change.id) ids.add(change.id);
    } else {
      for (const part of LINK_ENTITIES.has(change.entity)
        ? change.id.split(":")
        : [change.id])
        ids.add(part);
    }
    visit({ ...change, id: undefined });
  }
  return ids;
}

/** The change with each row id swapped for its lineage; a part of a link key that is no row (a use's item) stays. */
function toLineageChange(
  change: MethodRowChange,
  lineageOf: Map<string, string>
): MethodChange {
  const swap = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(swap);
    if (!value || typeof value !== "object") return value;
    const record = value as Record<string, unknown>;
    if (typeof record.id === "string" && Object.keys(record).length === 1)
      return { lineageId: lineageOf.get(record.id) };
    return Object.fromEntries(
      Object.entries(record).map(([k, v]) => [k, swap(v)])
    );
  };
  if (change.op === "create") {
    const { id, ...rest } = change;
    return { ...(swap(rest) as object), ...(id && { id }) } as MethodChange;
  }
  const { id, ...rest } = change;
  const lineageId = LINK_ENTITIES.has(change.entity)
    ? id
        .split(":")
        .map((part) => lineageOf.get(part) ?? part)
        .join(":")
    : lineageOf.get(id)!;
  return { ...(swap(rest) as object), lineageId } as MethodChange;
}

/** The make-method level a row of `entity` sits on: one indexed read up its parents. */
async function methodLevelOfRow(
  db: Kysely<KyselyDatabase>,
  type: MethodRootType,
  entity: MethodRowEntity,
  id: string,
  companyId: string
): Promise<{ level: string; correctionId: string | null } | null> {
  const t = METHOD_ROOT_TABLES[type];
  const op = t.rows.operation;
  const correction =
    type === "make"
      ? sql`, o."methodCorrectionId" AS "correctionId"`
      : sql`, NULL AS "correctionId"`;
  const level = sql`${sql.ref(`o.${t.level}`)} AS level ${correction}`;
  const query =
    entity === "operation" || entity === "material"
      ? sql<{ level: string; correctionId: string | null }>`SELECT ${level}
          FROM ${sql.table(t.rows[entity])} o WHERE o.id = ${id} AND o."companyId" = ${companyId}`
      : entity === "slide"
        ? sql<{ level: string; correctionId: string | null }>`SELECT ${level}
            FROM ${sql.table(t.rows.slide)} x
            JOIN ${sql.table(t.rows.step)} s ON s.id = x."stepId" AND s."companyId" = x."companyId"
            JOIN ${sql.table(op)} o ON o.id = s."operationId" AND o."companyId" = s."companyId"
            WHERE x.id = ${id} AND x."companyId" = ${companyId}`
        : sql<{ level: string; correctionId: string | null }>`SELECT ${level}
            FROM ${sql.table(t.rows[entity])} x
            JOIN ${sql.table(op)} o ON o.id = x."operationId" AND o."companyId" = x."companyId"
            WHERE x.id = ${id} AND x."companyId" = ${companyId}`;
  const { rows } = await query.execute(db);
  return rows[0] ?? null;
}

/**
 * Commit changes that name rows by id at the method's head revision: the
 * write path of the per-row operations, whose callers hold no revision. Ids
 * become lineages in one read; a commit that lands in between is retried on
 * the new head, at most 3 times, since each change states its whole intent.
 *
 * @param on - The level: a make-method id, or any row of the level
 */
export async function commitMethodRows(
  ctx: ServiceContext,
  input: {
    type: MethodRootType;
    on:
      | { method: string; correctionId?: string }
      | { entity: MethodRowEntity; id: string };
    changes: MethodRowChange[];
    message: string;
  }
) {
  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const t = METHOD_ROOT_TABLES[input.type];

  const level =
    "method" in input.on
      ? { level: input.on.method, correctionId: input.on.correctionId ?? null }
      : await methodLevelOfRow(
          db,
          input.type,
          input.on.entity,
          input.on.id,
          companyId
        );
  if (!level) return new NotFoundError({ message: "The method is not found" });

  const ids = [...rowIdsOf(input.changes)];
  const lineageOf = new Map<string, string>();
  if (ids.length > 0) {
    // A correction and a trigger are named by their id in both.
    const idKeyed =
      input.type === "make"
        ? (["methodCorrection", "methodCorrectionTrigger"] as const).map(
            (table) => sql`SELECT id, id AS "lineageId" FROM ${sql.table(table)}
              WHERE id = ANY(${ids}) AND "companyId" = ${companyId}`
          )
        : [];
    const { rows } = await sql<{ id: string; lineageId: string }>`
      ${sql.join(
        [
          ...METHOD_ROW_ENTITIES.map(
            (
              entity
            ) => sql`SELECT id, "lineageId" FROM ${sql.table(t.rows[entity])}
            WHERE id = ANY(${ids}) AND "companyId" = ${companyId}`
          ),
          ...idKeyed
        ],
        sql` UNION ALL `
      )}`.execute(db);
    for (const row of rows) lineageOf.set(row.id, row.lineageId);
  }
  // An upsert: a create that names a row already there updates it.
  const rowChanges = input.changes.map((c): MethodRowChange =>
    c.op === "create" && c.id && lineageOf.has(c.id)
      ? { op: "update", entity: c.entity, id: c.id, fields: c.fields }
      : c
  );
  const missing = rowChanges.find(
    (c) =>
      c.op !== "create" && !LINK_ENTITIES.has(c.entity) && !lineageOf.has(c.id)
  );
  if (missing) {
    return new NotFoundError({
      message: `The ${missing.entity} is not found`
    });
  }

  const root: MethodRoot = {
    type: input.type,
    id: level.level,
    ...(level.correctionId && { correctionId: level.correctionId })
  };
  const refused = await approvalRequiredRefusal(ctx, root);
  if (refused) return refused;
  const changes = rowChanges.map((c) => toLineageChange(c, lineageOf));
  const idempotencyKey = `api:${nanoid()}`;
  let result: MethodCommitResult = { ok: false, error: "not_found" };
  for (let attempt = 0; attempt < 3; attempt++) {
    const rootId = await getRevisionRootId(db, root, companyId);
    if (!rootId) break;
    const { rows } = await sql<{ revision: number }>`
      SELECT revision FROM ${sql.table(t.root)}
      WHERE id = ${rootId} AND "companyId" = ${companyId}`.execute(db);
    result = await commitMethodChange(db, {
      root,
      baseRevision: rows[0]?.revision ?? 0,
      changes,
      message: input.message,
      source: "API",
      idempotencyKey,
      userId: ctx.auditUserId,
      companyId
    });
    if (result.ok || result.error !== "revision_conflict") break;
  }
  return methodCommitOutcome(ctx, result);
}

/** The keys a per-row operation sends that are no field: ids, parents, the level and audit columns. */
const METHOD_ROW_KEYS = new Set([
  "id",
  "companyId",
  "createdBy",
  "createdAt",
  "updatedBy",
  "updatedAt",
  "makeMethodId",
  "methodCorrectionId",
  "methodOperationId",
  "operationId",
  "stepId"
]);

/**
 * The fields of a per-row operation's input, as its upsert wrote them: a
 * create leaves an unset field to its default, and an update clears a key it
 * sends without a value (`sanitize`).
 */
export function methodRowFields(
  input: Record<string, unknown>,
  mode: "create" | "update"
): Record<string, unknown> {
  const fields = Object.fromEntries(
    Object.entries(input).filter(
      ([key, value]) =>
        !METHOD_ROW_KEYS.has(key) && (mode === "update" || value !== undefined)
    )
  );
  return mode === "update" ? sanitize(fields) : fields;
}

/**
 * The creates for the slides and parts a new step is made with, under the
 * step created as `ref: "step"` in the same change.
 */
export function newStepChildChanges({
  slides = [],
  parts = []
}: {
  slides?: z.infer<typeof newStepSlideValidator>[];
  parts?: z.infer<typeof newStepPartValidator>[];
}): MethodRowChange[] {
  return [
    ...slides.map((slide, index): MethodRowChange => ({
      op: "create",
      entity: "slide",
      ref: `slide${index}`,
      parent: { ref: "step" },
      fields: { ...slide, sortOrder: index + 1 }
    })),
    ...parts.map(({ materialId, quantity }, index): MethodRowChange => ({
      op: "create",
      entity: "materialStep",
      ref: `part${index}`,
      parent: { ref: "step" },
      fields: {
        material: { id: materialId },
        ...(quantity != null && { quantity })
      }
    }))
  ];
}

/**
 * A method material's sourcing as the bill of material writes it: the method
 * and sourcing type of the component item, the active make method of a Make
 * to Order part, and on create the item's default storage units. An update
 * that leaves `storageUnitIds` out keeps the stored map.
 */
export async function methodMaterialSourcing(
  client: SupabaseClient<Database>,
  companyId: string,
  material: {
    itemId?: string;
    methodType: string;
    sourcingType: string;
    storageUnitIds?: unknown;
  },
  mode: "create" | "update"
) {
  let { methodType, sourcingType } = material;
  if (material.itemId) {
    const item = await client
      .from("item")
      .select("defaultMethodType, sourcingType")
      .eq("id", material.itemId)
      .eq("companyId", companyId)
      .single();
    if (item.error) return { data: null, error: item.error };
    methodType = item.data.defaultMethodType ?? methodType;
    sourcingType = item.data.sourcingType;
  }

  let materialMakeMethodId: string | null = null;
  if (methodType === "Make to Order") {
    const makeMethod = await client
      .from("activeMakeMethods")
      .select("id")
      .eq("itemId", material.itemId!)
      .single();
    if (makeMethod.error) return { data: null, error: makeMethod.error };
    materialMakeMethodId = makeMethod.data?.id ?? null;
  }

  const storageUnitIds =
    mode === "create"
      ? await resolveMethodMaterialStorageUnitIds(client, {
          itemId: material.itemId,
          companyId,
          current: normalizeStorageUnitIds(material.storageUnitIds)
        })
      : material.storageUnitIds === undefined
        ? undefined
        : normalizeStorageUnitIds(material.storageUnitIds);

  return {
    data: {
      methodType,
      sourcingType,
      materialMakeMethodId,
      ...(storageUnitIds !== undefined && { storageUnitIds })
    },
    error: null
  };
}

/**
 * Commit a per-row operation's changes to an item method and answer `value`
 * of the commit, with the release-control warning as `notice` when the
 * company warns, as `withLockNotice` gives it.
 */
export async function commitItemMethodRows<T>(
  ctx: ServiceContext,
  input: {
    on:
      | { method: string; correctionId?: string }
      | { entity: MethodRowEntity; id: string };
    changes: MethodRowChange[];
    message: string;
  },
  value: (commit: Extract<MethodCommitResult, { ok: true }>) => T
) {
  const result = await commitMethodRows(ctx, { type: "make", ...input });
  if (isServiceError(result)) return result;
  const lock: LockCheck = result.warning
    ? { ok: true, warn: true, message: result.warning }
    : { ok: true, warn: false };
  return withLockNotice(lock, value(result));
}

/**
 * The changes that copy a step within its operation: a "(copy)" after its
 * siblings, with its slides and the tools and parts scoped to it. A tool or
 * part with no step link is the operation's, on every step, and needs none.
 */
export async function methodStepCopy(
  client: SupabaseClient<Database>,
  companyId: string,
  stepId: string
) {
  const [step, slides, tools, parts] = await Promise.all([
    client
      .from("methodOperationStep")
      .select(
        "name, operationId, description, type, unitOfMeasureCode, minValue, maxValue, listValues, photoCaptures, inspectionSpec"
      )
      .eq("id", stepId)
      .eq("companyId", companyId)
      .maybeSingle(),
    client
      .from("methodOperationStepSlide")
      .select("imagePath, modelUploadId, caption, sortOrder, size, annotations")
      .eq("stepId", stepId)
      .eq("companyId", companyId),
    client
      .from("methodOperationToolStep")
      .select("methodOperationToolId")
      .eq("methodOperationStepId", stepId),
    client
      .from("methodMaterialStep")
      .select("methodMaterialId, quantity")
      .eq("methodOperationStepId", stepId)
  ]);
  const error = step.error ?? slides.error ?? tools.error ?? parts.error;
  if (error) return { data: null, error };
  if (!step.data) return { data: null, error: null };

  const { name, operationId, ...fields } = step.data;
  const parent = { ref: "step" };
  const changes: MethodRowChange[] = [
    {
      op: "create",
      entity: "step",
      ref: "step",
      parent: { id: operationId },
      fields: { ...fields, name: `${name} (copy)` }
    },
    ...(slides.data ?? []).map((slide, index): MethodRowChange => ({
      op: "create",
      entity: "slide",
      ref: `slide:${index}`,
      parent,
      fields: slide
    })),
    ...(tools.data ?? []).map((link, index): MethodRowChange => ({
      op: "create",
      entity: "toolStep",
      ref: `tool:${index}`,
      parent,
      fields: { tool: { id: link.methodOperationToolId } }
    })),
    ...(parts.data ?? []).map((link, index): MethodRowChange => ({
      op: "create",
      entity: "materialStep",
      ref: `part:${index}`,
      parent,
      fields: {
        material: { id: link.methodMaterialId },
        ...(link.quantity != null && { quantity: link.quantity })
      }
    }))
  ];
  return { data: { name, changes }, error: null };
}

/** How many of a method's change requests wait on an approver or their author: an item's, or a job method's. */
export async function getMethodRequestSummary(
  db: Kysely<KyselyDatabase>,
  scope: { type: "make"; itemId: string } | { type: "job"; id: string },
  companyId: string
): Promise<{ openCount: number }> {
  const count = await db
    .selectFrom("methodChangeRequest")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("companyId", "=", companyId)
    .where("status", "in", [...methodChangeRequestStatus.sets.authorOwns])
    .where((eb) =>
      scope.type === "make"
        ? eb.and([
            eb("itemId", "=", scope.itemId),
            eb("jobMakeMethodId", "is", null)
          ])
        : eb("jobMakeMethodId", "=", scope.id)
    )
    .executeTakeFirstOrThrow();
  return { openCount: Number(count.count) };
}

// ---------------------------------------------------------------------------
// Release requests: under an approval rule, making an item's Draft version
// Active is one request an approver decides (`approvalRequest`, documentType
// `methodRelease`, documentId the version). While it is Pending the Draft
// takes no commits (`methodNotEditable`).

/** The names of the people a release of the item waits on, by name. */
export async function methodReleaseApproverNames(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  companyId: string,
  itemId: string
): Promise<string[]> {
  const ids = await methodChangeApproverIds(client, companyId, itemId);
  if (ids.length === 0) return [];
  const users = await db
    .selectFrom("user")
    .select(["fullName", "email"])
    .where("id", "in", ids)
    .orderBy("fullName")
    .execute();
  return users.map((u) => u.fullName ?? u.email);
}

/** The version's Pending release request; null when none waits. */
export async function pendingMethodRelease(
  db: Kysely<KyselyDatabase>,
  makeMethodId: string,
  companyId: string
): Promise<{ id: string; requestedBy: string } | null> {
  const row = await db
    .selectFrom("approvalRequest")
    .select(["id", "requestedBy"])
    .where("documentType", "=", "methodRelease")
    .where("documentId", "=", makeMethodId)
    .where("companyId", "=", companyId)
    .where("status", "=", "Pending")
    .orderBy("requestedAt", "desc")
    .limit(1)
    .executeTakeFirst();
  return row ?? null;
}

/**
 * Of `makeMethodIds`, the versions waiting on their release, each with its
 * item's part number. One read for a write into several methods.
 */
export async function pendingMethodReleases(
  db: Kysely<KyselyDatabase>,
  makeMethodIds: readonly string[],
  companyId: string
): Promise<{ makeMethodId: string; readableId: string }[]> {
  if (makeMethodIds.length === 0) return [];
  const rows = await db
    .selectFrom("approvalRequest as r")
    .innerJoin("makeMethod as m", (join) =>
      join
        .onRef("m.id", "=", "r.documentId")
        .onRef("m.companyId", "=", "r.companyId")
    )
    .innerJoin("item as i", (join) =>
      join
        .onRef("i.id", "=", "m.itemId")
        .onRef("i.companyId", "=", "m.companyId")
    )
    .select(["m.id as makeMethodId", "i.readableIdWithRevision as readableId"])
    .distinct()
    .where("r.documentType", "=", "methodRelease")
    .where("r.status", "=", "Pending")
    .where("r.documentId", "in", [...makeMethodIds])
    .where("r.companyId", "=", companyId)
    .orderBy("m.id")
    .execute();
  return rows.map((row) => ({
    makeMethodId: row.makeMethodId,
    readableId: row.readableId ?? row.makeMethodId
  }));
}

/**
 * Refuse a release while change requests on the version are Open: it would
 * go out without them, and an Active version takes none. Call it under the
 * version's row lock, which a new request takes first.
 */
export async function requireNoOpenRequests(
  tx: Kysely<KyselyDatabase>,
  makeMethodId: string,
  companyId: string
) {
  const { count } = await tx
    .selectFrom("methodChangeRequest")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("companyId", "=", companyId)
    .where("makeMethodId", "=", makeMethodId)
    .where("status", "=", "Open")
    .executeTakeFirstOrThrow();
  const open = Number(count);
  if (open === 0) return;
  throw new RuleError({
    message:
      open === 1
        ? "1 change request is open on this version. Decide it before the release."
        : `${open} change requests are open on this version. Decide them before the release.`
  });
}

/**
 * Ask for a Draft version's release: write its release note and a Pending
 * request, under the version's row lock. A commit bumps the same row, so it
 * lands before the request or sees it and is refused.
 */
export async function insertMethodReleaseRequest(
  tx: Kysely<KyselyDatabase>,
  input: {
    makeMethodId: string;
    note: string;
    userId: string;
    companyId: string;
  }
): Promise<{ id: string }> {
  const { makeMethodId, companyId, userId } = input;
  const version = await tx
    .selectFrom("makeMethod")
    .select("status")
    .where("id", "=", makeMethodId)
    .where("companyId", "=", companyId)
    .forUpdate()
    .executeTakeFirst();
  if (!version) throw new NotFoundError({ message: "Method not found" });
  if (version.status !== "Draft") {
    throw new RuleError({ message: "Only a Draft version is released" });
  }
  if (await pendingMethodRelease(tx, makeMethodId, companyId)) {
    throw new ConflictError({
      message: "This version is already waiting for release approval"
    });
  }
  await requireNoOpenRequests(tx, makeMethodId, companyId);
  await setMethodReleaseNote(tx, input);
  return tx
    .insertInto("approvalRequest")
    .values({
      documentType: "methodRelease",
      documentId: makeMethodId,
      requestedBy: userId,
      companyId,
      createdBy: userId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
}

/** Write a Draft version's release note; a released version keeps the one it has. */
export async function setMethodReleaseNote(
  db: Kysely<KyselyDatabase>,
  input: {
    makeMethodId: string;
    note: string;
    userId: string;
    companyId: string;
  }
) {
  await db
    .updateTable("makeMethod")
    .set({
      releaseNote: input.note || null,
      updatedBy: input.userId,
      updatedAt: sql`now()`
    })
    .where("id", "=", input.makeMethodId)
    .where("companyId", "=", input.companyId)
    .where("status", "=", "Draft")
    .execute();
}

/**
 * Decide the version's Pending release request: Approved by the release
 * that activated it, Rejected or Cancelled (withdrawn) without one. Null
 * when none was Pending.
 */
export async function closeMethodRelease(
  db: Kysely<KyselyDatabase>,
  input: {
    makeMethodId: string;
    to: "Approved" | "Rejected" | "Cancelled";
    userId: string;
    notes?: string | null;
    companyId: string;
  }
): Promise<{ id: string; requestedBy: string } | null> {
  const decided = input.to !== "Cancelled";
  const row = await db
    .updateTable("approvalRequest")
    .set({
      status: input.to,
      ...(decided && {
        decisionBy: input.userId,
        decisionAt: sql`now()`,
        decisionNotes: input.notes || null
      }),
      updatedBy: input.userId,
      updatedAt: sql`now()`
    })
    .where("documentType", "=", "methodRelease")
    .where("documentId", "=", input.makeMethodId)
    .where("companyId", "=", input.companyId)
    .where("status", "in", approvalRequestStatus.from(input.to, ["Pending"]))
    .returning(["id", "requestedBy"])
    .executeTakeFirst();
  return row ?? null;
}

/**
 * What releasing a Draft version changes: each row from the item's Active
 * version to the Draft, paired by lineage. Empty when the item has no Active
 * version (the first release) or the Draft is not found.
 */
export async function methodReleaseChanges(
  db: Kysely<KyselyDatabase>,
  makeMethodId: string,
  companyId: string
): Promise<RevisionChange[]> {
  const draft = await db
    .selectFrom("makeMethod")
    .select("itemId")
    .where("id", "=", makeMethodId)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (!draft) return [];
  const active = await db
    .selectFrom("makeMethod as m")
    .leftJoin("methodVersionSnapshot as s", (join) =>
      join
        .onRef("s.makeMethodId", "=", "m.id")
        .onRef("s.companyId", "=", "m.companyId")
    )
    .select(["m.id", "s.snapshot"])
    .where("m.itemId", "=", draft.itemId)
    .where("m.companyId", "=", companyId)
    .where("m.status", "=", "Active")
    .where("m.id", "!=", makeMethodId)
    .orderBy("m.version", "desc")
    .executeTakeFirst();
  if (!active) return [];
  const [base, next] = await Promise.all([
    active.snapshot
      ? (active.snapshot as MethodSnapshot)
      : readMakeMethodSnapshot(db, active.id, companyId),
    readMakeMethodSnapshot(db, makeMethodId, companyId)
  ]);
  if (!base || !next) return [];
  return snapshotChanges(base, next);
}

export type MethodReleaseRequest = {
  id: string;
  makeMethodId: string;
  version: number;
  /** The label the version took, or will take when a Pending Draft is released. */
  versionLabel: string | null;
  /** How far a Pending Draft moves from the Active version; null once decided. */
  changeSize: MethodChangeSize | null;
  status: Database["public"]["Enums"]["approvalStatus"];
  requestedBy: string;
  requestedByName: string | null;
  requestedAt: string;
  note: string | null;
  decisionBy: string | null;
  decisionByName: string | null;
  decisionAt: string | null;
  decisionNotes: string | null;
};

/**
 * The release requests of an item's versions, newest first, or of one
 * version. A Pending request carries the label and size its release would
 * have (`previewVersionRelease`); a version has at most one Pending request.
 */
export async function getMethodReleaseRequests(
  db: Kysely<KyselyDatabase>,
  scope: { itemId: string } | { makeMethodId: string },
  companyId: string
): Promise<MethodReleaseRequest[]> {
  const rows = await db
    .selectFrom("approvalRequest as ar")
    .innerJoin("makeMethod as m", (join) =>
      join
        .onRef("m.id", "=", "ar.documentId")
        .onRef("m.companyId", "=", "ar.companyId")
    )
    .leftJoin("user as u", "u.id", "ar.requestedBy")
    .leftJoin("user as d", "d.id", "ar.decisionBy")
    .select([
      "ar.id",
      "m.id as makeMethodId",
      "m.version",
      "m.versionLabel",
      "m.status as methodStatus",
      "m.releaseNote",
      "ar.status",
      "ar.requestedBy",
      "u.fullName as requestedByName",
      "ar.requestedAt",
      "ar.decisionBy",
      "d.fullName as decisionByName",
      "ar.decisionAt",
      "ar.decisionNotes"
    ])
    .where("ar.documentType", "=", "methodRelease")
    .where("ar.companyId", "=", companyId)
    .$if("itemId" in scope, (q) =>
      q.where("m.itemId", "=", (scope as { itemId: string }).itemId)
    )
    .$if("makeMethodId" in scope, (q) =>
      q.where("m.id", "=", (scope as { makeMethodId: string }).makeMethodId)
    )
    .orderBy("ar.requestedAt", "desc")
    .orderBy("ar.id", "desc")
    .execute();
  // One Pending request per Draft version, and an item has few Drafts.
  const pendingDrafts = [
    ...new Set(
      rows
        .filter((r) => r.status === "Pending" && r.methodStatus === "Draft")
        .map((r) => r.makeMethodId)
    )
  ];
  const previews = new Map(
    await Promise.all(
      pendingDrafts.map(
        async (id) =>
          [id, await previewVersionRelease(db, id, companyId)] as const
      )
    )
  );
  return rows.map((row) => {
    const preview =
      row.status === "Pending" ? previews.get(row.makeMethodId) : null;
    return {
      id: row.id,
      makeMethodId: row.makeMethodId,
      version: Number(row.version),
      versionLabel: preview?.versionLabel ?? row.versionLabel,
      changeSize: preview?.changeSize ?? null,
      status: row.status,
      requestedBy: row.requestedBy,
      requestedByName: row.requestedByName ?? null,
      requestedAt: String(row.requestedAt),
      // The version keeps one note: its latest request's.
      note: row.releaseNote,
      decisionBy: row.decisionBy,
      decisionByName: row.decisionByName ?? null,
      decisionAt: row.decisionAt === null ? null : String(row.decisionAt),
      decisionNotes: row.decisionNotes
    };
  });
}

/** The open jobs a Draft's release leaves on the item's Active version; null when there is none. */
export async function draftJobImpact(
  db: Kysely<KyselyDatabase>,
  itemId: string,
  companyId: string
): Promise<{ openJobs: number; fromVersionLabel: string | null } | null> {
  const active = await db
    .selectFrom("makeMethod")
    .select(["id", "versionLabel"])
    .where("itemId", "=", itemId)
    .where("companyId", "=", companyId)
    .where("status", "=", "Active")
    .orderBy("version", "desc")
    .executeTakeFirst();
  if (!active) return null;
  return {
    openJobs: await countJobsOnVersion(db, companyId, active.id),
    fromVersionLabel: active.versionLabel
  };
}

/**
 * The open jobs made from a released version: each job not done or cancelled
 * (`jobStatus.sets.locked`) whose top-level method was copied from the
 * version's snapshot. 0 when the version has no snapshot.
 */
export async function countJobsOnVersion(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  makeMethodId: string
): Promise<number> {
  const { rows } = await sql<{ openJobs: number }>`
    SELECT count(DISTINCT jm."jobId")::int AS "openJobs"
    FROM "methodVersionSnapshot" s
    JOIN "jobMakeMethod" jm ON jm."sourceSnapshotId" = s.id
      AND jm."companyId" = s."companyId" AND jm."itemId" = s."itemId"
    JOIN job j ON j.id = jm."jobId" AND j."companyId" = jm."companyId"
    WHERE s."makeMethodId" = ${makeMethodId} AND s."companyId" = ${companyId}
      AND jm."parentMaterialId" IS NULL
      AND j.status::text <> ALL(${[...jobStatus.sets.locked]}::text[])
  `.execute(db);
  return Number(rows[0]?.openJobs ?? 0);
}

/**
 * Make a version Active: its release note, the activation (snapshot, label),
 * the Patch rollout, and the version's Pending release request marked
 * Approved. The caller checked who may release it.
 */
export async function releaseMethodVersion(
  ctx: ServiceContext,
  input: { id: string; releaseNote?: string; decisionNotes?: string }
) {
  const lock = await checkRevisionLocks(ctx.asSystem.supabase, ctx.company.id, [
    { kind: "makeMethod", id: input.id }
  ]);
  if (!lock.ok) return new RuleError({ message: lock.message });
  if (input.releaseNote !== undefined) {
    await setMethodReleaseNote(ctx.asSystem.pg, {
      makeMethodId: input.id,
      note: input.releaseNote,
      userId: ctx.auditUserId,
      companyId: ctx.company.id
    });
  }
  const activated = unwrap(
    ctx,
    await activateMethodVersion(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      payload(ctx, { id: input.id }).withUser().build()
    )
  );
  if (isServiceError(activated)) return activated;
  // The version is released: a request waiting on it is decided by it.
  const approvedRequest = await closeMethodRelease(ctx.asSystem.pg, {
    makeMethodId: input.id,
    to: "Approved",
    userId: ctx.auditUserId,
    notes: input.decisionNotes,
    companyId: ctx.company.id
  });
  if (approvedRequest) {
    await notifyMethodRelease(ctx, {
      event: NotificationEvent.ApprovalApproved,
      makeMethodId: input.id,
      userIds: [approvedRequest.requestedBy]
    });
  }
  const { release } = activated;
  // A Patch changes only words: the jobs made from the replaced version take it as they are.
  // The version is Active either way: a rollout that fails leaves the jobs for Roll Out to Jobs.
  let rollout = { upgraded: 0, needsReview: 0 };
  if (release?.changeSize === "Patch" && release.replaced) {
    const rolled = await Result.tryPromise({
      try: () =>
        rollOutPatchRelease(ctx.asSystem.pg, {
          makeMethodId: input.id,
          replacedVersion: release.replaced!.version,
          userId: ctx.auditUserId,
          companyId: ctx.company.id
        }),
      catch: (error) => error
    });
    if (rolled.isErr()) {
      logger.error("The rollout of a Patch release failed", {
        makeMethodId: input.id,
        companyId: ctx.company.id,
        error: rolled.error
      });
    } else {
      rollout = rolled.value;
    }
  }
  return withLockNotice(lock, { ...activated, rollout });
}

/** Tell people about a release request, after it is written. The link opens the version's method. */
export async function notifyMethodRelease(
  ctx: ServiceContext,
  input: {
    event:
      | NotificationEvent.ApprovalRequested
      | NotificationEvent.ApprovalApproved
      | NotificationEvent.ApprovalRejected;
    makeMethodId: string;
    userIds: readonly string[];
  }
) {
  const userIds = input.userIds.filter((id) => id !== ctx.auditUserId);
  if (userIds.length === 0) return;
  const notified = await Result.tryPromise({
    try: () =>
      trigger("notify", {
        event: input.event,
        companyId: ctx.company.id,
        documentId: input.makeMethodId,
        documentType: "methodRelease",
        recipient: { type: "users", userIds: [...userIds] },
        from: ctx.auditUserId
      }),
    catch: (error) => error
  });
  if (notified.isErr()) {
    logger.error("Failed to notify about a method release request", {
      companyId: ctx.company.id,
      makeMethodId: input.makeMethodId,
      error: notified.error
    });
  }
}
