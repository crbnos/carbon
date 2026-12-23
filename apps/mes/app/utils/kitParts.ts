// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { AssemblyRunKitPart } from "@carbon/shop-floor/ui";
import { indexBy } from "@carbon/utils/arrays";
import type { KitPartUsedHere } from "#/services/operations.service";

type ItemName = { id: string; name: string; readableIdWithRevision: string };

/**
 * By step id: the kit parts each step uses, per unit of the parent, as the
 * step lists show them. `units` is how many units the shown work covers; from
 * 2 a row also shows their total.
 */
export function kitPartsByStep(
  parts: readonly KitPartUsedHere[],
  items: readonly ItemName[],
  units?: number
): Map<string, AssemblyRunKitPart[]> {
  const itemById = indexBy(items, (item) => item.id);
  const byStep = new Map<string, AssemblyRunKitPart[]>();
  for (const part of parts) {
    const item = itemById.get(part.itemId);
    for (const [stepId, quantity] of Object.entries(part.perStep)) {
      const row: AssemblyRunKitPart = {
        key: `${part.via.kitMaterialId}:${part.itemId}`,
        name: item?.name,
        readableId: item?.readableIdWithRevision,
        quantity,
        kitReadableId: part.via.kitReadableId,
        kitOperationOrder: part.via.kitOperationOrder,
        units
      };
      const rows = byStep.get(stepId);
      if (rows) rows.push(row);
      else byStep.set(stepId, [row]);
    }
  }
  return byStep;
}

const withKitParts = new WeakMap<
  Promise<unknown>,
  WeakMap<Promise<unknown>, Promise<unknown>>
>();

/**
 * The loader's procedure with the kit parts its steps use, as one promise
 * for `<Await>`. Kept outside React: a render that suspends in a transition
 * (the reload after a record) is thrown away with its memos, so a promise made
 * in render is new on every retry and never settles the screen. The same two
 * loader promises always give the same promise. A failed materials read gives
 * the steps without kit parts.
 */
export function withKitPartsUsedHere<P extends object>(
  procedure: Promise<P>,
  materials: Promise<{ kitPartsUsedHere?: KitPartUsedHere[] | null }>
): Promise<P & { kitPartsUsedHere: KitPartUsedHere[] }> {
  let byMaterials = withKitParts.get(procedure);
  if (!byMaterials) {
    byMaterials = new WeakMap();
    withKitParts.set(procedure, byMaterials);
  }
  let combined = byMaterials.get(materials);
  if (!combined) {
    combined = Promise.all([
      procedure,
      materials.then(
        (resolved) => resolved.kitPartsUsedHere ?? [],
        () => [] as KitPartUsedHere[]
      )
    ]).then(([resolved, kitPartsUsedHere]) => ({
      ...resolved,
      kitPartsUsedHere
    }));
    byMaterials.set(materials, combined);
  }
  return combined as Promise<P & { kitPartsUsedHere: KitPartUsedHere[] }>;
}
