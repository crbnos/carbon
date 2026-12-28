// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { anyOfRule } from "@carbon/api/permissions";
import { defineServiceFn } from "@carbon/api/service-fn.server";
import { paged, payload, run, unwrap } from "@carbon/api/service-tools.server";
import { Permissions } from "@carbon/database/access";
import { classify } from "@carbon/database/database-error";
import {
  changeOrderStatus,
  methodChangeRequestStatus
} from "@carbon/database/lifecycle";
import { Result } from "@carbon/database/postgrest";
import {
  activationRefusalMessage,
  getMethodPartsMissingPullFrom,
  getStrictBackflushSettings
} from "@carbon/database/strict-backflush";
import { approvalDecisionValidator } from "@carbon/ee/approvals";
import { canApproveMethodChanges } from "@carbon/ee/approvals.server";
import {
  cancelPendingApprovals,
  decideApprovalRequest,
  openApprovalRequests
} from "@carbon/ee/approvals/document.server";
import { onShapeDataValidator } from "@carbon/ee/onshape";
import {
  ConflictError,
  ForbiddenError,
  InternalError,
  isServiceError,
  NotFoundError,
  refusal,
  RuleError,
  ValidationError
} from "@carbon/errors";
import { trigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import { NotificationEvent } from "@carbon/notifications";
import { loadBuildable } from "@carbon/planning";
import { chunkArray, pluckUnique } from "@carbon/utils/arrays";
import { datetime } from "@carbon/utils/datetime";
import { getErrorMessage } from "@carbon/utils/errors";
import {
  inspectionSpecColumn,
  stepKeyColumn
} from "@carbon/utils/inspection-spec";
import { photoCapturesColumn } from "@carbon/utils/photo-captures";
import { z } from "zod";
import { flattenTree } from "~/components/TreeView";
import { signRecordFileUrl } from "~/modules/documents/documents.service";
import { replanAfterItemChange } from "~/modules/production/production.server";
import { isAssemblerServiceHealthy } from "~/modules/production/production.service";
import { getLocationPlanningTimeFenceDays } from "~/modules/production/production.utils";
import {
  booleanField,
  itemDescriptionNote,
  itemNameNote,
  methodType,
  newStepPartValidator,
  newStepSlideValidator,
  normalizeOperationSourceIds,
  optionalTiptapDoc,
  workInstructionInput,
  requiredTiptapDoc,
  slideAnnotationValidator,
  sourcingType
} from "~/modules/shared/shared.models";
import {
  customFieldValues,
  stepResultSpecFields
} from "~/modules/shared/shared.models";
import {
  getCompanyTimeZone,
  isActiveCompanyEmployee,
  refuseKeyWithout,
  refuseUnlessOwned
} from "~/modules/shared/shared.service";
import { invokePosting } from "~/modules/shared/shared.service";
import {
  withPartLinks,
  workInstructionFromText
} from "~/modules/shared/shared.service";
import {
  type BomOperation,
  calculateMadePartCosts,
  resolveOperationRates,
  type WorkCenterRate
} from "~/utils/bom";
import {
  cursorMatchesSorts,
  decodeCursor,
  encodeCursor,
  keysetKeys
} from "~/utils/cursor";
import {
  applyStorageAndShelfLifeRefines,
  changeNoticeChangeTypes,
  changeNoticePriority,
  changeNoticeStatusValidator,
  changeNoticeValidator,
  configurationParameterGroupValidator,
  configurationParameterValidator,
  deriveItemMethodUpdate,
  getMethodValidator,
  itemBulkUpdateValidator,
  itemManufacturingValidator,
  itemPageGate,
  itemPlanningValidator,
  itemReplenishmentSystems,
  itemSearchValidator,
  itemSupersessionValidator,
  itemTrackingTypes,
  makeMethodVersionValidator,
  methodCommitFieldsValidator,
  methodCommitPreviewValidator,
  methodCorrectionTriggerValidator,
  methodCorrectionValidator,
  partFields,
  predecessorSupersessionValidator,
  supplierPartPriceBreaksValidator,
  supplierPartValidator,
  toolFields,
  methodDraftValidator,
  methodRootValidator,
  methodChangeApproveValidator,
  methodChangeDecisionValidator,
  methodChangeRequestRootValidator,
  methodChangeRequestSubmitValidator,
  methodChangeResubmitValidator
} from "./items.models";
import * as service from "./items.service";
import { newMaterialIdentity } from "./items.service";
import * as utils from "./items.utils";

const logger = getLogger("erp", "change-orders");

// ── Item fields (the items tables' bulk actions and the properties panels) ──

/** The `custom-*` fields of a form, by field id (`setCustomFields`). */
const customFieldsInput = z
  .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
  .optional();

const itemIdsInput = z.array(z.string()).min(1);

/**
 * Change items' tracking type.
 *
 * @remarks
 * Writes `itemTrackingType` on every item. In the same statement the database
 * (`sync_item_tracking_type_change`) gives the new serial and batch flags to
 * the Draft and Planned jobs, and the Draft receipts, shipments and stock
 * transfers, that copied them. It refuses the change while an item has stock
 * the new type cannot use, or is on a released job that is not finished.
 *
 * @mcp
 */
export const setItemTrackingType = defineServiceFn({
  input: z.object({
    ids: itemIdsInput,
    itemTrackingType: z.enum(itemTrackingTypes)
  }),
  permission: service.itemRule("Edit", { id: "ids" }),

  async run(ctx, { ids, itemTrackingType }) {
    const update = await ctx.asCaller.supabase
      .from("item")
      .update({
        itemTrackingType,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .in("id", ids)
      .eq("companyId", ctx.company.id);
    if (update.error) {
      return new InternalError({
        message: "Failed to change the tracking type",
        cause: update.error
      });
    }
    return { ids };
  }
});

/**
 * Change items' name, description, manufacturer part number, unit of measure,
 * whether each is a kit of loose parts, or whether an operator may take a
 * scrapped one's replacement from the shelf.
 *
 * @remarks
 * A field left out is unchanged; every item gets the same value. A
 * `looseKit` item pulled into a job is scrapped by the parts inside it, not
 * whole (`getScrappableParts`).
 *
 * @mcp
 */
export const setItemFields = defineServiceFn({
  input: z.object({
    ids: itemIdsInput,
    name: z.string().optional().describe(itemNameNote),
    description: z.string().optional().describe(itemDescriptionNote),
    mpn: z.string().optional(),
    unitOfMeasureCode: z.string().optional(),
    looseKit: z
      .boolean()
      .optional()
      .describe(
        "A kit: a container of loose parts, such as a tote. The line feed shows it as a kit, and Scrap parts lists the parts inside it, wherever it is stored."
      ),
    operatorPicksScrapReplacement: z
      .boolean()
      .optional()
      .describe(
        "An operator who scraps this untracked part may take its replacement from the shelf (line-side stock such as kanban parts). Off: the scrapJobPart posting refuses Shelf and the water spider brings it."
      )
  }),
  permission: service.itemRule("Edit", { id: "ids" }),

  async run(ctx, { ids, ...fields }) {
    const update = await ctx.asCaller.supabase
      .from("item")
      .update({
        ...Object.fromEntries(
          Object.entries(fields).filter(([, value]) => value !== undefined)
        ),
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .in("id", ids)
      .eq("companyId", ctx.company.id);
    if (update.error) {
      return new InternalError({
        message: update.error.message,
        cause: update.error
      });
    }
    return { ids };
  }
});

/**
 * Change items' replenishment system, default method type or sourcing type.
 *
 * @remarks
 * Exactly one of the three per call. They are interlocked
 * (`deriveItemMethodUpdate`): a concrete replenishment system sets the default
 * method type, a concrete method type sets the replenishment system, and a
 * sourcing type sets the method type. The item columns and their copies on
 * the items' Draft method materials change in one transaction
 * (`updateItemMethodAndSourcing`); Active and Archived methods, and a Draft
 * waiting on its release, are left alone.
 *
 * @mcp
 */
export const setItemSourcing = defineServiceFn({
  input: z
    .object({
      ids: itemIdsInput,
      replenishmentSystem: z.enum(itemReplenishmentSystems).optional(),
      defaultMethodType: z.enum(methodType).optional(),
      sourcingType: z.enum(sourcingType).optional()
    })
    .refine(
      (input) =>
        [
          input.replenishmentSystem,
          input.defaultMethodType,
          input.sourcingType
        ].filter((value) => value !== undefined).length === 1,
      {
        message:
          "Set exactly one of replenishmentSystem, defaultMethodType or sourcingType"
      }
    ),
  permission: service.itemRule("Edit", { id: "ids" }),

  async run(
    ctx,
    { ids, replenishmentSystem, defaultMethodType, sourcingType }
  ) {
    const { itemUpdate, cascade } = replenishmentSystem
      ? deriveItemMethodUpdate("replenishmentSystem", replenishmentSystem)
      : defaultMethodType
        ? deriveItemMethodUpdate("defaultMethodType", defaultMethodType)
        : deriveItemMethodUpdate("sourcingType", sourcingType ?? "");
    const updated = await Result.tryPromise({
      try: () =>
        service.updateItemMethodAndSourcing(ctx.asSystem.pg, {
          itemIds: ids,
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          itemUpdate,
          cascade
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to update item", cause })
    });
    if (updated.isErr()) return updated.error;
    return { ids };
  }
});

/**
 * Activate or deactivate items.
 *
 * @remarks
 * Activating is refused while a change notice that created an item is not
 * released: release activates the revisions and parts a notice minted, and an
 * item switched on by hand would reach the pickers, MRP and job creation with
 * the notice's unapproved draft method. Deactivating is always allowed.
 *
 * @mcp
 */
export const setItemActive = defineServiceFn({
  input: z.object({ ids: itemIdsInput, active: z.boolean() }),
  permission: service.itemRule("Edit", { id: "ids" }),

  async run(ctx, { ids, active }) {
    const companyId = ctx.company.id;
    if (active) {
      const unreleased = await service.getUnreleasedChangeOrderItems(
        ctx.asSystem.supabase,
        { itemIds: ids, companyId }
      );
      if (unreleased.error)
        return new InternalError({ message: unreleased.error });
      if (unreleased.data.length > 0) {
        return new RuleError({
          message: `${service.unreleasedChangeOrderItemsMessage(
            unreleased.data
          )} Release the change notice to activate it.`
        });
      }
    }

    const update = await ctx.asCaller.supabase
      .from("item")
      .update({
        active,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .in("id", ids)
      .eq("companyId", companyId);
    if (update.error) {
      return new InternalError({
        message: update.error.message,
        cause: update.error
      });
    }
    return { ids };
  }
});

/**
 * Mark items taxable or not taxable.
 *
 * @remarks
 * A taxable item's sales and purchase lines take the tax code's rate; a line
 * for a non-taxable item charges no tax.
 *
 * @mcp
 */
export const setItemTaxable = defineServiceFn({
  input: z.object({ ids: itemIdsInput, taxable: z.boolean() }),
  permission: service.itemRule("Edit", { id: "ids" }),

  async run(ctx, { ids, taxable }) {
    const update = await service.updateItemTaxable(ctx.asCaller.supabase, {
      ids,
      taxable,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (update.error) {
      return new InternalError({
        message: update.error.message,
        cause: update.error
      });
    }
    return { ids };
  }
});

/**
 * Set items' item group (posting group).
 *
 * @remarks
 * The group lives on the item's cost row: it is updated where the item has
 * one, and a Standard cost row of zero is created where it has none. Null
 * clears the group.
 *
 * @mcp
 */
export const setItemPostingGroup = defineServiceFn({
  input: z.object({
    ids: itemIdsInput,
    itemPostingGroupId: z.string().nullable()
  }),
  permission: service.itemRule("Edit", { id: "ids" }),

  async run(ctx, { ids, itemPostingGroupId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const now = datetime.timestamp();

    const existing = await client
      .from("itemCost")
      .select("itemId")
      .in("itemId", ids)
      .eq("companyId", companyId);
    if (existing.error) {
      return new InternalError({
        message: existing.error.message,
        cause: existing.error
      });
    }
    const costed = new Set(existing.data.map((row) => row.itemId));
    const uncosted = ids.filter((id) => !costed.has(id));

    if (costed.size > 0) {
      const update = await client
        .from("itemCost")
        .update({ itemPostingGroupId, updatedBy: userId, updatedAt: now })
        .in("itemId", [...costed])
        .eq("companyId", companyId);
      if (update.error) {
        return new InternalError({
          message: update.error.message,
          cause: update.error
        });
      }
    }
    if (uncosted.length > 0) {
      const insert = await client.from("itemCost").insert(
        uncosted.map((itemId) => ({
          itemId,
          itemPostingGroupId,
          costingMethod: "Standard" as const,
          standardCost: 0,
          unitCost: 0,
          costIsAdjusted: false,
          companyId,
          createdBy: userId,
          updatedBy: userId,
          createdAt: now,
          updatedAt: now
        }))
      );
      if (insert.error) {
        return new InternalError({
          message: insert.error.message,
          cause: insert.error
        });
      }
    }
    return { ids };
  }
});

/**
 * Set one field on many items.
 *
 * @remarks
 * The items tables' Update and its background job. 100 items at a time, each
 * through the field's own operation (`setItemTrackingType`, `setItemSourcing`,
 * `setItemPostingGroup`), so the value is checked and the cascades run as for
 * one item. Ids that are not the company's items are skipped. A chunk commits
 * on its own: when one fails, the chunks before it stay applied.
 *
 * @returns `done` (items updated) and `skipped` (ids that are not the company's items).
 */
export const updateItems = defineServiceFn({
  input: z.object({ ids: itemIdsInput, change: itemBulkUpdateValidator }),
  permission: service.itemRule("Edit", { id: "ids" }),

  async run(ctx, { ids, change }) {
    const unique = [...new Set(ids)];
    let done = 0;
    for (const chunk of chunkArray(unique, 100)) {
      // The item group write inserts a cost row for each id, so keep only the
      // company's own items.
      const items = await ctx.asCaller.supabase
        .from("item")
        .select("id")
        .in("id", chunk)
        .eq("companyId", ctx.company.id);
      if (items.error) {
        return new InternalError({
          message: "Failed to read the items",
          cause: items.error
        });
      }
      const owned = items.data.map((item) => item.id);
      if (owned.length === 0) continue;

      const update =
        change.field === "itemTrackingType"
          ? await setItemTrackingType(ctx, {
              ids: owned,
              itemTrackingType: change.value
            })
          : change.field === "itemPostingGroupId"
            ? await setItemPostingGroup(ctx, {
                ids: owned,
                itemPostingGroupId: change.value || null
              })
            : await setItemSourcing(ctx, {
                ids: owned,
                [change.field]: change.value
              });
      if (update.isErr()) {
        return done > 0
          ? new InternalError({
              message: `Updated ${done} items, then the update failed: ${update.error.message}`,
              cause: update.error
            })
          : update.error;
      }
      done += owned.length;
    }
    return { done, skipped: unique.length - done };
  }
});

const renumberedTable = {
  Part: "part",
  Consumable: "consumable",
  Material: "material",
  Tool: "tool"
} as const;

/**
 * Change the readable id (part number) of a part, consumable, material or tool.
 *
 * @remarks
 * Every revision of the item takes the new id, and so does its type row
 * (`part`, `consumable`, `material`, `tool`), which is keyed by it. Refused
 * when the item is not of `type`.
 *
 * @mcp
 */
export const setItemReadableId = defineServiceFn({
  input: z.object({
    id: z.string(),
    type: z.enum(["Part", "Consumable", "Material", "Tool"]),
    readableId: z.string().min(1)
  }),
  permission: service.itemRule("Edit", { id: "id" }),

  async run(ctx, { id, type, readableId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const item = await client
      .from("item")
      .select("readableId")
      .eq("id", id)
      .eq("type", type)
      .eq("companyId", companyId)
      .maybeSingle();
    if (item.error) {
      return new InternalError({
        message: item.error.message,
        cause: item.error
      });
    }
    if (!item.data) {
      return new NotFoundError({
        message: `Item is not a ${type.toLowerCase()}`
      });
    }
    const current = item.data.readableId;

    const audit = {
      updatedBy: ctx.auditUserId,
      updatedAt: datetime.timestamp()
    };
    // The type row is keyed by the readable id, so both renames land or
    // neither does. The function's gate is the update policy of both tables.
    const renamed = await ctx.transaction(async (tx) => {
      await tx.asSystem.pg
        .updateTable("item")
        .set({ readableId, ...audit })
        .where("readableId", "=", current)
        .where("type", "=", type)
        .where("companyId", "=", companyId)
        .execute();
      await tx.asSystem.pg
        .updateTable(renumberedTable[type] as "part")
        .set({ id: readableId, ...audit })
        .where("id", "=", current)
        .where("companyId", "=", companyId)
        .execute();
    });
    if (renamed.isErr()) {
      return classify(renamed.error.cause)?.kind === "duplicate"
        ? new ConflictError({
            message: `A ${type.toLowerCase()} with this number already exists`
          })
        : renamed.error;
    }
    return { id, readableId };
  }
});

/**
 * Rename a service.
 *
 * @remarks
 * A service is identified by its name, so every revision's readable id and the
 * service row's id follow it (`updateServiceName`, one transaction). Refused
 * when the name is empty or another service already has it.
 *
 * @mcp
 */
export const renameService = defineServiceFn({
  input: z.object({
    itemId: z.string(),
    name: z.string().describe(itemNameNote)
  }),
  permission: Permissions.Parts.Services.Edit,

  async run(ctx, { itemId, name }) {
    const renaming = await Result.tryPromise({
      try: () =>
        service.updateServiceName(ctx.asSystem.pg, {
          itemId,
          name,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to update service name", cause })
    });
    if (renaming.isErr()) return renaming.error;
    const renamed = renaming.value;
    if (renamed.error) return new RuleError({ message: renamed.error.message });
    return renamed.data;
  }
});

/**
 * Change materials' substance, shape, type, finish, grade or dimension.
 *
 * @remarks
 * For each material among `ids` (its revisions count once), the change goes
 * through `updateMaterialProperties`: dependent properties reset, each value
 * must fit the substance and shape, and generated material ids are renamed.
 * Each material commits on its own, so every material is tried and every
 * refusal is named. A field left out is unchanged; null clears it.
 *
 * @mcp
 */
export const setMaterialProperties = defineServiceFn({
  input: z.object({
    ids: itemIdsInput,
    materialSubstanceId: z.string().nullable().optional(),
    materialFormId: z.string().nullable().optional(),
    materialTypeId: z.string().nullable().optional(),
    finishId: z.string().nullable().optional(),
    gradeId: z.string().nullable().optional(),
    dimensionId: z.string().nullable().optional()
  }),
  permission: Permissions.Parts.Materials.Edit,

  async run(ctx, { ids, ...properties }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const items = await client
      .from("item")
      .select("readableId")
      .in("id", ids)
      .eq("companyId", companyId);
    if (items.error) {
      return new InternalError({
        message: items.error.message,
        cause: items.error
      });
    }
    const materialIds = [...new Set(items.data.map((item) => item.readableId))];
    if (materialIds.length === 0) {
      return new NotFoundError({ message: "No materials found" });
    }

    const changes = Object.fromEntries(
      Object.entries(properties)
        .filter(([, value]) => value !== undefined)
        .map(([field, value]) => [field, value || null])
    );
    const failures: string[] = [];
    for (const materialId of materialIds) {
      const update = await service.updateMaterialProperties(
        client,
        ctx.asSystem.pg,
        {
          id: materialId,
          companyId,
          updatedBy: ctx.auditUserId,
          ...changes
        }
      );
      if (update.error) failures.push(`${materialId}: ${update.error.message}`);
    }
    if (failures.length > 0)
      return new RuleError({ message: failures.join("; ") });
    return { materialIds };
  }
});

// ── Part and tool details, manufacturing and planning ───────────────────────

const partInput = applyStorageAndShelfLifeRefines(
  partFields.extend({
    name: partFields.shape.name.describe(itemNameNote),
    description: partFields.shape.description.describe(itemDescriptionNote),
    customFields: customFieldsInput
  })
);

/**
 * Create a part, with its cost, batch size, storage unit and shelf life.
 *
 * @remarks
 * Writes the item and its part row, its item group and unit cost, batch size,
 * default storage unit and shelf life together (`insertTypedItem`): a refused
 * step creates nothing and leaves the number free. A number another item has
 * is a conflict. Returns the new item's id.
 *
 * @mcp
 */
export const createPart = defineServiceFn({
  input: partInput,
  permission: Permissions.Parts.Parts.Create,

  async run(ctx, part) {
    const created = unwrap(
      ctx,
      await service.insertTypedItem(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        "Part",
        payload(ctx, part).forCreate()
      )
    );
    if (isServiceError(created)) return created;
    return { id: created.id };
  }
});

/**
 * Save a part's details.
 *
 * @remarks
 * `id` is the item id or the part number. A full replace: an optional field
 * left out is cleared (`upsertPart`), including the default storage unit and
 * shelf life. It never changes whether the part is active: `setItemActive`
 * does. `looseKit` left out stays as stored.
 *
 * @mcp
 */
export const updatePart = defineServiceFn({
  input: partInput,
  permission: Permissions.Parts.Parts.Edit,

  async run(ctx, part) {
    const updated = await service.upsertPart(ctx.asCaller.supabase, {
      ...part,
      companyId: ctx.company.id,
      updatedBy: ctx.auditUserId
    });
    if (updated.error) {
      return new InternalError({
        message: "Failed to update part",
        cause: updated.error
      });
    }
    return { id: part.id };
  }
});

/**
 * Save a tool's details.
 *
 * @remarks
 * `id` is the item id or the tool number. A full replace: an optional field
 * left out is cleared (`upsertTool`). It never changes whether the tool is
 * active: `setItemActive` does.
 *
 * @mcp
 */
export const updateTool = defineServiceFn({
  input: applyStorageAndShelfLifeRefines(
    toolFields.extend({
      name: toolFields.shape.name.describe(itemNameNote),
      description: toolFields.shape.description.describe(itemDescriptionNote),
      customFields: customFieldsInput
    })
  ),
  permission: Permissions.Parts.Tools.Edit,

  async run(ctx, tool) {
    const updated = await service.upsertTool(ctx.asCaller.supabase, {
      ...tool,
      companyId: ctx.company.id,
      updatedBy: ctx.auditUserId
    });
    if (updated.error) {
      return new InternalError({
        message: "Failed to update tool",
        cause: updated.error
      });
    }
    return { id: tool.id };
  }
});

/**
 * Save an item's manufacturing settings, then re-plan it.
 *
 * @remarks
 * Batch size, scrap percentage, lead time and whether it must be configured.
 * MRP then re-plans the item, so the planning pages' suggestions follow the
 * new settings now rather than at the next scheduled run; a failed run does
 * not fail the save.
 *
 * @mcp
 */
export const updateItemManufacturing = defineServiceFn({
  input: itemManufacturingValidator.safeExtend({
    customFields: customFieldsInput
  }),
  permission: service.itemRule("Edit", { id: "itemId" }),

  async run(ctx, { customFields, ...manufacturing }) {
    const update = await service.upsertItemManufacturing(
      ctx.asCaller.supabase,
      {
        ...manufacturing,
        ...(customFields && { customFields }),
        updatedBy: ctx.auditUserId
      }
    );
    if (update.error) {
      return new InternalError({
        message: "Failed to update item manufacturing",
        cause: update.error
      });
    }
    await replanAfterItemChange(ctx, { itemId: manufacturing.itemId });
    return { itemId: manufacturing.itemId };
  }
});

/**
 * Save an item's planning settings at a location, then re-plan it.
 *
 * @remarks
 * The reordering policy and its sizing parameters, the planning horizon, the
 * planning time fence and the responsible employee. A full replace: an
 * optional field left out is cleared, except the planning time fence, which
 * keeps its stored value when left out (null inherits the location's fence,
 * 0 is no fence), as a location update keeps its own. The responsible
 * employee must be an active employee of the company. MRP then
 * re-plans the item, so the planning pages' suggestions follow the new
 * settings now; a failed run does not fail the save.
 *
 * @mcp
 */
export const updateItemPlanning = defineServiceFn({
  input: itemPlanningValidator.safeExtend({ customFields: customFieldsInput }),
  permission: service.itemRule("Edit", { id: "itemId" }),

  async run(ctx, { customFields, planningTimeFenceDays, ...planning }) {
    const client = ctx.asCaller.supabase;
    // The column references the global user table, so the database would
    // take a person from another company, or one since deactivated.
    if (
      planning.responsibleEmployee &&
      !(await isActiveCompanyEmployee(
        client,
        ctx.company.id,
        planning.responsibleEmployee
      ))
    ) {
      return new RuleError({ message: "Choose an employee of this company" });
    }

    const update = await service.upsertItemPlanning(client, {
      ...planning,
      // Left out (an API or MCP caller that never heard of the fence), the
      // stored fence stays: written as null it would undo an item's explicit 0.
      ...(planningTimeFenceDays !== undefined && { planningTimeFenceDays }),
      ...(customFields && { customFields }),
      updatedBy: ctx.auditUserId
    });
    if (update.error) {
      return new InternalError({
        message: "Failed to update item planning",
        cause: update.error
      });
    }
    await replanAfterItemChange(ctx, { itemId: planning.itemId });
    return { itemId: planning.itemId, locationId: planning.locationId };
  }
});

/**
 * Set or clear an item's supersession: the successor that replaces it and how
 * it is phased out.
 *
 * @remarks
 * Mode, successor, discontinuation and successor effectivity dates, and the
 * conversion factor (1 old = N new). No mode clears the supersession. With
 * `locationId`, also the minimum service-stock reserve at that location.
 * Refused (`rule`) when the successor would close a loop, or make a chain
 * longer than ten hops.
 *
 * @mcp destructive
 */
export const setItemSupersession = defineServiceFn({
  input: itemSupersessionValidator,
  permission: service.itemRule("Edit", { id: "itemId" }),

  async run(ctx, supersession) {
    const upsert = await service.upsertItemSupersession(ctx.asCaller.supabase, {
      ...supersession,
      companyId: ctx.company.id,
      createdBy: ctx.auditUserId,
      updatedBy: ctx.auditUserId
    });
    if (upsert.error) {
      return upsert.error.code === service.SUPERSESSION_CYCLE_CODE
        ? new RuleError({ message: upsert.error.message })
        : new InternalError({
            message: "Failed to update supersession",
            cause: upsert.error
          });
    }
    return { itemId: supersession.itemId };
  }
});

/**
 * Make another part a predecessor of this one: the other part is phased out
 * in favour of `itemId`.
 *
 * @remarks
 * The supersession is written on the predecessor, with `itemId` as its
 * successor. Refused when the predecessor is the part itself, is not one of
 * the company's parts, already has a different successor (change it from that
 * part's planning page), or would close a loop.
 *
 * @mcp
 */
export const addItemPredecessor = defineServiceFn({
  input: predecessorSupersessionValidator.safeExtend({ itemId: z.string() }),
  permission: service.itemRule("Edit", { id: "predecessorItemId" }),

  async run(ctx, { itemId, predecessorItemId, ...supersession }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    if (predecessorItemId === itemId) {
      return new RuleError({
        message: "A part cannot be its own predecessor"
      });
    }

    const [predecessor, existing] = await Promise.all([
      client
        .from("item")
        .select("id, readableIdWithRevision")
        .eq("id", predecessorItemId)
        .eq("companyId", companyId)
        .maybeSingle(),
      service.getItemSupersession(client, predecessorItemId, companyId)
    ]);
    if (!predecessor.data)
      return new NotFoundError({ message: "Part not found" });
    if (existing.error) {
      return new InternalError({
        message: "Failed to read the part's supersession",
        cause: existing.error
      });
    }
    if (
      existing.data?.successorItemId &&
      existing.data.successorItemId !== itemId
    ) {
      return new RuleError({
        message: `${predecessor.data.readableIdWithRevision ?? predecessorItemId} already has a successor (${existing.data.successor?.readableIdWithRevision ?? existing.data.successorItemId}). Change it from that part's planning page.`
      });
    }

    const upsert = await service.upsertItemSupersession(client, {
      ...supersession,
      itemId: predecessorItemId,
      successorItemId: itemId,
      companyId,
      createdBy: ctx.auditUserId,
      updatedBy: ctx.auditUserId
    });
    if (upsert.error) {
      return upsert.error.code === service.SUPERSESSION_CYCLE_CODE
        ? new RuleError({ message: upsert.error.message })
        : new InternalError({
            message: "Failed to add predecessor",
            cause: upsert.error
          });
    }
    return { itemId: predecessorItemId, successorItemId: itemId };
  }
});

// ── Supplier parts ──────────────────────────────────────────────────────────

const supplierPartInput = supplierPartValidator.omit({ id: true }).extend({
  priceBreaks: supplierPartPriceBreaksValidator.optional(),
  customFields: customFieldsInput
});

const supplierPartTaken =
  "This item already has a supplier part for this supplier";
/**
 * Add a supplier part to an item: what the supplier calls it, and what it
 * costs.
 *
 * @remarks
 * The supplier's part number, unit of measure and conversion factor, minimum
 * order quantity, order multiple, and the price per purchase unit in
 * `currencyCode` (the base currency when empty). One supplier part per item
 * and supplier (`conflict`). `priceBreaks` are saved as Manual Entry price
 * breaks; a failed price break write is logged and does not undo the
 * supplier part.
 *
 * @mcp
 */
export const createSupplierPart = defineServiceFn({
  input: supplierPartInput,
  permission: service.itemRule("Create", { id: "itemId" }),

  async run(ctx, { priceBreaks, customFields, ...supplierPart }) {
    const client = ctx.asCaller.supabase;
    const created = await service.upsertSupplierPart(client, {
      ...supplierPart,
      ...(customFields && { customFields }),
      companyId: ctx.company.id,
      createdBy: ctx.auditUserId
    });
    if (classify(created.error)?.kind === "duplicate") {
      return new ConflictError({ message: supplierPartTaken });
    }
    if (created.error) {
      return new InternalError({
        message: "Failed to create supplier part",
        cause: created.error
      });
    }
    const id = created.data.id;

    if (priceBreaks?.length) {
      const inserted = await client
        .from("supplierPartPrice")
        .insert(service.priceBreakRows(ctx, id, priceBreaks));
      if (inserted.error) {
        logger.error("Failed to save a new supplier part's price breaks", {
          companyId: ctx.company.id,
          supplierPartId: id,
          error: inserted.error
        });
      }
    }
    return { id };
  }
});

/**
 * Save a supplier part.
 *
 * @remarks
 * A full replace of the supplier part's fields. One supplier part per item and
 * supplier (`conflict`). With `priceBreaks`, the supplier part's price breaks
 * are replaced by them as Manual Entry breaks, in one transaction; without,
 * they are left as they are.
 *
 * @mcp
 */
export const updateSupplierPart = defineServiceFn({
  input: supplierPartInput.extend({ id: z.string() }),
  permission: service.itemRule("Edit", {
    id: "id",
    from: "supplierPart",
    path: [["itemId", "item"]]
  }),

  async run(ctx, { id, priceBreaks, customFields, ...supplierPart }) {
    const companyId = ctx.company.id;
    const updated = await service.upsertSupplierPart(ctx.asCaller.supabase, {
      ...supplierPart,
      ...(customFields && { customFields }),
      id,
      companyId,
      updatedBy: ctx.auditUserId
    });
    if (classify(updated.error)?.kind === "duplicate") {
      return new ConflictError({ message: supplierPartTaken });
    }
    if (updated.error) {
      return new InternalError({
        message: "Failed to update supplier part",
        cause: updated.error
      });
    }

    // The caller's update above proved the supplier part is the company's.
    if (priceBreaks) {
      const saved = await ctx.transaction(async (tx) => {
        await tx.asSystem.pg
          .deleteFrom("supplierPartPrice")
          .where("supplierPartId", "=", id)
          .where("companyId", "=", companyId)
          .execute();
        if (priceBreaks.length > 0) {
          await tx.asSystem.pg
            .insertInto("supplierPartPrice")
            .values(service.priceBreakRows(ctx, id, priceBreaks))
            .execute();
        }
      });
      if (saved.isErr()) return saved.error;
    }
    return { id };
  }
});

// ── Make methods ────────────────────────────────────────────────────────────
/**
 * Copy one make method onto another: Get Method and Save Method.
 *
 * @remarks
 * `sourceId` and `targetId` are items (their active method) or make method
 * versions (`make_` ids). The target's bill of materials, bill of process,
 * parameters, tools, steps and work instructions are replaced by the source's,
 * each as its flag says (get-method). Refused when the target's revision is
 * released and release control enforces it, or a change notice holds it; with
 * release control on warn the copy goes ahead and `notice` says why it would
 * have been held. Refused, as a commit is, when the version it writes into
 * is Active or Archived (make a new version) or a Draft waiting on its
 * release (withdraw the request first).
 *
 * @mcp destructive
 */
export const copyMethod = defineServiceFn({
  input: getMethodValidator,
  // Each id is an item or a make method: the rows are checked in `run`.
  permission: anyOfRule("item", "Edit"),

  async run(ctx, input) {
    const refused =
      (await ctx.check(
        service.itemOrMethodRule("Edit", "targetId", input.targetId),
        input
      )) ??
      (await ctx.check(
        service.itemOrMethodRule("View", "sourceId", input.sourceId),
        input
      ));
    if (refused) return refused;
    const companyId = ctx.company.id;
    const system = ctx.asSystem.supabase;
    // Copying overwrites the target's materials and operations.
    const lock = await service.checkRevisionLock(system, {
      kind: service.isMakeMethodId(input.targetId) ? "makeMethod" : "item",
      id: input.targetId,
      companyId
    });
    if (!lock.ok) return new RuleError({ message: lock.message });

    const args = { ...input, companyId, userId: ctx.auditUserId };
    const copied = await ctx.transaction(async (tx) => {
      const db = tx.asSystem.pg;
      // A target a commit could not change, the copy does not change either.
      const refusal = await service.methodCopyTargetRefusal(
        db,
        input.targetId,
        companyId
      );
      if (refusal) return new RuleError({ message: refusal });
      const copy =
        service.isMakeMethodId(input.sourceId) ||
        service.isMakeMethodId(input.targetId)
          ? await service.copyMakeMethod(system, db, args)
          : await service.copyItem(system, db, args);
      if (copy.error) {
        // The copy's own check under the version's lock refuses with why (an
        // Active version, a release or change notice waiting): say that.
        if (copy.error.category === "rule") return copy.error;
        return new InternalError({
          message: "Failed to copy method",
          cause: copy.error
        });
      }
      return {
        targetId: input.targetId,
        notice: lock.warn ? lock.message : undefined
      };
    });
    if (copied.isErr()) return copied.error;
    return copied.value;
  }
});

/**
 * Discard a Draft version of an item's make method.
 *
 * @remarks
 * Deletes the version with its operations, parts and saved changes. Refused
 * for a version that is not a Draft, for the item's only version, for a Draft
 * a change notice owns, and while a release request waits on it. Lines of
 * other methods that pull it as a sub-assembly are pointed at the item's
 * Active version. Answers the discarded `id` and `fallbackId`, the version
 * that stands in its place. Released versions and jobs already made are not
 * changed.
 *
 * @mcp destructive
 */
export const discardMethodVersion = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: service.itemRule("Edit", {
    id: "id",
    from: "makeMethod",
    path: [["itemId", "item"]]
  }),
  async run(ctx, { id }) {
    const lock = await service.checkRevisionLocks(
      ctx.asSystem.supabase,
      ctx.company.id,
      [{ kind: "makeMethod", id }]
    );
    if (!lock.ok) return new RuleError({ message: lock.message });
    return run(ctx, "discard-method-version", () =>
      service.discardMethodVersion(ctx.asSystem.pg, {
        makeMethodId: id,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      })
    );
  }
});

/**
 * Create a new Draft version of an item's make method, copied from one of its
 * versions.
 *
 * @remarks
 * The new version takes `copyFromId`'s header and, through get-method, its
 * whole bill of materials and process. `activeVersionId` must be `copyFromId`:
 * a Draft source, while no other version is Active, is released first (the
 * item's only version, when its successor is drafted), as Make Active
 * releases it: it takes its snapshot and version label (`released.release`),
 * and a release request waiting on it is approved (`released.approvedRequest`)
 * and its author told. When an approval rule covers the item, only an approver
 * of that rule may release it, signed in to the app; anyone else, an API or MCP
 * caller included, is refused and nothing is written. A source with an Open
 * change request is not released.
 * With strict backflush on, the release is refused while a pulled line has no
 * Pull From storage unit, as `methodVersionToActive` refuses it. A failed copy
 * leaves no new version behind and the source unreleased.
 *
 * An item has one draft at a time: a second is refused until the first is
 * released or discarded (`discardMethodVersion`). An Archived `copyFromId`
 * reverts to that version: its content comes back as the draft.
 *
 * @mcp
 */
export const createMethodVersion = defineServiceFn({
  input: makeMethodVersionValidator,
  permission: service.itemRule("Create", {
    id: "copyFromId",
    from: "makeMethod",
    path: [["itemId", "item"]]
  }),

  async run(ctx, input) {
    const { copyFromId, activeVersionId, version } = input;
    // Any other id could be another item's version, set Active beside its own.
    if (activeVersionId && activeVersionId !== copyFromId) {
      return new RuleError({
        message: "Only the version being copied can be set Active"
      });
    }
    if (activeVersionId) {
      const db = ctx.asSystem.pg;
      const { strict } = await getStrictBackflushSettings(db, ctx.company.id);
      if (strict) {
        const parts = await getMethodPartsMissingPullFrom(db, {
          makeMethodId: activeVersionId,
          companyId: ctx.company.id
        });
        if (parts.length > 0) {
          return new RuleError({ message: activationRefusalMessage(parts) });
        }
      }
    }

    const result = await service.createMakeMethodVersion(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      {
        copyFromId,
        version,
        activate: Boolean(activeVersionId),
        oneDraft: true,
        inPerson: ctx.inPerson,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      }
    );
    // Only an approver releases the source under a rule, and an item has one
    // draft at a time: those refusals are the caller's. The copy runs as the
    // system, so its refusal is ours.
    if (isServiceError(result.error)) {
      return result.error.category === "forbidden" ||
        result.error.category === "rule"
        ? result.error
        : new InternalError({
            message: "Failed to create new version",
            cause: result.error
          });
    }
    // `data` is set whenever `error` is not; the null is the union's, not a case.
    const created = unwrap(ctx, result);
    if (!created) {
      return new InternalError({ message: "Failed to create new version" });
    }
    if (isServiceError(created)) return created;
    const approved = created.released?.approvedRequest;
    if (approved) {
      await service.notifyMethodRelease(ctx, {
        event: NotificationEvent.ApprovalApproved,
        makeMethodId: copyFromId,
        userIds: [approved.requestedBy]
      });
    }
    return created;
  }
});

/**
 * Replace a make method's bill of materials with an Onshape assembly's.
 *
 * @remarks
 * The make method must be the company's. `rows` is the assembly's bill of
 * materials as the Onshape panel reads it; the sync server function creates
 * or updates the parts it names and rewrites the method's materials. The
 * method's item is then mapped to the Onshape document, version and element
 * (replacing its earlier mapping), stamped with the sync time.
 *
 * It writes nothing into a Draft a change notice holds, or into a released
 * (Production) revision when release control enforces it, as the Onshape
 * panel refuses them (`loadMethodWriteRefusals`): a refused method given is
 * a `rule` error and nothing is written; a refused sub-assembly keeps its
 * BOM and is listed in `skipped` as `<part number>: <reason>`.
 */
export const syncOnshapeMethod = defineServiceFn({
  input: z.object({
    makeMethodId: z.string().min(1),
    documentId: z.string(),
    versionId: z.string(),
    elementId: z.string(),
    rows: onShapeDataValidator
  }),
  permission: service.itemRule("Edit", {
    id: "makeMethodId",
    from: "makeMethod",
    path: [["itemId", "item"]]
  }),

  async run(ctx, input) {
    const companyId = ctx.company.id;
    const method = await ctx.asCaller.supabase
      .from("makeMethod")
      .select("itemId, companyId")
      .eq("id", input.makeMethodId)
      .maybeSingle();
    if (method.data?.companyId !== companyId) {
      return new NotFoundError({ message: "Invalid make method id" });
    }
    const { itemId } = method.data;

    const synced = await invokePosting(
      { db: ctx.asSystem.pg, companyId, userId: ctx.auditUserId },
      "sync",
      {
        type: "onshape",
        makeMethodId: input.makeMethodId,
        data: input.rows,
        createParts: !ctx.lacks(Permissions.Parts.Parts.Create)
      },
      service.syncMakeMethod
    );
    if (synced.error) {
      // Below 500 the sync refused, in words for the person.
      return synced.error.status < 500
        ? synced.error
        : new InternalError({
            message: "Failed to sync onshape data",
            cause: synced.error
          });
    }

    const cleared = await ctx.asSystem.supabase
      .from("externalIntegrationMapping")
      .delete()
      .eq("entityType", "item")
      .eq("entityId", itemId)
      .eq("integration", "onshape")
      .eq("companyId", companyId);
    const mapped = cleared.error
      ? cleared
      : await ctx.asCaller.supabase.from("externalIntegrationMapping").insert({
          entityType: "item",
          entityId: itemId,
          integration: "onshape",
          metadata: {
            documentId: input.documentId,
            versionId: input.versionId,
            elementId: input.elementId
          },
          lastSyncedAt: datetime.timestamp(),
          companyId
        });
    if (mapped.error) {
      // The bill of materials is synced; only the panel's link is stale.
      logger.error("Failed to map the item to its Onshape document", {
        companyId,
        itemId,
        error: mapped.error
      });
    }

    return { itemId, skipped: synced.data.skipped };
  }
});

/**
 * Delete an operation from a make method's bill of process.
 *
 * @remarks
 * Refused when the method's revision is released and release control enforces
 * it, or a change notice holds it; with release control on warn the delete
 * goes ahead and `notice` says why it would have been held.
 *
 * @mcp destructive
 */
export const deleteMethodOperation = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: service.itemRule("Full", { id: "id", from: "methodOperation" }),

  async run(ctx, { id }) {
    const result = await service.commitMethodRows(ctx, {
      type: "make",
      on: { entity: "operation", id },
      changes: [{ op: "delete", entity: "operation", id }],
      message: "Delete operation"
    });
    if (isServiceError(result)) return result;
    return { id, notice: result.warning };
  }
});

/**
 * Delete several operations of one make method's bill of process.
 *
 * @remarks
 * The bill of process's Delete Selected. Every operation must belong to the
 * same make method; the method's release lock is checked once, as
 * `deleteMethodOperation` checks it for one.
 */
export const deleteMethodOperations = defineServiceFn({
  input: z.object({ ids: z.array(z.string()).min(1) }),
  permission: service.itemRule("Full", { id: "ids", from: "methodOperation" }),

  async run(ctx, { ids }) {
    const result = await service.commitMethodRows(ctx, {
      type: "make",
      on: { entity: "operation", id: ids[0]! },
      changes: ids.map((id) => ({
        op: "delete" as const,
        entity: "operation" as const,
        id
      })),
      message: `Delete ${ids.length} operations`
    });
    if (isServiceError(result)) return result;
    return { ids, notice: result.warning };
  }
});

/**
 * Recalculate a made item's unit cost from its make method.
 *
 * @remarks
 * Rolls up the active make method (or the newest Draft) and every sub-method:
 * material costs, and each operation's setup, labor, machine and overhead at
 * its work center's rates (or the rates of the work centers that run its
 * process), spread over each item's batch size, as the bill of materials CSV
 * export does. Overwrites the item's unit cost with the result.
 *
 * @mcp
 */
export const recalculateItemCost = defineServiceFn({
  input: z.object({ itemId: z.string() }),
  permission: service.itemRule("Edit", { id: "itemId" }),

  async run(ctx, { itemId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const makeMethod = await client
      .from("activeMakeMethods")
      .select("id")
      .eq("itemId", itemId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (makeMethod.error || !makeMethod.data?.id) {
      return new NotFoundError({
        message: "No make method found for this item",
        cause: makeMethod.error
      });
    }

    const methodTree = await service.getMethodTree(client, makeMethod.data.id);
    if (methodTree.error) {
      return new InternalError({
        message: "Failed to load method tree",
        cause: methodTree.error
      });
    }
    const methods =
      methodTree.data.length > 0 ? flattenTree(methodTree.data[0]) : [];
    if (methods.length === 0) {
      return new NotFoundError({
        message: "No methods found in the method tree"
      });
    }

    const makeMethodIds = pluckUnique(methods, (m) => m.data.makeMethodId);
    const itemIds = pluckUnique(methods, (m) => m.data.itemId);
    const [methodOperations, workCentersResult, lotSizesResult] =
      await Promise.all([
        client
          .from("methodOperation")
          .select(
            "*, ...process(processName:name), ...workCenter(workCenterName:name, laborRate, machineRate, overheadRate)"
          )
          .in("makeMethodId", makeMethodIds)
          .eq("companyId", companyId)
          // Corrections are exceptional work, not part of the standard cost.
          .is("methodCorrectionId", null),
        client
          .from("workCenters")
          .select("id, active, laborRate, machineRate, overheadRate, processes")
          .eq("companyId", companyId),
        client
          .from("itemReplenishment")
          .select("itemId, lotSize")
          .in("itemId", itemIds)
      ]);

    const lotSizesByItemId = new Map(
      (lotSizesResult.data ?? []).map((r) => [r.itemId, r.lotSize ?? 1])
    );
    const workCenters: WorkCenterRate[] = (workCentersResult.data ?? []).map(
      (wc) => ({
        id: wc.id!,
        active: wc.active ?? false,
        laborRate: wc.laborRate,
        machineRate: wc.machineRate,
        overheadRate: wc.overheadRate,
        processes: wc.processes
      })
    );

    const bomOperationsByKey: Record<string, BomOperation[]> = {};
    for (const op of methodOperations.data ?? []) {
      const rates = resolveOperationRates(
        op.workCenterId,
        op.processId,
        op.laborRate,
        op.machineRate,
        op.overheadRate,
        workCenters
      );
      (bomOperationsByKey[op.makeMethodId] ??= []).push({
        operationType: op.operationType,
        setupTime: op.setupTime,
        setupUnit: op.setupUnit,
        laborTime: op.laborTime,
        laborUnit: op.laborUnit,
        machineTime: op.machineTime,
        machineUnit: op.machineUnit,
        operationUnitCost: op.operationUnitCost,
        operationMinimumCost: op.operationMinimumCost,
        ...rates
      } as BomOperation);
    }

    const computedCosts = calculateMadePartCosts(
      methods,
      bomOperationsByKey,
      (node) => node.data.materialMakeMethodId,
      lotSizesByItemId
    );
    // The top-level cost is the root node's.
    const unitCost = computedCosts.get(methods[0].id) ?? 0;

    const update = await client
      .from("itemCost")
      .update({ unitCost, updatedBy: ctx.auditUserId })
      .eq("itemId", itemId)
      .eq("companyId", companyId);
    if (update.error) {
      return new InternalError({
        message: "Failed to update item cost",
        cause: update.error
      });
    }
    return { itemId, unitCost };
  }
});

// ── Change notices ──────────────────────────────────────────────────────────

// Reason and description arrive as plain text; the columns are tiptap JSON, so
// non-empty text becomes a one-paragraph doc the detail page's editor can edit.
/**
 * Create a change notice, with the parts it changes.
 *
 * @remarks
 * The number comes from the change notice sequence unless `changeOrderId` is
 * given; the open date defaults to today in the company's timezone. Each of
 * `affectedItemIds` that is one of the company's parts is added as a Version
 * change (`addChangeNoticeAffectedItem`, which makes a bought part a Revision
 * and creates the notice's draft method). Anything that is not a part is
 * skipped. The notice stays when an item cannot be added: `warning` says so.
 *
 * @mcp
 */
export const createChangeNotice = defineServiceFn({
  input: changeNoticeValidator.omit({ id: true, type: true }).extend({
    openDate: z.string().optional(),
    reasonForChange: optionalTiptapDoc,
    description: optionalTiptapDoc,
    customFields: customFieldsInput
  }),
  permission: Permissions.Parts.ChangeNotices.Create,

  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const created = await service.insertChangeNotice(client, {
      changeNoticeId: input.changeOrderId || undefined,
      name: input.name,
      reasonForChange: input.reasonForChange,
      description: input.description,
      priority: input.priority,
      changeNoticeTypeId: input.changeOrderTypeId || undefined,
      nonConformanceId: input.nonConformanceId || undefined,
      openDate:
        input.openDate ||
        datetime.today(await getCompanyTimeZone(client, companyId)).toString(),
      dueDate: input.dueDate || undefined,
      assignee: input.assignee || undefined,
      companyId,
      createdBy: userId,
      customFields: input.customFields
    });
    if (created.error || !created.data) {
      return new InternalError({
        message: "Failed to create change notice",
        cause: created.error
      });
    }
    const id = created.data.id;

    // Change notices change parts only; the create modal opens from tool
    // pages too.
    const submitted = [...new Set(input.affectedItemIds ?? [])];
    const items = submitted.length
      ? await client
          .from("item")
          .select("id, type")
          .in("id", submitted)
          .eq("companyId", companyId)
      : null;
    const partIds = (items?.data ?? [])
      .filter((item) => item.type === "Part")
      .map((item) => item.id);

    let failed = !!items?.error;
    for (const itemId of partIds) {
      const added = await service.addChangeNoticeAffectedItem(
        client,
        ctx.asSystem.pg,
        {
          inPerson: ctx.inPerson,
          changeNoticeId: id,
          itemId,
          changeType: "Version",
          companyId,
          userId
        }
      );
      if (added.error) {
        logger.error("Failed to add an affected item to a new change notice", {
          companyId,
          changeNoticeId: id,
          itemId,
          error: added.error
        });
        failed = true;
      }
    }

    const warning = failed
      ? "Change notice created, but some items could not be added"
      : partIds.length < submitted.length
        ? "Change notice created. Change notices support Parts only, so non-Part items were skipped"
        : undefined;
    return { id, warning };
  }
});

/**
 * Create a change notice for one item.
 *
 * @remarks
 * Named "Change for" the item, opened today in the company's timezone, with
 * the item as its first affected item (`addChangeNoticeAffectedItem`, a
 * Version change unless `changeType` says otherwise; `revision` names a
 * Revision's new revision). The notice stays when the item cannot be added:
 * `warning` says so.
 *
 * @mcp
 */
export const createChangeNoticeForItem = defineServiceFn({
  input: z.object({
    itemId: z.string(),
    changeType: z.enum(changeNoticeChangeTypes).default("Version"),
    revision: z.string().optional()
  }),
  permission: Permissions.Parts.ChangeNotices.Create,

  async run(ctx, { itemId, changeType, revision }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const owned = await refuseUnlessOwned(ctx, "item", { id: itemId });
    if (owned) return owned;
    const minted = await service.changeNoticeNewItemGate(
      ctx.asCaller.supabase,
      {
        itemId,
        changeType,
        companyId
      }
    );
    if (minted.error) {
      return new InternalError({
        message: "Failed to read the change notice's item",
        cause: minted.error
      });
    }
    const minting = minted.data && ctx.lacks(minted.data);
    if (minting) return minting;

    const item = await service.getItem(client, itemId);
    const label =
      item.data?.readableIdWithRevision ?? item.data?.readableId ?? itemId;

    const created = await service.insertChangeNotice(client, {
      companyId,
      createdBy: userId,
      name: `Change for ${label}`,
      openDate: datetime
        .today(await getCompanyTimeZone(client, companyId))
        .toString()
    });
    if (created.error || !created.data) {
      return new InternalError({
        message: "Failed to create change notice",
        cause: created.error
      });
    }
    const id = created.data.id;

    const added = await service.addChangeNoticeAffectedItem(
      client,
      ctx.asSystem.pg,
      {
        inPerson: ctx.inPerson,
        changeNoticeId: id,
        itemId,
        changeType,
        revision,
        companyId,
        userId
      }
    );
    if (added.error) {
      logger.error("Failed to add the item to its new change notice", {
        companyId,
        changeNoticeId: id,
        itemId,
        error: added.error
      });
      return {
        id,
        warning: "Change notice created, but the item could not be added"
      };
    }
    return { id, warning: undefined };
  }
});

/**
 * Move a change notice to another stage.
 *
 * @remarks
 * `fromStatus` is the stage the caller saw: the move is a compare-and-swap on
 * it, and only the transitions `changeNoticeStatusTransitions` allows are
 * taken. With an approval rule, Engineering Complete → Implementation opens an
 * approval request and notifies the approvers instead of moving
 * (`approvalRequested`); approving it moves the notice. Implementation → Done
 * is the release (`applyChangeNotice`): it activates each affected item's
 * draft method, reveals new revisions and parts, and writes their
 * supersessions. When an approval rule covers a drafted method's item, the
 * notice's own approval is the release's: without it, only an approver of
 * that item's rule may release the notice, signed in to the app. A drafted
 * method with an Open change request is not released. Cancelling, or advancing past the gate after the rule was
 * turned off, withdraws a pending request. Entering Start, Implementation or
 * Done notifies the assignee and the action-task assignees.
 *
 * @mcp
 */
export const setChangeNoticeStatus = defineServiceFn({
  input: changeNoticeStatusValidator,
  permission: Permissions.Parts.ChangeNotices.Edit,

  async run(ctx, { id, fromStatus, status, assignee }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const isGatedAdvance =
      fromStatus === "Engineering Complete" && status === "Implementation";
    if (isGatedAdvance) {
      // A stale page must not open a request for a notice that has moved on.
      const current = await client
        .from("changeOrder")
        .select("status")
        .eq("id", id)
        .eq("companyId", companyId)
        .maybeSingle();
      if (current.data?.status !== fromStatus) {
        return new ConflictError({
          message: service.changeNoticeUpdatedElsewhere,
          cause: current.error
        });
      }

      const opened = await openApprovalRequests(ctx.asSystem.supabase, {
        documentType: "changeOrder",
        documentIds: [id],
        companyId,
        userId
      });
      if (opened.status === "opened" && opened.approverIds.length > 0) {
        const notified = await Result.tryPromise({
          try: () =>
            trigger("notify", {
              event: NotificationEvent.ApprovalRequested,
              companyId,
              documentId: id,
              documentType: "changeOrder",
              recipient: { type: "users", userIds: opened.approverIds },
              from: userId
            }),
          catch: (error) => error
        });
        if (notified.isErr()) {
          logger.error("Failed to notify change notice approvers", {
            companyId,
            changeNoticeId: id,
            error: notified.error
          });
        }
      }
      if (opened.status === "failed") {
        return new InternalError({
          message: "Failed to submit for approval"
        });
      }
      if (opened.status === "opened") {
        if (opened.requested.length === 0) {
          return new ConflictError({
            message: "This change notice is already waiting for approval"
          });
        }
        return { id, status: fromStatus, approvalRequested: true };
      }
    }

    if (status === "Done") {
      const applied = await service.applyChangeNotice(client, ctx.asSystem.pg, {
        changeNoticeId: id,
        userId,
        inPerson: ctx.inPerson,
        companyId
      });
      if (applied.error || !applied.data) {
        return service.changeNoticeRefusal(
          ctx,
          applied.error,
          "Failed to apply change notice"
        );
      }
    } else {
      const update = await service.updateChangeNoticeStatus(client, {
        id,
        companyId,
        fromStatus,
        toStatus: status,
        assignee,
        updatedBy: userId
      });
      if (update.error || !update.data) {
        return service.changeNoticeRefusal(
          ctx,
          update.error,
          "Failed to update change notice status"
        );
      }
    }

    if (status === "Cancelled" || isGatedAdvance) {
      const cancelled = await cancelPendingApprovals(ctx.asSystem.supabase, {
        documentType: "changeOrder",
        documentIds: [id],
        companyId,
        userId
      });
      if (cancelled.error) {
        logger.error("Failed to cancel change notice approval requests", {
          companyId,
          changeNoticeId: id,
          error: cancelled.error
        });
      }
    }

    if (changeOrderStatus.is("notifyOnEntry", status)) {
      await service.notifyChangeNoticeTransition({
        client,
        event: service.changeNoticeStageEvent[status],
        changeNoticeId: id,
        companyId,
        userId
      });
    }
    return { id, status, approvalRequested: false };
  }
});

/**
 * Approve or reject a change notice's pending approval request.
 *
 * @remarks
 * Approving moves the notice from Engineering Complete to Implementation, in
 * the decision's transaction, and notifies the notice's assignee and
 * action-task assignees as an advance would. Rejecting leaves the stage. The
 * requester is told either way, unless they decided it themselves. A notice
 * that drafts a method an approval rule covers is approved only by a person
 * signed in to the app: its approval is that method's release approval.
 *
 * @mcp
 */
export const decideChangeNoticeApproval = defineServiceFn({
  input: approvalDecisionValidator.extend({ changeNoticeId: z.string() }),
  permission: Permissions.Parts.ChangeNotices.Edit,

  async run(ctx, { changeNoticeId, approvalRequestId, decision, notes }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const owned = await refuseUnlessOwned(ctx, "changeOrder", {
      id: changeNoticeId
    });
    if (owned) return owned;
    if (decision === "Approved" && !ctx.inPerson) {
      const refused = await service.noticeApprovalRefusal(ctx, changeNoticeId);
      if (refused) return refused;
    }

    const result = await decideApprovalRequest(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      {
        documentType: "changeOrder",
        documentId: changeNoticeId,
        companyId,
        userId,
        approvalRequestId,
        decision,
        notes
      }
    );
    if (result.error) {
      return refusal(
        result.error.code === "not-found"
          ? "notFound"
          : result.error.code === "forbidden"
            ? "forbidden"
            : "internal",
        { message: result.error.message, cause: result.error }
      );
    }

    if (result.requestedBy !== userId) {
      const notified = await Result.tryPromise({
        try: () =>
          trigger("notify", {
            event:
              decision === "Approved"
                ? NotificationEvent.ApprovalApproved
                : NotificationEvent.ApprovalRejected,
            companyId,
            documentId: changeNoticeId,
            documentType: "changeOrder",
            recipient: { type: "user", userId: result.requestedBy },
            from: userId
          }),
        catch: (error) => error
      });
      if (notified.isErr()) {
        logger.error("Failed to notify the approval requester", {
          companyId,
          changeNoticeId,
          error: notified.error
        });
      }
    }

    if (decision === "Approved") {
      await service.notifyChangeNoticeTransition({
        client: ctx.asCaller.supabase,
        event: service.changeNoticeStageEvent.Implementation,
        changeNoticeId,
        companyId,
        userId
      });
    }
    return { changeNoticeId, decision };
  }
});
const makeMethodEditRule = service.itemRule("Edit", {
  id: "makeMethodId",
  from: "makeMethod",
  path: [["itemId", "item"]]
});

const makeMethodViewRule = service.itemRule("View", {
  id: "makeMethodId",
  from: "makeMethod",
  path: [["itemId", "item"]]
});

/**
 * Make a make method version the item's Active version.
 *
 * @remarks
 * Sets the version with `id` to Active and archives the item's other Active
 * versions. Bill of materials lines that pull another Active or Draft
 * version of the same item as a sub-assembly are pointed at this version.
 * Refused when the version's status cannot become Active, when the revision
 * is locked (with release control on warn, the call goes ahead and `notice`
 * says why), or, with strict backflush on, when a pulled line has no Pull
 * From storage unit. Refused while a change request on the version is Open.
 * When an approval rule covers the item's method changes, only an approver of
 * that rule, signed in to the app, may make a version active: an API or MCP
 * caller and anyone else asks for its release (`requestMethodRelease`). A
 * release request waiting on the version is approved by it.
 *
 * The version takes a label (`release.versionLabel`, such as 1.3.0): the
 * replaced version's label bumped by the largest change between the two
 * (`release.changeSize`: Patch, Minor or Major); the item's first release is
 * 1.0.0. After a Patch release, the open jobs made from the replaced version
 * that take it as it is are upgraded: `rollout` counts them, and the jobs
 * that need review and are left for Roll Out to Jobs.
 *
 * @param id - The make method version to activate (`make_…`).
 * @param releaseNote - What changed in the version and why; kept on the version
 *
 * @mcp
 */
export const activateMethodVersion = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    releaseNote: z.string().trim().max(2000).optional()
  }),
  permission: service.itemRule("Edit", {
    id: "id",
    from: "makeMethod",
    path: [["itemId", "item"]]
  }),
  async run(ctx, input) {
    // Under an approval rule, the approver decides what the floor builds.
    const covered = await service.methodReleaseRule(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      input.id,
      ctx.company.id
    );
    if (
      covered &&
      !(
        ctx.inPerson &&
        (await canApproveMethodChanges(
          ctx.asSystem.supabase,
          ctx.company.id,
          covered.scope.itemId,
          ctx.auditUserId
        ))
      )
    ) {
      return new ForbiddenError({
        message:
          "Only an approver of this item's changes, signed in to Carbon, can make a version active. Request its release instead."
      });
    }
    return service.releaseMethodVersion(ctx, {
      id: input.id,
      releaseNote: input.releaseNote
    });
  }
});

/**
 * Request the release of a Draft method version
 *
 * @remarks
 * Under an approval rule on the item, making a version Active waits on an
 * approver of that rule: this asks them, with `note` as the version's release
 * note. Until they decide, or you withdraw the request, the version takes no
 * changes. Refused for a version that is not a Draft, one already waiting,
 * one with an Open change request, and an item no rule covers: make the version Active instead.
 *
 * @param makeMethodId - The Draft make method version
 * @param note - What changed and why
 *
 * @mcp
 */
export const requestMethodRelease = defineServiceFn({
  input: z.object({
    makeMethodId: z.string().min(1),
    note: z
      .string()
      .trim()
      .min(1, { message: "Say what changed and why" })
      .max(2000)
  }),
  permission: makeMethodEditRule,
  async run(ctx, { makeMethodId, note }) {
    const companyId = ctx.company.id;
    const covered = await service.methodReleaseRule(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      makeMethodId,
      companyId
    );
    if (!covered) {
      return new RuleError({
        message: "This method needs no approval. Make it Active instead."
      });
    }
    const request = await service.inMethodRequestTransaction(ctx, (tx) =>
      service.insertMethodReleaseRequest(tx, {
        makeMethodId,
        note,
        userId: ctx.auditUserId,
        companyId
      })
    );
    if (isServiceError(request)) return request;
    await service.notifyMethodRelease(ctx, {
      event: NotificationEvent.ApprovalRequested,
      makeMethodId,
      userIds: await service.methodChangeApproverIds(
        ctx.asSystem.supabase,
        companyId,
        covered.scope.itemId
      )
    });
    return { requestId: request.id };
  }
});

/**
 * Withdraw a method version's release request
 *
 * @remarks
 * Cancels the version's waiting release request, so the version takes
 * changes again. The one who asked or an approver of the item withdraws it.
 * When no approval rule covers the item any more, no one can decide the
 * request: anyone who may edit the item's method withdraws it. The caller
 * must be able to see the item; an API key needs Edit on an item page.
 *
 * @param makeMethodId - The Draft make method version
 *
 * @mcp
 */
export const withdrawMethodRelease = defineServiceFn({
  input: z.object({ makeMethodId: z.string().min(1) }),
  // A write: who may withdraw is decided below, so the gate is membership
  // and the item's View rule is checked in the body.
  permission: "employee",
  async run(ctx, { makeMethodId }) {
    const keyRefused = refuseKeyWithout(
      ctx,
      service.methodRequestKeyGate("make")
    );
    if (keyRefused) return keyRefused;
    const hidden = await ctx.check(makeMethodViewRule, { makeMethodId });
    if (hidden) return hidden;
    const companyId = ctx.company.id;
    const pending = await service.pendingMethodRelease(
      ctx.asSystem.pg,
      makeMethodId,
      companyId
    );
    if (!pending) {
      return new NotFoundError({
        message: "This version has no release request waiting"
      });
    }
    if (pending.requestedBy !== ctx.auditUserId) {
      const covered = await service.methodReleaseRule(
        ctx.asSystem.supabase,
        ctx.asSystem.pg,
        makeMethodId,
        companyId
      );
      // With no rule left, no one can decide the request: an editor of the
      // method withdraws it, so the Draft takes changes again.
      const refused = covered
        ? !(await canApproveMethodChanges(
            ctx.asSystem.supabase,
            companyId,
            covered.scope.itemId,
            ctx.auditUserId
          ))
        : !!(await ctx.check(makeMethodEditRule, { makeMethodId }));
      if (refused) {
        return new ForbiddenError({
          message: covered
            ? "Only the one who asked or an approver withdraws a request"
            : "Only the one who asked or an editor of the method withdraws a request"
        });
      }
    }
    const closed = await service.closeMethodRelease(ctx.asSystem.pg, {
      makeMethodId,
      to: "Cancelled",
      userId: ctx.auditUserId,
      companyId
    });
    if (!closed) {
      return new ConflictError({
        message: "The release request was decided already"
      });
    }
    return {};
  }
});

/**
 * Approve or reject a method version's release
 *
 * @remarks
 * Only an approver of the rule on the item decides, and only a person in the
 * app approves: not published. Approved makes the version Active, as
 * `activateMethodVersion` does, and returns its result: `release` (label and
 * size) and `rollout`. Rejected leaves it a Draft that takes changes again;
 * `notes` tell the one who asked why.
 */
export const decideMethodRelease = defineServiceFn({
  input: z.object({
    makeMethodId: z.string().min(1),
    decision: z.enum(["Approved", "Rejected"]),
    notes: z.string().trim().max(2000).optional()
  }),
  permission: makeMethodEditRule,
  async run(ctx, { makeMethodId, decision, notes }) {
    const notInPerson =
      decision === "Approved" ? service.refuseUnlessInPerson(ctx) : null;
    if (notInPerson) return notInPerson;
    const companyId = ctx.company.id;
    const pending = await service.pendingMethodRelease(
      ctx.asSystem.pg,
      makeMethodId,
      companyId
    );
    if (!pending) {
      return new NotFoundError({
        message: "This version has no release request waiting"
      });
    }
    const covered = await service.methodReleaseRule(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      makeMethodId,
      companyId
    );
    if (
      !covered ||
      !(await canApproveMethodChanges(
        ctx.asSystem.supabase,
        companyId,
        covered.scope.itemId,
        ctx.auditUserId
      ))
    ) {
      return new ForbiddenError({
        message: "You do not approve changes to this item"
      });
    }
    if (decision === "Approved") {
      return service.releaseMethodVersion(ctx, {
        id: makeMethodId,
        decisionNotes: notes
      });
    }
    const rejected = await service.closeMethodRelease(ctx.asSystem.pg, {
      makeMethodId,
      to: "Rejected",
      userId: ctx.auditUserId,
      notes,
      companyId
    });
    if (!rejected) {
      return new ConflictError({
        message: "The release request was decided already"
      });
    }
    await service.notifyMethodRelease(ctx, {
      event: NotificationEvent.ApprovalRejected,
      makeMethodId,
      userIds: [rejected.requestedBy]
    });
    return {};
  }
});

/**
 * Get a method version's release
 *
 * @remarks
 * Whether the version's release needs approval, whether you approve it and
 * who does, the label and size a Draft's release would have, and `diff`:
 * each row the release changes from the item's Active version, as a
 * commit's history names it (empty for the item's first release, or a
 * version that is not a Draft). `requests` lists every release request on
 * the version, newest first, with who decided it; `request` is the latest
 * (null when none was made). `released` says who released a version and
 * when, its label, release note and the approver who approved its request
 * (null for a version never released). For a Draft, `jobImpact` counts the
 * open jobs made from the item's Active version, the version its release
 * replaces (null when the item has no Active version, or the version is not
 * a Draft).
 *
 * @param makeMethodId - The make method version
 *
 * @mcp read
 */
export const getMethodRelease = defineServiceFn({
  input: z.object({ makeMethodId: z.string().min(1) }),
  permission: makeMethodViewRule,
  async run(ctx, { makeMethodId }) {
    const companyId = ctx.company.id;
    const db = ctx.asSystem.pg;
    const version = await db
      .selectFrom("makeMethod as m")
      .leftJoin("methodVersionSnapshot as s", (join) =>
        join
          .onRef("s.makeMethodId", "=", "m.id")
          .onRef("s.companyId", "=", "m.companyId")
      )
      .leftJoin("user as u", "u.id", "s.createdBy")
      .select([
        "m.itemId",
        "m.status",
        "m.version",
        "m.versionLabel",
        "m.releaseNote",
        "s.createdAt as releasedAt",
        "s.createdBy as releasedBy",
        "u.fullName as releasedByName"
      ])
      .where("m.id", "=", makeMethodId)
      .where("m.companyId", "=", companyId)
      .executeTakeFirst();
    if (!version) return new NotFoundError({ message: "Method not found" });
    const draft = version.status === "Draft";
    const [requests, covered, preview, diff, jobImpact] = await Promise.all([
      service.getMethodReleaseRequests(db, { makeMethodId }, companyId),
      service.methodReleaseRule(
        ctx.asSystem.supabase,
        db,
        makeMethodId,
        companyId
      ),
      draft ? service.previewVersionRelease(db, makeMethodId, companyId) : null,
      draft ? service.methodReleaseChanges(db, makeMethodId, companyId) : [],
      draft ? service.draftJobImpact(db, version.itemId, companyId) : null
    ]);
    const [canApprove, approverNames] = covered
      ? await Promise.all([
          canApproveMethodChanges(
            ctx.asSystem.supabase,
            companyId,
            covered.scope.itemId,
            ctx.auditUserId
          ),
          service.methodReleaseApproverNames(
            ctx.asSystem.supabase,
            db,
            companyId,
            covered.scope.itemId
          )
        ])
      : ([false, []] as [boolean, string[]]);
    const releaseRequests = requests.map((request) => ({
      id: request.id,
      status: request.status,
      requestedBy: request.requestedBy,
      requestedByName: request.requestedByName,
      requestedAt: request.requestedAt,
      note: request.note,
      decisionBy: request.decisionBy,
      decisionByName: request.decisionByName,
      decisionAt: request.decisionAt,
      decisionNotes: request.decisionNotes
    }));
    const approved = releaseRequests.find((r) => r.status === "Approved");
    return {
      request: releaseRequests[0] ?? null,
      requests: releaseRequests,
      approval: { required: !!covered, canApprove, approverNames },
      versionLabel:
        preview?.versionLabel ??
        version.versionLabel ??
        `${Number(version.version)}.0.0`,
      changeSize: preview?.changeSize ?? null,
      diff,
      released:
        version.releasedAt !== null && version.releasedBy !== null
          ? {
              at: String(version.releasedAt),
              by: version.releasedBy,
              byName: version.releasedByName ?? null,
              versionLabel: version.versionLabel,
              note: version.releaseNote,
              approvedBy: approved?.decisionBy ?? null,
              approvedByName: approved?.decisionByName ?? null
            }
          : null,
      jobImpact
    };
  }
});

/**
 * Get an item's release requests
 *
 * @remarks
 * Every release request on the item's method versions, newest first: the
 * version, its label (the label a waiting Draft would take), the size of a
 * waiting Draft's change, the status, who asked and when, and the note.
 *
 * @param itemId - The item
 *
 * @mcp read
 */
export const getMethodReleaseRequests = defineServiceFn({
  input: z.object({ itemId: z.string().min(1) }),
  permission: service.itemRule("View", { id: "itemId" }),
  run: (ctx, { itemId }) =>
    service.getMethodReleaseRequests(
      ctx.asSystem.pg,
      { itemId },
      ctx.company.id
    )
});

/**
 * Create a new revision of an item, copied from a source item.
 *
 * @remarks
 * Inserts an item with the source's readable id and the new revision label,
 * copying its name, type, tracking, unit of measure, planning and purchasing
 * settings. It is active unless `active` is false. When the item is not Buy-
 * only, the source's make method is copied onto the revision; a failed copy
 * is logged and the revision stands. Needs Create on the page of the item's
 * type. Answers the new item's `id`.
 *
 * @param item - The source item's row: `id`, `readableId`, `type` and the
 *   fields the revision copies.
 * @param revision - The new revision label.
 * @param active - False creates the revision inactive. Default true.
 *
 * @mcp
 */
export const createRevision = defineServiceFn({
  input: z.looseObject({
    item: z.looseObject({
      companyId: z.string().nullable(),
      id: z.string(),
      name: z.string(),
      type: z.enum([
        "Part",
        "Service",
        "Material",
        "Tool",
        "Fixture",
        "Consumable"
      ]),
      modelUploadId: z.string().nullable(),
      description: z.string().nullable(),
      unitOfMeasureCode: z.string().nullable(),
      readableId: z.string(),
      defaultMethodType: z
        .enum(["Purchase to Order", "Pull from Inventory", "Make to Order"])
        .nullable(),
      itemTrackingType: z.enum([
        "Inventory",
        "Non-Inventory",
        "Serial",
        "Batch"
      ]),
      mpn: z.string().nullable(),
      replenishmentSystem: z.enum(["Buy", "Make", "Buy and Make"]),
      sourcingType: z.enum(["Specified", "Drop Ship", "Ship from Inventory"]),
      thumbnailPath: z.string().nullable(),
      looseKit: z.boolean().optional(),
      operatorPicksScrapReplacement: z.boolean().optional()
    }),
    revision: z.string(),
    active: z.boolean().optional()
  }),
  permission: anyOfRule("item", "Create"),
  async run(ctx, input) {
    // The source item sits inside `item`: its type is checked here.
    const refused = await ctx.check(service.itemRule("Create", { id: "id" }), {
      id: input.item.id
    });
    if (refused) return refused;
    return unwrap(
      ctx,
      await service.createRevision(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Delete a configuration parameter from an item.
 *
 * @remarks
 * Removes the parameter with `id`. Fails when no such parameter can be
 * deleted by the caller.
 *
 * @mcp destructive
 */
export const deleteConfigurationParameter = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: service.itemRule("Full", {
    id: "id",
    from: "configurationParameter",
    path: [["itemId", "item"]]
  }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteConfigurationParameter(
        ctx.asCaller.supabase,
        input.id
      )
    );
  }
});

/**
 * Delete the configuration rule for a field of an item.
 *
 * @remarks
 * Removes the rule of `field` on the item.
 *
 * @param field - The field the rule sets.
 *
 * @mcp destructive
 */
export const deleteConfigurationRule = defineServiceFn({
  input: z.looseObject({ field: z.string(), itemId: z.string() }),
  permission: service.itemRule("Full", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteConfigurationRule(
        ctx.asCaller.supabase,
        input.field,
        input.itemId
      )
    );
  }
});

/**
 * Delete a customer's part number mapping for an item.
 *
 * @remarks
 * Removes the mapping with `id`. Fails when no such mapping can be deleted
 * by the caller.
 *
 * @mcp destructive
 */
export const deleteItemCustomerPart = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: service.itemRule("Full", {
    id: "id",
    from: "customerPartToItem",
    path: [["itemId", "item"]]
  }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteItemCustomerPart(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Delete a supplier part of an item.
 *
 * @remarks
 * Removes the supplier part with `id`. Fails when no such supplier part can
 * be deleted by the caller.
 *
 * @mcp destructive
 */
export const deleteSupplierPart = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: service.itemRule("Full", {
    id: "id",
    from: "supplierPart",
    path: [["itemId", "item"]]
  }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSupplierPart(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Delete a configuration parameter group, keeping its parameters.
 *
 * @remarks
 * As the group's Delete menu item does: the group's parameters move to the
 * item's Ungrouped group, in the same transaction as the delete. The Ungrouped
 * group itself cannot be deleted.
 *
 * @mcp destructive
 */
export const deleteConfigurationParameterGroup = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: service.itemRule("Full", {
    id: "id",
    from: "configurationParameterGroup",
    path: [["itemId", "item"]]
  }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteConfigurationParameterGroup(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        { id: input.id, companyId: ctx.company.id }
      )
    );
  }
});

/**
 * Delete an item.
 *
 * @remarks
 * Removes the item with `id`, and any unused inspection plans made from its
 * model, in one transaction. Needs Delete on the page of the item's type.
 * Refused when the item has inventory history or tracked entities.
 *
 * @mcp destructive
 */
export const deleteItem = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: service.itemRule("Full", { id: "id" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteItem(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Delete an item posting group.
 *
 * @remarks
 * Removes the group with `id`. Fails when no such group can be deleted by
 * the caller, or the database refuses it.
 *
 * @mcp destructive
 */
export const deleteItemPostingGroup = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.ItemGroups.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteItemPostingGroup(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Delete a material dimension.
 *
 * @remarks
 * Removes the dimension with `id`. Fails when no such dimension can be
 * deleted by the caller, or the database refuses it.
 *
 * @mcp destructive
 */
export const deleteMaterialDimension = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.Dimensions.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteMaterialDimension(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Delete a material finish.
 *
 * @remarks
 * Removes the finish with `id`. Fails when no such finish can be deleted by
 * the caller, or the database refuses it.
 *
 * @mcp destructive
 */
export const deleteMaterialFinish = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.Finishes.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteMaterialFinish(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Delete a material form (shape).
 *
 * @remarks
 * Removes the form with `id`. Fails when no such form can be deleted by the
 * caller, or the database refuses it.
 *
 * @mcp destructive
 */
export const deleteMaterialForm = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.Shapes.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteMaterialForm(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Delete a material grade.
 *
 * @remarks
 * Removes the grade with `id`. Fails when no such grade can be deleted by
 * the caller, or the database refuses it.
 *
 * @mcp destructive
 */
export const deleteMaterialGrade = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.Grades.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteMaterialGrade(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Delete a material substance.
 *
 * @remarks
 * Removes the substance with `id`. Fails when no such substance can be
 * deleted by the caller, or the database refuses it.
 *
 * @mcp destructive
 */
export const deleteMaterialSubstance = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.Substances.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteMaterialSubstance(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Delete a material from a make method's bill of materials.
 *
 * @remarks
 * Refused when the method's revision is released and release control
 * enforces it, or a change notice holds it; with release control on warn the
 * call goes ahead and `notice` says why it would have been held.
 *
 * @mcp destructive
 */
export const deleteMethodMaterial = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: service.itemRule("Full", { id: "id", from: "methodMaterial" }),
  async run(ctx, { id }) {
    return service.commitItemMethodRows(
      ctx,
      {
        on: { entity: "material", id },
        changes: [{ op: "delete", entity: "material", id }],
        message: "Delete material"
      },
      () => [{ id }]
    );
  }
});

/**
 * Delete several materials of one make method's bill of material.
 *
 * @remarks
 * The bill of material's Delete Selected. Every material must belong to the
 * same make method; the method's release lock is checked once, as
 * `deleteMethodMaterial` checks it for one.
 */
export const deleteMethodMaterials = defineServiceFn({
  input: z.object({ ids: z.array(z.string()).min(1) }),
  permission: service.itemRule("Full", { id: "ids", from: "methodMaterial" }),

  async run(ctx, { ids }) {
    const result = await service.commitMethodRows(ctx, {
      type: "make",
      on: { entity: "material", id: ids[0]! },
      changes: ids.map((id) => ({
        op: "delete" as const,
        entity: "material" as const,
        id
      })),
      message: `Delete ${ids.length} materials`
    });
    if (isServiceError(result)) return result;
    return { ids, notice: result.warning };
  }
});

/**
 * Check that a method operation belongs to a Draft make method version.
 *
 * @remarks
 * Answers an error when the version is Active or Archived. Changes nothing.
 *
 * @param operationId - The method operation to check.
 *
 * @mcp
 */
export const assertMethodOperationIsDraft = defineServiceFn({
  input: z.looseObject({ operationId: z.string() }),
  permission: service.itemRule("Edit", {
    id: "operationId",
    from: "methodOperation"
  }),
  async run(ctx, input) {
    const draft = await Result.tryPromise({
      try: () =>
        service.assertMethodOperationIsDraft(
          ctx.asCaller.supabase,
          input.operationId
        ),
      catch: (error) => error
    });
    if (draft.isErr()) {
      return new RuleError({
        message: getErrorMessage(draft.error, "Failed to find method operation")
      });
    }
    return { operationId: input.operationId };
  }
});

/**
 * Delete a step from a method operation.
 *
 * @remarks
 * Only a Draft method version can change. Refused when the method's revision
 * is released and release control enforces it, or a change notice holds it;
 * with release control on warn the call goes ahead and `notice` says why it
 * would have been held.
 *
 * @mcp destructive
 */
export const deleteMethodOperationStep = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: service.itemRule("Full", {
    id: "id",
    from: "methodOperationStep"
  }),
  async run(ctx, { id }) {
    return service.commitItemMethodRows(
      ctx,
      {
        on: { entity: "step", id },
        changes: [{ op: "delete", entity: "step", id }],
        message: "Delete step"
      },
      () => [{ id }]
    );
  }
});

/**
 * Delete a slide from a method operation step.
 *
 * @remarks
 * Only a Draft method version can change.
 *
 * @mcp destructive
 */
export const deleteMethodOperationStepSlide = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: service.itemRule("Full", {
    id: "id",
    from: "methodOperationStepSlide"
  }),
  async run(ctx, { id }) {
    const result = await service.commitMethodRows(ctx, {
      type: "make",
      on: { entity: "slide", id },
      changes: [{ op: "delete", entity: "slide", id }],
      message: "Delete slide"
    });
    if (isServiceError(result)) return result;
    return [{ id }];
  }
});

/**
 * Delete a parameter from a method operation.
 *
 * @remarks
 * Refused when the method's revision is released and release control
 * enforces it, or a change notice holds it; with release control on warn the
 * call goes ahead and `notice` says why it would have been held.
 *
 * @mcp destructive
 */
export const deleteMethodOperationParameter = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: service.itemRule("Full", {
    id: "id",
    from: "methodOperationParameter"
  }),
  async run(ctx, { id }) {
    return service.commitItemMethodRows(
      ctx,
      {
        on: { entity: "parameter", id },
        changes: [{ op: "delete", entity: "parameter", id }],
        message: "Delete parameter"
      },
      () => [{ id }]
    );
  }
});

/**
 * Delete a tool from a method operation.
 *
 * @remarks
 * Refused when the method's revision is released and release control
 * enforces it, or a change notice holds it; with release control on warn the
 * call goes ahead and `notice` says why it would have been held.
 *
 * @mcp destructive
 */
export const deleteMethodOperationTool = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: service.itemRule("Full", {
    id: "id",
    from: "methodOperationTool"
  }),
  async run(ctx, { id }) {
    return service.commitItemMethodRows(
      ctx,
      {
        on: { entity: "tool", id },
        changes: [{ op: "delete", entity: "tool", id }],
        message: "Delete tool"
      },
      () => [{ id }]
    );
  }
});

/**
 * Delete a unit of measure.
 *
 * @remarks
 * Removes the unit with `id`. Fails when no such unit can be deleted by the
 * caller, or the database refuses it. Use getUnitOfMeasureUsage first to see
 * what still uses it.
 *
 * @mcp destructive
 */
export const deleteUnitOfMeasure = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.Units.Full,
  async run(ctx, input) {
    const deleted = await service.deleteUnitOfMeasure(ctx.db, input.id);
    // The tool has always answered with the deleted rows.
    return deleted.map((row) => [row]);
  }
});

/**
 * List an item's configuration parameters and their groups.
 *
 * @remarks
 * Answers `groups` and `parameters`.
 *
 * @mcp read
 */
export const getConfigurationParameters = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return await utils.getConfigurationParameters(
      ctx.asCaller.supabase,
      input.itemId,
      ctx.company.id
    );
  }
});

/**
 * List an item's configuration rules.
 *
 * @mcp read
 */
export const getConfigurationRules = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return await service.getConfigurationRules(
      ctx.asCaller.supabase,
      input.itemId,
      ctx.company.id
    );
  }
});

/**
 * Get a consumable's details by item id.
 *
 * @mcp read
 */
export const getConsumable = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: Permissions.Parts.Consumables.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getConsumable(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the company's consumables.
 *
 * @remarks
 * `search` matches the readable id, name, description, supplier ids and
 * manufacturer part number. `supplierId` keeps consumables with that
 * supplier.
 *
 * @mcp read
 */
export const getConsumables = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    supplierId: z.string().nullable().optional()
  }),
  permission: Permissions.Parts.Consumables.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getConsumables(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get an item's own row by id.
 *
 * @mcp read
 */
export const getItem = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(ctx, await service.getItem(ctx.asCaller.supabase, input.id));
  }
});

