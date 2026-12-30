// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  Button,
  Checkbox,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  HStack,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  useDisclosure,
  VStack
} from "@carbon/react";
import { distinctItemText } from "@carbon/utils/items";

import { Permissions } from "@carbon/database/access";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo, useState } from "react";
import {
  LuAlignJustify,
  LuBookMarked,
  LuCalendar,
  LuCheck,
  LuExpand,
  LuFactory,
  LuGlassWater,
  LuGroup,
  LuPaintBucket,
  LuPencil,
  LuProportions,
  LuPuzzle,
  LuRuler,
  LuShapes,
  LuStar,
  LuTag,
  LuTrash,
  LuTruck,
  LuUser
} from "react-icons/lu";
import { RxCodesandboxLogo } from "react-icons/rx";
import { TbTargetArrow } from "react-icons/tb";
import { Link, useNavigate } from "react-router";
import {
  DateTime,
  EmployeeAvatar,
  exportOnlyColumn,
  Hyperlink,
  ItemLifecycleBadge,
  ItemThumbnail,
  MethodIcon,
  New,
  SupplierAvatarGroup,
  Table,
  TrackingTypeIcon
} from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { useItemPostingGroups } from "~/components/Form/ItemPostingGroup";
import { useUnitOfMeasure } from "~/components/Form/UnitOfMeasure";
import { ConfirmDelete } from "~/components/Modals";
import type { BulkActionScope, InfiniteOptions } from "~/components/Table";
import { useFilters } from "~/components/Table/components/Filter/useFilters";
import { usePermissions } from "~/hooks";
import { useBulkFormAction } from "~/hooks/useBulkAction";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import { itemTrackingTypes } from "~/modules/items/items.models";
import {
  getMaterialItems,
  getMaterialSizes
} from "~/modules/items/items.utils";
import type { MaterialListItem } from "~/modules/items/types";
import {
  ITEM_LIST_EXPORT_VALUES,
  MATERIAL_LIST_EXPORT_VALUES
} from "~/modules/items/ui/item-list-export";
import { methodType } from "~/modules/shared/shared.models";
import { usePeople, useSuppliers } from "~/stores";
import { path } from "~/utils/path";

type MaterialsTableProps = {
  data: MaterialListItem[];
  tags: { name: string }[];
  count: number;
  infinite: InfiniteOptions;
};

