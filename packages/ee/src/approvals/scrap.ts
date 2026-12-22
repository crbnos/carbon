// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Pure decisions behind `scrap.server.ts`, testable without a database.

import { classify } from "@carbon/database/database-error";
import { jobOperationBatchStatus } from "@carbon/database/lifecycle";
import { equals, round } from "@carbon/database/precision";
import { ValidationError } from "@carbon/errors";
import type { NoScrapApproverReason, ScrapPartLine } from "./types";

/**
 * The cost one unit of a material writes off, by the item's costing method,
 * as the posting values it: a Standard item at its standard cost, any other
 * at its unit cost, else its standard cost. A new item often has a unit cost
 * of 0 and a standard cost; reading the 0 would let its scrap pass under
 * every tier.
 */
export function materialUnitCost(cost: {
  costingMethod?: string | null;
  unitCost: number | null;
  standardCost: number | null;
}): number {
  if (cost.costingMethod === "Standard") return cost.standardCost ?? 0;
  if (cost.unitCost != null && cost.unitCost > 0) return cost.unitCost;
  return cost.standardCost ?? 0;
}

/** The item types an operation's backflush issues. */
const BACKFLUSHED_ITEM_TYPES = ["Material", "Part", "Consumable"];

export type ScrapValuationMaterial = {
  itemId: string;
  /** Per unit of what its make method makes. */
  quantity: number;
  jobMakeMethodId: string;
  jobOperationId: string | null;
  itemType: string | null;
  estimatedQuantity: number | null;
  /** A Make to Order row's own make method (a kit or a made subassembly). */
  madeByMethodId: string | null;
};

/**
 * A line of the operation that its backflush draws: a stocked type, still
 * planned. Tracked parts too: scanned in, they are in the unit.
 */
function isBackflushed(material: ScrapValuationMaterial): boolean {
  return (
    BACKFLUSHED_ITEM_TYPES.includes(material.itemType ?? "") &&
    (material.estimatedQuantity ?? 0) > 0
  );
}

/**
 * Values lines of a job: a line at its item's cost, a Make to Order line at
 * the lines of its own make method, recursively. Not at the item's cost: a
 * part made only to order is never received, so its cost is often 0.
 */
function lineValuer(
  materials: ScrapValuationMaterial[],
  costs: Map<string, number>
) {
  const byMethod = new Map<string, ScrapValuationMaterial[]>();
  for (const material of materials) {
    const listed = byMethod.get(material.jobMakeMethodId) ?? [];
    listed.push(material);
    byMethod.set(material.jobMakeMethodId, listed);
  }
  // `within`: the make methods on the way down, so a method that lists itself
  // ends instead of recursing for ever.
  const valueOf = (
    lines: ScrapValuationMaterial[],
    within: Set<string>
  ): number =>
    lines.reduce((sum, line) => {
      const made = line.madeByMethodId;
      const unitValue = !made
        ? (costs.get(line.itemId) ?? 0)
        : within.has(made)
          ? 0
          : valueOf(byMethod.get(made) ?? [], new Set(within).add(made));
      return sum + (Number(line.quantity) || 0) * unitValue;
    }, 0);
  return {
    linesOf: (methodId: string) => byMethod.get(methodId) ?? [],
    valueOf
  };
}

/**
 * The material cost of one unit scrapped at an operation (labor and overhead
 * stay in WIP), from every material of the job (`materials`), each line as
 * `lineValuer` values it:
 * - this operation's lines its backflush draws, tracked parts included;
 * - every line of the earlier operations of its make method, and every line
 *   with no operation (consumed at the method's first open operation).
 *
 * It counts every line the WIP scrap journal relieves, and more: the journal
 * leaves out this operation's tracked parts, lines with no operation, and
 * Make to Order lines other than a kit at this operation. The journal costs
 * this operation's lines at what the backflush issued, so its amount can
 * still come out higher.
 */
