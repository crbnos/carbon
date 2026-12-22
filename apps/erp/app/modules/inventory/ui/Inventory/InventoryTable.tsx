// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  Button,
  Checkbox,
  Combobox,
  HStack,
  NonNettableBadge,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  VStack
} from "@carbon/react";
import { distinctItemText } from "@carbon/utils/items";
import { Trans, useLingui } from "@lingui/react/macro";
import { useNumberFormatter } from "@react-aria/i18n";
import type { ColumnDef } from "@tanstack/react-table";
import { Fragment, memo, useCallback, useMemo } from "react";
import {
  LuBlocks,
  LuBookMarked,
  LuBox,
  LuBoxes,
  LuCalculator,
  LuCheck,
  LuCircleCheck,
  LuCirclePlay,
  LuClock,
  LuExpand,
  LuGlassWater,
  LuLoaderCircle,
  LuMoveDown,
  LuMoveUp,
  LuPaintBucket,
  LuPuzzle,
  LuRuler,
  LuShapes,
  LuStar,
  LuTag,
  LuWarehouse,
  LuX
} from "react-icons/lu";
import { useFetcher } from "react-router";
import {
  exportOnlyColumn,
  Hyperlink,
  ItemThumbnail,
  MethodItemTypeIcon,
  Table,
  TrackingTypeIcon
} from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { useLocations } from "~/components/Form/Location";
import StorageUnit from "~/components/Form/StorageUnit";
import { useUnitOfMeasure } from "~/components/Form/UnitOfMeasure";
import { useFilters } from "~/components/Table/components/Filter/useFilters";
import { useMrpScheduleDescription, useUrlParams } from "~/hooks";
import { useNonNettableStorageUnits } from "~/hooks/useNonNettableStorageUnits";
import { inventoryItemTypes } from "~/modules/inventory/inventory.models";
import type { InventoryItem } from "~/modules/inventory/types";
import {
  itemReorderingPolicies,
  itemReplenishmentSystems
} from "~/modules/items/items.models";
import {
  getReorderPolicyDescription,
  ItemReorderPolicy
} from "~/modules/items/ui/Item/ItemReorderPolicy";
import type { action as mrpAction } from "~/routes/api+/mrp";
import type { ListItem } from "~/types";
import { path } from "~/utils/path";

type InventoryTableProps = {
  data: InventoryItem[];
  count: number;
  // The loader's cursor for the next page (infinite scroll).
  nextCursor: string | null;
  locationId: string;
  forms: ListItem[];
  substances: ListItem[];
  tags: string[];
  storageTypes: { id: string; name: string }[];
  storageUnits: { id: string; name: string }[];
  /** The projects that keep project stock (Projects Phase 2a). */
  stockOwners?: { id: string; identifier: string | null; name: string }[];
  /** The stock owner filter: "common", a project id, or null for all. */
  stockOwner?: string | null;
};

