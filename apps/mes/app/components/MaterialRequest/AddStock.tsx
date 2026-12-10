// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Combobox, Hidden, Number, ValidatedForm } from "@carbon/form";
import { useAction, useLoaderQuery } from "@carbon/query";
import { Button, toast, useDebounce, VStack } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import type { loader as shelvesLoader } from "#/routes/api+/material-request.$materialRequestId.shelves";
import { inventoryAdjustmentValidator } from "#/services/inventory.service";
import { path } from "#/utils/path";
import type { Result } from "./dialog";

/**
 * Books stock of the request's part into a bin at its location (a transfer
 * that arrived, a count that was wrong), so it can be delivered from there.
 * Posts the MES inventory adjustment; the delivery's bins read again after it.
 * The bins are searched on the server, so a site with many finds any of them.
 */
export function AddStock({
  materialRequestId,
  itemId,
  locationId,
  unit,
  requested,
  onAdded,
  onCancel
}: {
  materialRequestId: string;
  itemId: string;
  locationId: string;
  unit: string | null;
  requested: number | null;
  onAdded: (storageUnitId: string) => void;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  const [search, setSearch] = useState("");
  const onSearch = useDebounce(setSearch, 300);
  const query = useLoaderQuery<typeof shelvesLoader>(
    path.to.api.materialRequestShelves(materialRequestId, search),
    { keepPreviousData: true }
  );
  // The bin the feeder picked, kept by name: a later search may not list it.
  const [chosen, setChosen] = useState<{ value: string; label: string } | null>(
    null
  );
  const options = useMemo(() => {
    const found = (query.data?.shelves ?? []).map((shelf) => ({
      value: shelf.id,
      label: shelf.name
    }));
    return chosen && !found.some((option) => option.value === chosen.value)
      ? [chosen, ...found]
      : found;
  }, [query.data?.shelves, chosen]);
  const shelfId = chosen?.value ?? query.data?.defaultStorageUnitId ?? null;

  const fetcher = useAction<Result>({
    onSuccess: (data) => {
      if (data.success === false) {
        toast.error(data.message ?? t`Failed to add the stock`);
      } else if (shelfId) {
        toast.success(t`Stock added`);
        onAdded(shelfId);
      }
    },
    onError: (data) => toast.error(data.message ?? t`Failed to add the stock`)
  });

  return (
    <ValidatedForm
      method="post"
      action={path.to.inventoryAdjustment}
      validator={inventoryAdjustmentValidator}
      defaultValues={{
        itemId,
        locationId,
        entryType: "Positive Adjmt.",
        quantity: requested ?? 1
      }}
      fetcher={fetcher}
      className="w-full rounded-lg border border-border p-3"
    >
      <Hidden name="itemId" value={itemId} />
      <Hidden name="locationId" value={locationId} />
      <Hidden name="entryType" value="Positive Adjmt." />
      <VStack spacing={3}>
        <p className="text-sm text-muted-foreground">
          <Trans>
            Stock that came by transfer, or was missing from the count. It is
            added to the bin, then delivered from there.
          </Trans>
        </p>
        {query.isError ? (
          <p className="text-sm text-destructive">
            <Trans>Failed to load the bins. Close this and try again.</Trans>
          </p>
        ) : (
          <Combobox
            name="storageUnitId"
            label={t`Bin`}
            options={options}
            value={shelfId ?? ""}
            onChange={(value) =>
              setChosen(
                value
                  ? {
                      value: value.value,
                      label:
                        options.find((option) => option.value === value.value)
                          ?.label ?? value.value
                    }
                  : null
              )
            }
            onSearchChange={onSearch}
            isLoading={query.isFetching}
            // The adjustment takes no bin elsewhere; stock to deliver needs one.
            isOptional={false}
          />
        )}
        <Number
          name="quantity"
          label={unit ? `${t`Quantity`} (${unit})` : t`Quantity`}
          minValue={1}
        />
        <div className="flex w-full justify-end gap-2">
          {/* The dialog's own Cancel sits just below; this one only folds the form. */}
          <Button variant="secondary" onClick={onCancel}>
            <Trans>Don't add</Trans>
          </Button>
          <Button
            type="submit"
            isLoading={fetcher.isPending}
            isDisabled={fetcher.isPending || !shelfId}
          >
            <Trans>Add to bin</Trans>
          </Button>
        </div>
      </VStack>
    </ValidatedForm>
  );
}