/**
 * Get an item's cost row, with its readable id.
 *
 * @mcp read
 */
export const getItemCost = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemCost(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id
      )
    );
  }
});

/**
 * List an item's cost ledger entries from the last year, newest first.
 *
 * @remarks
 * At most 500 entries.
 *
 * @mcp read
 */
export const getItemCostHistory = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemCostHistory(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a customer part mapping by id, with the customer's id and name.
 *
 * @mcp read
 */
export const getItemCustomerPart = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: service.itemRule("View", {
    id: "id",
    from: "customerPartToItem",
    path: [["itemId", "item"]]
  }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemCustomerPart(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * List the customer part mappings of an item, each with the customer's id and name.
 *
 * @mcp read
 */
export const getItemCustomerParts = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemCustomerParts(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id
      )
    );
  }
});

/**
 * List an item's weekly demand at a location for the given periods.
 *
 * @remarks
 * Answers the item's actual demand, forecasts, projections and planning for
 * the periods.
 *
 * @param periods - The weekly period ids, earliest first, from
 *   `shared_getPlanningPeriods` for the same location.
 *
 * @mcp read
 */
export const getItemDemand = defineServiceFn({
  input: z.looseObject({
    itemId: z.string(),
    locationId: z.string(),
    periods: z.array(z.string())
  }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemDemand(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List what feeds an item's demand forecast at a location for the given periods.
 *
 * @param periods - The weekly period ids, earliest first, from
 *   `shared_getPlanningPeriods` for the same location.
 *
 * @mcp read
 */
export const getDemandForecastSources = defineServiceFn({
  input: z.looseObject({
    itemId: z.string(),
    locationId: z.string(),
    periods: z.array(z.string())
  }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getDemandForecastSources(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the files on an item's Files tab.
 *
 * @mcp read
 */
export const getItemFiles = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return await service.getItemFiles(
      ctx.asCaller.supabase,
      input.itemId,
      ctx.company.id
    );
  }
});

/**
 * Get an item posting group by id.
 *
 * @mcp read
 */
export const getItemPostingGroup = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.ItemGroups.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemPostingGroup(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List the company's item posting groups.
 *
 * @remarks
 * `search` matches the name.
 *
 * @mcp read
 */
export const getItemPostingGroups = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Parts.ItemGroups.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getItemPostingGroups(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List every item posting group's id and name, sorted by name.
 *
 * @mcp read
 */
export const getItemPostingGroupsList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Parts.ItemGroups.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getItemPostingGroupsList(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * Get an item's manufacturing settings: batch size, scrap percentage, lead time.
 *
 * @remarks
 * Reads the item's replenishment row.
 *
 * @param id - The item's id.
 *
 * @mcp read
 */
export const getItemManufacturing = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: service.itemRule("View", { id: "id" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemManufacturing(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Get an item's planning settings at a location.
 *
 * @remarks
 * The item's planning row at the location, with
 * `locationPlanningTimeFenceDays`: the location's planning time fence, which
 * an item with no fence of its own inherits (null when it could not be read).
 *
 * @mcp read
 */
export const getItemPlanning = defineServiceFn({
  input: z.looseObject({ itemId: z.string(), locationId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    const [planning, location] = await Promise.all([
      service.getItemPlanning(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id,
        input.locationId
      ),
      getLocationPlanningTimeFenceDays(ctx.asCaller.supabase, {
        companyId: ctx.company.id,
        locationId: input.locationId
      })
    ]);
    const row = unwrap(ctx, planning);
    if (isServiceError(row) || !row) return row;
    // The location's fence only labels the item's empty field, so the row
    // is still answered without it.
    if (location.error) {
      logger.warning("Failed to read the location's planning time fence", {
        locationId: input.locationId,
        error: location.error
      });
    }
    return {
      ...row,
      locationPlanningTimeFenceDays:
        location.data?.planningTimeFenceDays ?? null
    };
  }
});

/**
 * Get an item's stock quantities at a location.
 *
 * @mcp read
 */
export const getItemQuantities = defineServiceFn({
  input: z.looseObject({ itemId: z.string(), locationId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemQuantities(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id,
        input.locationId
      )
    );
  }
});

/**
 * Get the on-hand quantity of every item at a location, as a map of item id to quantity.
 *
 * @remarks
 * Items with nothing on hand are left out. Pass `all` as `locationId` to
 * total every location.
 *
 * @mcp read
 */
export const getItemStockQuantitiesByLocation = defineServiceFn({
  input: z.looseObject({ locationId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemStockQuantitiesByLocation(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.locationId
      )
    );
  }
});

/**
 * Get an item's replenishment settings, including the preferred supplier.
 *
 * @mcp read
 */
export const getItemReplenishment = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemReplenishment(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get the supersession set on an item, with its successor's id, number and name.
 *
 * @remarks
 * Null when the item has none.
 *
 * @mcp read
 */
export const getItemSupersession = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemSupersession(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the supersession of each of the given items.
 *
 * @remarks
 * Each row has the mode, successor, effectivity date and conversion factor.
 * Items with no supersession are left out.
 *
 * @mcp read
 */
export const getItemSupersessionsForItems = defineServiceFn({
  input: z.looseObject({ itemIds: z.array(z.string()) }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemSupersessionsForItems(
        ctx.asCaller.supabase,
        payload(ctx, input.itemIds).build(),
        ctx.company.id
      )
    );
  }
});

/**
 * Follow an item's successors, one after another, up to five links.
 *
 * @remarks
 * Stops at an item with no successor, or when a loop is found.
 *
 * @mcp read
 */
export const getSupersessionChain = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return await service.getSupersessionChain(
      ctx.asCaller.supabase,
      input.itemId,
      ctx.company.id
    );
  }
});

/**
 * List an item's quantities at a location, by tracking id.
 *
 * @mcp read
 */
export const getItemStorageUnitQuantities = defineServiceFn({
  input: z.looseObject({ itemId: z.string(), locationId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await utils.getItemStorageUnitQuantities(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id,
        input.locationId
      )
    );
  }
});

/**
 * Get an item's sales settings: unit sale price and warranty months.
 *
 * @param id - The item's id.
 *
 * @mcp read
 */
export const getItemUnitSalePrice = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: service.itemRule("View", { id: "id" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemUnitSalePrice(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * List the records that use a material or consumable.
 *
 * @remarks
 * Answers the issues, job materials, bill of materials lines, purchase order
 * lines, receipts, quotes, sales order lines, shipments, supplier quotes,
 * inspections and job material usage that name it.
 *
 * @mcp read
 */
export const getMaterialUsedIn = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return await service.getMaterialUsedIn(
      ctx.asCaller.supabase,
      input.itemId,
      ctx.company.id
    );
  }
});

/**
 * List every make method version of an item.
 *
 * @remarks
 * A released version has its label (`versionLabel`, such as 1.3.0). A Draft
 * has `nextRelease`: the label and change size (Patch, Minor or Major) it
 * would take if it were made Active now.
 *
 * @mcp read
 */
export const getMakeMethods = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    const methods = unwrap(
      ctx,
      await service.getMakeMethods(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id
      )
    );
    if (isServiceError(methods)) return methods;
    // An item has a Draft or two: one read each.
    const drafts = methods.filter((method) => method.status === "Draft");
    const previews = await Promise.all(
      drafts.map((method) =>
        service.previewVersionRelease(
          ctx.asSystem.pg,
          method.id,
          ctx.company.id
        )
      )
    );
    const nextOf = new Map(drafts.map((d, i) => [d.id, previews[i] ?? null]));
    return methods.map((method) => ({
      ...method,
      nextRelease: nextOf.get(method.id) ?? null
    }));
  }
});

/**
 * Get a make method version by id.
 *
 * @mcp read
 */
export const getMakeMethodById = defineServiceFn({
  input: z.looseObject({ makeMethodId: z.string() }),
  permission: service.itemRule("View", {
    id: "makeMethodId",
    from: "makeMethod",
    path: [["itemId", "item"]]
  }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMakeMethodById(
        ctx.asCaller.supabase,
        input.makeMethodId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get whether a make method version takes changes
 *
 * @remarks
 * The rule a commit enforces, read for the method editor: `editable`, and
 * when not, `reason` (`status`, `releasePending`, `changeNoticeApproval`,
 * `changeNoticeLocked`, `changeNoticeUnreadable`, `revisionLock`) and
 * `message`. `warning` is set when release control only warns.
 * `changeNotice` is the notice that owns the Draft (id, readable id,
 * status), locked or not, else null. Read without the commit's locks: the
 * commit decides.
 *
 * @param makeMethodId - The make method version
 *
 * @mcp read
 */
export const getMethodEditability = defineServiceFn({
  input: z.object({ makeMethodId: z.string() }),
  permission: service.itemRule("View", {
    id: "makeMethodId",
    from: "makeMethod",
    path: [["itemId", "item"]]
  }),
  async run(ctx, { makeMethodId }) {
    const editability = await service.getMakeMethodEditability(
      ctx.asSystem.pg,
      makeMethodId,
      ctx.company.id
    );
    if (!editability) {
      return new NotFoundError({ message: "Method not found" });
    }
    return editability;
  }
});

/**
 * Get a material's details by item id.
 *
 * @mcp read
 */
export const getMaterial = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: Permissions.Parts.Materials.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMaterial(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the company's materials.
 *
 * @remarks
 * `search` matches the readable id, name, description, supplier ids and
 * manufacturer part number. `supplierId` keeps materials with that supplier.
 *
 * @mcp read
 */
export const getMaterials = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    supplierId: z.string().nullable().optional()
  }),
  permission: Permissions.Parts.Materials.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getMaterials(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a material dimension by id.
 *
 * @mcp read
 */
export const getMaterialDimension = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.Dimensions.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMaterialDimension(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List material dimensions, metric or imperial.
 *
 * @remarks
 * Includes the built-in dimensions. `search` matches the name, form name and
 * id.
 *
 * @param isMetric - True for metric dimensions, false for imperial.
 *
 * @mcp read
 */
export const getMaterialDimensions = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    isMetric: z.boolean()
  }),
  permission: Permissions.Parts.Dimensions.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getMaterialDimensions(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the dimensions of a material form, metric or imperial.
 *
 * @remarks
 * Includes the built-in dimensions.
 *
 * @param isMetric - True for metric dimensions, false for imperial.
 *
 * @mcp read
 */
export const getMaterialDimensionList = defineServiceFn({
  input: z.looseObject({ materialFormId: z.string(), isMetric: z.boolean() }),
  permission: Permissions.Parts.Dimensions.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMaterialDimensionList(
        ctx.asCaller.supabase,
        input.materialFormId,
        input.isMetric,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a material finish by id.
 *
 * @mcp read
 */
export const getMaterialFinish = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.Finishes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMaterialFinish(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List material finishes, each with its substance name.
 *
 * @remarks
 * Includes the built-in finishes. `search` matches the name, substance name
 * and id.
 *
 * @mcp read
 */
export const getMaterialFinishes = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Parts.Finishes.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getMaterialFinishes(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the finishes of a material substance.
 *
 * @remarks
 * Includes the built-in finishes.
 *
 * @mcp read
 */
export const getMaterialFinishList = defineServiceFn({
  input: z.looseObject({ materialSubstanceId: z.string() }),
  permission: Permissions.Parts.Finishes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMaterialFinishList(
        ctx.asCaller.supabase,
        input.materialSubstanceId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a material form (shape) by id.
 *
 * @mcp read
 */
export const getMaterialForm = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.Shapes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMaterialForm(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List material forms (shapes).
 *
 * @remarks
 * Includes the built-in forms. `search` matches the name.
 *
 * @mcp read
 */
export const getMaterialForms = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Parts.Shapes.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getMaterialForms(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List every material form's id, name and code, sorted by name.
 *
 * @remarks
 * Includes the built-in forms.
 *
 * @mcp read
 */
export const getMaterialFormsList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Parts.Shapes.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getMaterialFormsList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List material grades, each with its substance name.
 *
 * @remarks
 * Includes the built-in grades. `search` matches the name, substance name
 * and id.
 *
 * @mcp read
 */
export const getMaterialGrades = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Parts.Grades.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getMaterialGrades(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a material grade by id.
 *
 * @mcp read
 */
export const getMaterialGrade = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.Grades.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMaterialGrade(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List the grades of a material substance.
 *
 * @remarks
 * Includes the built-in grades.
 *
 * @mcp read
 */
export const getMaterialGradeList = defineServiceFn({
  input: z.looseObject({ materialSubstanceId: z.string() }),
  permission: Permissions.Parts.Grades.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMaterialGradeList(
        ctx.asCaller.supabase,
        input.materialSubstanceId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a material substance by id.
 *
 * @mcp read
 */
export const getMaterialSubstance = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.Substances.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMaterialSubstance(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List material substances.
 *
 * @remarks
 * Includes the built-in substances. `search` matches the name.
 *
 * @mcp read
 */
export const getMaterialSubstances = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Parts.Substances.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getMaterialSubstances(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List every material substance's id, name and code, sorted by name.
 *
 * @remarks
 * Includes the built-in substances.
 *
 * @mcp read
 */
export const getMaterialSubstancesList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Parts.Substances.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getMaterialSubstancesList(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * Search items by ID or name
 *
 * @remarks
 * The company's active items whose ID or name holds `q`, ordered by ID, one
 * page at a time: pass the returned `next` as `after` for the next page; it
 * is null on the last page. Only items of the types you may view are listed.
 *
 * @param q - Text to find in the item's ID or name. Empty: every item.
 * @param types - Only items of these types. Empty: every type.
 * @param limit - Items per page, from 1 to 50. Default 20.
 * @param after - The `next` of the page before.
 * @param changeNoticeId - A change notice whose Draft the item is picked for:
 *   its affected items are listed even while inactive, as a new part is
 *   until the notice is released.
 *
 * @mcp read
 */
export const searchItems = defineServiceFn({
  input: itemSearchValidator,
  permission: anyOfRule("item", "View"),
  async run(ctx, { after, ...search }) {
    const cursor = decodeCursor(after ?? null);
    if (
      after &&
      !(cursor && cursorMatchesSorts(cursor, service.ITEM_SEARCH_ORDER))
    ) {
      return new ValidationError({
        message: "`after` must be the `next` of a page this search returned"
      });
    }
    const result = await service.searchItems(
      ctx.asCaller.supabase,
      ctx.company.id,
      { ...search, after: cursor }
    );
    if (result.error) {
      return new InternalError({
        message: "Failed to search items",
        cause: result.error
      });
    }
    const data = result.data.slice(0, search.limit);
    const last = data.at(-1);
    return {
      data,
      next:
        last && result.data.length > search.limit
          ? encodeCursor({
              values: [last.readableIdWithRevision],
              id: last.id,
              keys: keysetKeys(service.ITEM_SEARCH_ORDER)
            })
          : null
    };
  }
});

/**
 * List bill of materials lines across the company's make methods.
 *
 * @remarks
 * Each line carries its item and the item its make method belongs to.
 * Correction materials are left out.
 *
 * @mcp read
 */
export const getMethodMaterials = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: anyOfRule("item", "View"),
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getMethodMaterials(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the bill of materials lines of one make method, in order.
 *
 * @remarks
 * Each line carries its item's tracking and sourcing and the steps it is
 * linked to. Correction materials are left out.
 *
 * @mcp read
 */
export const getMethodMaterialsByMakeMethod = defineServiceFn({
  input: z.looseObject({ makeMethodId: z.string() }),
  permission: service.itemRule("View", {
    id: "makeMethodId",
    from: "makeMethod"
  }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMethodMaterialsByMakeMethod(
        ctx.asCaller.supabase,
        input.makeMethodId
      )
    );
  }
});

/**
 * List bill of process operations across the company's make methods.
 *
 * @remarks
 * Each operation carries the item its make method belongs to. Correction
 * operations are left out.
 *
 * @mcp read
 */
export const getMethodOperations = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: anyOfRule("item", "View"),
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getMethodOperations(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List a make method's operations in order, with tools, parameters, steps and slides.
 *
 * @remarks
 * Correction operations are left out.
 *
 * @mcp read
 */
export const getMethodOperationsByMakeMethodId = defineServiceFn({
  input: z.looseObject({ makeMethodId: z.string() }),
  permission: service.itemRule("View", {
    id: "makeMethodId",
    from: "makeMethod"
  }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMethodOperationsByMakeMethodId(
        ctx.asCaller.supabase,
        input.makeMethodId
      )
    );
  }
});

/**
 * Get a make method's bill of materials as a tree.
 *
 * @remarks
 * Sub-assemblies appear as children.
 *
 * @mcp read
 */
export const getMethodTree = defineServiceFn({
  input: z.looseObject({ makeMethodId: z.string() }),
  permission: service.itemRule("View", {
    id: "makeMethodId",
    from: "makeMethod"
  }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMethodTree(ctx.asCaller.supabase, input.makeMethodId)
    );
  }
});

/**
 * Get the attributes costing needs for each of the given items.
 *
 * @remarks
 * Per item: the readable id, revision, tracking type, replenishment system,
 * item posting group name, lot size and lead time.
 *
 * @mcp read
 */
export const getBomItemAttributes = defineServiceFn({
  input: z.looseObject({ itemIds: z.array(z.string()) }),
  permission: anyOfRule("item", "View"),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getBomItemAttributes(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input.itemIds).build()
      )
    );
  }
});

/**
 * List the open job materials still to be issued for an item at a location.
 *
 * @remarks
 * Each line has the quantity to issue, the job, and its due date.
 *
 * @mcp read
 */
export const getOpenJobMaterials = defineServiceFn({
  input: z.looseObject({ itemId: z.string(), locationId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getOpenJobMaterials(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the open production orders for an item at a location.
 *
 * @remarks
 * Each has the quantity, the due date and the document it comes from.
 *
 * @mcp read
 */
export const getOpenProductionOrders = defineServiceFn({
  input: z.looseObject({ itemId: z.string(), locationId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getOpenProductionOrders(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the open purchase order lines for an item at a location.
 *
 * @remarks
 * Each has the quantity, the promised, due and order dates, and the lead
 * time.
 *
 * @mcp read
 */
export const getOpenPurchaseOrderLines = defineServiceFn({
  input: z.looseObject({ itemId: z.string(), locationId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getOpenPurchaseOrderLines(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the open sales order lines for an item at a location.
 *
 * @remarks
 * Each has the quantity still to send and the promised date.
 *
 * @mcp read
 */
export const getOpenSalesOrderLines = defineServiceFn({
  input: z.looseObject({ itemId: z.string(), locationId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getOpenSalesOrderLines(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a part's details by item id.
 *
 * @mcp read
 */
export const getPart = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: Permissions.Parts.Parts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPart(ctx.asCaller.supabase, input.itemId, ctx.company.id)
    );
  }
});

/**
 * List the company's parts.
 *
 * @remarks
 * `search` matches the readable id, name, description, supplier ids and
 * manufacturer part number. `supplierId` keeps parts with that supplier.
 *
 * @mcp read
 */
export const getParts = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    supplierId: z.string().nullable().optional()
  }),
  permission: Permissions.Parts.Parts.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getParts(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List every distinct manufacturer part number in use, sorted.
 *
 * @mcp read
 */
export const getItemMpnsList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: anyOfRule("item", "View"),
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getItemMpnsList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List every active part's id, name and readable id with revision, sorted by name.
 *
 * @mcp read
 */
export const getPartsList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Parts.Parts.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getPartsList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List the records that use a part, tool or service.
 *
 * @remarks
 * Answers the records that name it, such as issues, job materials, bill of
 * materials lines, order lines, receipts and shipments.
 *
 * @mcp read
 */
export const getPartUsedIn = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return await service.getPartUsedIn(
      ctx.asCaller.supabase,
      input.itemId,
      ctx.company.id
    );
  }
});

/**
 * Get an item's pick method at a location.
 *
 * @remarks
 * Null when there is none.
 *
 * @mcp read
 */
export const getPickMethod = defineServiceFn({
  input: z.looseObject({ itemId: z.string(), locationId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPickMethod(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id,
        input.locationId
      )
    );
  }
});

/**
 * List an item's pick methods, one per location.
 *
 * @mcp read
 */
export const getPickMethods = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPickMethods(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the company's services.
 *
 * @remarks
 * `search` matches the readable id, name, description and supplier ids.
 * `group` and `supplierId` narrow the list.
 *
 * @mcp read
 */
export const getServices = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    group: z.string().nullable().optional(),
    supplierId: z.string().nullable().optional()
  }),
  permission: Permissions.Parts.Services.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getServices(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a service's details by item id.
 *
 * @mcp read
 */
export const getService = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: Permissions.Parts.Services.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getService(
        ctx.asCaller.supabase,
        input.itemId,
        ctx.company.id
      )
    );
  }
});

/**
 * List every active service's id, name and readable id with revision, sorted by name.
 *
 * @mcp read
 */
export const getServicesList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Parts.Services.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getServicesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List an item's active supplier parts.
 *
 * @param id - The item's id.
 *
 * @mcp read
 */
export const getSupplierParts = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: service.itemRule("View", { id: "id" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierParts(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * List a supplier's active supplier parts, each with its item.
 *
 * @mcp read
 */
export const getSupplierPartsBySupplier = defineServiceFn({
  input: z.looseObject({ supplierId: z.string() }),
  permission: anyOfRule("item", "View"),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierPartsBySupplier(
        ctx.asCaller.supabase,
        input.supplierId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a tool's details by item id.
 *
 * @mcp read
 */
export const getTool = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: Permissions.Parts.Tools.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getTool(ctx.asCaller.supabase, input.itemId, ctx.company.id)
    );
  }
});

/**
 * List the company's tools.
 *
 * @remarks
 * `search` matches the readable id, name, description, supplier ids and
 * manufacturer part number. `supplierId` keeps tools with that supplier.
 *
 * @mcp read
 */
export const getTools = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    supplierId: z.string().nullable().optional()
  }),
  permission: Permissions.Parts.Tools.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getTools(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a unit of measure by id.
 *
 * @mcp read
 */
export const getUnitOfMeasure = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.Units.View,
  async run(ctx, input) {
    return service.getUnitOfMeasure(ctx.db, input.id, ctx.company.id);
  }
});

/**
 * List the tables that still use a unit of measure, with a row count for each.
 *
 * @remarks
 * An empty answer means the unit is safe to delete, or the id is not visible
 * to the caller.
 *
 * @mcp read
 */
export const getUnitOfMeasureUsage = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.Units.View,
  async run(ctx, input) {
    return service.getUnitOfMeasureUsage(ctx.db, input.id);
  }
});

/**
 * List the company's units of measure.
 *
 * @remarks
 * `search` matches the name and code.
 *
 * @mcp read
 */
export const getUnitOfMeasures = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Parts.Units.View,
  async run(ctx, input) {
    return service.getUnitOfMeasures(
      ctx.db,
      ctx.company.id,
      payload(ctx, input).build()
    );
  }
});

/**
 * List every unit of measure's name, code and active flag, sorted by name.
 *
 * @mcp read
 */
export const getUnitOfMeasuresList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return service.getUnitOfMeasuresList(ctx.db, ctx.company.id);
  }
});

/**
 * Set the sort order of a configuration parameter group.
 *
 * @remarks
 * Fails when no such group can be changed by the caller.
 *
 * @param id - The group to move.
 * @param sortOrder - The new position.
 *
 * @mcp
 */
export const updateConfigurationParameterGroupOrder = defineServiceFn({
  input: z.looseObject({ id: z.string().min(1), sortOrder: z.number().min(0) }),
  permission: service.itemRule("Edit", {
    id: "id",
    from: "configurationParameterGroup",
    path: [["itemId", "item"]]
  }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateConfigurationParameterGroupOrder(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Make an item revision the default one used by bill of materials lines.
 *
 * @remarks
 * Points every bill of materials line that uses any revision of this
 * readable id at the item with `id`, and at its Active make method.
 *
 * @param id - The revision to make the default.
 *
 * @mcp
 */
export const updateDefaultRevision = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: service.itemRule("Edit", { id: "id" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateDefaultRevision(ctx.asSystem.pg, {
        id: input.id,
        updatedBy: ctx.auditUserId,
        companyId: ctx.company.id
      })
    );
  }
});

/**
 * Set a configuration parameter's sort order or group.
 *
 * @remarks
 * A `configurationParameterGroupId` must be one of the parameter's item's
 * groups.
 *
 * @param id - The parameter to move.
 *
 * @mcp
 */
export const updateConfigurationParameterOrder = defineServiceFn({
  input: z.looseObject({
    id: z.string().min(1),
    sortOrder: z.number().min(0),
    configurationParameterGroupId: z.string().nullable().optional()
  }),
  permission: service.itemRule("Edit", {
    id: "id",
    from: "configurationParameter",
    path: [["itemId", "item"]]
  }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateConfigurationParameterOrder(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Set an item's unit cost by hand.
 *
 * @remarks
 * Writes `cost.unitCost` on the item's cost row and marks the cost as
 * adjusted. It does not change the costing method. To roll the cost up from
 * the make method, use recalculateItemCost.
 *
 * @param cost - The new cost, as `{ unitCost }`.
 *
 * @mcp
 */
export const updateItemCost = defineServiceFn({
  input: z.looseObject({
    itemId: z.string(),
    cost: z.looseObject({ unitCost: z.number() })
  }),
  permission: service.itemRule("Edit", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateItemCost(
        ctx.asCaller.supabase,
        input.itemId,
        payload(ctx, input.cost).forUpdate()
      )
    );
  }
});

/**
 * Set the order of bill of materials lines in one make method.
 *
 * @remarks
 * Every line must belong to the same make method. Refused when the method's
 * revision is released and release control enforces it, or a change notice
 * holds it; with release control on warn the call goes ahead and `notice`
 * says why it would have been held.
 *
 * @param updates - One entry per line: its `id` and the new `order`.
 *
 * @mcp
 */
export const updateMaterialOrder = defineServiceFn({
  input: z.looseObject({
    updates: z.array(z.looseObject({ id: z.string(), order: z.number() }))
  }),
  // The ids sit inside `updates`: the rows are checked in `run`.
  permission: anyOfRule("item", "Edit"),
  async run(ctx, input) {
    if (input.updates.length > 0) {
      const refused = await ctx.check(
        service.itemRule("Edit", {
          id: "ids",
          from: "methodMaterial",
          path: [
            ["makeMethodId", "makeMethod"],
            ["itemId", "item"]
          ]
        }),
        { ids: input.updates.map((update) => update.id) }
      );
      if (refused) return refused;
    }
    if (input.updates.length === 0)
      return { ids: [] as string[], notice: undefined };
    const result = await service.commitMethodRows(ctx, {
      type: "make",
      on: { entity: "material", id: input.updates[0]!.id },
      changes: input.updates.map(({ id, order }) => ({
        op: "update" as const,
        entity: "material" as const,
        id,
        fields: { order }
      })),
      message: "Reorder materials"
    });
    if (isServiceError(result)) return result;
    return {
      ids: input.updates.map((update) => update.id),
      notice: result.warning
    };
  }
});

/**
 * Set the order of operations in one make method.
 *
 * @remarks
 * Every operation must belong to the same make method. Refused when the
 * method's revision is released and release control enforces it, or a change
 * notice holds it; with release control on warn the call goes ahead and
 * `notice` says why it would have been held.
 *
 * @param updates - One entry per operation: its `id` and the new `order`.
 *
 * @mcp
 */
export const updateOperationOrder = defineServiceFn({
  input: z.looseObject({
    updates: z.array(z.looseObject({ id: z.string(), order: z.number() }))
  }),
  // The ids sit inside `updates`: the rows are checked in `run`.
  permission: anyOfRule("item", "Edit"),
  async run(ctx, input) {
    if (input.updates.length > 0) {
      const refused = await ctx.check(
        service.itemRule("Edit", {
          id: "ids",
          from: "methodOperation",
          path: [
            ["makeMethodId", "makeMethod"],
            ["itemId", "item"]
          ]
        }),
        { ids: input.updates.map((update) => update.id) }
      );
      if (refused) return refused;
    }
    if (input.updates.length === 0)
      return { ids: [] as string[], notice: undefined };
    const result = await service.commitMethodRows(ctx, {
      type: "make",
      on: { entity: "operation", id: input.updates[0]!.id },
      changes: input.updates.map(({ id, order }) => ({
        op: "update" as const,
        entity: "operation" as const,
        id,
        fields: { order }
      })),
      message: "Reorder operations"
    });
    if (isServiceError(result)) return result;
    return {
      ids: input.updates.map((update) => update.id),
      notice: result.warning
    };
  }
});

/**
 * Rename an item's revision label.
 *
 * @remarks
 * Fails when no such item can be changed by the caller.
 *
 * @param id - The item (revision) to relabel.
 * @param revision - The new revision label.
 *
 * @mcp
 */
export const updateRevision = defineServiceFn({
  input: z.looseObject({ id: z.string(), revision: z.string() }),
  permission: service.itemRule("Edit", { id: "id" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateRevision(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Add a configuration parameter to an item, or change one.
 *
 * @remarks
 * As the configuration card's Add Parameter and parameter edit forms do:
 * without `id` it adds a parameter to the sent group, else to the item's
 * Ungrouped group, and answers its id; with `id` it saves that parameter of
 * the item. A `configurationParameterGroupId` must be one of the item's
 * groups. `key` is letters and digits in words joined by underscores, and a
 * `list` parameter needs `listOptions`. Needs Edit on the page of the item's
 * type, which also holds the Create an add needs.
 *
 * @mcp
 */
export const upsertConfigurationParameter = defineServiceFn({
  input: configurationParameterValidator,
  // The card's route gate. Edit holds Create, which an add also needs.
  permission: service.itemRule("Edit", { id: "itemId" }),
  async run(ctx, input) {
    // The insert policy checks only the parameter's company, and the item key
    // only that the item exists.
    const owned = await refuseUnlessOwned(ctx, "item", { id: input.itemId });
    if (owned) return owned;
    return unwrap(
      ctx,
      await service.upsertConfigurationParameter(ctx.asCaller.supabase, {
        ...input,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      })
    );
  }
});

/**
 * Add a configuration parameter group to an item, or rename one.
 *
 * @remarks
 * As the Add Group and Edit Group dialogs of a configurable item do: without
 * `id` it adds a group after the item's other groups; with `id` it renames
 * that group of the item. Returns the group's id. Needs Edit on the page of
 * the item's type, which also holds the Create an add needs.
 *
 * @param itemId - The configurable item the group belongs to.
 * @param id - The group to rename, from the `groups` of items_getConfigurationParameters; omit it to add a group.
 * @param name - The group's name.
 *
 * @mcp
 */
export const upsertConfigurationParameterGroup = defineServiceFn({
  input: configurationParameterGroupValidator.extend({
    itemId: z.string().min(1)
  }),
  // The dialogs' route gate. Edit holds Create, which an add also needs.
  permission: service.itemRule("Edit", { id: "itemId" }),
  async run(ctx, input) {
    // The insert policy checks only the group's company, and the item key
    // only that the item exists.
    const owned = await refuseUnlessOwned(ctx, "item", { id: input.itemId });
    if (owned) return owned;
    return unwrap(
      ctx,
      await service.upsertConfigurationParameterGroup(ctx.asCaller.supabase, {
        ...input,
        companyId: ctx.company.id
      })
    );
  }
});

/**
 * Set the configuration rule for a field of an item.
 *
 * @remarks
 * Saves one rule per item and field: an existing rule for `field` is
 * replaced.
 *
 * @param field - The field the rule sets.
 * @param code - The rule's code.
 *
 * @mcp
 */
export const upsertConfigurationRule = defineServiceFn({
  input: z.looseObject({
    field: z.string().min(1),
    code: z.string().min(1),
    itemId: z.string()
  }),
  permission: service.itemRule("Edit", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertConfigurationRule(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * List the distinct process ids used by the operations of an item's Active make method.
 *
 * @remarks
 * Empty when the item has no Active make method.
 *
 * @mcp read
 */
export const getRecipeProcessIdsForItem = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRecipeProcessIdsForItem(
        ctx.asCaller.supabase,
        input.itemId
      )
    );
  }
});

/**
 * Get an item's shelf-life policy.
 *
 * @remarks
 * Null when the item has none.
 *
 * @mcp read
 */
export const getItemShelfLife = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemShelfLife(ctx.asCaller.supabase, input.itemId)
    );
  }
});

/**
 * Get an item's storage type.
 *
 * @remarks
 * Null when the item has none.
 *
 * @mcp read
 */
export const getItemStorage = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemStorage(
        ctx.asCaller.supabase,
        input.itemId as never,
        ctx.company.id
      )
    );
  }
});

/**
 * Check whether any input of an item's bill of materials has a managed shelf life.
 *
 * @remarks
 * Looks at the Active make method, or the first one when none is Active.
 * Answers true or false.
 *
 * @mcp read
 */
export const getBomHasShelfLifeManagedInput = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, input) {
    return await service.getBomHasShelfLifeManagedInput(
      ctx.asCaller.supabase,
      input.itemId,
      ctx.company.id
    );
  }
});

/**
 * Save an item's pick method and shelf-life settings at a location, together.
 *
 * @remarks
 * Updates the existing pick method of the item at the location and the
 * item's shelf life in one transaction. The default storage unit and custom
 * fields left out are cleared; `sortMethod` left out keeps its stored value.
 * `storageTypeId` is the item's storage type at every location: null clears
 * it, left out keeps it. Fails when the item or the storage type is not the
 * company's.
 *
 * @param shelfLife - The shelf-life policy: mode, days, trigger process and
 *   timing, and whether to calculate from the bill of materials.
 *
 * @mcp destructive
 */
export const upsertPickMethodWithShelfLife = defineServiceFn({
  input: z.looseObject({
    itemId: z.string(),
    locationId: z.string(),
    defaultStorageUnitId: z.string().nullable().optional(),
    sortMethod: z.enum(["Default", "FEFO", "FIFO", "LIFO"]).optional(),
    customFields: customFieldValues.optional(),
    storageTypeId: z.string().nullable().optional(),
    shelfLife: z.looseObject({
      mode: z
        .enum(["NotManaged", "Fixed Duration", "Calculated", "Set on Receipt"])
        .optional(),
      days: z.number().optional(),
      triggerProcessId: z.string().optional(),
      triggerTiming: z.enum(["Before", "After"]).optional(),
      calculateFromBom: z.boolean().optional()
    })
  }),
  permission: service.itemRule("Edit", { id: "itemId" }),
  async run(ctx, input) {
    return await service.upsertPickMethodWithShelfLife(
      ctx.asSystem.pg,
      payload(ctx, input).withUser().forUpsert()
    );
  }
});

/**
 * Create a consumable, with its cost, storage unit and shelf life.
 *
 * @remarks
 * Writes the item and its consumable row, its item group and unit cost,
 * default storage unit and shelf life together (`insertTypedItem`): a refused
 * step creates nothing and leaves the number free. A number another item has
 * is a conflict. Returns the new item's id.
 *
 * @param id - The new consumable's number (its readable id).
 *
 * @mcp
 */
export const createConsumable = defineServiceFn({
  input: z.looseObject({
    id: z.string().min(1).max(255),
    readableId: z.string().optional(),
    name: z.string().min(1).max(255).describe(itemNameNote),
    description: z.string().optional().describe(itemDescriptionNote),
    mpn: z.string().optional(),
    replenishmentSystem: z.enum(["Buy", "Make", "Buy and Make"]),
    defaultMethodType: z.enum([
      "Purchase to Order",
      "Pull from Inventory",
      "Make to Order"
    ]),
    itemTrackingType: z.enum(["Inventory", "Non-Inventory", "Serial", "Batch"]),
    postingGroupId: z.string().optional(),
    unitOfMeasureCode: z.string().min(1),
    unitCost: z.number().min(0).optional(),
    defaultStorageUnitId: z.string().optional(),
    shelfLifeMode: z
      .enum(["NotManaged", "Fixed Duration", "Calculated", "Set on Receipt"])
      .optional(),
    shelfLifeDays: z.number().gt(0).optional(),
    shelfLifeTriggerProcessId: z.string().optional(),
    shelfLifeTriggerTiming: z.enum(["Before", "After"]).optional(),
    shelfLifeCalculateFromBom: z.boolean().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Parts.Consumables.Create,
  async run(ctx, input) {
    const created = unwrap(
      ctx,
      await service.insertTypedItem(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        "Consumable",
        payload(ctx, input).forCreate()
      )
    );
    if (isServiceError(created)) return created;
    return { id: created.id };
  }
});

/**
 * Change a consumable's details.
 *
 * @remarks
 * Changes the consumable with `id`: the item row and the consumable row. A
 * full replace: an optional field left out is cleared. It never creates a
 * consumable: use createConsumable. It never changes whether the consumable
 * is active: `setItemActive` does.
 *
 * @mcp
 */
export const updateConsumable = defineServiceFn({
  input: z
    .looseObject({
      id: z
        .string()
        .min(1)
        .max(255)
        .describe("The consumable to change: its item id or readable id."),
      readableId: z.string().optional(),
      name: z.string().min(1).max(255).describe(itemNameNote),
      description: z.string().optional().describe(itemDescriptionNote),
      mpn: z.string().optional(),
      replenishmentSystem: z.enum(["Buy", "Make", "Buy and Make"]),
      defaultMethodType: z.enum([
        "Purchase to Order",
        "Pull from Inventory",
        "Make to Order"
      ]),
      itemTrackingType: z.enum([
        "Inventory",
        "Non-Inventory",
        "Serial",
        "Batch"
      ]),
      postingGroupId: z.string().optional(),
      unitOfMeasureCode: z.string().min(1),
      unitCost: z.number().min(0).optional(),
      defaultStorageUnitId: z.string().optional(),
      shelfLifeMode: z
        .enum(["NotManaged", "Fixed Duration", "Calculated", "Set on Receipt"])
        .optional(),
      shelfLifeDays: z.number().gt(0).optional(),
      shelfLifeTriggerProcessId: z.string().optional(),
      shelfLifeTriggerTiming: z.enum(["Before", "After"]).optional(),
      shelfLifeCalculateFromBom: z.boolean().optional(),
      customFields: customFieldValues.optional()
    })
    .required({ id: true }),
  permission: Permissions.Parts.Consumables.Edit,
  async run(ctx, input) {
    return await service.upsertConsumable(
      ctx.asCaller.supabase,
      payload(ctx, input).forUpdate()
    );
  }
});

/**
 * Match document line text to an item id.
 *
 * @remarks
 * For each candidate text, tries the customer or supplier part mapping of
 * `party` first, then an exact match on an item's readable id or name.
 * Answers the item id, or null when nothing matches.
 *
 * @param party - `{ type: "customer" | "supplier", id }`: whose part numbers
 *   to try first.
 * @param candidates - The texts to match, such as a line's part number and
 *   description.
 *
 * @mcp
 */
export const resolveItemIdFromExtractedText = defineServiceFn({
  input: z.looseObject({
    party: z.union([
      z.looseObject({
        type: z.literal("customer"),
        id: z.string().nullable().optional()
      }),
      z.looseObject({
        type: z.literal("supplier"),
        id: z.string().nullable().optional()
      })
    ]),
    candidates: z.array(z.string().nullable())
  }),
  permission: anyOfRule("item", "Edit"),
  async run(ctx, input) {
    return await service.resolveItemIdFromExtractedText(
      ctx.asCaller.supabase,
      ctx.company.id,
      payload(ctx, input.party).build(),
      payload(ctx, input.candidates).build()
    );
  }
});

/**
 * Change an item's name, description, tracking, replenishment and unit of measure.
 *
 * @remarks
 * Writes the item's own fields. Refused when the item is not of `type`, or
 * when `readableId` differs from the item's: change the number with
 * `setItemReadableId`, which also renames the type row keyed by it.
 *
 * @mcp
 */
export const updateItem = defineServiceFn({
  input: z.looseObject({
    id: z.string().min(1).max(255),
    readableId: z.string().optional(),
    name: z.string().min(1).max(255).describe(itemNameNote),
    description: z.string().optional().describe(itemDescriptionNote),
    mpn: z.string().optional(),
    replenishmentSystem: z.enum(["Buy", "Make", "Buy and Make"]),
    defaultMethodType: z.enum([
      "Purchase to Order",
      "Pull from Inventory",
      "Make to Order"
    ]),
    itemTrackingType: z.enum(["Inventory", "Non-Inventory", "Serial", "Batch"]),
    postingGroupId: z.string().optional(),
    unitOfMeasureCode: z.string().min(1),
    unitCost: z.number().min(0).optional(),
    defaultStorageUnitId: z.string().optional(),
    shelfLifeMode: z
      .enum(["NotManaged", "Fixed Duration", "Calculated", "Set on Receipt"])
      .optional(),
    shelfLifeDays: z.number().gt(0).optional(),
    shelfLifeTriggerProcessId: z.string().optional(),
    shelfLifeTriggerTiming: z.enum(["Before", "After"]).optional(),
    shelfLifeCalculateFromBom: z.boolean().optional(),
    type: z.enum([
      "Part",
      "Material",
      "Tool",
      "Service",
      "Consumable",
      "Fixture"
    ])
  }),
  permission: service.itemRule("Edit", { id: "id" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateItem(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Change an item's cost settings: costing method, unit cost and item posting group.
 *
 * @remarks
 * Writes the item's existing cost row. It never adds one.
 *
 * @mcp
 */
export const upsertItemCost = defineServiceFn({
  input: z.looseObject({
    itemId: z.string().min(1),
    itemPostingGroupId: z.string().optional(),
    costingMethod: z.enum(["Standard", "Average", "FIFO", "LIFO"]),
    unitCost: z.number().min(0),
    customFields: customFieldValues.optional()
  }),
  permission: service.itemRule("Edit", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertItemCost(
        ctx.asCaller.supabase,
        payload(ctx, input).withoutCompany().forUpdate()
      )
    );
  }
});

/**
 * Save an item's pick method at a location.
 *
 * @remarks
 * Sets the default storage unit and sort method of the item at the location.
 * A pick method already there is replaced.
 *
 * @mcp
 */
export const createPickMethod = defineServiceFn({
  input: z.looseObject({
    itemId: z.string().min(1).describe("The item to set the pick method for."),
    locationId: z
      .string()
      .min(1)
      .describe("The location the pick method applies to."),
    defaultStorageUnitId: z.string().optional(),
    sortMethod: z.enum(["Default", "FEFO", "FIFO", "LIFO"]).optional(),
    customFields: customFieldValues.optional()
  }),
  permission: service.itemRule("Create", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertPickMethod(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change an item's pick method at a location.
 *
 * @remarks
 * Changes the default storage unit, sort method and custom fields of the
 * pick method of the item at the location. Changes nothing when the item has
 * no pick method there.
 *
 * @mcp
 */
export const updatePickMethod = defineServiceFn({
  input: z
    .looseObject({
      itemId: z
        .string()
        .min(1)
        .describe("The item whose pick method to change."),
      locationId: z
        .string()
        .min(1)
        .describe("The location of the pick method to change."),
      defaultStorageUnitId: z.string().optional(),
      sortMethod: z.enum(["Default", "FEFO", "FIFO", "LIFO"]).optional(),
      customFields: customFieldValues.optional()
    })
    .required({ itemId: true, locationId: true }),
  permission: service.itemRule("Edit", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertPickMethod(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Set an item's purchasing settings: preferred supplier, lead time and purchasing unit.
 *
 * @remarks
 * Writes the item's replenishment row. With a preferred supplier, the
 * purchasing unit and conversion factor come from that supplier's part for
 * the item, whatever is sent; without one the conversion factor is 1. Fails
 * when the preferred supplier has no supplier part for the item.
 *
 * @mcp
 */
export const upsertItemPurchasing = defineServiceFn({
  input: z.looseObject({
    itemId: z.string().min(1),
    preferredSupplierId: z.string().optional(),
    conversionFactor: z.number().min(0),
    leadTime: z.number().min(0),
    purchasingUnitOfMeasureCode: z.string().optional()
  }),
  permission: service.itemRule("Edit", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertItemPurchasing(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Create an item posting group.
 *
 * @remarks
 * Answers the new group.
 *
 * @mcp
 */
export const createItemPostingGroup = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1).max(255),
    description: z.string().optional(),
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe("Leave out. The new group gets its own id.")
      .optional()
  }),
  permission: Permissions.Parts.ItemGroups.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertItemPostingGroup(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change an item posting group's name or description.
 *
 * @remarks
 * Changes the group with `id`.
 *
 * @mcp
 */
export const updateItemPostingGroup = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1).max(255),
      description: z.string().optional(),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The item posting group to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Parts.ItemGroups.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertItemPostingGroup(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Add a customer's part number for an item, or change one.
 *
 * @remarks
 * With `id`, changes that mapping. Without it, adds one.
 *
 * @param id - The mapping to change. Leave out to add one.
 * @param customerPartId - The customer's own part number.
 * @param customerPartRevision - The customer's revision of the part.
 *
 * @mcp
 */
export const upsertItemCustomerPart = defineServiceFn({
  input: z.looseObject({
    itemId: z.string().min(1),
    customerId: z.string().min(1),
    customerPartId: z.string(),
    customerPartRevision: z.string().optional(),
    id: z.string().optional()
  }),
  permission: service.itemRule("Edit", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertItemCustomerPart(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Save an item's sales settings.
 *
 * @remarks
 * Its unit sale price, and the labor and parts warranty months a shipped
 * serial gets. A warranty field sent empty (null) is cleared; one not sent
 * is left alone.
 *
 * @mcp
 */
export const upsertItemUnitSalePrice = defineServiceFn({
  input: z.looseObject({
    itemId: z.string().min(1),
    unitSalePrice: z.number().min(0),
    laborWarrantyMonths: z.number().int().min(0).nullable().optional(),
    partsWarrantyMonths: z.number().int().min(0).nullable().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: service.itemRule("Edit", { id: "itemId" }),
  async run(ctx, input) {
    // The service scopes the update to the company and strips `companyId`
    // from the row it writes.
    return unwrap(
      ctx,
      await service.upsertItemUnitSalePrice(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Add a material to a make method's bill of materials.
 *
 * @remarks
 * With `itemId`, the method type and sourcing type are copied from the item,
 * whatever is sent. Refused when the method's revision is released and
 * release control enforces it, or a change notice holds it; with release
 * control on warn the call goes ahead and `notice` says why it would have
 * been held.
 *
 * @mcp
 */
export const createMethodMaterial = defineServiceFn({
  input: z.looseObject({
    id: z
      .string()
      .min(1)
      .optional()
      .describe("The new material's id; the table makes one when left out."),
    makeMethodId: z.string().min(1),
    order: z.number().min(0),
    itemType: z.enum(["Part", "Material", "Consumable"]),
    kit: booleanField().optional(),
    methodType: z.enum([
      "Purchase to Order",
      "Pull from Inventory",
      "Make to Order"
    ]),
    sourcingType: z.enum(["Specified", "Drop Ship", "Ship from Inventory"]),
    itemId: z.string().optional(),
    methodOperationId: z.string().optional(),
    quantity: z.number().min(0),
    unitOfMeasureCode: z.string().min(1),
    storageUnitIds: z.record(z.string(), z.unknown()).nullable().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: service.itemRule("Create", {
    id: "makeMethodId",
    from: "makeMethod"
  }),
  async run(ctx, input) {
    const sourcing = await service.methodMaterialSourcing(
      ctx.asCaller.supabase,
      ctx.company.id,
      input,
      "create"
    );
    if (sourcing.error) {
      return new InternalError({
        message: "Failed to load the material's item",
        cause: sourcing.error
      });
    }
    const id = input.id?.trim() || undefined;
    if (input.id !== undefined && !id) {
      return new ValidationError({ message: "Material ID is required" });
    }
    return service.commitItemMethodRows(
      ctx,
      {
        on: {
          method: input.makeMethodId,
          correctionId: (input.methodCorrectionId as string | null) || undefined
        },
        changes: [
          {
            op: "create",
            entity: "material",
            ref: "material",
            id,
            parent: input.methodOperationId
              ? { id: input.methodOperationId }
              : undefined,
            fields: {
              ...service.methodRowFields(input, "create"),
              ...sourcing.data
            }
          }
        ],
        message: "Add material"
      },
      (commit) => ({ id: commit.created.material?.id ?? id! })
    );
  }
});

/**
 * Change a bill of materials line of a make method.
 *
 * @remarks
 * Changes the line with `id`. Refused when the method's revision is released
 * and release control enforces it, or a change notice holds it; with release
 * control on warn the call goes ahead and `notice` says why it would have
 * been held.
 *
 * @mcp
 */
export const updateMethodMaterial = defineServiceFn({
  input: z
    .looseObject({
      id: z.string().describe("The bill of materials line to change."),
      makeMethodId: z.string().min(1),
      order: z.number().min(0),
      itemType: z.enum(["Part", "Material", "Consumable"]),
      kit: booleanField().optional(),
      methodType: z.enum([
        "Purchase to Order",
        "Pull from Inventory",
        "Make to Order"
      ]),
      sourcingType: z.enum(["Specified", "Drop Ship", "Ship from Inventory"]),
      itemId: z.string().optional(),
      methodOperationId: z.string().optional(),
      quantity: z.number().min(0),
      unitOfMeasureCode: z.string().min(1),
      storageUnitIds: z.record(z.string(), z.unknown()).nullable().optional(),
      customFields: customFieldValues.optional()
    })
    .required({ id: true }),
  // The route gated on create; the write runs under the update policy.
  permission: service.itemRule("Edit", { id: "id", from: "methodMaterial" }),
  async run(ctx, input) {
    if (!input.id.trim())
      return new ValidationError({ message: "Material ID is required" });
    const sourcing = await service.methodMaterialSourcing(
      ctx.asCaller.supabase,
      ctx.company.id,
      input,
      "update"
    );
    if (sourcing.error) {
      return new InternalError({
        message: "Failed to load the material's item",
        cause: sourcing.error
      });
    }
    const { storageUnitIds: _storage, ...fields } = service.methodRowFields(
      input,
      "update"
    );
    return service.commitItemMethodRows(
      ctx,
      {
        on: { entity: "material", id: input.id },
        changes: [
          {
            op: "update",
            entity: "material",
            id: input.id,
            fields: { ...fields, ...sourcing.data }
          },
          // An empty operation takes the part off its operation, as before.
          {
            op: "move" as const,
            entity: "material" as const,
            id: input.id,
            to: {
              operation: input.methodOperationId
                ? { id: input.methodOperationId }
                : null
            }
          }
        ],
        message: "Update material"
      },
      () => ({ id: input.id })
    );
  }
});

/**
 * Add an operation to a make method's bill of process.
 *
 * @remarks
 * Refused when the method's revision is released and release control
 * enforces it, or a change notice holds it; with release control on warn the
 * call goes ahead and `notice` says why it would have been held. Answers the
 * new operation's `id`.
 *
 * @mcp
 */
export const createMethodOperation = defineServiceFn({
  input: z.looseObject({
    makeMethodId: z.string().min(0),
    order: z.number().min(0),
    operationOrder: z.enum(["After Previous", "With Previous"]),
    operationType: z.enum([
      "Process",
      "Assembly",
      "Inspection",
      "Outside Processing"
    ]),
    processId: z.string().min(1),
    workCenterId: z.string().optional(),
    procedureId: z.string().optional(),
    assemblyInstructionId: z.string().optional(),
    inspectionDocumentId: z.string().optional(),
    description: z.string().min(0),
    setupUnit: z
      .enum([
        "Hours/Piece",
        "Hours/100 Pieces",
        "Hours/1000 Pieces",
        "Minutes/Piece",
        "Minutes/100 Pieces",
        "Minutes/1000 Pieces",
        "Pieces/Hour",
        "Pieces/Minute",
        "Seconds/Piece",
        "Total Hours",
        "Total Minutes"
      ])
      .optional(),
    setupTime: z.number().min(0).optional(),
    laborUnit: z
      .enum([
        "Hours/Piece",
        "Hours/100 Pieces",
        "Hours/1000 Pieces",
        "Minutes/Piece",
        "Minutes/100 Pieces",
        "Minutes/1000 Pieces",
        "Pieces/Hour",
        "Pieces/Minute",
        "Seconds/Piece",
        "Total Hours",
        "Total Minutes"
      ])
      .optional(),
    laborTime: z.number().min(0).optional(),
    machineUnit: z
      .enum([
        "Hours/Piece",
        "Hours/100 Pieces",
        "Hours/1000 Pieces",
        "Minutes/Piece",
        "Minutes/100 Pieces",
        "Minutes/1000 Pieces",
        "Pieces/Hour",
        "Pieces/Minute",
        "Seconds/Piece",
        "Total Hours",
        "Total Minutes"
      ])
      .optional(),
    machineTime: z.number().min(0).optional(),
    operationSupplierProcessId: z.string().optional(),
    operationMinimumCost: z.number().min(0).optional(),
    operationUnitCost: z.number().min(0).optional(),
    operationLeadTime: z.number().min(0).optional(),
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe("Leave out. The new operation gets its own id.")
      .optional()
  }),
  permission: service.itemRule("Create", {
    id: "makeMethodId",
    from: "makeMethod"
  }),
  async run(ctx, input) {
    return service.commitItemMethodRows(
      ctx,
      {
        on: {
          method: input.makeMethodId,
          correctionId: (input.methodCorrectionId as string | null) || undefined
        },
        changes: [
          {
            op: "create",
            entity: "operation",
            ref: "operation",
            id: input.id,
            fields: service.methodRowFields(
              normalizeOperationSourceIds(input),
              "create"
            )
          }
        ],
        message: `Add operation ${input.description}`.trim()
      },
      (commit) => ({ id: commit.created.operation?.id ?? input.id! })
    );
  }
});

/**
 * Change an operation of a make method's bill of process.
 *
 * @remarks
 * Changes the operation with `id`. It never moves the operation into or out
 * of a correction. Refused when the method's revision is released and
 * release control enforces it, or a change notice holds it; with release
 * control on warn the call goes ahead and `notice` says why it would have
 * been held.
 *
 * @mcp
 */
export const updateMethodOperation = defineServiceFn({
  input: z
    .looseObject({
      makeMethodId: z.string().min(0),
      order: z.number().min(0),
      operationOrder: z.enum(["After Previous", "With Previous"]),
      operationType: z.enum([
        "Process",
        "Assembly",
        "Inspection",
        "Outside Processing"
      ]),
      processId: z.string().min(1),
      workCenterId: z.string().optional(),
      procedureId: z.string().optional(),
      assemblyInstructionId: z.string().optional(),
      inspectionDocumentId: z.string().optional(),
      description: z.string().min(0),
      setupUnit: z
        .enum([
          "Hours/Piece",
          "Hours/100 Pieces",
          "Hours/1000 Pieces",
          "Minutes/Piece",
          "Minutes/100 Pieces",
          "Minutes/1000 Pieces",
          "Pieces/Hour",
          "Pieces/Minute",
          "Seconds/Piece",
          "Total Hours",
          "Total Minutes"
        ])
        .optional(),
      setupTime: z.number().min(0).optional(),
      laborUnit: z
        .enum([
          "Hours/Piece",
          "Hours/100 Pieces",
          "Hours/1000 Pieces",
          "Minutes/Piece",
          "Minutes/100 Pieces",
          "Minutes/1000 Pieces",
          "Pieces/Hour",
          "Pieces/Minute",
          "Seconds/Piece",
          "Total Hours",
          "Total Minutes"
        ])
        .optional(),
      laborTime: z.number().min(0).optional(),
      machineUnit: z
        .enum([
          "Hours/Piece",
          "Hours/100 Pieces",
          "Hours/1000 Pieces",
          "Minutes/Piece",
          "Minutes/100 Pieces",
          "Minutes/1000 Pieces",
          "Pieces/Hour",
          "Pieces/Minute",
          "Seconds/Piece",
          "Total Hours",
          "Total Minutes"
        ])
        .optional(),
      machineTime: z.number().min(0).optional(),
      operationSupplierProcessId: z.string().optional(),
      operationMinimumCost: z.number().min(0).optional(),
      operationUnitCost: z.number().min(0).optional(),
      operationLeadTime: z.number().min(0).optional(),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The method operation to change.").optional()
    })
    .required({ id: true }),
  // The route gated on create; the write runs under the update policy.
  permission: service.itemRule("Edit", { id: "id", from: "methodOperation" }),
  async run(ctx, input) {
    return service.commitItemMethodRows(
      ctx,
      {
        on: { entity: "operation", id: input.id },
        changes: [
          {
            op: "update",
            entity: "operation",
            id: input.id,
            fields: service.methodRowFields(
              normalizeOperationSourceIds(input),
              "update"
            )
          }
        ],
        message: `Update operation ${input.description}`.trim()
      },
      () => ({ id: input.id })
    );
  }
});

/**
 * Set the work instruction of a method operation.
 *
 * @remarks
 * Replaces the operation's work instruction; the rest of the operation is
 * unchanged. Only a Draft method version can change, and the revision's
 * release lock applies, as in the bill of process editor.
 *
 * @param id - The method operation's id.
 * @param text - The work instruction as Markdown: headings, **bold**,
 *   _italic_, lists, links, quotes and code, or the editor's document.
 *   `@[RW-010]` links the part with that number, as typing `@` in the editor
 *   does; `@[ST-050.B]` names a revision. An unknown number, or a bare number
 *   with several revisions, is refused. Empty text clears it.
 *
 * @mcp
 */
export const setMethodOperationWorkInstruction = defineServiceFn({
  input: z.object({ id: z.string().min(1), text: workInstructionInput }),
  permission: service.itemRule("Edit", { id: "id", from: "methodOperation" }),

  async run(ctx, { id, text }) {
    const workInstruction =
      typeof text === "string"
        ? await withPartLinks(ctx, workInstructionFromText(text))
        : text;
    if (isServiceError(workInstruction)) return workInstruction;
    return service.commitItemMethodRows(
      ctx,
      {
        on: { entity: "operation", id },
        changes: [
          {
            op: "update",
            entity: "workInstruction",
            id,
            fields: { workInstruction }
          }
        ],
        message: "Update work instruction"
      },
      () => ({ id })
    );
  }
});

/**
 * Add a step to a method operation.
 *
 * @remarks
 * Only a Draft method version can change. Refused when the method's revision
 * is released and release control enforces it, or a change notice holds it;
 * with release control on warn the call goes ahead and `notice` says why it
 * would have been held. Answers the new step's `id`.
 *
 * @mcp
 */
export const createMethodOperationStep = defineServiceFn({
  input: z.looseObject({
    operationId: z.string().min(1).describe("See items_getMethodOperations."),
    name: z.string().min(1),
    description: requiredTiptapDoc,
    type: z.enum([
      "Task",
      "Value",
      "Measurement",
      "Checkbox",
      "Timestamp",
      "Person",
      "List",
      "File",
      "Inspection"
    ]),
    unitOfMeasureCode: z.string().optional(),
    minValue: z.number().nullable().optional(),
    maxValue: z.number().nullable().optional(),
    listValues: z.array(z.string()).optional(),
    ...stepResultSpecFields,
    sortOrder: z.number().min(0).optional(),
    slides: z.array(newStepSlideValidator).max(50).optional(),
    parts: z.array(newStepPartValidator).max(500).optional(),
    id: z
      .string()
      .describe("Leave out. The new step gets its own id.")
      .optional(),
    updatedAt: z.string().optional()
  }),
  permission: service.itemRule("Create", {
    id: "operationId",
    from: "methodOperation"
  }),
  async run(
    ctx,
    { photoCaptures, inspectionSpec, key, slides, parts, ...input }
  ) {
    return service.commitItemMethodRows(
      ctx,
      {
        on: { entity: "operation", id: input.operationId },
        changes: [
          {
            op: "create",
            entity: "step",
            ref: "step",
            id: input.id,
            parent: { id: input.operationId },
            fields: {
              ...service.methodRowFields(input, "create"),
              ...photoCapturesColumn(input.type, photoCaptures as never),
              ...inspectionSpecColumn(input.type, inspectionSpec),
              ...stepKeyColumn(key)
            }
          },
          ...service.newStepChildChanges({ slides, parts })
        ],
        message: `Add step ${input.name}`
      },
      (commit) => ({ id: commit.created.step?.id ?? input.id! })
    );
  }
});

/**
 * Change a step of a method operation.
 *
 * @remarks
 * Changes the step with `id`. Only a Draft method version can change.
 * Refused when the method's revision is released and release control
 * enforces it, or a change notice holds it; with release control on warn the
 * call goes ahead and `notice` says why it would have been held.
 *
 * @mcp
 */
export const updateMethodOperationStep = defineServiceFn({
  input: z
    .looseObject({
      operationId: z.string().min(1).describe("See items_getMethodOperations."),
      name: z.string().min(1),
      description: requiredTiptapDoc,
      type: z.enum([
        "Task",
        "Value",
        "Measurement",
        "Checkbox",
        "Timestamp",
        "Person",
        "List",
        "File",
        "Inspection"
      ]),
      unitOfMeasureCode: z.string().optional(),
      minValue: z.number().nullable().optional(),
      maxValue: z.number().nullable().optional(),
      listValues: z.array(z.string()).optional(),
      ...stepResultSpecFields,
      sortOrder: z.number().min(0).optional(),
      id: z.string().describe("The step to change.").optional(),
      updatedAt: z.string().optional()
    })
    .required({ id: true }),
  permission: service.itemRule("Edit", {
    id: "id",
    from: "methodOperationStep"
  }),
  async run(ctx, { photoCaptures, inspectionSpec, key, ...input }) {
    return service.commitItemMethodRows(
      ctx,
      {
        on: { entity: "step", id: input.id },
        changes: [
          {
            op: "update",
            entity: "step",
            id: input.id,
            fields: {
              ...service.methodRowFields(input, "update"),
              ...photoCapturesColumn(input.type, photoCaptures as never),
              ...inspectionSpecColumn(input.type, inspectionSpec),
              ...stepKeyColumn(key)
            }
          },
          {
            op: "move",
            entity: "step",
            id: input.id,
            to: { operation: { id: input.operationId } }
          }
        ],
        message: `Update step ${input.name}`
      },
      () => ({ id: input.id })
    );
  }
});

/**
 * Copy a method operation step.
 *
 * @remarks
 * Only a Draft method version can change. Needs Create on the page of the
 * item's type.
 *
 * @param id - The step to copy.
 *
 * @mcp
 */
export const duplicateMethodOperationStep = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: service.itemRule("Create", {
    id: "id",
    from: "methodOperationStep"
  }),
  async run(ctx, { id }) {
    const copy = await service.methodStepCopy(
      ctx.asCaller.supabase,
      ctx.company.id,
      id
    );
    if (copy.error) {
      return new InternalError({
        message: "Failed to load the step",
        cause: copy.error
      });
    }
    if (!copy.data)
      return new NotFoundError({ message: "The step is not found" });
    const result = await service.commitMethodRows(ctx, {
      type: "make",
      on: { entity: "step", id },
      changes: copy.data.changes,
      message: `Duplicate step ${copy.data.name}`
    });
    if (isServiceError(result)) return result;
    return { id: result.created.step!.id };
  }
});

/**
 * Add a slide to a method operation step.
 *
 * @remarks
 * Only a Draft method version can change. Answers the new slide's `id`.
 *
 * @mcp
 */
export const createMethodOperationStepSlide = defineServiceFn({
  input: z.looseObject({
    stepId: z.string().min(1),
    imagePath: z.string().optional(),
    modelUploadId: z.string().optional(),
    caption: z.string().optional(),
    sortOrder: z.number().min(0).optional(),
    size: z.enum(["small", "medium", "large"]).optional(),
    annotations: z.array(slideAnnotationValidator).optional(),
    id: z
      .string()
      .describe("Leave out. The new slide gets its own id.")
      .optional(),
    updatedAt: z.string().optional()
  }),
  permission: service.itemRule("Create", {
    id: "stepId",
    from: "methodOperationStep"
  }),
  async run(ctx, input) {
    const result = await service.commitMethodRows(ctx, {
      type: "make",
      on: { entity: "step", id: input.stepId },
      changes: [
        {
          op: "create",
          entity: "slide",
          ref: "slide",
          id: input.id,
          parent: { id: input.stepId },
          fields: service.methodRowFields(input, "create")
        }
      ],
      message: "Add slide"
    });
    if (isServiceError(result)) return result;
    return { id: result.created.slide?.id ?? input.id! };
  }
});

/**
 * Change a slide of a method operation step.
 *
 * @remarks
 * Changes the slide with `id`. Only a Draft method version can change.
 *
 * @mcp
 */
export const updateMethodOperationStepSlide = defineServiceFn({
  input: z
    .looseObject({
      stepId: z.string().min(1),
      imagePath: z.string().optional(),
      modelUploadId: z.string().optional(),
      caption: z.string().optional(),
      sortOrder: z.number().min(0).optional(),
      size: z.enum(["small", "medium", "large"]).optional(),
      annotations: z.array(slideAnnotationValidator).optional(),
      id: z.string().describe("The slide to change.").optional(),
      updatedAt: z.string().optional()
    })
    .required({ id: true }),
  permission: service.itemRule("Edit", {
    id: "id",
    from: "methodOperationStepSlide"
  }),
  async run(ctx, input) {
    const result = await service.commitMethodRows(ctx, {
      type: "make",
      on: { entity: "slide", id: input.id },
      changes: [
        {
          op: "update",
          entity: "slide",
          id: input.id,
          fields: service.methodRowFields(input, "update")
        }
      ],
      message: "Update slide"
    });
    if (isServiceError(result)) return result;
    return { id: input.id };
  }
});

/**
 * Add a parameter to a method operation.
 *
 * @remarks
 * Refused when the method's revision is released and release control
 * enforces it, or a change notice holds it; with release control on warn the
 * call goes ahead and `notice` says why it would have been held. Answers the
 * new parameter's `id`.
 *
 * @mcp
 */
export const createMethodOperationParameter = defineServiceFn({
  input: z.looseObject({
    operationId: z.string().min(1).describe("See items_getMethodOperations."),
    key: z.string().min(1),
    value: z.string().min(1),
    id: z
      .string()
      .describe("Leave out. The new parameter gets its own id.")
      .optional(),
    updatedAt: z.string().optional()
  }),
  permission: service.itemRule("Create", {
    id: "operationId",
    from: "methodOperation"
  }),
  async run(ctx, input) {
    return service.commitItemMethodRows(
      ctx,
      {
        on: { entity: "operation", id: input.operationId },
        changes: [
          {
            op: "create",
            entity: "parameter",
            ref: "parameter",
            id: input.id,
            parent: { id: input.operationId },
            fields: service.methodRowFields(input, "create")
          }
        ],
        message: `Add parameter ${input.key}`
      },
      (commit) => ({ id: commit.created.parameter?.id ?? input.id! })
    );
  }
});

/**
 * Change a parameter of a method operation.
 *
 * @remarks
 * Changes the parameter with `id`. Refused when the method's revision is
 * released and release control enforces it, or a change notice holds it;
 * with release control on warn the call goes ahead and `notice` says why it
 * would have been held.
 *
 * @mcp
 */
export const updateMethodOperationParameter = defineServiceFn({
  input: z
    .looseObject({
      operationId: z.string().min(1).describe("See items_getMethodOperations."),
      key: z.string().min(1),
      value: z.string().min(1),
      id: z.string().describe("The parameter to change.").optional(),
      updatedAt: z.string().optional()
    })
    .required({ id: true }),
  permission: service.itemRule("Edit", {
    id: "id",
    from: "methodOperationParameter"
  }),
  async run(ctx, input) {
    return service.commitItemMethodRows(
      ctx,
      {
        on: { entity: "parameter", id: input.id },
        changes: [
          {
            op: "update",
            entity: "parameter",
            id: input.id,
            fields: service.methodRowFields(input, "update")
          }
        ],
        message: `Update parameter ${input.key}`
      },
      () => ({ id: input.id })
    );
  }
});

/**
 * Add a tool to a method operation.
 *
 * @remarks
 * Refused when the method's revision is released and release control
 * enforces it, or a change notice holds it; with release control on warn the
 * call goes ahead and `notice` says why it would have been held. Answers the
 * new tool line's `id`.
 *
 * @mcp
 */
export const createMethodOperationTool = defineServiceFn({
  input: z.looseObject({
    operationId: z.string().min(1).describe("See items_getMethodOperations."),
    toolId: z.string().min(1),
    quantity: z.number().min(0.000001),
    id: z
      .string()
      .describe("Leave out. The new tool line gets its own id.")
      .optional(),
    updatedAt: z.string().optional()
  }),
  permission: service.itemRule("Create", {
    id: "operationId",
    from: "methodOperation"
  }),
  async run(ctx, input) {
    return service.commitItemMethodRows(
      ctx,
      {
        on: { entity: "operation", id: input.operationId },
        changes: [
          {
            op: "create",
            entity: "tool",
            ref: "tool",
            id: input.id,
            parent: { id: input.operationId },
            fields: service.methodRowFields(input, "create")
          }
        ],
        message: "Add tool"
      },
      (commit) => ({ id: commit.created.tool?.id ?? input.id! })
    );
  }
});

/**
 * Change a tool of a method operation.
 *
 * @remarks
 * Changes the tool line with `id`. Refused when the method's revision is
 * released and release control enforces it, or a change notice holds it;
 * with release control on warn the call goes ahead and `notice` says why it
 * would have been held.
 *
 * @mcp
 */
export const updateMethodOperationTool = defineServiceFn({
  input: z
    .looseObject({
      operationId: z.string().min(1).describe("See items_getMethodOperations."),
      toolId: z.string().min(1),
      quantity: z.number().min(0.000001),
      id: z.string().describe("The tool line to change.").optional(),
      updatedAt: z.string().optional()
    })
    .required({ id: true }),
  permission: service.itemRule("Edit", {
    id: "id",
    from: "methodOperationTool"
  }),
  async run(ctx, input) {
    return service.commitItemMethodRows(
      ctx,
      {
        on: { entity: "tool", id: input.id },
        changes: [
          {
            op: "update",
            entity: "tool",
            id: input.id,
            fields: service.methodRowFields(input, "update")
          },
          {
            op: "move",
            entity: "tool",
            id: input.id,
            to: { operation: { id: input.operationId } }
          }
        ],
        message: "Update tool"
      },
      () => ({ id: input.id })
    );
  }
});

/**
 * Link a bill of materials line to a method operation step, or unlink it.
 *
 * @remarks
 * With `linked` true, links the line to the step, with the optional
 * `quantity` the step uses; linking again updates the quantity when one is
 * sent. With false, removes the link. A `quantity` must be above zero and
 * not above the line's quantity. Only a Draft method version can change.
 *
 * @param methodMaterialId - The bill of materials line.
 * @param methodOperationStepId - The step.
 * @param linked - True to link, false to unlink.
 * @param quantity - How much of the line the step uses.
 *
 * @mcp destructive
 */
export const setMethodMaterialStepLink = defineServiceFn({
  input: z.looseObject({
    methodMaterialId: z.string(),
    methodOperationStepId: z.string(),
    linked: z.boolean(),
    quantity: z.number().nullable().optional()
  }),
  permission: service.itemRule("Edit", {
    id: "methodMaterialId",
    from: "methodMaterial"
  }),
  async run(ctx, input) {
    const client = ctx.asCaller.supabase;

    // A step's share never exceeds the bill of materials line: the line is what
    // the method requires. A step that uses none of a part is unlinked instead.
    if (input.linked && input.quantity != null) {
      if (!(input.quantity > 0)) {
        return new ValidationError({
          message: "A step's quantity must be above zero"
        });
      }
      const material = await client
        .from("methodMaterial")
        .select("quantity")
        .eq("id", input.methodMaterialId)
        .eq("companyId", ctx.company.id)
        .maybeSingle();
      if (material.error) {
        return new InternalError({
          message: "Failed to load method material",
          cause: material.error
        });
      }
      if (!material.data) {
        return new NotFoundError({ message: "Method material not found" });
      }
      if (
        material.data.quantity !== null &&
        input.quantity > material.data.quantity
      ) {
        return new ValidationError({
          message: "A step cannot use more than the bill of materials line"
        });
      }
    }

    const link = await client
      .from("methodMaterialStep")
      .select("quantity")
      .eq("methodMaterialId", input.methodMaterialId)
      .eq("methodOperationStepId", input.methodOperationStepId)
      .maybeSingle();
    if (link.error) {
      return new InternalError({
        message: "Failed to load the step's part",
        cause: link.error
      });
    }
    const key = `${input.methodMaterialId}:${input.methodOperationStepId}`;
    const quantity = input.quantity ?? undefined;
    const change: service.MethodRowChange | null = !input.linked
      ? link.data && { op: "delete", entity: "materialStep", id: key }
      : !link.data
        ? {
            op: "create",
            entity: "materialStep",
            ref: "link",
            parent: { id: input.methodOperationStepId },
            fields: { material: { id: input.methodMaterialId }, quantity }
          }
        : quantity !== undefined && quantity !== link.data.quantity
          ? {
              op: "update",
              entity: "materialStep",
              id: key,
              fields: { quantity }
            }
          : null;
    // Linking a linked part or unlinking an unlinked one changes nothing.
    if (!change) return null;
    const result = await service.commitMethodRows(ctx, {
      type: "make",
      on: { entity: "material", id: input.methodMaterialId },
      changes: [change],
      message: input.linked
        ? "Link a part to a step"
        : "Unlink a part from a step"
    });
    if (isServiceError(result)) return result;
    return null;
  }
});

/**
 * Link a tool of a method operation to one of its steps, or unlink it.
 *
 * @remarks
 * With `linked` true, links the tool to the step; when the operation does
 * not list the tool yet, it is added with quantity 1. With false, removes
 * the link. The step must belong to the operation. Only a Draft method
 * version can change.
 *
 * @param operationId - The method operation.
 * @param toolId - The tool item.
 * @param methodOperationStepId - The step.
 * @param linked - True to link, false to unlink.
 *
 * @mcp destructive
 */
export const setMethodOperationToolStepLink = defineServiceFn({
  input: z.looseObject({
    operationId: z.string(),
    toolId: z.string(),
    methodOperationStepId: z.string(),
    linked: z.boolean()
  }),
  permission: service.itemRule("Edit", {
    id: "operationId",
    from: "methodOperation"
  }),
  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const step = await client
      .from("methodOperationStep")
      .select("operationId")
      .eq("id", input.methodOperationStepId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (step.error) {
      return new InternalError({
        message: "Failed to load the step",
        cause: step.error
      });
    }
    if (step.data?.operationId !== input.operationId) {
      return new NotFoundError({
        message: "The step is not on this operation"
      });
    }
    // `toolId` is the tool item: linking one the operation lacks adds it with
    // quantity 1, as the operation's Tools tab would. Unlinking keeps the row.
    const tool = await client
      .from("methodOperationTool")
      .select("id, methodOperationToolStep(methodOperationStepId)")
      .eq("operationId", input.operationId)
      .eq("toolId", input.toolId)
      .eq("companyId", ctx.company.id)
      .eq(
        "methodOperationToolStep.methodOperationStepId",
        input.methodOperationStepId
      )
      .order("createdAt", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (tool.error) {
      return new InternalError({
        message: "Failed to load the operation's tool",
        cause: tool.error
      });
    }
    const linked = (tool.data?.methodOperationToolStep.length ?? 0) > 0;
    if (input.linked === linked) return null;
    const stepId = input.methodOperationStepId;
    const changes: service.MethodRowChange[] = !input.linked
      ? [{ op: "delete", entity: "toolStep", id: `${tool.data!.id}:${stepId}` }]
      : [
          ...(tool.data
            ? []
            : [
                {
                  op: "create" as const,
                  entity: "tool" as const,
                  ref: "tool",
                  parent: { id: input.operationId },
                  fields: { toolId: input.toolId, quantity: 1 }
                }
              ]),
          {
            op: "create",
            entity: "toolStep",
            ref: "link",
            parent: { id: stepId },
            fields: { tool: tool.data ? { id: tool.data.id } : { ref: "tool" } }
          }
        ];
    const result = await service.commitMethodRows(ctx, {
      type: "make",
      on: { entity: "operation", id: input.operationId },
      changes,
      message: input.linked
        ? "Link a tool to a step"
        : "Unlink a tool from a step"
    });
    if (isServiceError(result)) return result;
    return null;
  }
});

/**
 * Create a material, with one revision per size.
 *
 * @remarks
 * Creates a material as the New Material form does, with one revision per
 * distinct size in `sizes`: a repeated or empty size is ignored, and no size
 * makes the initial revision. When the company generates material IDs
 * (Settings → Items), the ID and name are derived from the substance, shape,
 * grade, type, dimension and finish, as in the form: leave out `id` and
 * `name`, or send exactly the derived values; anything else is refused and
 * names them. When IDs are typed, `id` and `name` are required. An ID another
 * material has is refused, and so is an item group (`postingGroupId`) of
 * another company. The revisions, their item cost, the material row, the pick
 * method and the shelf life are written together: a refused setup creates
 * nothing and leaves the ID free. Returns the new item's id (the one the
 * material page opens).
 *
 * @param id - The new material's ID. Required when material IDs are typed; with generated IDs leave it out.
 * @param name - The material's short description. Required when material IDs are typed; with generated IDs leave it out. Printed on returns to suppliers and copied onto new purchase order, RFQ and supplier quote lines, which suppliers see: keep internal notes out.
 *
 * @mcp
 */
export const createMaterial = defineServiceFn({
  input: z.looseObject({
    id: z.string().min(1).max(255).optional(),
    name: z.string().min(1).max(255).optional().describe(itemNameNote),
    description: z.string().optional().describe(itemDescriptionNote),
    mpn: z.string().optional(),
    replenishmentSystem: z.enum(["Buy", "Make", "Buy and Make"]),
    defaultMethodType: z.enum([
      "Purchase to Order",
      "Pull from Inventory",
      "Make to Order"
    ]),
    itemTrackingType: z.enum(["Inventory", "Non-Inventory", "Serial", "Batch"]),
    postingGroupId: z.string().optional(),
    unitOfMeasureCode: z.string().min(1),
    unitCost: z.number().min(0).optional(),
    defaultStorageUnitId: z.string().optional(),
    shelfLifeMode: z
      .enum(["NotManaged", "Fixed Duration", "Calculated", "Set on Receipt"])
      .optional(),
    shelfLifeDays: z.number().gt(0).optional(),
    shelfLifeTriggerProcessId: z.string().optional(),
    shelfLifeTriggerTiming: z.enum(["Before", "After"]).optional(),
    shelfLifeCalculateFromBom: z.boolean().optional(),
    materialSubstanceId: z.string().optional(),
    materialFormId: z.string().optional(),
    materialTypeId: z.string().optional(),
    finishId: z.string().optional(),
    gradeId: z.string().optional(),
    dimensionId: z.string().optional(),
    sizes: z.array(z.string()).optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Parts.Materials.Create,
  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const plan = unwrap(
      ctx,
      await service.planNewMaterial(client, {
        ...input,
        companyId: ctx.company.id
      })
    );
    if (isServiceError(plan)) return plan;
    const identity = newMaterialIdentity(plan.generated, input);
    if ("refusal" in identity) {
      return refusal(identity.refusal, { message: identity.message });
    }

    const created = unwrap(
      ctx,
      await service.insertMaterial(
        client,
        ctx.asSystem.pg,
        payload(ctx, input).forCreate(),
        { ...identity, properties: plan.properties }
      )
    );
    if (isServiceError(created)) return created;
    if (!created?.id)
      return new InternalError({ message: "Failed to insert material" });
    return { id: created.id };
  }
});

/**
 * Change a material's details, by item id or readable id.
 *
 * @remarks
 * Updates a material by item id or readable id; an update keeps any optional field it leaves out, and `sizes` adds a revision per new size.
 * When the company generates material IDs (Settings → Items), a call that
 * changes a property derives the ID and name and writes them to every
 * revision: leave out `readableId` and `name`, or send exactly the derived
 * values. A call that changes no property writes a sent `name` to the item,
 * as the properties panel's name field does, and refuses a `readableId`
 * other than the material's (the panel has no ID field).
 * An update never changes whether the material is active: `setItemActive`
 * does.
 *
 * @param id - The item id, or the readable id of a material with one revision.
 * @param readableId - A new readable id, when material IDs are typed.
 *
 * @mcp
 */
export const updateMaterial = defineServiceFn({
  input: z
    .looseObject({
      id: z.string().min(1).max(255),
      // An empty one would read as left out and save nothing.
      readableId: z.string().min(1).optional(),
      name: z.string().min(1).max(255).optional().describe(itemNameNote),
      description: z.string().optional().describe(itemDescriptionNote),
      mpn: z.string().optional(),
      replenishmentSystem: z.enum(["Buy", "Make", "Buy and Make"]),
      defaultMethodType: z.enum([
        "Purchase to Order",
        "Pull from Inventory",
        "Make to Order"
      ]),
      itemTrackingType: z.enum([
        "Inventory",
        "Non-Inventory",
        "Serial",
        "Batch"
      ]),
      postingGroupId: z.string().optional(),
      unitOfMeasureCode: z.string().min(1),
      unitCost: z.number().min(0).optional(),
      defaultStorageUnitId: z.string().optional(),
      shelfLifeMode: z
        .enum(["NotManaged", "Fixed Duration", "Calculated", "Set on Receipt"])
        .optional(),
      shelfLifeDays: z.number().gt(0).optional(),
      shelfLifeTriggerProcessId: z.string().optional(),
      shelfLifeTriggerTiming: z.enum(["Before", "After"]).optional(),
      shelfLifeCalculateFromBom: z.boolean().optional(),
      materialSubstanceId: z.string().optional(),
      materialFormId: z.string().optional(),
      materialTypeId: z.string().optional(),
      finishId: z.string().optional(),
      gradeId: z.string().optional(),
      dimensionId: z.string().optional(),
      sizes: z.array(z.string()).optional(),
      customFields: customFieldValues.optional()
    })
    .required({ id: true }),
  permission: Permissions.Parts.Materials.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateMaterial(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Creates a dimension (a named size) for a material shape, or updates the one whose `id` is sent; a new dimension's id is generated
 *
 * @mcp
 */
export const upsertMaterialDimension = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1).max(255),
    materialFormId: z.string().min(1),
    isMetric: z.boolean().optional(),
    id: z.string().optional()
  }),
  permission: Permissions.Parts.Dimensions.Edit,
  // The row is built from the known fields: the table has no audit columns,
  // so a stray createdBy or updatedBy would fail the write.
  async run(ctx, { name, materialFormId, isMetric, id }) {
    const row = { name, materialFormId, companyId: ctx.company.id };
    return unwrap(
      ctx,
      await service.upsertMaterialDimension(
        ctx.asCaller.supabase,
        id
          ? { ...row, id, ...(isMetric !== undefined && { isMetric }) }
          : { ...row, isMetric: isMetric ?? false }
      )
    );
  }
});

/**
 * Creates a finish for a material substance, or updates the one whose `id` is sent; a new finish's id is generated
 *
 * @mcp
 */
export const upsertMaterialFinish = defineServiceFn({
  input: z.looseObject({
    materialSubstanceId: z.string().min(1),
    name: z.string().min(1).max(255),
    id: z.string().optional()
  }),
  permission: Permissions.Parts.Finishes.Edit,
  // The row is built from the known fields: the table has no audit columns,
  // so a stray createdBy or updatedBy would fail the write.
  async run(ctx, { materialSubstanceId, name, id }) {
    const row = { materialSubstanceId, name, companyId: ctx.company.id };
    return unwrap(
      ctx,
      await service.upsertMaterialFinish(
        ctx.asCaller.supabase,
        id ? { ...row, id } : row
      )
    );
  }
});

/**
 * Create a material form (shape).
 *
 * @remarks
 * Answers the new form.
 *
 * @mcp
 */
export const createMaterialForm = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1).max(255),
    code: z.string().min(1).max(10),
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe("Leave out. The new form gets its own id.")
      .optional()
  }),
  permission: Permissions.Parts.Shapes.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertMaterialForm(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change a material form's name or code.
 *
 * @remarks
 * Changes the form with `id`.
 *
 * @mcp
 */
export const updateMaterialForm = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1).max(255),
      code: z.string().min(1).max(10),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The material form to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Parts.Shapes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertMaterialForm(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Creates a grade for a material substance, or updates the one whose `id` is sent; a new grade's id is generated
 *
 * @mcp
 */
export const upsertMaterialGrade = defineServiceFn({
  input: z.looseObject({
    materialSubstanceId: z.string().min(1),
    name: z.string().min(1).max(255),
    id: z.string().optional()
  }),
  permission: Permissions.Parts.Grades.Edit,
  // The row is built from the known fields: the table has no audit columns,
  // so a stray createdBy or updatedBy would fail the write.
  async run(ctx, { materialSubstanceId, name, id }) {
    const row = { materialSubstanceId, name, companyId: ctx.company.id };
    return unwrap(
      ctx,
      await service.upsertMaterialGrade(
        ctx.asCaller.supabase,
        id ? { ...row, id } : row
      )
    );
  }
});

/**
 * Delete a material type.
 *
 * @remarks
 * Removes the type with `id`. Fails when no such type can be deleted by the
 * caller, or the database refuses it.
 *
 * @mcp destructive
 */
export const deleteMaterialType = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.Types.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteMaterialType(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List material types, each with its substance and form names.
 *
 * @remarks
 * Includes the built-in types.
 *
 * @mcp read
 */
export const getMaterialTypes = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Parts.Types.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getMaterialTypes(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a material type by id.
 *
 * @mcp read
 */
export const getMaterialType = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.Types.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMaterialType(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List the material types of a substance and form pair.
 *
 * @remarks
 * Includes the built-in types.
 *
 * @mcp read
 */
export const getMaterialTypeList = defineServiceFn({
  input: z.looseObject({
    materialSubstanceId: z.string(),
    materialFormId: z.string()
  }),
  permission: Permissions.Parts.Types.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMaterialTypeList(
        ctx.asCaller.supabase,
        input.materialSubstanceId,
        input.materialFormId,
        ctx.company.id
      )
    );
  }
});

/**
 * Creates a material type for a substance and shape pair, or updates the one whose `id` is sent; a new type's id is generated
 *
 * @mcp
 */
export const upsertMaterialType = defineServiceFn({
  input: z.looseObject({
    materialSubstanceId: z.string().min(1),
    materialFormId: z.string().min(1),
    name: z.string().min(1).max(255),
    code: z.string().min(1).max(10),
    id: z.string().optional()
  }),
  permission: Permissions.Parts.Types.Edit,
  // The row is built from the known fields: the table has no audit columns,
  // so a stray createdBy or updatedBy would fail the write.
  async run(ctx, { materialSubstanceId, materialFormId, name, code, id }) {
    const row = {
      materialSubstanceId,
      materialFormId,
      name,
      code,
      companyId: ctx.company.id
    };
    return unwrap(
      ctx,
      await service.upsertMaterialType(
        ctx.asCaller.supabase,
        id ? { ...row, id } : row
      )
    );
  }
});

/**
 * Create a material substance.
 *
 * @remarks
 * Answers the new substance.
 *
 * @mcp
 */
export const createMaterialSubstance = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1).max(255),
    code: z.string().min(1).max(10),
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe("Leave out. The new substance gets its own id.")
      .optional()
  }),
  permission: Permissions.Parts.Substances.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertMaterialSubstance(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change a material substance's name or code.
 *
 * @remarks
 * Changes the substance with `id`.
 *
 * @mcp
 */
export const updateMaterialSubstance = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1).max(255),
      code: z.string().min(1).max(10),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The material substance to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Parts.Substances.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertMaterialSubstance(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Create a service.
 *
 * @remarks
 * Inserts the service's item, always counted in Each, and its service row,
 * with the item posting group and unit cost. The service's readable id is
 * its `name`: refused when a service with that name already exists.
 * `unitOfMeasureCode` is ignored. Answers the new service. Use updateService
 * to change one.
 *
 * @mcp
 */
export const createService = defineServiceFn({
  input: z.looseObject({
    id: z
      .string()
      .max(255)
      .describe("Leave out. A service's id is its name.")
      .optional(),
    readableId: z.string().optional(),
    name: z.string().min(1).max(100).describe(itemNameNote),
    description: z.string().optional().describe(itemDescriptionNote),
    mpn: z.string().optional(),
    replenishmentSystem: z.enum(["Buy", "Make"]),
    defaultMethodType: z.enum([
      "Purchase to Order",
      "Pull from Inventory",
      "Make to Order"
    ]),
    itemTrackingType: z.literal("Non-Inventory"),
    postingGroupId: z.string().optional(),
    unitOfMeasureCode: z.string().optional(),
    unitCost: z.number().min(0).optional(),
    defaultStorageUnitId: z.string().optional(),
    shelfLifeMode: z
      .enum(["NotManaged", "Fixed Duration", "Calculated", "Set on Receipt"])
      .optional(),
    shelfLifeDays: z.number().gt(0).optional(),
    shelfLifeTriggerProcessId: z.string().optional(),
    shelfLifeTriggerTiming: z.enum(["Before", "After"]).optional(),
    shelfLifeCalculateFromBom: z.boolean().optional(),
    revision: z.string().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Parts.Services.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertService(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change a service's description, replenishment settings or name.
 *
 * @remarks
 * Changes the service with `id`. Saves only the description, replenishment
 * system, default method type, custom fields and `name`: the name is also
 * the readable id, so every revision's readable id follows it.
 * `unitOfMeasureCode` is ignored: a service is always counted in Each. It
 * never changes whether the service is active: `setItemActive` does.
 *
 * @mcp
 */
export const updateService = defineServiceFn({
  input: z
    .looseObject({
      id: z
        .string()
        .max(255)
        .describe(
          "The service to change: its item id or its readable id (its name)."
        )
        .optional(),
      readableId: z.string().optional(),
      name: z.string().min(1).max(100).describe(itemNameNote),
      description: z.string().optional().describe(itemDescriptionNote),
      mpn: z.string().optional(),
      replenishmentSystem: z.enum(["Buy", "Make"]),
      defaultMethodType: z.enum([
        "Purchase to Order",
        "Pull from Inventory",
        "Make to Order"
      ]),
      itemTrackingType: z.literal("Non-Inventory"),
      postingGroupId: z.string().optional(),
      unitOfMeasureCode: z.string().optional(),
      unitCost: z.number().min(0).optional(),
      defaultStorageUnitId: z.string().optional(),
      shelfLifeMode: z
        .enum(["NotManaged", "Fixed Duration", "Calculated", "Set on Receipt"])
        .optional(),
      shelfLifeDays: z.number().gt(0).optional(),
      shelfLifeTriggerProcessId: z.string().optional(),
      shelfLifeTriggerTiming: z.enum(["Before", "After"]).optional(),
      shelfLifeCalculateFromBom: z.boolean().optional(),
      revision: z.string().optional(),
      customFields: customFieldValues.optional()
    })
    .required({ id: true }),
  permission: Permissions.Parts.Services.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertService(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Create a unit of measure.
 *
 * @remarks
 * Answers the new unit's `id`.
 *
 * @mcp
 */
export const createUnitOfMeasure = defineServiceFn({
  input: z.looseObject({
    code: z.string().min(1).max(10),
    name: z.string().min(1).max(50),
    active: z
      .boolean()
      .describe(
        "Inactive units stay out of the unit pickers. Defaults to true."
      )
      .optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Parts.Units.Create,
  async run(ctx, input) {
    // A create only creates: an `id` would make the upsert below change
    // an existing record instead.
    const { id: _id, ...fields } = input;
    return service.upsertUnitOfMeasure(
      ctx.db,
      payload(ctx, fields).forCreate()
    );
  }
});

/**
 * Turn units of measure on or off
 *
 * @remarks
 * Every company holds Carbon's standard units of measure; the units of the
 * other measurement system start inactive. An inactive unit stays out of the
 * unit pickers, and records that use it keep it. Each (EA) is always active and
 * is left unchanged.
 *
 * @param ids - Ids of the units to change.
 * @param active - true to turn the units on, false to turn them off.
 * @returns `updated`, the ids of the units changed.
 *
 * @mcp
 */
export const updateUnitsOfMeasureActive = defineServiceFn({
  input: z.object({
    ids: z.array(z.string().min(1)).min(1),
    active: z.boolean()
  }),
  permission: Permissions.Parts.Units.Edit,
  async run(ctx, input) {
    const result = await service.updateUnitsOfMeasureActive(
      ctx.asCaller.supabase,
      {
        companyId: ctx.company.id,
        ids: input.ids,
        active: input.active,
        updatedBy: ctx.auditUserId
      }
    );
    if (result.error) {
      return new InternalError({
        message: "Failed to update units of measure",
        cause: result.error
      });
    }
    return { updated: (result.data ?? []).map((unit) => unit.id) };
  }
});

/**
 * Change a unit of measure's code, name or active flag.
 *
 * @remarks
 * Changes the unit with `id`.
 *
 * @mcp
 */
export const updateUnitOfMeasure = defineServiceFn({
  input: z
    .looseObject({
      code: z.string().min(1).max(10),
      name: z.string().min(1).max(50),
      active: z
        .boolean()
        .describe("Inactive units stay out of the unit pickers.")
        .optional(),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The unit of measure to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Parts.Units.Edit,
  async run(ctx, input) {
    return service.upsertUnitOfMeasure(ctx.db, payload(ctx, input).forUpdate());
  }
});

/**
 * Create a tool, with its cost, storage unit and shelf life.
 *
 * @remarks
 * Writes the item and its tool row, its item group and unit cost, default
 * storage unit and shelf life together (`insertTypedItem`): a refused step
 * creates nothing and leaves the number free. A number another item has is a
 * conflict. Returns the new item's id.
 *
 * @param id - The new tool's number (its readable id).
 *
 * @mcp
 */
export const createTool = defineServiceFn({
  input: z.looseObject({
    id: z.string().min(1).max(255),
    readableId: z.string().optional(),
    name: z.string().min(1).max(255).describe(itemNameNote),
    description: z.string().optional().describe(itemDescriptionNote),
    mpn: z.string().optional(),
    replenishmentSystem: z.enum(["Buy", "Make", "Buy and Make"]),
    defaultMethodType: z.enum([
      "Purchase to Order",
      "Pull from Inventory",
      "Make to Order"
    ]),
    itemTrackingType: z.enum(["Inventory", "Non-Inventory", "Serial", "Batch"]),
    postingGroupId: z.string().optional(),
    unitOfMeasureCode: z.string().min(1),
    unitCost: z.number().min(0).optional(),
    defaultStorageUnitId: z.string().optional(),
    shelfLifeMode: z
      .enum(["NotManaged", "Fixed Duration", "Calculated", "Set on Receipt"])
      .optional(),
    shelfLifeDays: z.number().gt(0).optional(),
    shelfLifeTriggerProcessId: z.string().optional(),
    shelfLifeTriggerTiming: z.enum(["Before", "After"]).optional(),
    shelfLifeCalculateFromBom: z.boolean().optional(),
    revision: z.string().min(1),
    modelUploadId: z.string().optional(),
    lotSize: z.number().min(0).optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Parts.Tools.Create,
  async run(ctx, input) {
    const created = unwrap(
      ctx,
      await service.insertTypedItem(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        "Tool",
        payload(ctx, input).forCreate()
      )
    );
    if (isServiceError(created)) return created;
    return { id: created.id };
  }
});

/**
 * Get supplier price breaks for several items, in the base currency per inventory unit.
 *
 * @remarks
 * Pools the price breaks of every supplier of each item, converted at
 * today's exchange rates, keyed by item id. Used to cost a bill of
 * materials.
 *
 * @param itemIds - The items to price.
 *
 * @mcp read
 */
export const getSupplierPriceBreaksForItems = defineServiceFn({
  input: z.looseObject({ itemIds: z.array(z.string()) }),
  permission: anyOfRule("item", "View"),
  async run(ctx, input) {
    return await utils.getSupplierPriceBreaksForItems(
      ctx.asCaller.supabase,
      payload(ctx, input.itemIds).build()
    );
  }
});

/**
 * Get a change notice by id.
 *
 * @mcp read
 */
export const getChangeNotice = defineServiceFn({
  input: z.looseObject({ changeNoticeId: z.string() }),
  permission: Permissions.Parts.ChangeNotices.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getChangeNotice(
        ctx.asCaller.supabase,
        input.changeNoticeId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the company's change notices.
 *
 * @remarks
 * `search` matches the number and name.
 *
 * @mcp read
 */
export const getChangeNotices = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Parts.ChangeNotices.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getChangeNotices(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Change a change notice's fields.
 *
 * @remarks
 * Changes the notice with `id`. Refused (`rule`) when the notice cannot be
 * edited at its stage. The reason for change and description are engineering
 * fields; the rest are workflow fields.
 *
 * @mcp
 */
export const updateChangeNotice = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    changeOrderId: z.string().optional(),
    name: z.string().optional(),
    type: z.enum(["Engineering", "Manufacturing", "Documentation"]).optional(),
    priority: z.enum(changeNoticePriority).nullable().optional(),
    changeOrderTypeId: z.string().nullable().optional(),
    nonConformanceId: z.string().nullable().optional(),
    openDate: z.string().optional(),
    reasonForChange: optionalTiptapDoc,
    description: optionalTiptapDoc,
    dueDate: z.string().nullable().optional(),
    assignee: z.string().nullable().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Parts.ChangeNotices.Edit,
  async run(ctx, input) {
    const locked = await service.requireChangeNoticeEditable(
      ctx.asCaller.supabase,
      {
        changeNoticeId: input.id,
        companyId: ctx.company.id,
        scope:
          input.reasonForChange !== undefined || input.description !== undefined
            ? "engineering"
            : "workflow"
      }
    );
    if (locked) return new RuleError({ message: locked.error.message });
    return unwrap(
      ctx,
      await service.updateChangeNotice(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Delete a change notice and discard the drafts it made.
 *
 * @remarks
 * Discards each affected item's draft make method, or the inactive item a
 * Revision or New Part drafted, then removes the notice and its affected
 * items. A draft that cannot be discarded keeps the notice. Cancels the
 * notice's pending approval requests.
 *
 * @param changeNoticeId - The change notice's id (`co_…`), not its readable
 *   number.
 *
 * @mcp destructive
 */
export const deleteChangeNotice = defineServiceFn({
  input: z.looseObject({ changeNoticeId: z.string() }),
  permission: Permissions.Parts.ChangeNotices.Full,
  async run(ctx, input) {
    const deleted = unwrap(
      ctx,
      await service.deleteChangeNotice(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        input.changeNoticeId,
        ctx.company.id
      )
    );
    if (isServiceError(deleted)) return deleted;

    // approvalRequest.documentId has no foreign key, so a pending request
    // would outlive the notice in the approvers' lists.
    const cancelled = await cancelPendingApprovals(ctx.asSystem.supabase, {
      documentType: "changeOrder",
      documentIds: [input.changeNoticeId],
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (cancelled.error) {
      logger.error("Failed to cancel change notice approval requests", {
        companyId: ctx.company.id,
        changeNoticeId: input.changeNoticeId,
        error: cancelled.error
      });
    }
    return deleted;
  }
});

/**
 * List the company's change notice types.
 *
 * @remarks
 * `search` matches the name.
 *
 * @mcp read
 */
export const getChangeNoticeTypes = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Parts.ChangeNoticeTypes.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getChangeNoticeTypes(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List every change notice type, for a picker.
 *
 * @mcp read
 */
export const getChangeNoticeTypesList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Parts.ChangeNotices.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getChangeNoticeTypesList(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a change notice type by id.
 *
 * @mcp read
 */
export const getChangeNoticeType = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.ChangeNoticeTypes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getChangeNoticeType(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Create a change notice type.
 *
 * @remarks
 * Answers the new type's `id`.
 *
 * @mcp
 */
export const createChangeNoticeType = defineServiceFn({
  input: z.looseObject({
    name: z.string(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Parts.ChangeNoticeTypes.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertChangeNoticeType(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change a change notice type's name.
 *
 * @remarks
 * Changes the type with `id`.
 *
 * @mcp
 */
export const updateChangeNoticeType = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    name: z.string(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Parts.ChangeNoticeTypes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertChangeNoticeType(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Delete a change notice type.
 *
 * @remarks
 * Removes the type with `id`. Fails when no such type can be deleted by the
 * caller, or the database refuses it.
 *
 * @mcp destructive
 */
export const deleteChangeNoticeType = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.ChangeNoticeTypes.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteChangeNoticeType(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Add an item to a change notice, and draft its change.
 *
 * @remarks
 * Adds the item as an affected item, last in the notice's order, with the
 * change type, then creates the draft the type needs: a Draft make method
 * for a Version, or a new inactive item for a Revision, Replacement Part or
 * New Part. For a bought item, a Version change is made a Revision. With
 * `newPart`, mints a new inactive Part or Tool as a New Part. When the draft
 * cannot be made, the affected item is removed again. Needs the notice's
 * engineering scope to be editable.
 *
 * @param changeNoticeId - The change notice's id (`co_…`).
 * @param itemId - The item that changes. Leave out for a New Part.
 * @param revision - The label of the new revision, for a Revision.
 * @param newPart - A new Part or Tool to mint, for a New Part.
 *
 * @mcp destructive
 */
export const addChangeNoticeAffectedItem = defineServiceFn({
  input: z.looseObject({
    changeNoticeId: z.string(),
    itemId: z.string().optional(),
    changeType: z.enum(["Version", "Revision", "Replacement Part", "New Part"]),
    revision: z.string().optional(),
    newPart: z
      .looseObject({
        readableId: z.string(),
        name: z.string(),
        itemType: z.enum(["Part", "Tool"]),
        replenishmentSystem: z.enum(["Buy", "Make", "Buy and Make"]),
        itemTrackingType: z
          .enum(["Inventory", "Non-Inventory", "Serial", "Batch"])
          .optional()
      })
      .optional()
  }),
  permission: Permissions.Parts.ChangeNotices.Create,
  async run(ctx, input) {
    // A New Part creates an item, so it needs Create on that type's page too;
    // so does a change that mints one from the affected item.
    if (input.newPart) {
      const lacking = ctx.lacks(itemPageGate(input.newPart.itemType, "Create"));
      if (lacking) return lacking;
    } else if (input.itemId) {
      const minted = await service.changeNoticeNewItemGate(
        ctx.asCaller.supabase,
        {
          itemId: input.itemId,
          changeType: input.changeType,
          companyId: ctx.company.id
        }
      );
      if (minted.error) {
        return new InternalError({
          message: "Failed to read the change notice's item",
          cause: minted.error
        });
      }
      const minting = minted.data && ctx.lacks(minted.data);
      if (minting) return minting;
    }
    const locked = await service.requireChangeNoticeEditable(
      ctx.asCaller.supabase,
      {
        changeNoticeId: input.changeNoticeId,
        companyId: ctx.company.id,
        scope: "engineering"
      }
    );
    if (locked) return new RuleError({ message: locked.error.message });
    return unwrap(
      ctx,
      await service.addChangeNoticeAffectedItem(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        {
          ...payload(ctx, input).withUser().forUpsert(),
          inPerson: ctx.inPerson
        }
      )
    );
  }
});

/**
 * Change an affected item's change type, and rebuild its draft.
 *
 * @remarks
 * Discards the current draft and drafts again for the new type, so edits
 * made to the draft are lost. A New Part cannot be switched, and no item can
 * be switched to New Part. Refused when the notice was updated by someone
 * else.
 *
 * @param id - The affected item's id.
 *
 * @mcp
 */
export const updateChangeNoticeAffectedItemChangeType = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    changeType: z.enum(["Version", "Revision", "Replacement Part", "New Part"])
  }),
  permission: Permissions.Parts.ChangeNotices.Edit,
  async run(ctx, input) {
    const locked = await service.requireChangeNoticeChildEditable(
      ctx.asCaller.supabase,
      {
        table: "changeOrderAffectedItem",
        id: input.id,
        companyId: ctx.company.id,
        scope: "engineering"
      }
    );
    if (locked) return new RuleError({ message: locked.error.message });
    const minted = await service.changeNoticeNewItemGate(
      ctx.asCaller.supabase,
      {
        affectedItemId: input.id,
        changeType: input.changeType,
        companyId: ctx.company.id
      }
    );
    if (minted.error) {
      return new InternalError({
        message: "Failed to read the change notice's item",
        cause: minted.error
      });
    }
    const minting = minted.data && ctx.lacks(minted.data);
    if (minting) return minting;
    const switched = await service.updateChangeNoticeAffectedItemChangeType(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      { ...payload(ctx, input).withUser().forUpdate(), inPerson: ctx.inPerson }
    );
    if (switched.error?.message === service.changeNoticeUpdatedElsewhere) {
      return new ConflictError({ message: switched.error.message });
    }
    return unwrap(ctx, switched);
  }
});

/**
 * Set how an affected item is phased out and replaced.
 *
 * @remarks
 * Writes the supersession mode and the discontinuation and successor
 * effectivity dates of the affected item with `id`. Needs the notice's
 * engineering scope to be editable.
 *
 * @param id - The affected item's id.
 *
 * @mcp
 */
export const updateChangeNoticeAffectedItemCutover = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    supersessionMode: z.enum([
      "Consume First",
      "Prefer New",
      "Stock Only",
      "No Stock"
    ]),
    discontinuationDate: z.string().optional(),
    successorEffectivityDate: z.string().optional()
  }),
  permission: Permissions.Parts.ChangeNotices.Edit,
  async run(ctx, input) {
    const locked = await service.requireChangeNoticeChildEditable(
      ctx.asCaller.supabase,
      {
        table: "changeOrderAffectedItem",
        id: input.id,
        companyId: ctx.company.id,
        scope: "engineering"
      }
    );
    if (locked) return new RuleError({ message: locked.error.message });
    return unwrap(
      ctx,
      await service.updateChangeNoticeAffectedItemCutover(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().forUpdate()
      )
    );
  }
});

/**
 * List the items a change notice changes, with each change type, draft and cutover.
 *
 * @remarks
 * Every affected item of the change notice, in the notice's order, as its
 * page lists them: the change type, the draft method and new item it made,
 * the cutover, and `item` (the affected item's part number, name and type).
 *
 * @param changeNoticeId - The change notice's id (`co_…`), not its readable number.
 *
 * @mcp read
 */
export const getChangeNoticeAffectedItems = defineServiceFn({
  input: z.looseObject({ changeNoticeId: z.string() }),
  permission: Permissions.Parts.ChangeNotices.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getChangeNoticeAffectedItems(
        ctx.asCaller.supabase,
        input.changeNoticeId,
        ctx.company.id
      )
    );
  }
});

/**
 * Remove an affected item from a change notice, and discard its draft.
 *
 * @remarks
 * Discards the draft make method, or the inactive item a Revision or New
 * Part made, then removes the affected item. A draft that cannot be
 * discarded keeps it. Needs the notice's engineering scope to be editable.
 *
 * @param id - The affected item's id.
 *
 * @mcp destructive
 */
export const removeChangeNoticeAffectedItem = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.ChangeNotices.Full,
  async run(ctx, input) {
    const locked = await service.requireChangeNoticeChildEditable(
      ctx.asCaller.supabase,
      {
        table: "changeOrderAffectedItem",
        id: input.id,
        companyId: ctx.company.id,
        scope: "engineering"
      }
    );
    if (locked) return new RuleError({ message: locked.error.message });
    return unwrap(
      ctx,
      await service.removeChangeNoticeAffectedItem(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * List the change notices raised from a non-conformance.
 *
 * @mcp read
 */
export const getChangeNoticesForNonConformance = defineServiceFn({
  input: z.looseObject({ nonConformanceId: z.string() }),
  permission: Permissions.Parts.ChangeNotices.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getChangeNoticesForNonConformance(
        ctx.asCaller.supabase,
        input.nonConformanceId,
        ctx.company.id
      )
    );
  }
});

/**
 * List a change notice's action tasks in order.
 *
 * @remarks
 * Each task carries its linked Linear and Jira issues.
 *
 * @mcp read
 */
export const getChangeNoticeActions = defineServiceFn({
  input: z.looseObject({ changeNoticeId: z.string() }),
  permission: Permissions.Parts.ChangeNotices.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getChangeNoticeActions(
        ctx.asCaller.supabase,
        input.changeNoticeId,
        ctx.company.id
      )
    );
  }
});

/**
 * Set the status of a change notice action task.
 *
 * @remarks
 * Completed stamps the completion date in the company's timezone. Only the
 * transitions the task's status allows are taken.
 *
 * @param id - The action task's id.
 *
 * @mcp
 */
export const updateChangeNoticeActionStatus = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    status: z.enum(["Pending", "In Progress", "Completed", "Skipped"])
  }),
  permission: Permissions.Parts.ChangeNotices.Edit,
  async run(ctx, input) {
    const locked = await service.requireChangeNoticeChildEditable(
      ctx.asCaller.supabase,
      {
        table: "changeOrderActionTask",
        id: input.id,
        companyId: ctx.company.id,
        scope: "workflow"
      }
    );
    if (locked) return new RuleError({ message: locked.error.message });
    return unwrap(
      ctx,
      await service.updateChangeNoticeActionStatus(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().forUpdate()
      )
    );
  }
});

/**
 * Delete a change notice action task.
 *
 * @remarks
 * Removes the task with `id`. Needs the notice's workflow scope to be
 * editable.
 *
 * @param id - The action task's id.
 *
 * @mcp destructive
 */
export const deleteChangeNoticeAction = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.ChangeNotices.Full,
  async run(ctx, input) {
    const locked = await service.requireChangeNoticeChildEditable(
      ctx.asCaller.supabase,
      {
        table: "changeOrderActionTask",
        id: input.id,
        companyId: ctx.company.id,
        scope: "workflow"
      }
    );
    if (locked) return new RuleError({ message: locked.error.message });
    return unwrap(
      ctx,
      await service.deleteChangeNoticeAction(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Set the order of a change notice's action tasks.
 *
 * @remarks
 * Needs the notice's workflow scope to be editable.
 *
 * @param updates - One entry per task: its `id` and the new `sortOrder`.
 *
 * @mcp
 */
export const updateChangeNoticeActionOrder = defineServiceFn({
  input: z.looseObject({
    changeNoticeId: z.string(),
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: Permissions.Parts.ChangeNotices.Edit,
  async run(ctx, input) {
    const locked = await service.requireChangeNoticeEditable(
      ctx.asCaller.supabase,
      {
        changeNoticeId: input.changeNoticeId,
        companyId: ctx.company.id,
        scope: "workflow"
      }
    );
    if (locked) return new RuleError({ message: locked.error.message });
    return await service.updateChangeNoticeActionOrder(
      ctx.asSystem.pg,
      ctx.company.id,
      ctx.auditUserId,
      input.changeNoticeId,
      payload(ctx, input.updates).forUpdate()
    );
  }
});

/**
 * List the required actions a change notice can ask for.
 *
 * @mcp read
 */
export const getChangeNoticeRequiredActions = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Parts.ChangeNoticeActions.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getChangeNoticeRequiredActions(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List every required action, for a picker.
 *
 * @mcp read
 */
export const getChangeNoticeRequiredActionsList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Parts.ChangeNoticeActions.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getChangeNoticeRequiredActionsList(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a required action by id.
 *
 * @mcp read
 */
export const getChangeNoticeRequiredAction = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.ChangeNoticeActions.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getChangeNoticeRequiredAction(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Add a required action for change notices, or change one.
 *
 * @remarks
 * With `id`, changes that action's name and active flag. Without it, adds
 * one.
 *
 * @param id - The action to change. Leave out to add one.
 *
 * @mcp
 */
export const upsertChangeNoticeRequiredAction = defineServiceFn({
  input: z.looseObject({
    id: z.string().optional(),
    name: z.string(),
    active: z.boolean()
  }),
  permission: Permissions.Parts.ChangeNoticeActions.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertChangeNoticeRequiredAction(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().forUpsert()
      )
    );
  }
});

/**
 * Delete a required action.
 *
 * @remarks
 * Removes the action with `id`. Fails when no such action can be deleted by
 * the caller, or the database refuses it.
 *
 * @mcp destructive
 */
export const deleteChangeNoticeRequiredAction = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Parts.ChangeNoticeActions.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteChangeNoticeRequiredAction(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Replace a change notice's action tasks with the given required actions.
 *
 * @remarks
 * Adds a task for each required action the notice does not have yet, and
 * removes the tasks whose required action is no longer listed. Needs the
 * notice's workflow scope to be editable.
 *
 * @param changeNoticeId - The change notice's id (`co_…`).
 * @param requiredActionIds - The required actions the notice should have.
 *
 * @mcp destructive
 */
export const setChangeNoticeActionTasks = defineServiceFn({
  input: z.looseObject({
    changeNoticeId: z.string(),
    requiredActionIds: z.array(z.string())
  }),
  permission: Permissions.Parts.ChangeNotices.Edit,
  async run(ctx, input) {
    const locked = await service.requireChangeNoticeEditable(
      ctx.asCaller.supabase,
      {
        changeNoticeId: input.changeNoticeId,
        companyId: ctx.company.id,
        scope: "workflow"
      }
    );
    if (locked) return new RuleError({ message: locked.error.message });
    return unwrap(
      ctx,
      await service.setChangeNoticeActionTasks(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().forUpdate()
      )
    );
  }
});

/**
 * Get what a change notice changes: for each affected item, its method, attributes and supplier parts before and after.
 *
 * @mcp read
 */
export const getChangeNoticeDiff = defineServiceFn({
  input: z.looseObject({ changeNoticeId: z.string() }),
  permission: Permissions.Parts.ChangeNotices.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getChangeNoticeDiff(
        ctx.asCaller.supabase,
        input.changeNoticeId,
        ctx.company.id
      )
    );
  }
});

/**
 * Create a presigned upload URL for an item (part/material/tool/consumable/service) document
 *
 * @mcp
 */
export const createItemDocumentUploadUrl = defineServiceFn({
  input: z.looseObject({ itemId: z.string(), name: z.string() }),
  permission: service.itemRule("Create", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createItemDocumentUploadUrl(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Get a signed download URL for an item (part/material/tool/consumable/service) document
 *
 * @remarks
 * A signed link to a file on the item's Files tab, valid for an hour
 * (`expiresIn`, in seconds). The response carries the link, never the file.
 * `name` is the file's name as `items_getItemFiles` lists it, or the name given
 * to `items_createItemDocumentUploadUrl` (an image converted on upload, such as HEIC,
 * is listed as `.jpg` or `.webp`). A file that is not there is not
 * found.
 *
 * @mcp read
 */
export const getItemDocumentDownloadUrl = defineServiceFn({
  input: z.object({ itemId: z.string().min(1), name: z.string().min(1) }),
  permission: service.itemRule("View", { id: "itemId" }),
  async run(ctx, { itemId, name }) {
    return signRecordFileUrl(ctx, {
      folder: "parts",
      entityId: itemId,
      name
    });
  }
});

/**
 * Create a presigned upload URL for a CAD model
 *
 * @remarks
 * First step of the two-step model upload: PUT the file bytes (STEP or another
 * supported format) to the returned `signedUrl`, then call `insertModelUpload`
 * with the returned `modelId`, `path` and the file's size in bytes. The file is
 * staged in the `temp-staging` bucket, as the browser upload does, so models up
 * to 2.5 GB are accepted.
 *
 * @mcp
 */
export const createModelUploadUrl = defineServiceFn({
  input: z.object({ name: z.string().min(1) }),
  // Any item page may write a model (its table's policy); the record the
  // model is attached to is checked when it is attached.
  permission: anyOfRule("item", "Edit"),
  async run(ctx, { name }) {
    return unwrap(
      ctx,
      // Signed as the system: the temp-staging bucket's storage policy needs a
      // user token, which an API key has none of. The gate above has checked
      // the caller, and the path is built here, in the caller's company.
      await service.createModelUploadUrl(ctx.asSystem.supabase, {
        companyId: ctx.company.id,
        name
      })
    );
  }
});

/**
 * Record an uploaded CAD model and attach it to records.
 *
 * @remarks
 * Second step of the model upload, and what the browser's model dropzone
 * calls. Records the model staged at `path` and makes it the model of each
 * record named: an item, a job, a sales RFQ line, a quote line and a sales
 * order line. Every record is checked first, so a wrong id leaves no model
 * behind. With none named, the model is only recorded: its id is `modelId`,
 * which you can pass as `modelUploadId` to a part or a job later. Starts the
 * optimisation, which also renders the thumbnail. Set `convert` for a STEP
 * file whose assembly structure is needed (assembly instructions, step
 * slides); it runs only while the assembler is up.
 *
 * @param modelId - The model's id, as `createModelUploadUrl` returned it.
 * @param path - The staged file's path, as `createModelUploadUrl` returned
 *   it.
 * @param name - Required. The file name, shown in the viewer.
 * @param size - Required. The file's size in bytes.
 * @param itemId - An item to attach the model to. Needs Edit on that item.
 *
 * @mcp
 */
export const insertModelUpload = defineServiceFn({
  input: z.object({
    modelId: z.string().min(1),
    path: z.string().min(1),
    name: z.string().min(1),
    size: z.number().nonnegative(),
    itemId: z.string().optional(),
    jobId: z.string().optional(),
    salesRfqLineId: z.string().optional(),
    quoteLineId: z.string().optional(),
    salesOrderLineId: z.string().optional(),
    convert: z.boolean().optional()
  }),
  // Any item page may write a model; an item it is attached to needs its own
  // page, and the other records their own policies.
  permission: anyOfRule("item", "Edit"),
  async run(ctx, input) {
    if (!service.isModelUploadPath(ctx.company.id, input.modelId, input.path)) {
      return new ValidationError({ message: "Invalid model path" });
    }
    if (input.itemId) {
      const refused = await ctx.check(
        service.itemRule("Edit", { id: "itemId" }),
        { itemId: input.itemId }
      );
      if (refused) return refused;
    }
    // Conversion is lazy by default: most models never become assemblies.
    const convert = !!input.convert && (await isAssemblerServiceHealthy());
    return unwrap(
      ctx,
      await service.insertModelUpload(ctx.asCaller.supabase, {
        ...input,
        convert,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      })
    );
  }
});

/**
 * Create a presigned upload URL for an item's thumbnail
 *
 * @remarks
 * PUT the image (PNG, JPEG or WebP) to the returned `signedUrl`, then call
 * `updateItemThumbnail` with the returned `path`. An item's own thumbnail is
 * shown in place of the one rendered from its model.
 *
 * @mcp
 */
export const createItemThumbnailUploadUrl = defineServiceFn({
  input: z.object({ itemId: z.string().min(1), name: z.string().min(1) }),
  permission: service.itemRule("Edit", { id: "itemId" }),
  async run(ctx, input) {
    const owned = await refuseUnlessOwned(ctx, "item", { id: input.itemId });
    if (owned) return owned;
    return unwrap(
      ctx,
      await service.createItemThumbnailUploadUrl(ctx.asCaller.supabase, {
        ...input,
        companyId: ctx.company.id
      })
    );
  }
});

/**
 * Set or clear an item's thumbnail
 *
 * @remarks
 * Sets the thumbnail to an image uploaded with `createItemThumbnailUploadUrl`,
 * or clears it (`thumbnailPath: null`) to show the one rendered from the item's
 * model.
 *
 * @mcp
 */
export const updateItemThumbnail = defineServiceFn({
  input: z.object({
    itemId: z.string().min(1),
    thumbnailPath: z.string().min(1).nullable()
  }),
  permission: service.itemRule("Edit", { id: "itemId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateItemThumbnail(ctx.asCaller.supabase, {
        ...input,
        companyId: ctx.company.id,
        updatedBy: ctx.auditUserId
      })
    );
  }
});

/**
 * Get how many of an item can be made now and what limits it
 *
 * @remarks
 * Answers "how many can we make?" and "what is short?" for one item at one
 * location, through every level of its active make methods. Subassemblies in
 * stock are used before they are built; a component shared by several
 * subassemblies is counted once; required quantities include each item's
 * scrap allowance, as a job's do. Available stock is on hand less what open
 * jobs, sales orders and project materials have committed.
 * `quantityBuildable` is the answer; `quantityBuildableFromOnHand` is what
 * using committed stock too would allow. Both count only what more can be
 * started. What is already being made is beside them: `jobs` lists the
 * item's open jobs at the location (jobs made for a sales order included),
 * the most urgent first, with the good units each has left to finish
 * (`quantityRemaining`). `hasAllParts` says whether stock covers everything
 * the job still has to issue (stock goes first to the jobs it can finish); it
 * is null when a job material's unit differs from its item's stock unit.
 * `quantityReadyToFinish` and `quantityWaitingOnParts` split
 * `quantityInProduction` on that, and `jobShortages` lists what the waiting
 * jobs lack, to buy or to make (`isMade`). `components` lists every item
 * below, the most limiting first: `quantityBuildableAlone` is how many that
 * component alone allows, and `quantityShort` what is missing at
 * `targetQuantity`. A Make to Order line's subassembly is built, not drawn
 * from stock, as a job builds it. When `unitMismatches` (a BOM line's unit
 * differs from its item's stock unit) or `cycleItems` (the BOM contains
 * itself) is not empty, the quantities are null and the BOM must be corrected
 * first. Writes nothing.
 *
 * @param itemId - The item to make.
 * @param locationId - The location whose stock is counted.
 * @param targetQuantity - Explode the BOM at this quantity to list what is short. Default: one more than can be made.
 *
 * @mcp read
 */
export const getBuildableQuantity = defineServiceFn({
  input: z.object({
    itemId: z.string().min(1),
    locationId: z.string().min(1),
    targetQuantity: z.number().int().positive().optional()
  }),
  permission: service.itemRule("View", { id: "itemId" }),

  async run(ctx, { itemId, locationId, targetQuantity }) {
    const buildable = await Result.tryPromise({
      try: async () => {
        // The calculation reads by company, so another company's location (or
        // a mistyped one) would answer with no stock rather than refuse. Checked
        // first: the lookup is one primary-key read, the calculation is not.
        const location = await ctx.asSystem.pg
          .selectFrom("location")
          .select("id")
          .where("id", "=", locationId)
          .where("companyId", "=", ctx.company.id)
          .executeTakeFirst();
        if (!location)
          return new NotFoundError({ message: "Location not found" });

        const result = await loadBuildable(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          itemId,
          locationId,
          targetQuantity
        });
        return result ?? new NotFoundError({ message: "Item not found" });
      },
      catch: (cause) =>
        new InternalError({
          message: "Failed to calculate buildable quantity",
          cause
        })
    });
    if (buildable.isErr()) return buildable.error;
    return buildable.value;
  }
});

/**
 * Commit a changeset to an item's make method
 *
 * @remarks
 * Applies every change to a Draft make method version as one revision, or
 * none. `baseRevision` is the revision the changes were made on: when another
 * commit came first the call is refused as a conflict that names the later
 * commits and the fields both changed. A refused change names its rule. The
 * same `idempotencyKey` returns the first call's revision. The routing's
 * corrections are the entities `correction` and `correctionTrigger`, named by
 * id; a change with `level` edits a correction's own rows in the same
 * revision.
 *
 * @param makeMethodId - The Draft make method version
 * @param baseRevision - The revision the changes were made on
 * @param changes - Creates, updates, moves and deletes, by lineage id
 * @param idempotencyKey - A key the caller chooses, to retry safely
 *
 * @mcp
 */
export const commitItemMethod = defineServiceFn({
  input: methodCommitFieldsValidator.extend({
    makeMethodId: z.string().min(1)
  }),
  permission: service.itemRule("Edit", {
    id: "makeMethodId",
    from: "makeMethod",
    path: [["itemId", "item"]]
  }),
  run: (ctx, { makeMethodId, ...input }) =>
    service.runMethodCommit(ctx, { type: "make", id: makeMethodId }, input)
});

/**
 * Add or change a correction of a make method.
 *
 * @remarks
 * Commits through the method's history, as an editor's save of the
 * correction does: a Draft version only, and refused as `commitItemMethod`
 * refuses (`name_taken`, `invalid_value`, `correction_target`).
 */
export const upsertMethodCorrection = defineServiceFn({
  input: methodCorrectionValidator,
  permission: makeMethodEditRule,
  async run(
    ctx,
    {
      id,
      makeMethodId,
      targetMethodOperationId,
      targetMethodOperationStepId,
      maxAttempts,
      order,
      ...rest
    }
  ) {
    const fields = {
      name: rest.name,
      description: rest.description ?? null,
      returnTo: rest.returnTo,
      targetOperation: targetMethodOperationId
        ? { id: targetMethodOperationId }
        : null,
      targetStep: targetMethodOperationStepId
        ? { id: targetMethodOperationStepId }
        : null,
      maxAttempts: maxAttempts ?? null,
      ...(order !== undefined && { order })
    };
    return service.commitItemMethodRows(
      ctx,
      {
        on: { method: makeMethodId },
        changes: [
          id
            ? { op: "update", entity: "correction", id, fields }
            : { op: "create", entity: "correction", ref: "correction", fields }
        ],
        message: id ? "Change correction" : "Add correction"
      },
      (commit) => ({ id: id ?? commit.created.correction!.id })
    );
  }
});

/**
 * Delete a correction of a make method.
 *
 * @remarks
 * Its operations, parts and the step results that led to it go with it, each
 * in the method's history.
 */
export const deleteMethodCorrection = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: service.itemRule("Full", { id: "id", from: "methodCorrection" }),
  async run(ctx, { id }) {
    const correction = await ctx.asSystem.pg
      .selectFrom("methodCorrection")
      .select("makeMethodId")
      .where("id", "=", id)
      .where("companyId", "=", ctx.company.id)
      .executeTakeFirst();
    if (!correction)
      return new NotFoundError({ message: "Correction not found" });
    return service.commitItemMethodRows(
      ctx,
      {
        on: { method: correction.makeMethodId },
        changes: [{ op: "delete", entity: "correction", id }],
        message: "Delete correction"
      },
      () => ({ id })
    );
  }
});

/**
 * Map one step result to a correction, or clear its mapping.
 *
 * @remarks
 * A result that already leads to a correction is moved to this one; an empty
 * `methodCorrectionId` clears it. Commits through the method's history.
 */
export const setMethodCorrectionTrigger = defineServiceFn({
  input: methodCorrectionTriggerValidator,
  permission: service.itemRule("Edit", {
    id: "methodOperationStepId",
    from: "methodOperationStep"
  }),
  async run(ctx, input) {
    const db = ctx.asSystem.pg;
    const companyId = ctx.company.id;
    const listValue = input.listValue ?? null;
    const measurementCondition = input.measurementCondition ?? null;
    const [step, existing] = await Promise.all([
      db
        .selectFrom("methodOperationStep as s")
        .innerJoin("methodOperation as o", (join) =>
          join
            .onRef("o.id", "=", "s.operationId")
            .onRef("o.companyId", "=", "s.companyId")
        )
        .select(["o.makeMethodId", "o.methodCorrectionId"])
        .where("s.id", "=", input.methodOperationStepId)
        .where("s.companyId", "=", companyId)
        .executeTakeFirst(),
      db
        .selectFrom("methodCorrectionTrigger")
        .select("id")
        .where("methodOperationStepId", "=", input.methodOperationStepId)
        .where("companyId", "=", companyId)
        .where((eb) =>
          listValue !== null
            ? eb("listValue", "=", listValue)
            : eb("measurementCondition", "=", measurementCondition)
        )
        .executeTakeFirst()
    ]);
    if (!step) return new NotFoundError({ message: "Step not found" });
    if (step.methodCorrectionId)
      return new RuleError({
        message: "A step inside a correction can't start another correction"
      });
    const correction = input.methodCorrectionId
      ? { id: input.methodCorrectionId }
      : null;
    if (!existing && !correction) return { id: null };
    const change: service.MethodRowChange = !correction
      ? { op: "delete", entity: "correctionTrigger", id: existing!.id }
      : existing
        ? {
            op: "update",
            entity: "correctionTrigger",
            id: existing.id,
            fields: { correction }
          }
        : {
            op: "create",
            entity: "correctionTrigger",
            ref: "trigger",
            parent: { id: input.methodOperationStepId },
            fields: { correction, listValue, measurementCondition }
          };
    return service.commitItemMethodRows(
      ctx,
      {
        on: { method: step.makeMethodId },
        changes: [change],
        message: correction ? "Map a step result" : "Clear a step result"
      },
      (commit) =>
        correction
          ? { id: existing?.id ?? commit.created.trigger!.id }
          : { id: null }
    );
  }
});

/**
 * Get a method's rows, links and head revision
 *
 * @remarks
 * One level of a method: its operations, steps, slides, parameters, tools and
 * materials, with the step links and points of use. `root.revision` is the
 * base a commit names. A job's document also holds the work the floor
 * recorded. `corrections` are the make method's or the job's corrections,
 * `rework` the rework a job ran, and `childMethods` the child level of each
 * Make part.
 *
 * @param root - The method: `{ type: "make" | "quote" | "job", id }`
 *
 * @mcp read
 */
export const getMethodDocument = defineServiceFn({
  input: z.object({ root: methodRootValidator }),
  permission: "employee",
  async run(ctx, { root }) {
    const refused = await ctx.check(
      service.methodRootRule("View", root.type),
      root
    );
    if (refused) return refused;
    const doc = await service.readMethodDocument(
      ctx.asSystem.pg,
      root,
      ctx.company.id
    );
    return doc
      ? utils.methodDocumentJson(doc)
      : new NotFoundError({ message: "Method not found" });
  }
});

/**
 * Get the own rows of an item method's corrections
 *
 * @remarks
 * Each correction's own operations, steps, slides, parameters, tools and
 * parts, as one document per correction, keyed by correction id. A change
 * with `level` edits these. A correction of another method is left out.
 *
 * @param makeMethodId - The item method
 * @param correctionIds - Its corrections, from the routing's `correctionRows`
 *
 * @mcp read
 */
export const getMethodCorrectionDocuments = defineServiceFn({
  input: z.object({
    makeMethodId: z.string().min(1),
    correctionIds: z.array(z.string().min(1)).max(200)
  }),
  permission: "employee",
  async run(ctx, { makeMethodId, correctionIds }) {
    const refused = await ctx.check(service.methodRootRule("View", "make"), {
      type: "make",
      id: makeMethodId
    });
    if (refused) return refused;
    const docs = await service.readCorrectionDocuments(
      ctx.asSystem.pg,
      makeMethodId,
      correctionIds,
      ctx.company.id
    );
    return Object.fromEntries(
      [...docs].map(([id, doc]) => [id, utils.methodDocumentJson(doc)])
    );
  }
});

/**
 * Preview a commit to a method
 *
 * @remarks
 * Plans the changes as a commit would, against the method's head revision,
 * and writes nothing. `diff` is what the commit would write, row by row, in
 * the shape its history keeps. `refusals` are the changes it would refuse:
 * a commit applies none of them while one is refused. `conflicts` are the
 * fields a commit after `baseRevision` also changed, each with its value at
 * the base (`base`), after that commit (`theirs`) and in the changes
 * (`yours`). A method that takes no commits is refused, as a commit is.
 *
 * @param root - The method: `{ type: "make" | "quote" | "job", id }`
 * @param baseRevision - The revision the changes were made on
 * @param changes - Creates, updates, moves and deletes, by lineage id
 * @param proposal - Plan a change request: View is enough, and a rule must cover the method
 * @param onWaiting - With `proposal`, plan on the method with your own open requests in place, as `getWaitingMethod` reads it
 *
 * @mcp read
 */
export const previewMethodCommit = defineServiceFn({
  input: methodCommitPreviewValidator.extend({ root: methodRootValidator }),
  permission: "employee",
  async run(ctx, input) {
    // A proposal needs only what submitting one needs: View and a rule that
    // covers the method.
    const refused = await ctx.check(
      service.methodRootRule(input.proposal ? "View" : "Edit", input.root.type),
      input.root
    );
    if (refused) return refused;
    if (
      input.proposal &&
      !(await service.methodApprovalRule(
        ctx.asSystem.supabase,
        ctx.asSystem.pg,
        input.root,
        ctx.company.id
      ))
    ) {
      return new RuleError({
        message: "This method needs no approval. Save the change instead."
      });
    }
    const { onWaiting, ...commit } = input;
    const result = await service.previewMethodCommit(
      ctx.asSystem.pg,
      {
        ...commit,
        ...(input.proposal && onWaiting && { waitingOf: ctx.auditUserId })
      },
      ctx.company.id
    );
    if ("diff" in result) return result;
    return result.error === "not_found"
      ? new NotFoundError({ message: "The method is not found" })
      : new RuleError({ message: result.message });
  }
});

/**
 * Get a summary of a method level
 *
 * @remarks
 * One level of a method at a glance: its operations in order, each with its
 * process, work center and number of steps, the number of materials, and how
 * many changes your unsaved draft holds. `status` is the status that locks
 * the method: the make method's, the quote's or the job's.
 *
 * @param root - The method: `{ type: "make" | "quote" | "job", id }`
 *
 * @mcp read
 */
export const getMethodSummary = defineServiceFn({
  input: z.object({ root: methodRootValidator }),
  permission: "employee",
  async run(ctx, { root }) {
    const refused = await ctx.check(
      service.methodRootRule("View", root.type),
      root
    );
    if (refused) return refused;
    const summary = await service.getMethodSummary(
      ctx.asSystem.pg,
      root,
      ctx.auditUserId,
      ctx.company.id
    );
    return summary ?? new NotFoundError({ message: "Method not found" });
  }
});

/**
 * Get your unsaved draft of a method, and who else is editing it
 *
 * @remarks
 * The draft is private to you. `editors` lists the other people who saved a
 * draft of the method in the last 15 minutes.
 *
 * @param root - The method: `{ type: "make" | "quote" | "job", id }`
 */
export const getMethodDraft = defineServiceFn({
  input: z.object({ root: methodRootValidator }),
  permission: "employee",
  async run(ctx, { root }) {
    const refused = await ctx.check(
      service.methodRootRule("View", root.type),
      root
    );
    if (refused) return refused;
    return service.getMethodDraft(
      ctx.asSystem.pg,
      root,
      ctx.auditUserId,
      ctx.company.id
    );
  }
});

/**
 * Save your unsaved draft of a method
 *
 * @remarks
 * Replaces your previous draft of the method. A draft is not a commit: it
 * changes nothing others see.
 */
export const saveMethodDraft = defineServiceFn({
  input: methodDraftValidator,
  permission: "employee",
  async run(ctx, input) {
    const refused = await ctx.check(
      service.methodRootRule("Edit", input.root.type),
      input.root
    );
    if (refused) return refused;
    return (
      (await service.saveMethodDraft(
        ctx.asSystem.pg,
        input,
        ctx.auditUserId,
        ctx.company.id
      )) ?? new NotFoundError({ message: "Method not found" })
    );
  }
});

/** Discard your unsaved draft of a method */
export const discardMethodDraft = defineServiceFn({
  input: z.object({ root: methodRootValidator }),
  permission: "employee",
  async run(ctx, { root }) {
    const refused = await ctx.check(
      service.methodRootRule("Edit", root.type),
      root
    );
    if (refused) return refused;
    return {
      discarded: await service.discardMethodDraft(
        ctx.asSystem.pg,
        root,
        ctx.auditUserId,
        ctx.company.id
      )
    };
  }
});

/**
 * List the commits of an item's make method
 *
 * @remarks
 * Newest first, without their changes. Pass the returned `nextBefore` as
 * `before` for the next page; it is null on the last page.
 *
 * @param makeMethodId - The make method version
 * @param before - Return commits older than this revision
 *
 * @mcp read
 */
export const getItemMethodCommits = defineServiceFn({
  input: z.object({
    makeMethodId: z.string().min(1),
    before: z.number().int().min(1).optional(),
    limit: z.number().int().min(1).max(100).default(25)
  }),
  permission: service.itemRule("View", {
    id: "makeMethodId",
    from: "makeMethod",
    path: [["itemId", "item"]]
  }),
  run: async (ctx, { makeMethodId, ...page }) =>
    (await service.getMethodCommits(
      ctx.asSystem.pg,
      { type: "make", id: makeMethodId },
      ctx.company.id,
      page
    )) ?? new NotFoundError({ message: "Make method not found" })
});

/**
 * Get one commit of an item's make method, with its changes
 *
 * @param makeMethodId - The make method version
 * @param revision - The commit's revision
 *
 * @mcp read
 */
export const getItemMethodCommit = defineServiceFn({
  input: z.object({
    makeMethodId: z.string().min(1),
    revision: z.number().int().min(1)
  }),
  permission: service.itemRule("View", {
    id: "makeMethodId",
    from: "makeMethod",
    path: [["itemId", "item"]]
  }),
  run: async (ctx, { makeMethodId, revision }) =>
    (await service.getMethodCommit(
      ctx.asSystem.pg,
      { type: "make", id: makeMethodId },
      ctx.company.id,
      revision
    )) ?? new NotFoundError({ message: "Commit not found" })
});

/**
 * Compare two released versions of an item's make method
 *
 * @remarks
 * Rows pair by lineage, so a renamed step shows as changed, not as removed and
 * added. Both versions must have been activated.
 *
 * @param fromMakeMethodId - The older version
 * @param toMakeMethodId - The newer version
 *
 * @mcp read
 */
export const diffMethodVersions = defineServiceFn({
  input: z.object({
    fromMakeMethodId: z.string().min(1),
    toMakeMethodId: z.string().min(1)
  }),
  permission: service.itemRule("View", {
    id: "toMakeMethodId",
    from: "makeMethod",
    path: [["itemId", "item"]]
  }),
  run: async (ctx, input) =>
    (await service.diffMethodVersions(
      ctx.asSystem.pg,
      ctx.company.id,
      input
    )) ??
    new NotFoundError({
      message: "Both versions of one item must be released"
    })
});

/**
 * Submit a method change for approval
 *
 * @remarks
 * Opens a change request on an item's Draft version or a job's method that an
 * approval rule covers. The changes stay on the request until an approver
 * merges them in the app; an approver's own change waits too. A method no rule
 * covers is refused: commit the change instead. A version that takes no
 * changes (Active, waiting on its release, held by a locked change notice)
 * takes no request. A change to a correction's own rows names it in `level`,
 * or `root.correctionId` names it for every change. A retry with the same
 * `idempotencyKey` returns the request the first call opened.
 *
 * @param root - The method: `{ type: "make" | "job", id }`
 * @param baseRevision - The revision the changes were made on
 * @param changes - Creates, updates, moves and deletes, by lineage id
 * @param baseValues - Each updated field's value when the author started, by `"{entity}:{lineageId}:{field}"` (`"{entity}:{correction}/{lineageId}:{field}"` for a correction's own row); one for every updated field
 * @param message - What the change is for
 * @param idempotencyKey - Your key for this submit; a retry with it opens nothing new
 *
 * @mcp
 */
export const submitMethodChange = defineServiceFn({
  input: methodChangeRequestSubmitValidator,
  permission: "employee",
  async run(
    ctx,
    { root, baseRevision, changes, baseValues, message, idempotencyKey }
  ) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const refused =
      (await ctx.check(service.methodRootRule("View", root.type), root)) ??
      refuseKeyWithout(ctx, service.methodRequestKeyGate(root.type));
    if (refused) return refused;

    const covered = await service.methodApprovalRule(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      root,
      companyId
    );
    if (!covered) {
      return new RuleError({
        message: "This method needs no approval. Save the change instead."
      });
    }

    const requestRoot = { type: root.type, id: root.id };
    const request = await service.inMethodRequestTransaction(
      ctx,
      async (tx) => {
        const request = await service.insertMethodChangeRequest(tx, {
          root: requestRoot,
          scope: covered.scope,
          baseRevision,
          changes: { changes: service.onRootLevel(root, changes), baseValues },
          message,
          idempotencyKey,
          userId,
          companyId
        });
        // The changes live on the request now: the editor's draft of them goes,
        // or they come back as unsaved changes on the author's next visit.
        await service.discardMethodDraft(tx, requestRoot, userId, companyId);
        return request;
      }
    );
    if (isServiceError(request)) return request;

    if (!request.replayed) {
      await service.notifyMethodChangeRequest({
        event: NotificationEvent.ApprovalRequested,
        companyId,
        root: requestRoot,
        requestId: request.id,
        userIds: await service.methodChangeApproverIds(
          ctx.asSystem.supabase,
          companyId,
          covered.scope.itemId
        ),
        from: userId
      });
    }
    return request;
  }
});

/**
 * Approve method change requests
 *
 * @remarks
 * Merges requests of one item, oldest first, each in its own transaction,
 * into the method each names. `rows` approves only those rows of one request;
 * the rest go back to the author. A request that conflicts with the target
 * goes back to its author with the conflicts, and approving stops there,
 * unless `resolutions` picks, for each conflict of one request, the method's
 * current value or the request's; a conflict without a pick is refused and
 * the request stays open. A request that builds on an earlier open one of its
 * author is refused until that one is approved.
 *
 * Only a person in the app approves: not published, and an API key or an AI
 * connected as an approver is refused.
 */
export const approveMethodChanges = defineServiceFn({
  input: methodChangeApproveValidator,
  permission: "employee",
  async run(ctx, { requestIds, rows, resolutions }) {
    const notInPerson = service.refuseUnlessInPerson(ctx);
    if (notInPerson) return notInPerson;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const requests = await ctx.asSystem.pg
      .selectFrom("methodChangeRequest")
      .select([
        "id",
        "itemId",
        "makeMethodId",
        "jobMakeMethodId",
        "createdBy",
        "submittedAt"
      ])
      .where("id", "in", requestIds)
      .where("companyId", "=", companyId)
      .orderBy("submittedAt", "asc")
      .orderBy("id", "asc")
      .execute();
    if (requests.length !== requestIds.length) {
      return new NotFoundError({ message: "A change request is not found" });
    }
    const first = requests[0]!;
    if (requests.some((r) => r.itemId !== first.itemId)) {
      return new ValidationError({
        message: "Approve the requests of one item at a time"
      });
    }
    const keyRefused = refuseKeyWithout(
      ctx,
      service.methodRequestKeyGate(service.methodRequestRootOf(first).type)
    );
    if (keyRefused) return keyRefused;
    if (
      !(await service.canApproveMethodChange(
        ctx.asSystem.supabase,
        companyId,
        first.id,
        userId
      ))
    ) {
      return new ForbiddenError({
        message: "You do not approve changes to this item"
      });
    }
    const approved: { requestId: string; revision: number }[] = [];
    for (const request of requests) {
      const result = await service.inMethodRequestTransaction(ctx, (tx) =>
        service.approveMethodChangeRequest(tx, {
          requestId: request.id,
          rows,
          resolutions,
          approverId: userId,
          companyId
        })
      );
      if (isServiceError(result)) {
        if (approved.length === 0) return result;
        return {
          approved,
          stopped: { requestId: request.id, message: result.message }
        };
      }
      const root = service.methodRequestRootOf(request);
      if (result.outcome === "conflict") {
        await service.notifyMethodChangeRequest({
          event: NotificationEvent.ApprovalRejected,
          companyId,
          root,
          requestId: request.id,
          userIds: [request.createdBy],
          from: userId
        });
        return {
          approved,
          returned: { requestId: request.id, conflicts: result.conflicts }
        };
      }
      approved.push({ requestId: request.id, revision: result.revision });
      await service.notifyMethodChangeRequest({
        event: NotificationEvent.ApprovalApproved,
        companyId,
        root,
        requestId: request.id,
        userIds: [request.createdBy],
        from: userId
      });
    }
    return { approved };
  }
});

/**
 * Reject a method change request
 *
 * @remarks
 * Nothing merges. The author is told, with the notes.
 *
 * @mcp
 */
export const rejectMethodChange = defineServiceFn({
  input: methodChangeDecisionValidator,
  permission: "employee",
  async run(ctx, { requestId, notes }) {
    const keyRefused = refuseKeyWithout(ctx, service.methodRequestKeyGate());
    if (keyRefused) return keyRefused;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const result = await service.inMethodRequestTransaction(ctx, (tx) =>
      service.rejectMethodChangeRequest(tx, {
        requestId,
        notes,
        approverId: userId,
        companyId
      })
    );
    if (isServiceError(result)) return result;
    await service.notifyMethodChangeRequest({
      event: NotificationEvent.ApprovalRejected,
      companyId,
      root: result.root,
      requestId,
      userIds: [result.requestedBy],
      from: userId
    });
    return { requestId };
  }
});

/**
 * Withdraw your method change request
 *
 * @remarks
 * Only the author withdraws a request. When no approval rule covers the
 * method any more, no one can decide it: anyone who may edit the method
 * withdraws it. Its pending approval is cancelled.
 *
 * @mcp
 */
export const withdrawMethodChange = defineServiceFn({
  input: methodChangeDecisionValidator.pick({ requestId: true }),
  permission: "employee",
  async run(ctx, { requestId }) {
    const keyRefused = refuseKeyWithout(ctx, service.methodRequestKeyGate());
    if (keyRefused) return keyRefused;
    const request = await service.getMethodChangeRequestById(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      requestId
    });
    if (!request) {
      return new NotFoundError({ message: "The change request is not found" });
    }
    const othersMay = await service.mayWithdrawUndecidable(ctx, request);
    const result = await service.inMethodRequestTransaction(ctx, (tx) =>
      service.withdrawMethodChangeRequest(tx, {
        requestId,
        userId: ctx.auditUserId,
        othersMay,
        companyId: ctx.company.id
      })
    );
    return isServiceError(result) ? result : { requestId };
  }
});

/**
 * Resubmit a returned method change request
 *
 * @remarks
 * The author sends a returned request again, with its changes made against
 * the method as it is now. The approvers are told again.
 *
 * @mcp
 */
export const resubmitMethodChange = defineServiceFn({
  input: methodChangeResubmitValidator,
  permission: "employee",
  async run(ctx, { requestId, baseRevision, changes, baseValues, message }) {
    const keyRefused = refuseKeyWithout(ctx, service.methodRequestKeyGate());
    if (keyRefused) return keyRefused;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const current = await service.getMethodChangeRequestById(ctx.asSystem.pg, {
      companyId,
      requestId
    });
    if (!current)
      return new NotFoundError({ message: "Change request not found" });
    const viewRefused = await service.methodRequestViewRefusal(ctx, current);
    if (viewRefused) return viewRefused;
    if (!current.jobMakeMethodId && !current.makeMethodId) {
      return new RuleError({
        message:
          "The version this request names was deleted. Withdraw the request."
      });
    }
    // The rule may be gone since the request was returned: a direct save
    // is then the way, so a resubmit must not open a request no one decides.
    const covered = await service.methodApprovalRule(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      service.methodRequestRootOf(current),
      companyId
    );
    if (!covered) {
      return new RuleError({
        message:
          "No approval rule covers this method now: withdraw the request and save directly."
      });
    }
    const result = await service.inMethodRequestTransaction(ctx, async (tx) => {
      const resubmitted = await service.resubmitMethodChangeRequest(tx, {
        requestId,
        baseRevision,
        changes: { changes, baseValues },
        message,
        userId,
        companyId
      });
      // The edited changes are on the request again: drop the editor's draft.
      await service.discardMethodDraft(
        tx,
        service.methodRequestRootOf(current),
        userId,
        companyId
      );
      return resubmitted;
    });
    if (isServiceError(result)) return result;
    await service.notifyMethodChangeRequest({
      event: NotificationEvent.ApprovalRequested,
      companyId,
      root: result.root,
      requestId,
      userIds: await service.methodChangeApproverIds(
        ctx.asSystem.supabase,
        companyId,
        result.itemId
      ),
      from: userId
    });
    return { requestId };
  }
});

/**
 * Get a method's change requests
 *
 * @remarks
 * Oldest first. An item's make method lists the item's requests; a job's
 * method lists the job's. A row carries the number of changes, not the
 * changes. `after` is the last id of the previous page.
 *
 * @param root - The method: `{ type: "make" | "job", id }`
 * @param statuses - The statuses to list; Open and Returned when absent
 *
 * @mcp read
 */
export const getMethodChangeRequests = defineServiceFn({
  input: z.object({
    root: methodChangeRequestRootValidator,
    statuses: z
      .array(z.enum(methodChangeRequestStatus.states))
      .min(1)
      .optional(),
    after: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(100).default(50)
  }),
  permission: "employee",
  async run(ctx, { root, statuses, after, limit }) {
    const companyId = ctx.company.id;
    const refused = await ctx.check(
      service.methodRootRule("View", root.type),
      root
    );
    if (refused) return refused;
    let scope: { type: "make"; itemId: string } | { type: "job"; id: string } =
      { type: "job", id: root.id };
    if (root.type === "make") {
      const item = await service.methodRequestScope(
        ctx.asSystem.pg,
        { type: "make", id: root.id },
        companyId
      );
      if (!item) return new NotFoundError({ message: "Method not found" });
      scope = { type: "make", itemId: item.itemId };
    }
    return service.getMethodChangeRequestPage(ctx.asSystem.pg, {
      companyId,
      root: scope,
      statuses: statuses ?? methodChangeRequestStatus.sets.authorOwns,
      after,
      limit
    });
  }
});

/**
 * Get a method change request
 *
 * @remarks
 * The request with its changes, the values its author edited from, any
 * conflicts it was returned with, whether you may approve it (never through
 * the API: a person approves in the app), and whether you may withdraw it.
 * With `root`, a request of another method is not found.
 *
 * @param root - The method the request must be on: `{ type: "make" | "job", id }`
 *
 * @mcp read
 */
export const getMethodChangeRequest = defineServiceFn({
  input: z.object({
    requestId: z.string().min(1),
    root: methodChangeRequestRootValidator.optional()
  }),
  permission: "employee",
  async run(ctx, { requestId, root }) {
    const companyId = ctx.company.id;
    const request = await service.getMethodChangeRequestById(ctx.asSystem.pg, {
      companyId,
      requestId
    });
    if (
      !request ||
      (root &&
        (root.type === "job"
          ? request.jobMakeMethodId
          : request.makeMethodId) !== root.id)
    ) {
      return new NotFoundError({ message: "Change request not found" });
    }
    const refused = await service.methodRequestViewRefusal(ctx, request);
    if (refused) return refused;
    const canApprove =
      ctx.inPerson &&
      request.approvalRequestId !== null &&
      (await service.canApproveMethodChange(
        ctx.asSystem.supabase,
        companyId,
        requestId,
        ctx.auditUserId
      ));
    const canWithdraw =
      request.createdBy === ctx.auditUserId ||
      (await service.mayWithdrawUndecidable(ctx, request));
    return { ...request, canApprove, canWithdraw };
  }
});

/**
 * Preview approving a method change request
 *
 * @remarks
 * Plans the request's changes, or the ticked `rows`, on the method it
 * names, and writes nothing. `diff` and `refusals`
 * are as a commit preview's. `requestConflicts` are the fields and places
 * (`position`) the target changed under the request: approving returns it to
 * its author unless the approver picks a value for each. `waitsFor` are the
 * author's earlier open requests this one builds on: approve those first. The
 * plan is then made with them in place.
 *
 * @param requestId - The request
 * @param rows - Row keys of the request, as `approveMethodChanges` takes them
 *
 * @mcp read
 */
export const previewMethodChangeRequest = defineServiceFn({
  input: z.object({
    requestId: z.string().min(1),
    rows: z.array(z.string().min(1)).min(1).max(2000).optional()
  }),
  permission: "employee",
  async run(ctx, { requestId, rows }) {
    const companyId = ctx.company.id;
    const request = await service.getMethodChangeRequestById(ctx.asSystem.pg, {
      companyId,
      requestId
    });
    if (!request)
      return new NotFoundError({ message: "Change request not found" });
    const refused = await service.methodRequestViewRefusal(ctx, request);
    if (refused) return refused;
    const target = service.methodRequestRootOf(request);
    if (!target.id) {
      return new RuleError({
        message: "The version this request names was deleted. Reject it."
      });
    }

    const result = await service.previewMethodChangeRequest(
      ctx.asSystem.pg,
      {
        target,
        requestId,
        createdBy: request.createdBy,
        changes: request.changes as unknown as service.MethodRequestChanges,
        rows
      },
      companyId
    );
    if ("diff" in result) return result;
    return result.error === "not_found"
      ? new NotFoundError({ message: "The method is not found" })
      : new RuleError({ message: result.message });
  }
});

/**
 * Get a method with your waiting changes
 *
 * @remarks
 * The method as it will be once your own open change requests on it are
 * approved: make your next change on this, so it can build on one that still
 * waits. Everyone else reads the saved method (`getMethodDocument`). A row only
 * a request holds has an id that starts with `waiting_`; name it by its
 * lineage id. A correction or trigger that waits has no other name, so it
 * takes no change until it is approved. `requests` lists each with the rows it
 * touches and its `problem`: `unplaced` when the method no longer has what it
 * changes (it is then left out), `changed` when someone saved another value
 * since. Null when none waits, or no rule covers the method.
 *
 * @param root - The method: `{ type: "make" | "job", id }`
 * @param requestId - Read the method this request was made on instead: null unless it builds on an earlier request that still waits
 *
 * @mcp read
 */
export const getWaitingMethod = defineServiceFn({
  input: z.object({
    root: methodChangeRequestRootValidator,
    requestId: z.string().min(1).optional()
  }),
  permission: "employee",
  async run(ctx, { root, requestId }) {
    const companyId = ctx.company.id;
    const refused = await ctx.check(
      service.methodRootRule("View", root.type),
      root
    );
    if (refused) return refused;
    if (requestId) {
      const request = await service.getMethodChangeRequestById(
        ctx.asSystem.pg,
        { companyId, requestId }
      );
      if (!request || service.methodRequestRootOf(request).id !== root.id)
        return new NotFoundError({ message: "Change request not found" });
      return service.readWaitingMethod(ctx.asSystem.pg, {
        root,
        userId: ctx.auditUserId,
        request: {
          id: request.id,
          createdBy: request.createdBy,
          changes: request.changes as unknown as service.MethodRequestChanges
        },
        companyId
      });
    }
    // With no rule the next change is a save: it is made on the saved method.
    const covered = await service.methodApprovalRule(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      root,
      companyId
    );
    if (!covered) return null;
    return service.readWaitingMethod(ctx.asSystem.pg, {
      root,
      userId: ctx.auditUserId,
      companyId
    });
  }
});

/**
 * Get the approval a method's changes need
 *
 * @remarks
 * `required` is true when an approval rule covers the method: a save becomes
 * a change request, an approver's own too. `canApprove` says the caller may
 * approve it (never through the API: a person approves in the app).
 * `openCount` counts the item's, or the job method's, requests waiting on an
 * approver or their author.
 *
 * @param root - The method: `{ type: "make" | "quote" | "job", id }`
 *
 * @mcp read
 */
export const getMethodApprovalState = defineServiceFn({
  input: z.object({ root: methodRootValidator }),
  permission: "employee",
  async run(ctx, { root }) {
    const companyId = ctx.company.id;
    const refused = await ctx.check(
      service.methodRootRule("View", root.type),
      root
    );
    if (refused) return refused;
    const covered = await service.methodApprovalRule(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      root,
      companyId
    );
    if (root.type === "quote") {
      return { required: false, canApprove: false, openCount: 0 };
    }
    const scope = covered
      ? covered.scope
      : await service.methodRequestScope(
          ctx.asSystem.pg,
          { type: root.type, id: root.id },
          companyId
        );
    if (!scope) return new NotFoundError({ message: "Method not found" });
    const [canApprove, summary] = await Promise.all([
      covered !== null &&
        ctx.inPerson &&
        canApproveMethodChanges(
          ctx.asSystem.supabase,
          companyId,
          scope.itemId,
          ctx.auditUserId
        ),
      // Counted without a rule too: a request left Open when its rule went
      // blocks the release until someone withdraws it.
      service.getMethodRequestSummary(
        ctx.asSystem.pg,
        root.type === "make"
          ? { type: "make", itemId: scope.itemId }
          : { type: "job", id: root.id },
        companyId
      )
    ]);
    return { required: covered !== null, canApprove, ...summary };
  }
});