const MaterialsTable = memo((props: MaterialsTableProps) => {
  const { data, tags, count, infinite } = props;
  const { t } = useLingui();
  const translateMethodType = useCallback(
    (v: string) =>
      v === "Purchase to Order"
        ? t`Purchase to Order`
        : v === "Pull from Inventory"
          ? t`Pull from Inventory`
          : t`Make to Order`,
    [t]
  );
  const translateTrackingType = useCallback(
    (v: string) =>
      v === "Inventory"
        ? t`Inventory`
        : v === "Non-Inventory"
          ? t`Non-Inventory`
          : v === "Serial"
            ? t`Serial`
            : t`Batch`,
    [t]
  );
  const navigate = useNavigate();
  const permissions = usePermissions();

  const deleteItemModal = useDisclosure();
  const [selectedItem, setSelectedItem] = useState<MaterialListItem | null>(
    null
  );

  const [people] = usePeople();
  const [suppliers] = useSuppliers();
  const supplierMap = useMemo(
    () => new Map(suppliers.map((supplier) => [supplier.id, supplier.name])),
    [suppliers]
  );
  const unitsOfMeasure = useUnitOfMeasure();
  const itemPostingGroups = useItemPostingGroups();
  const customColumns = useCustomColumns<MaterialListItem>("material");

  const filters = useFilters();
  const materialSubstanceId = filters.getFilter("materialSubstanceId")?.[0];
  const materialFormId = filters.getFilter("materialFormId")?.[0];

  const columns = useMemo<ColumnDef<MaterialListItem>[]>(() => {
    const defaultColumns: ColumnDef<MaterialListItem>[] = [
      {
        accessorKey: "id",
        header: t`Material ID`,
        cell: ({ row }) => (
          <HStack className="py-1 min-w-[200px] truncate">
            <ItemThumbnail
              size="md"
              thumbnailPath={row.original.thumbnailPath}
              type="Material"
            />
            <Hyperlink to={path.to.material(row.original.id!)}>
              <VStack spacing={0}>
                {row.original.readableId}
                {distinctItemText(
                  row.original.readableId,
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
          icon: <LuBookMarked />,
          // The accessor is the raw item id — export the readable id
          // the cell shows instead of a UUID.
          exportValue: MATERIAL_LIST_EXPORT_VALUES.id
        }
      },
      exportOnlyColumn<MaterialListItem>({
        id: "itemName",
        header: t`Item Name`,
        value: ITEM_LIST_EXPORT_VALUES.itemName
      }),
      {
        accessorKey: "description",
        header: t`Description`,
        cell: (item) => (
          <div className="max-w-[320px] truncate">
            {item.getValue<string>()}
          </div>
        ),
        meta: {
          mobile: "P3",
          icon: <LuAlignJustify />
        }
      },
      {
        accessorKey: "materialSubstanceId",
        header: t`Substance`,
        cell: ({ row }) => (
          <Enumerable value={row.original.materialSubstance} />
        ),
        meta: {
          mobile: "P2",
          mobilePill: true,
          filter: {
            type: "fetcher",
            endpoint: path.to.api.materialSubstances,
            transform: (data: { id: string; name: string }[] | null) =>
              data?.map(({ id, name }) => ({
                value: id,
                label: <Enumerable value={name} />
              })) ?? []
          },
          icon: <LuGlassWater />
        }
      },
      {
        accessorKey: "materialFormId",
        header: t`Shape`,
        cell: ({ row }) => <Enumerable value={row.original.materialForm} />,
        meta: {
          filter: {
            type: "fetcher",
            endpoint: path.to.api.materialForms,
            transform: (data: { id: string; name: string }[] | null) =>
              data?.map(({ id, name }) => ({
                value: id,
                label: <Enumerable value={name} />
              })) ?? []
          },
          icon: <LuShapes />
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
        accessorKey: "dimensions",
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
        // One row per material, but its other columns are one item's: the
        // size the view picked (`materials`). The cell sets that size in bold
        // and links every size to its own item; the title lists the sizes the
        // column is too narrow to show.
        id: "sizes",
        header: t`Sizes`,
        cell: ({ row }) => {
          const sizes = getMaterialSizes(row.original.revisions);
          return (
            <HStack
              spacing={0}
              className="max-w-[320px] gap-2 overflow-hidden"
              title={sizes.map(({ size }) => size).join("; ")}
            >
              {sizes.map(({ id, size }) => (
                <Hyperlink
                  key={id}
                  to={path.to.material(id)}
                  className={
                    id === row.original.id ? "font-semibold" : "font-normal"
                  }
                >
                  {size}
                </Hyperlink>
              ))}
            </HStack>
          );
        },
        meta: {
          icon: <LuProportions />,
          exportValue: MATERIAL_LIST_EXPORT_VALUES.sizes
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
            transform: (data: { id: string; name: string }[] | null) =>
              data?.map(({ id, name }) => ({
                value: id,
                label: name
              })) ?? []
          }
        }
      },
      {
        accessorKey: "itemPostingGroupId",
        header: t`Item Group`,
        cell: (item) => {
          const itemPostingGroupId = item.row.original.itemPostingGroupId;
          const itemPostingGroup = itemPostingGroups.find(
            (group) => group.value === itemPostingGroupId
          );
          return <Enumerable value={itemPostingGroup?.label ?? null} />;
        },
        meta: {
          filter: {
            type: "static",
            options: itemPostingGroups.map((group) => ({
              value: group.value,
              label: <Enumerable value={group.label} />
            }))
          },
          icon: <LuGroup />
        }
      },
      {
        accessorKey: "itemTrackingType",
        header: t`Tracking`,
        cell: (item) => (
          <Badge variant="secondary">
            <TrackingTypeIcon type={item.getValue<string>()} className="mr-2" />
            <span>{translateTrackingType(item.getValue<string>())}</span>
          </Badge>
        ),
        meta: {
          filter: {
            type: "static",
            options: itemTrackingTypes.map((type) => ({
              value: type,
              label: (
                <Badge variant="secondary">
                  <TrackingTypeIcon type={type} className="mr-2" />
                  <span>{translateTrackingType(type)}</span>
                </Badge>
              )
            }))
          },
          icon: <TbTargetArrow />
        }
      },
      {
        accessorKey: "unitOfMeasureCode",
        header: t`Unit of Measure`,
        cell: ({ row }) => <Enumerable value={row.original.unitOfMeasure} />,
        meta: {
          filter: {
            type: "static",
            options: unitsOfMeasure.map((unit) => ({
              value: unit.value,
              label: <Enumerable value={unit.label} />
            }))
          },
          icon: <LuRuler />
        }
      },
      {
        accessorKey: "defaultMethodType",
        header: t`Default Method`,
        cell: (item) => (
          <VStack spacing={1}>
            <Badge variant="secondary">
              <MethodIcon type={item.getValue<string>()} className="mr-2" />
              <span>{translateMethodType(item.getValue<string>())}</span>
            </Badge>
            <ItemLifecycleBadge
              mode={
                (
                  item.row.original as {
                    supersessionMode?:
                      | "Consume First"
                      | "Prefer New"
                      | "Stock Only"
                      | "No Stock"
                      | null;
                  }
                ).supersessionMode
              }
            />
          </VStack>
        ),
        meta: {
          filter: {
            type: "static",
            options: methodType.map((value) => ({
              value,
              label: (
                <Badge variant="secondary">
                  <MethodIcon type={value} className="mr-2" />
                  <span>{translateMethodType(value)}</span>
                </Badge>
              )
            }))
          },
          icon: <RxCodesandboxLogo />
        }
      },
      {
        accessorKey: "tags",
        header: t`Tags`,
        cell: ({ row }) => (
          <HStack spacing={0} className="gap-1">
            {(row.original.tags || []).map((tag) => (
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
              value: tag.name,
              label: <Badge variant="secondary">{tag.name}</Badge>
            })),
            isArray: true
          },
          icon: <LuTag />
        }
      },
      {
        accessorKey: "mpn",
        header: t`Manufacturer Part Number`,
        cell: (item) => (
          <div className="max-w-[200px] truncate">
            {item.getValue<string>()}
          </div>
        ),
        meta: {
          filter: {
            type: "fetcher",
            endpoint: path.to.api.itemMpns,
            transform: (data: string[] | null) =>
              data?.map((mpn) => ({ value: mpn, label: mpn })) ?? []
          },
          icon: <LuFactory />
        }
      },
      {
        accessorKey: "supplierIds",
        header: t`Supplier Part Numbers`,
        cell: ({ row }) => (
          <HStack spacing={0} className="gap-1">
            {row.original.supplierIds
              ?.split(",")
              .filter(Boolean)
              .map((supplierPartId) => (
                <Badge key={supplierPartId} variant="secondary">
                  {supplierPartId}
                </Badge>
              ))}
          </HStack>
        ),
        meta: {
          icon: <LuTruck />
        }
      },
      {
        accessorKey: "suppliers",
        header: t`Supplier`,
        cell: ({ row }) => (
          <SupplierAvatarGroup supplierIds={row.original.suppliers ?? []} />
        ),
        meta: {
          filter: {
            type: "static",
            options: suppliers.map((supplier) => ({
              value: supplier.id,
              label: supplier.name
            })),
            isArray: true
          },
          icon: <LuTruck />,
          exportValue: (row) =>
            row.suppliers
              ?.map((supplierId) => supplierMap.get(supplierId))
              .filter(Boolean)
              .join(", ") ?? null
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
              { value: "true", label: t`Active` },
              { value: "false", label: t`Inactive` }
            ]
          },
          pluralHeader: t`Active Statuses`,
          icon: <LuCheck />
        }
      },
      {
        id: "createdBy",
        header: t`Created By`,
        cell: ({ row }) => (
          <EmployeeAvatar employeeId={row.original.createdBy} />
        ),
        meta: {
          filter: {
            type: "static",
            options: people.map((employee) => ({
              value: employee.id,
              label: employee.name
            }))
          },
          icon: <LuUser />
        }
      },
      {
        accessorKey: "createdAt",
        header: t`Created At`,
        cell: (item) => (
          <DateTime value={item.getValue<string>()} variant="date" />
        ),
        meta: {
          icon: <LuCalendar />
        }
      },
      {
        id: "updatedBy",
        header: t`Updated By`,
        cell: ({ row }) => (
          <EmployeeAvatar employeeId={row.original.updatedBy} />
        ),
        meta: {
          filter: {
            type: "static",
            options: people.map((employee) => ({
              value: employee.id,
              label: employee.name
            }))
          },
          icon: <LuUser />
        }
      },
      {
        accessorKey: "updatedAt",
        header: t`Updated At`,
        cell: (item) => (
          <DateTime value={item.getValue<string>()} variant="date" />
        ),
        meta: {
          icon: <LuCalendar />
        }
      }
    ];
    return [...defaultColumns, ...customColumns];
  }, [
    materialSubstanceId,
    materialFormId,
    itemPostingGroups,
    unitsOfMeasure,
    tags,
    people,
    supplierMap,
    suppliers,
    customColumns,
    t,
    translateMethodType,
    translateTrackingType
  ]);

  const { submit: submitBulk } = useBulkFormAction();
  const onBulkUpdate = useCallback(
    (
      selectedRows: typeof data,
      field:
        | "materialFormId"
        | "materialSubstanceId"
        | "defaultMethodType"
        | "itemTrackingType"
        | "itemPostingGroupId",
      value: string,
      scope?: BulkActionScope
    ) => {
      submitBulk(
        path.to.bulkUpdateItems,
        { scope, idsField: "items", ids: selectedRows.map((row) => row.id) },
        { field, value }
      );
    },
    [submitBulk]
  );

  const renderActions = useCallback(
    (selectedRows: typeof data, scope?: BulkActionScope) => {
      return (
        <DropdownMenuContent align="end" className="min-w-[200px]">
          <DropdownMenuLabel>
            <Trans>Update</Trans>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Trans>Item Group</Trans>
              </DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent>
                  {itemPostingGroups.map((group) => (
                    <DropdownMenuItem
                      key={group.value}
                      onClick={() =>
                        onBulkUpdate(
                          selectedRows,
                          "itemPostingGroupId",
                          group.value,
                          scope
                        )
                      }
                    >
                      <Enumerable value={group.label} />
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Trans>Default Method Type</Trans>
              </DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent>
                  {methodType.map((type) => (
                    <DropdownMenuItem
                      key={type}
                      onClick={() =>
                        onBulkUpdate(
                          selectedRows,
                          "defaultMethodType",
                          type,
                          scope
                        )
                      }
                    >
                      <DropdownMenuIcon icon={<MethodIcon type={type} />} />
                      <span>{translateMethodType(type)}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Trans>Tracking Type</Trans>
              </DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent>
                  {itemTrackingTypes.map((type) => (
                    <DropdownMenuItem
                      key={type}
                      onClick={() =>
                        onBulkUpdate(
                          selectedRows,
                          "itemTrackingType",
                          type,
                          scope
                        )
                      }
                    >
                      <DropdownMenuIcon
                        icon={<TrackingTypeIcon type={type} />}
                      />
                      <span>{translateTrackingType(type)}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      );
    },
    [
      onBulkUpdate,
      itemPostingGroups,
      translateMethodType,
      translateTrackingType
    ]
  );

  const renderContextMenu = useMemo(() => {
    return (row: MaterialListItem) => {
      const materialItems = getMaterialItems(row.revisions);
      return (
        <>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.edit}
            onClick={() => navigate(path.to.material(row.id!))}
          >
            <MenuIcon icon={<LuPencil />} />
            <Trans>Edit Material</Trans>
          </MenuItem>
          {materialItems.length > 1 && (
            <MenuSub>
              <MenuSubTrigger>
                <MenuIcon icon={<LuProportions />} />
                <Trans>Sizes</Trans>
              </MenuSubTrigger>
              <MenuSubContent>
                {materialItems.map(({ id, size }) => (
                  <MenuItem
                    key={id}
                    onClick={() => navigate(path.to.material(id))}
                  >
                    <MenuIcon icon={<LuTag />} />
                    {size ?? row.readableId}
                  </MenuItem>
                ))}
              </MenuSubContent>
            </MenuSub>
          )}
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            destructive
            disabled={!permissions.has(Permissions.Parts.Materials.Full)}
            onClick={() => {
              setSelectedItem(row);
              deleteItemModal.onOpen();
            }}
          >
            <MenuIcon icon={<LuTrash />} />
            <Trans>Delete Material</Trans>
          </MenuItem>
        </>
      );
    };
  }, [deleteItemModal, navigate, permissions]);

  return (
    <>
      <Table<MaterialListItem>
        count={count}
        columns={columns}
        data={data}
        infinite={infinite}
        defaultColumnPinning={{
          left: ["id"]
        }}
        defaultColumnVisibility={{
          description: false,
          active: false,
          createdBy: false,
          createdAt: false,
          updatedBy: false,
          updatedAt: false
        }}
        importCSV={[
          {
            table: "material" as const,
            label: t`Materials`
          }
        ]}
        primaryAction={
          permissions.has(Permissions.Parts.Materials.Create) && (
            <div className="flex items-center gap-2">
              {permissions.has(Permissions.Parts.ItemGroups.View) && (
                <Button
                  variant="secondary"
                  leftIcon={<LuGroup />}
                  className="max-md:hidden"
                  asChild
                >
                  <Link to={path.to.itemPostingGroups}>
                    <Trans>Item Groups</Trans>
                  </Link>
                </Button>
              )}
              <New label={t`Material`} to={path.to.newMaterial} />
            </div>
          )
        }
        renderActions={renderActions}
        renderContextMenu={renderContextMenu}
        title={t`Materials`}
        table="material"
        withSavedView
        withSelectableRows
      />
      {selectedItem && selectedItem.id && (
        <ConfirmDelete
          action={path.to.deleteItem(selectedItem.id!)}
          isOpen={deleteItemModal.isOpen}
          name={selectedItem.readableIdWithRevision!}
          text={t`Are you sure you want to delete ${selectedItem.readableIdWithRevision!}? This cannot be undone.`}
          onCancel={() => {
            deleteItemModal.onClose();
          }}
          onSubmit={() => {
            deleteItemModal.onClose();
          }}
        />
      )}
    </>
  );
});

MaterialsTable.displayName = "MaterialTable";

export default MaterialsTable;
