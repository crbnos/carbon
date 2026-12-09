// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  cn,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Popover,
  PopoverContent,
  PopoverTrigger
} from "@carbon/react";
import { getFaviconUrl } from "@carbon/utils/url";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { LuCheck, LuChevronsUpDown, LuPlus } from "react-icons/lu";
import { Link } from "react-router";
import Avatar from "~/components/Avatar";
import Money from "~/components/Money";
import { useQuantityFormatter } from "~/hooks";
import { useBaseCurrency } from "~/hooks/useCurrencyFormatter";
import type { PurchaseRequisitionSupplierOption } from "~/modules/purchasing/purchasing.service";
import { useSuppliers } from "~/stores";
import { path } from "~/utils/path";

/**
 * The queue's supplier cell: who the request will be ordered from, at what
 * price, and onto which PO. Opens a searchable list of the item's suppliers.
 */
export default function PurchaseRequisitionSupplierPicker({
  itemId,
  value,
  options,
  draftPurchaseOrderReadableId,
  isDisabled,
  onChange
}: {
  itemId: string;
  value: string | null;
  options: PurchaseRequisitionSupplierOption[];
  draftPurchaseOrderReadableId: string | null;
  isDisabled?: boolean;
  onChange: (supplierId: string) => void;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const chosen = options.find((option) => option.supplierId === value);

  if (options.length === 0) {
    return (
      <Link
        to={path.to.partPurchasing(itemId)}
        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-dashed border-border px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <LuPlus className="size-3 shrink-0" />
        <Trans>Add a supplier part</Trans>
      </Link>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={isDisabled}
          aria-label={t`Change supplier`}
          className={cn(
            "group flex w-full min-w-0 items-center gap-2 rounded-md px-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
            chosen
              ? "py-1 enabled:hover:bg-accent"
              : "h-8 border border-dashed border-border text-muted-foreground enabled:hover:bg-accent enabled:hover:text-foreground"
          )}
        >
          {chosen ? (
            <>
              <SupplierMark supplierId={chosen.supplierId} name={chosen.name} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium">
                  {chosen.name}
                </span>
                <span className="truncate text-xs text-muted-foreground tabular-nums">
                  {chosen.unitPrice !== null && (
                    <>
                      <SupplierPrice option={chosen} />
                      {" · "}
                    </>
                  )}
                  {draftPurchaseOrderReadableId ? (
                    <Trans>Adds to {draftPurchaseOrderReadableId}</Trans>
                  ) : (
                    <Trans>New PO</Trans>
                  )}
                </span>
              </span>
            </>
          ) : (
            <span className="flex-1 truncate text-xs">
              <Trans>Choose supplier</Trans>
            </span>
          )}
          <LuChevronsUpDown className="size-3 shrink-0 text-muted-foreground opacity-60 group-hover:opacity-100" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0">
        <Command>
          <CommandInput placeholder={t`Search suppliers...`} className="h-9" />
          <CommandList>
            <CommandEmpty>
              <Trans>No supplier found.</Trans>
            </CommandEmpty>
            <CommandGroup>
              {options.map((option) => (
                <CommandItem
                  key={option.supplierId}
                  value={option.name}
                  className="gap-2"
                  onSelect={() => {
                    if (option.supplierId !== value) {
                      onChange(option.supplierId);
                    }
                    setOpen(false);
                  }}
                >
                  <SupplierMark
                    supplierId={option.supplierId}
                    name={option.name}
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate">{option.name}</span>
                      {option.preferred && (
                        <span className="shrink-0 rounded-sm border border-border px-1 text-xxs text-muted-foreground">
                          <Trans>Preferred</Trans>
                        </span>
                      )}
                    </span>
                    <MinimumOrder option={option} />
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {option.unitPrice !== null ? (
                      <SupplierPrice option={option} />
                    ) : (
                      <Trans>No price</Trans>
                    )}
                  </span>
                  <LuCheck
                    className={cn(
                      "size-3.5 shrink-0",
                      option.supplierId === value ? "opacity-100" : "opacity-0"
                    )}
                  />
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** The supplier's favicon, or its initials. */
function SupplierMark({
  supplierId,
  name
}: {
  supplierId: string;
  name: string;
}) {
  const [suppliers] = useSuppliers();
  const website = suppliers.find((s) => s.id === supplierId)?.website;
  return (
    <Avatar
      size="xs"
      name={name}
      imageUrl={website ? getFaviconUrl(website) : undefined}
      decorative
    />
  );
}

function SupplierPrice({
  option
}: {
  option: PurchaseRequisitionSupplierOption;
}) {
  const baseCurrency = useBaseCurrency();
  if (option.unitPrice === null) return null;
  return (
    <>
      <Money
        value={option.unitPrice}
        currency={option.currencyCode ?? baseCurrency}
        rate
      />
      {option.supplierUnitOfMeasureCode &&
        `/${option.supplierUnitOfMeasureCode}`}
    </>
  );
}

function MinimumOrder({
  option
}: {
  option: PurchaseRequisitionSupplierOption;
}) {
  const formatQuantity = useQuantityFormatter();
  if (option.minimumOrderQuantity === null || option.minimumOrderQuantity <= 1)
    return null;
  const minimum = formatQuantity(option.minimumOrderQuantity);
  return (
    <span className="text-xs text-muted-foreground">
      <Trans>Min. order {minimum}</Trans>
    </span>
  );
}
