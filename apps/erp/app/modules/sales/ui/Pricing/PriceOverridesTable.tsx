// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Badge,
  Button,
  HStack,
  Label,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  NumberDecrementStepper,
  NumberField,
  NumberIncrementStepper,
  NumberInput,
  NumberInputGroup,
  NumberInputStepper,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  VStack
} from "@carbon/react";
import { distinctItemText } from "@carbon/utils/items";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo } from "react";
import {
  LuBookMarked,
  LuCalendar,
  LuChevronDown,
  LuChevronsUpDown,
  LuChevronUp,
  LuCircleDollarSign,
  LuCircleOff,
  LuCopy,
  LuGroup,
  LuPencil,
  LuPlus,
  LuTag,
  LuTrash
} from "react-icons/lu";
import { useNavigate, useSearchParams } from "react-router";
import { DateTime, Hyperlink, ItemThumbnail, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { useItemPostingGroups } from "~/components/Form/ItemPostingGroup";
import Money from "~/components/Money";
import type { InfiniteOptions } from "~/components/Table";
import { useDrawerItem, usePermissions, useUser } from "~/hooks";
import type { PriceListRow } from "~/modules/sales/types";
import { path } from "~/utils/path";
import { DuplicatePriceListModal } from "./DuplicatePriceListModal";
import { PriceListScopeEmpty } from "./PriceListScopeEmpty";
import { PriceTraceModal } from "./PriceTraceModal";
import {
  ALL_CUSTOMERS_SCOPE,
  type ScopeOption,
  ScopePicker
} from "./ScopePicker";

type PriceListTableProps = {
  data: PriceListRow[];
  count: number;
  infinite: InfiniteOptions;
  scopeOptions: ScopeOption[];
  hasScope: boolean;
};

const sourceVariant: Record<
  string,
  "default" | "secondary" | "outline" | "destructive"
> = {
  Override: "default",
  "Type Override": "secondary",
  "All Override": "outline",
  Rule: "outline",
  Base: "outline"
};

const PriceListTable = memo(
  ({ data, count, infinite, scopeOptions, hasScope }: PriceListTableProps) => {
    const { t } = useLingui();
    const permissions = usePermissions();
    const { company } = useUser();
    const baseCurrency = company?.baseCurrencyCode ?? "USD";
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const previewQuantity = searchParams.get("quantity") ?? "1";
    const itemPostingGroups = useItemPostingGroups();
    const duplicate = useDrawerItem<{ overrideIds?: string[] }>();
    const { open: openDuplicate } = duplicate;

    const canCreate = permissions.has(Permissions.Sales.PriceLists.Create);
    const canDelete = permissions.has(Permissions.Sales.PriceLists.Full);

    const currentCustomerId = searchParams.get("customerId") ?? undefined;
    const currentCustomerTypeId =
      searchParams.get("customerTypeId") ?? undefined;

    const isAllCustomers = searchParams.get("scope") === ALL_CUSTOMERS_SCOPE;
    const scopeId =
      currentCustomerId ??
      currentCustomerTypeId ??
      (isAllCustomers ? ALL_CUSTOMERS_SCOPE : "");

    const sourceScope = {
      customerId: currentCustomerId,
      customerTypeId: currentCustomerTypeId
    };
    const buildOverrideHref = useCallback(
      (row: PriceListRow) => {
        const next = new URLSearchParams(searchParams);
        next.set("itemId", row.itemId);
        if (row.overrideId) {
          return `${path.to.priceOverride(row.overrideId)}?${next.toString()}`;
        }
        return `${path.to.newPriceOverride}?${next.toString()}`;
      },
      [searchParams]
    );

    const handleScopeChange = useCallback(
      (selectedId: string) => {
        const next = new URLSearchParams(searchParams);
        next.delete("customerId");
        next.delete("customerTypeId");
        next.delete("scope");
        if (selectedId === ALL_CUSTOMERS_SCOPE) {
          next.set("scope", ALL_CUSTOMERS_SCOPE);
        } else if (selectedId) {
          const picked = scopeOptions.find((o) => o.value === selectedId);
          if (picked) {
            next.set(
              picked.helper === "Type" ? "customerTypeId" : "customerId",
              selectedId
            );
          }
        }
        setSearchParams(next);
      },
      [scopeOptions, searchParams, setSearchParams]
    );

    const columns = useMemo<ColumnDef<PriceListRow>[]>(() => {
      const cols: ColumnDef<PriceListRow>[] = [
        {
          accessorKey: "partId",
          header: t`Item`,
          // The price list computes these values per item; the database cannot sort by them.
          enableSorting: false,
          cell: ({ row }) => (
            <HStack className="min-w-[240px] items-center" spacing={2}>
              <ItemThumbnail
                size="md"
                thumbnailPath={row.original.thumbnailPath}
                type="Part"
              />
              <VStack spacing={0} className="leading-tight justify-center">
                {hasScope ? (
                  <Hyperlink to={buildOverrideHref(row.original)}>
                    {row.original.partId}
                  </Hyperlink>
                ) : (
                  <span className="truncate font-medium">
                    {row.original.partId}
                  </span>
                )}
                {distinctItemText(
                  row.original.partId,
                  row.original.itemName
                ) && (
                  <div className="w-full truncate text-muted-foreground text-xs">
                    {row.original.itemName}
                  </div>
                )}
              </VStack>
            </HStack>
          ),
          meta: { icon: <LuBookMarked />, mobile: "P1" }
        },
        {
          accessorKey: "itemPostingGroupId",
          header: t`Item Group`,
          enableSorting: false,
          cell: ({ row }) => {
            const id = row.original.itemPostingGroupId;
            if (!id) return null;
            const group = itemPostingGroups.find((g) => g.value === id);
            return group ? <Enumerable value={group.label} /> : null;
          },
          meta: {
            filter: {
              type: "static",
              options: itemPostingGroups.map((group) => ({
                value: group.value,
                label: <Enumerable value={group.label} />
              }))
            },
            icon: <LuGroup />,
            mobile: "P3"
          }
        },
        {
          accessorKey: "basePrice",
          header: t`Base Price`,
          enableSorting: false,
          cell: ({ row }) => (
            <span className="text-muted-foreground">
              <Money value={row.original.basePrice} currency={baseCurrency} />
            </span>
          ),
          meta: {
            icon: <LuCircleDollarSign />,
            mobile: hasScope ? undefined : "P2"
          }
        }
      ];

      if (hasScope) {
        cols.push(
          {
            accessorKey: "resolvedPrice",
            header: t`Resolved Price`,
            enableSorting: false,
            cell: ({ row }) => (
              <HStack spacing={2} className="items-center">
                <span>
                  <Money
                    value={row.original.resolvedPrice}
                    currency={baseCurrency}
                  />
                </span>
                {row.original.isOverridden && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <LuCircleOff className="size-3 text-muted-foreground" />
                    </TooltipTrigger>
                    <TooltipContent>This price is overridden.</TooltipContent>
                  </Tooltip>
                )}
                <PriceTraceModal
                  trace={row.original.trace}
                  currencyCode={baseCurrency}
                />
              </HStack>
            ),
            meta: { icon: <LuCircleDollarSign />, mobile: "P2" }
          },
          {
            accessorKey: "source",
            header: t`Source`,
            enableSorting: false,
            cell: ({ row }) => (
              <Badge variant={sourceVariant[row.original.source] ?? "outline"}>
                {row.original.source}
              </Badge>
            ),
            meta: { icon: <LuTag /> }
          },
          {
            id: "validity",
            header: t`Valid Period`,
            cell: ({ row }) => {
              const { overrideValidFrom, overrideValidTo, isOverridden } =
                row.original;
              if (!isOverridden) {
                return <span className="text-muted-foreground">—</span>;
              }
              if (!overrideValidFrom && !overrideValidTo) {
                return (
                  <span className="text-muted-foreground text-sm">{t`Always`}</span>
                );
              }
              return (
                <span className="text-sm">
                  <DateTime
                    value={overrideValidFrom}
                    variant="date"
                    fallback="…"
                  />
                  {" – "}
                  <DateTime
                    value={overrideValidTo}
                    variant="date"
                    fallback="…"
                  />
                </span>
              );
            },
            meta: { icon: <LuCalendar /> }
          }
        );
      }

      return cols;
    }, [baseCurrency, buildOverrideHref, hasScope, itemPostingGroups, t]);

    const handleQuantityCommit = useCallback(
      (raw: string) => {
        const parsed = Number(raw);
        const next = new URLSearchParams(searchParams);
        if (Number.isFinite(parsed) && parsed > 1) {
          next.set("quantity", String(parsed));
        } else {
          next.delete("quantity");
        }
        setSearchParams(next);
      },
      [searchParams, setSearchParams]
    );

    const renderContextMenu = useCallback(
      (row: PriceListRow) => {
        const canUpdate = permissions.has(Permissions.Sales.PriceLists.Edit);
        return (
          <>
            <MenuItem
              shortcut={row.overrideId ? MENU_ITEM_SHORTCUTS.edit : undefined}
              disabled={!(row.overrideId ? canUpdate : canCreate) || !hasScope}
              onClick={() => {
                navigate(buildOverrideHref(row));
              }}
            >
              <MenuIcon icon={row.overrideId ? <LuPencil /> : <LuPlus />} />
              {row.overrideId ? t`Edit Pricing` : t`Set Pricing`}
            </MenuItem>
            {row.overrideId && (
              <MenuItem
                shortcut={MENU_ITEM_SHORTCUTS.duplicate}
                disabled={!canCreate}
                onClick={() => {
                  openDuplicate({ overrideIds: [row.overrideId!] });
                }}
              >
                <MenuIcon icon={<LuCopy />} />
                {t`Duplicate to...`}
              </MenuItem>
            )}
            {row.overrideId && (
              <MenuItem
                destructive
                disabled={!canDelete}
                onClick={() => {
                  navigate(
                    `${path.to.deletePriceOverride(
                      row.overrideId!
                    )}?${searchParams.toString()}`
                  );
                }}
              >
                <MenuIcon icon={<LuTrash />} />
                {t`Remove from Price List`}
              </MenuItem>
            )}
          </>
        );
      },
      [
        buildOverrideHref,
        canCreate,
        canDelete,
        hasScope,
        navigate,
        openDuplicate,
        searchParams,
        t,
        permissions.has
      ]
    );

    if (!hasScope) {
      return (
        <PriceListScopeEmpty
          scopeOptions={scopeOptions}
          value={scopeId}
          onChange={handleScopeChange}
        />
      );
    }

    return (
      <>
        <Table<PriceListRow>
          data={data}
          columns={columns}
          count={count}
          infinite={infinite}
          primaryAction={
            <div className="flex items-center gap-2">
              <ScopePicker
                size="sm"
                value={scopeId}
                options={scopeOptions}
                onChange={handleScopeChange}
              />
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="secondary" rightIcon={<LuChevronsUpDown />}>
                    {Number(previewQuantity) || 1}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-2" align="end">
                  <Label>
                    <Trans>Quantity</Trans>
                  </Label>
                  <NumberField
                    value={Number(previewQuantity) || 1}
                    minValue={1}
                    onChange={(value) => {
                      if (Number.isFinite(value) && value >= 1) {
                        handleQuantityCommit(String(value));
                      }
                    }}
                    aria-label={t`Preview Quantity`}
                    className="w-24"
                  >
                    <NumberInputGroup className="relative">
                      <NumberInput size="sm" min={1} />
                      <NumberInputStepper>
                        <NumberIncrementStepper>
                          <LuChevronUp size="1em" strokeWidth="3" />
                        </NumberIncrementStepper>
                        <NumberDecrementStepper>
                          <LuChevronDown size="1em" strokeWidth="3" />
                        </NumberDecrementStepper>
                      </NumberInputStepper>
                    </NumberInputGroup>
                  </NumberField>
                </PopoverContent>
              </Popover>
              {data.length > 0 && canCreate && (
                <Button
                  variant="secondary"
                  leftIcon={<LuCopy />}
                  onClick={() => openDuplicate({})}
                >
                  <Trans>Duplicate</Trans>
                </Button>
              )}
              {canCreate && (
                <New
                  label={t`Item`}
                  to={`${path.to.newPriceOverride}?${searchParams.toString()}`}
                />
              )}
            </div>
          }
          renderContextMenu={renderContextMenu}
          title={t`Price List`}
        />
        {duplicate.item && (
          <DuplicatePriceListModal
            open={duplicate.isOpen}
            sourceScope={sourceScope}
            overrideIds={duplicate.item.overrideIds}
            onClose={duplicate.close}
          />
        )}
      </>
    );
  }
);

PriceListTable.displayName = "PriceListTable";
export default PriceListTable;