export function operationScrapUnitValue(args: {
  operation: { id: string; jobMakeMethodId: string | null; order: number };
  routing: { id: string; jobMakeMethodId: string | null; order: number }[];
  materials: ScrapValuationMaterial[];
  costs: Map<string, number>;
}): number {
  const { operation } = args;
  if (!operation.jobMakeMethodId) return 0;
  const earlier = new Set(
    args.routing
      .filter(
        (step) =>
          step.jobMakeMethodId === operation.jobMakeMethodId &&
          step.order < operation.order
      )
      .map((step) => step.id)
  );
  const { linesOf, valueOf } = lineValuer(args.materials, args.costs);
  const inUnit = linesOf(operation.jobMakeMethodId).filter(
    (line) =>
      line.jobOperationId === null ||
      earlier.has(line.jobOperationId) ||
      (line.jobOperationId === operation.id && isBackflushed(line))
  );
  return valueOf(inUnit, new Set([operation.jobMakeMethodId]));
}

/**
 * The material cost of one unit a job make method makes, a made subassembly
 * or kit scrapped as a component: every line of the method, as `lineValuer`
 * values it.
 */
export function madeUnitValue(args: {
  jobMakeMethodId: string;
  materials: ScrapValuationMaterial[];
  costs: Map<string, number>;
}): number {
  const { linesOf, valueOf } = lineValuer(args.materials, args.costs);
  return valueOf(
    linesOf(args.jobMakeMethodId),
    new Set([args.jobMakeMethodId])
  );
}

/**
 * The item each part line of a `parts` scrap writes off, read against what the
 * operation lists, as the scrapJobPart posting reads it: an untracked part by
 * item among its material's parts, a tracked one by the serial or batch used
 * on its material. Throws on a line the operation does not list, so the value
 * never leaves a part out.
 */
export function resolveScrapPartLines(
  materials: {
    id: string;
    parts: { itemId: string }[];
    tracked: { trackedEntityId: string; itemId: string }[];
  }[],
  lines: ScrapPartLine[]
): {
  materialId: string;
  itemId: string;
  trackedEntityId: string | null;
  quantity: number;
}[] {
  const materialById = new Map(materials.map((m) => [m.id, m]));
  return lines.map((line) => {
    const material = materialById.get(line.materialId);
    if ("trackedEntityId" in line) {
      const entity = material?.tracked.find(
        (e) => e.trackedEntityId === line.trackedEntityId
      );
      if (!entity) {
        throw new ValidationError({
          message: "This serial or batch was not used at this operation"
        });
      }
      return {
        materialId: line.materialId,
        itemId: entity.itemId,
        trackedEntityId: entity.trackedEntityId,
        quantity: round(line.quantity)
      };
    }
    if (!material?.parts.some((p) => p.itemId === line.itemId)) {
      throw new ValidationError({
        message: "This part cannot be scrapped at this operation"
      });
    }
    return {
      materialId: line.materialId,
      itemId: line.itemId,
      trackedEntityId: null,
      quantity: round(line.quantity)
    };
  });
}

/**
 * A batch completion's scrap as one approval: the summed quantity and value of
 * every member that scrapped. The job and item are named only when every
 * member shares them.
 */
export function sumBatchScrap(
  members: { jobOperationId: string; scrapQuantity: number }[],
  values: Map<
    string,
    { jobId: string; itemId: string | null; unitValue: number }
  >
): {
  jobId: string | null;
  itemId: string | null;
  quantity: number;
  value: number;
} {
  let quantity = 0;
  let value = 0;
  const jobIds = new Set<string>();
  const itemIds = new Set<string | null>();
  for (const member of members) {
    const operation = values.get(member.jobOperationId);
    if (!operation || member.scrapQuantity <= 0) continue;
    quantity += member.scrapQuantity;
    value += operation.unitValue * member.scrapQuantity;
    jobIds.add(operation.jobId);
    itemIds.add(operation.itemId);
  }
  return {
    jobId: jobIds.size === 1 ? [...jobIds][0]! : null,
    itemId: itemIds.size === 1 ? ([...itemIds][0] ?? null) : null,
    quantity,
    value
  };
}

/**
 * The approval a resumed batch completion marks posted once it succeeds,
 * among the records of its batch (`approvals`): the only record of the
 * scrap's quantity, when it is unconfirmed. Beside a second record of it, the
 * one phase 1 used cannot be told, so none is marked.
 */
export function batchScrapApprovalToConfirm(
  approvals: { id: string; quantity: number; posted: boolean }[],
  quantity: number
): string | null {
  const matching = approvals.filter((approval) =>
    equals(approval.quantity, quantity)
  );
  return matching.length === 1 && !matching[0]!.posted ? matching[0]!.id : null;
}

