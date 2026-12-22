// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MaterialConsumption } from "@carbon/lib/production/consumption";
import { useLingui } from "@lingui/react/macro";
import { useStorageUnitsTree } from "~/components/Form/StorageUnit";
import { useUser } from "~/hooks";
import { useLabels } from "./state/hooks";

type ConsumptionType = MaterialConsumption["consumption"]["type"];

/**
 * A kit: a Make to Order line whose parts are issued into the same job, not
 * made in it.
 */
export function isKitSource(source: MaterialConsumption["source"]): boolean {
  return source.type === "make" && source.issuesPartsHere;
}

/**
 * The words for how the floor consumes a part (spec §2), shared by the part
 * panel, the tree and the flow so the three never disagree. `op` is
 * the label of the consuming operation ("1a"), or null when the method has none.
 * `kit` names a kit line (`isKitSource`), whose parts are issued, not made.
 */
export function useConsumptionLabel() {
  const { t } = useLingui();
  return (type: ConsumptionType, op: string | null, kit = false): string => {
    switch (type) {
      case "scan":
        return op ? t`Scan at Op ${op}` : t`Scan`;
      case "backflush":
        return op ? t`Backflush at Op ${op}` : t`Backflush`;
      case "made":
        if (kit) return op ? t`Issued at Op ${op}` : t`Issued into this job`;
        return t`Made in this job`;
      case "noStock":
        return t`No stock movement`;
      case "notIssued":
        return t`Not issued`;
    }
  };
}

/**
 * The names of a line's bins, without repeats: saved ones from the document's
 * labels, and one picked since from the storage units of the user's location.
 */
export function useBinNames() {
  const saved = useLabels().storageUnits;
  const { defaults } = useUser();
  const picked = useStorageUnitsTree(defaults.locationId ?? null);
  return (ids: readonly string[]): string[] => [
    ...new Set(
      ids
        .map((id) => saved[id] ?? picked.find((unit) => unit.id === id)?.name)
        .filter((name): name is string => !!name)
    )
  ];
}

/**
 * The words for where a part comes from, shared by the part panel and the
 * tree. A pick names its bins; `bins` narrows it to the given bin ids (the
 * panel's Pull From location).
 */
export function useSourceLabel() {
  const { t } = useLingui();
  const binNames = useBinNames();
  return (source: MaterialConsumption["source"], bins?: string[]): string => {
    if (source.type === "buy") return t`Buy to order`;
    if (source.type === "make")
      return source.issuesPartsHere
        ? t`Kit · issued into this job`
        : t`Made in this job`;
    const names = binNames(bins ?? source.storageUnitIds);
    if (names.length === 0) return t`Pick from stock`;
    const list = names.join(", ");
    return t`Pick from ${list}`;
  };
}
