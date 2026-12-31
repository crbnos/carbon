// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ComboboxProps } from "@carbon/form";
import { Combobox, useControlField } from "@carbon/form";
import { useLoaderQuery } from "@carbon/query";
import { HStack } from "@carbon/react";
import { useMemo } from "react";
import type { getInspectionDocumentsForItem } from "~/modules/quality/quality.service";
import QualityDocumentStatus from "~/modules/quality/ui/Documents/QualityDocumentStatus";
import { path } from "~/utils/path";

type InspectionDocumentSelectProps = Omit<ComboboxProps, "options"> & {
  itemId?: string;
  /** Offer Archived versions too. Left out, only the selected one is kept. */
  includeArchived?: boolean;
  /** A version to leave out: the plan the picker is on. */
  excludeId?: string;
};

const InspectionDocument = ({
  itemId,
  includeArchived,
  excludeId,
  ...props
}: InspectionDocumentSelectProps) => {
  const [selectedId] = useControlField<string | undefined>(props.name);
  const { options, loading } = useInspectionDocuments({
    itemId,
    selectedId: props.value ?? selectedId,
    includeArchived,
    excludeId
  });

  return (
    <Combobox
      options={options}
      isOptional={props?.isOptional ?? true}
      isLoading={loading}
      {...props}
      label={props?.label ?? "Inspection Plan"}
    />
  );
};

InspectionDocument.displayName = "InspectionDocument";

export default InspectionDocument;

export const useInspectionDocuments = (args: {
  itemId?: string;
  selectedId?: string;
  includeArchived?: boolean;
  excludeId?: string;
}) => {
  const { itemId, selectedId, includeArchived = false, excludeId } = args;
  const inspectionDocumentFetcher = useLoaderQuery<
    Awaited<ReturnType<typeof getInspectionDocumentsForItem>>
  >(itemId ? path.to.api.inspectionDocuments(itemId) : null);

  const loading = inspectionDocumentFetcher.isFetching;

  const options = useMemo(
    () =>
      itemId && inspectionDocumentFetcher.data?.data
        ? inspectionDocumentFetcher.data.data
            .filter(
              (c) =>
                c.id !== excludeId &&
                (includeArchived ||
                  c.status !== "Archived" ||
                  c.id === selectedId)
            )
            .map((c) => ({
              value: c.id,
              label: (
                <div className="flex justify-between items-center gap-1 w-full">
                  <HStack className="items-end">
                    <span className="text-sm truncate">
                      {c.name ?? c.fileName ?? c.id}{" "}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      v{c.version}
                    </span>
                  </HStack>
                  <QualityDocumentStatus status={c.status} />
                </div>
              )
            }))
        : [],
    [
      inspectionDocumentFetcher.data,
      itemId,
      selectedId,
      includeArchived,
      excludeId
    ]
  );

  return { options, loading };
};