/**
 * Whether a batch completion whose posting failed still recorded this
 * attempt's scrap. Only the move past phase 1 during this attempt says so: a
 * batch already past it before the attempt resumes with the quantities phase
 * 1 recorded, so its status says nothing of this attempt's approval.
 */
export function batchScrapPostedDespiteError(args: {
  statusBefore: string | null | undefined;
  statusAfter: string | null | undefined;
}): boolean | "unknown" {
  if (jobOperationBatchStatus.is("recorded", args.statusBefore)) {
    return "unknown";
  }
  return jobOperationBatchStatus.is("recorded", args.statusAfter);
}

/**
 * Splits the approvals of a write-off of several items by what the write-off
 * posted: the items with a Scrap movement are posted, the rest wrote off
 * nothing and are refused.
 */
export function stockScrapSettlement(
  approvals: { scrapRequestId: string; itemId: string | null }[],
  writtenOffItemIds: string[]
): { written: string[]; refused: string[] } {
  const writtenOff = new Set(writtenOffItemIds);
  const written: string[] = [];
  const refused: string[] = [];
  for (const approval of approvals) {
    (approval.itemId && writtenOff.has(approval.itemId)
      ? written
      : refused
    ).push(approval.scrapRequestId);
  }
  return { written, refused };
}

/**
 * The people a scrap's approval is offered to: active approvers with a
 * console PIN, never the person recording the scrap. With none, why: the
 * recorder is the only active approver, no approver is active, or no other
 * active approver has a PIN.
 */
export function offeredScrapApprovers(args: {
  /** The rule's approvers who are active employees, the recorder included. */
  activeIds: string[];
  withPin: Set<string>;
  recordedBy: string;
}): { approverIds: string[]; noApproverReason: NoScrapApproverReason | null } {
  const others = args.activeIds.filter((id) => id !== args.recordedBy);
  const approverIds = others.filter((id) => args.withPin.has(id));
  if (approverIds.length > 0) return { approverIds, noApproverReason: null };
  return {
    approverIds,
    noApproverReason:
      others.length > 0
        ? "no-pin"
        : args.activeIds.includes(args.recordedBy)
          ? "only-recorder"
          : "no-active-approver"
  };
}

export type ScrapApproverRefusal =
  | { error: null }
  | { error: { code: "self" | "forbidden"; message: string } };

/**
 * Whether an approver may sign this scrap. The person who records a scrap
 * never signs it at the tablet: the second person is the control.
 */
export function scrapApproverRefusal(args: {
  approverId: string;
  recordedBy: string;
  canApprove: boolean;
  allowSelf: boolean;
}): ScrapApproverRefusal {
  if (args.approverId === args.recordedBy && !args.allowSelf) {
    return {
      error: {
        code: "self",
        message: "You cannot approve your own scrap. Ask another approver."
      }
    };
  }
  if (!args.canApprove) {
    return {
      error: {
        code: "forbidden",
        message: "This person cannot approve scrap of this value."
      }
    };
  }
  return { error: null };
}

/**
 * What becomes of a scrap's approval record when its posting failed.
 * `committed` says whether the scrap posted anyway; "unknown" when that
 * could not be read. Only a refusal known not to have posted removes the
 * record: a record left with no `postedAt` shows as not confirmed, while a
 * removed one would leave posted scrap with no approval.
 */
export function failedScrapPostingSettlement(args: {
  refused: boolean;
  committed: boolean | "unknown";
}): "mark posted" | "discard" | "keep" {
  if (args.committed === true) return "mark posted";
  if (args.committed === false && args.refused) return "discard";
  return "keep";
}

/**
 * Whether a failed scrap write is known not to have happened. A refusal is:
 * a 4xx answer, or a database error, which aborts the write. A lost answer is
 * not (no status or a 5xx, a dropped connection): the write may have
 * committed, so its approval stays, not confirmed.
 */
export function scrapWriteFailure(error: unknown): "refused" | "unknown" {
  if (!error || typeof error !== "object") return "unknown";
  const { status } = error as { status?: unknown };
  if (typeof status === "number") {
    return status >= 400 && status < 500 ? "refused" : "unknown";
  }
  // An error the database did not raise (a dropped socket, a timeout) says
  // nothing of the outcome; a caller that knows its transaction rolled back
  // says "refused" itself.
  const kind = classify(error)?.kind;
  return kind === undefined || kind === "unavailable" ? "unknown" : "refused";
}