const InventoryTable = memo(
  ({
    data,
    count,
    nextCursor,
    locationId,
    forms,
    substances,
    tags,
    storageTypes,
    storageUnits,
    stockOwners = [],
    stockOwner = null
  }: InventoryTableProps) => {
    const [params, setParams] = useUrlParams();
    const { t } = useLingui();

    const translateReplenishment = useCallback(
      (v: string) =>
        v === "Buy" ? t`Buy` : v === "Make" ? t`Make` : t`Buy and Make`,
      [t]
    );

    const locations = useLocations();
    const unitOfMeasures = useUnitOfMeasure();
    const nonNettable = useNonNettableStorageUnits();
    const storageUnitNameById = useMemo(
      () => new Map(storageUnits.map((s) => [s.id, s.name])),
      [storageUnits]
    );

    const filters = useFilters();
    const materialSubstanceId = filters.getFilter("materialSubstanceId")?.[0];
    const materialFormId = filters.getFilter("materialFormId")?.[0];
    const numberFormatter = useNumberFormatter();
    const formatNumber = numberFormatter.format.bind(numberFormatter);

    const columns = useMemo<ColumnDef<InventoryItem>[]>(() => {
      return [
        {
          accessorKey: "readableIdWithRevision",
          header: t`Item ID`,
          cell: ({ row }) => (
            <HStack className="py-1">
              <ItemThumbnail
                size="sm"
                thumbnailPath={row.original.thumbnailPath}
                // @ts-expect-error
                type={row.original.type}
              />

              <Hyperlink
                to={`${path.to.inventoryItem(row.original.id!)}/?${params}`}
              >
                <VStack spacing={0}>
                  {row.original.readableIdWithRevision}
                  {distinctItemText(
                    row.original.readableIdWithRevision,
                    row.original.name
                  ) && (
                    <div className="w-full truncate text-muted-foreground text-xs">
                      {row.original.name}
                    </div>
                  )}
                </VStack>
              </Hyperlink>
            </HStack>
          ),
          meta: {
            mobile: "P1",
            icon: <LuBookMarked />
          }
        },
        exportOnlyColumn<InventoryItem>({
          id: "itemName",
          header: t`Item Name`,
          value: (row) => row.name ?? null
        }),

        {
          accessorKey: "quantityOnHand",
          header: t`On Hand`,
          cell: ({ row }) =>
            row.original.itemTrackingType === "Non-Inventory" ? (
              <TrackingTypeIcon type="Non-Inventory" />
            ) : (
              formatNumber(row.original.quantityOnHand)
            ),
          meta: {
            mobile: "P2",
            icon: <LuBlocks />,
            renderTotal: true,
            formatter: formatNumber
          }
        },

        {
          accessorKey: "daysRemaining",
          header: t`Days`,
          cell: ({ row }) => formatNumber(row.original.daysRemaining),
          meta: {
            icon: <LuClock />,
            renderTotal: true,
            formatter: formatNumber
          }
        },
        {
          accessorKey: "leadTime",
          header: t`Lead Time`,
          cell: ({ row }) => formatNumber(row.original.leadTime),
          meta: {
            icon: <LuClock />,
            renderTotal: true,
            formatter: formatNumber
          }
        },
        {
          accessorKey: "reorderingPolicy",
          header: t`Reorder Policy`,
          cell: ({ row }) => {
            return (
              <HStack>
                <Tooltip>
                  <TooltipTrigger>
                    <ItemReorderPolicy
                      reorderingPolicy={row.original.reorderingPolicy}
                    />
                  </TooltipTrigger>
                  <TooltipContent>
                    {getReorderPolicyDescription(row.original)}
                  </TooltipContent>
                </Tooltip>
              </HStack>
            );
          },
          meta: {
            filter: {
              type: "static",
              options: itemReorderingPolicies.map((policy) => ({
                label: <ItemReorderPolicy reorderingPolicy={policy} />,
                value: policy
              }))
            },
            icon: <LuCircleCheck />
          }
        },
        {
          accessorKey: "replenishmentSystem",
          header: t`Replenishment`,
          cell: (item) => (
            <Enumerable
              value={translateReplenishment(item.getValue<string>())}
            />
          ),
          meta: {
            filter: {
              type: "static",
              options: itemReplenishmentSystems.map((type) => ({
                value: type,
                label: <Enumerable value={translateReplenishment(type)} />
              }))
            },
            icon: <LuLoaderCircle />
          }
        },

        {
          accessorKey: "usageLast30Days",
          header: t`Usage/Day (30d)`,
          cell: ({ row }) => formatNumber(row.original.usageLast30Days),
          meta: {
            icon: <LuCalculator />,
            renderTotal: true,
            formatter: formatNumber
          }
        },
        {
          accessorKey: "usageLast90Days",
          header: t`Usage/Day (90d)`,
          cell: ({ row }) => formatNumber(row.original.usageLast90Days),
          meta: {
            icon: <LuCalculator />,
            renderTotal: true,
            formatter: formatNumber
          }
        },
        {
          accessorKey: "quantityOnPurchaseOrder",
          header: t`On Purchase Order`,
          cell: ({ row }) => formatNumber(row.original.quantityOnPurchaseOrder),
          meta: {
            icon: <LuMoveUp className="text-emerald-500" />,
            renderTotal: true,
            formatter: formatNumber
          }
        },
        {
          accessorKey: "quantityOnProductionOrder",
          header: t`On Jobs`,
          cell: ({ row }) =>
            formatNumber(row.original.quantityOnProductionOrder),
          meta: {
            icon: <LuMoveUp className="text-emerald-500" />,
            renderTotal: true,
            formatter: formatNumber
          }
        },
        {
          accessorKey: "quantityOnProductionDemand",
          header: t`On Production Demand`,
          cell: ({ row }) =>
            formatNumber(row.original.quantityOnProductionDemand),
          meta: {
            icon: <LuMoveDown className="text-red-500" />,
            renderTotal: true,
            formatter: formatNumber
          }
        },
        {
          accessorKey: "quantityOnSalesOrder",
          header: t`On Sales Order`,
          cell: ({ row }) => formatNumber(row.original.quantityOnSalesOrder),
          meta: {
            icon: <LuMoveDown className="text-red-500" />,
            renderTotal: true,
            formatter: formatNumber
          }
        },
        {
          accessorKey: "demandForecast",
          header: t`Demand Forecast`,
          cell: ({ row }) => formatNumber(row.original.demandForecast),
          meta: {
            icon: <LuMoveDown className="text-red-500" />,
            renderTotal: true,
            formatter: formatNumber
          }
        },
        {
          accessorKey: "unitOfMeasureCode",
          header: t`Unit of Measure`,
          cell: ({ row }) => {
            const unitOfMeasure = unitOfMeasures.find(
              (uom) => uom.value === row.original.unitOfMeasureCode
            );
            return (
              <Enumerable
                value={unitOfMeasure?.label ?? row.original.unitOfMeasureCode}
              />
            );
          },
          meta: {
            icon: <LuRuler />
          }
        },
        {
          accessorKey: "materialFormId",
          header: t`Shape`,
          cell: ({ row }) => {
            const form = forms.find(
              (f) => f.id === row.original.materialFormId
            );
            return <Enumerable value={form?.name ?? null} />;
          },
          meta: {
            filter: {
              type: "static",
              options: forms.map((form) => ({
                label: <Enumerable value={form.name} />,
                value: form.id
              }))
            },
            icon: <LuShapes />
          }
        },
        {
          accessorKey: "materialSubstanceId",
          header: t`Substance`,
          cell: ({ row }) => {
            const substance = substances.find(
              (s) => s.id === row.original.materialSubstanceId
            );
            return <Enumerable value={substance?.name ?? null} />;
          },
          meta: {
            filter: {
              type: "static",
              options: substances.map((substance) => ({
                label: <Enumerable value={substance.name ?? null} />,
                value: substance.id
              }))
            },
            icon: <LuGlassWater />
          }
        },
        {
          accessorKey: "finish",
          header: t`Finish`,
          cell: (item) => item.getValue(),
          meta: {
            icon: <LuPaintBucket />,
            filter: {
              type: "fetcher",
              endpoint: path.to.api.materialFinishes(materialSubstanceId),
              transform: (data: { id: string; name: string }[] | null) =>
                data?.map(({ name }) => ({
                  value: name,
                  label: name
                })) ?? []
            }
          }
        },
        {
          accessorKey: "grade",
          header: t`Grade`,
          cell: (item) => item.getValue(),
          meta: {
            icon: <LuStar />,
            filter: {
              type: "fetcher",
              endpoint: path.to.api.materialGrades(materialSubstanceId),
              transform: (data: { id: string; name: string }[] | null) =>
                data?.map(({ name }) => ({
                  value: name,
                  label: name
                })) ?? []
            }
          }
        },
        {
          accessorKey: "dimension",
          header: t`Dimension`,
          cell: (item) => item.getValue(),
          meta: {
            icon: <LuExpand />,
            filter: {
              type: "fetcher",
              endpoint: path.to.api.materialDimensions(materialFormId),
              transform: (data: { id: string; name: string }[] | null) =>
                data?.map(({ name }) => ({
                  value: name,
                  label: name
                })) ?? []
            }
          }
        },
        {
          accessorKey: "materialType",
          header: t`Type`,
          cell: (item) => item.getValue(),
          meta: {
            icon: <LuPuzzle />,
            filter: {
              type: "fetcher",
              endpoint: path.to.api.materialTypes(
                materialSubstanceId,
                materialFormId
              ),
              // The `materialType` column holds the type's name, not its id, so
              // the filter value must be the name to match.
              transform: (data: { id: string; name: string }[] | null) =>
                data?.map(({ name }) => ({
                  value: name,
                  label: name
                })) ?? []
            }
          }
        },
        {
          accessorKey: "type",
          header: t`Item Type`,
          cell: ({ row }) =>
            row.original.type && (
              <HStack>
                <MethodItemTypeIcon type={row.original.type} />
                <span>{row.original.type}</span>
              </HStack>
            ),
          meta: {
            filter: {
              type: "static",
              options: inventoryItemTypes.map((type) => ({
                label: (
                  <HStack spacing={2}>
                    <MethodItemTypeIcon type={type} />
                    <span>{type}</span>
                  </HStack>
                ),
                value: type
              }))
            },
            icon: <LuBox />
          }
        },
        {
          accessorKey: "tags",
          header: t`Tags`,
          cell: ({ row }) => (
            <HStack spacing={0} className="gap-1">
              {(row.original.tags ?? []).map((tag) => (
                <Badge key={tag} variant="secondary">
                  {tag}
                </Badge>
              ))}
            </HStack>
          ),
          meta: {
            filter: {
              type: "static",
              options: tags?.map((tag) => ({
                value: tag,
                label: <Badge variant="secondary">{tag}</Badge>
              })),
              isArray: true
            },
            icon: <LuTag />
          }
        },
        {
          accessorKey: "storageTypeIds",
          header: t`Storage Type`,
          cell: ({ row }) => {
            const ids =
              (
                row.original as InventoryItem & {
                  storageTypeIds?: string[] | null;
                }
              ).storageTypeIds ?? [];
            return (
              <HStack spacing={0} className="gap-1">
                {ids.map((id) => {
                  const st = (storageTypes ?? []).find((s) => s.id === id);
                  return <Enumerable key={id} value={st?.name ?? null} />;
                })}
              </HStack>
            );
          },
          meta: {
            filter: {
              type: "static",
              options: (storageTypes ?? []).map((st) => ({
                value: st.id,
                label: <Enumerable value={st.name} />
              })),
              isArray: true
            },
            pluralHeader: t`Storage Types`,
            icon: <LuWarehouse />
          }
        },
        {
          accessorKey: "storageUnitIds",
          header: t`Storage Unit`,
          cell: ({ row }) => {
            const ids =
              (
                row.original as InventoryItem & {
                  storageUnitIds?: string[] | null;
                }
              ).storageUnitIds ?? [];
            return (
              <HStack spacing={0} className="gap-1">
                {ids.map((id) => (
                  <Fragment key={id}>
                    <Enumerable value={storageUnitNameById.get(id) ?? id} />
                    {nonNettable.has(id) && <NonNettableBadge />}
                  </Fragment>
                ))}
              </HStack>
            );
          },
          meta: {
            filter: {
              type: "custom",
              isArray: true,
              getLabel: (v: string) => storageUnitNameById.get(v) ?? v,
              render: ({ values, toggle }) => {
                const VISIBLE = 3;
                const visible = values.slice(0, VISIBLE);
                const overflow = values.length - visible.length;
                return (
                  <div className="flex flex-col gap-2">
                    {values.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {visible.map((v) => {
                          const label = storageUnitNameById.get(v) ?? v;
                          return (
                            <Badge
                              key={v}
                              variant="secondary"
                              className="cursor-pointer gap-1 max-w-[160px]"
                              onClick={() => toggle(v)}
                            >
                              <span className="truncate">{label}</span>
                              <LuX className="h-3 w-3 shrink-0" />
                            </Badge>
                          );
                        })}
                        {overflow > 0 && (
                          <Badge variant="secondary" className="gap-1">
                            +{overflow} more
                          </Badge>
                        )}
                      </div>
                    )}
                    <StorageUnit
                      locationId={locationId}
                      value={null}
                      onChange={(storageUnit) => {
                        if (storageUnit) toggle(storageUnit.id);
                      }}
                      allowCreate={false}
                    />
                  </div>
                );
              }
            },
            pluralHeader: t`Storage Units`,
            icon: <LuBoxes />
          }
        },
        {
          accessorKey: "active",
          header: t`Active`,
          cell: (item) => {
            const itemId = item.row.original.readableIdWithRevision;
            return (
              <Checkbox
                isChecked={item.getValue<boolean>()}
                aria-label={t`Active: ${itemId}`}
              />
            );
          },
          meta: {
            filter: {
              type: "static",
              options: [
                { value: "true", label: "Active" },
                { value: "false", label: "Inactive" }
              ]
            },
            pluralHeader: t`Active Statuses`,
            icon: <LuCheck />
          }
        }
      ];
    }, [
      forms,
      locationId,
      materialFormId,
      materialSubstanceId,
      formatNumber,
      params,
      substances,
      tags,
      storageTypes,
      storageUnitNameById,
      nonNettable,
      unitOfMeasures,
      t,
      translateReplenishment
    ]);

    const defaultColumnVisibility = {
      active: false,
      tags: false,
      type: false,
      finish: false,
      grade: false,
      dimension: false,
      materialType: false,
      storageTypeIds: false,
      storageUnitIds: false
    };

    const defaultColumnPinning = {
      left: ["readableIdWithRevision"]
    };

    const mrpFetcher = useFetcher<typeof mrpAction>();
    const mrpScheduleDescription = useMrpScheduleDescription();

    return (
      <Table<InventoryItem>
        count={count}
        columns={columns}
        data={data}
        // Location-scoped: no list registry entry, so no `listKey`.
        infinite={{ dataKey: "inventoryItems", nextCursor }}
        defaultColumnVisibility={defaultColumnVisibility}
        defaultColumnPinning={defaultColumnPinning}
        importCSV={[
          {
            table: "inventoryQuantity" as const,
            label: t`Inventory Quantities`
          },
          {
            table: "batchQuantity" as const,
            label: t`Batch Quantities`
          },
          {
            table: "serialQuantity" as const,
            label: t`Serial Quantities`
          }
        ]}
        primaryAction={
          // Wraps beside an open item panel instead of widening the list past it.
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Combobox
              aria-label={t`Location`}
              asButton
              size="sm"
              value={locationId}
              options={locations}
              onChange={(selected) => {
                // hard refresh because initialValues update has no effect otherwise
                window.location.href = getLocationPath(selected);
              }}
            />
            {stockOwners.length > 0 && (
              <Combobox
                asButton
                size="sm"
                aria-label={t`Stock owner`}
                value={stockOwner ?? ALL_STOCK_OWNERS}
                options={[
                  { value: ALL_STOCK_OWNERS, label: t`All stock owners` },
                  { value: "common", label: t`Unassigned stock` },
                  ...stockOwners.map((project) => ({
                    value: project.id,
                    label: project.identifier
                      ? `${project.identifier} — ${project.name}`
                      : project.name
                  }))
                ]}
                onChange={(selected) =>
                  setParams({
                    project: selected === ALL_STOCK_OWNERS ? null : selected
                  })
                }
              />
            )}
            <mrpFetcher.Form method="post" action={path.to.api.mrp(locationId)}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="submit"
                    variant="secondary"
                    rightIcon={<LuCirclePlay />}
                    isDisabled={mrpFetcher.state !== "idle"}
                    isLoading={mrpFetcher.state !== "idle"}
                  >
                    <Trans>Recalculate</Trans>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{mrpScheduleDescription}</TooltipContent>
              </Tooltip>
            </mrpFetcher.Form>
          </div>
        }
        title={t`Inventory`}
        table="inventory"
        withSavedView
      />
    );
  }
);

InventoryTable.displayName = "InventoryTable";

export default InventoryTable;

/** The stock owner filter's value for every stripe (no `project` param). */
const ALL_STOCK_OWNERS = "all";

function getLocationPath(locationId: string) {
  return `${path.to.inventory}?location=${locationId}`;
}
