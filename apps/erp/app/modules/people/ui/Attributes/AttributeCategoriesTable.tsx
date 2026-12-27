// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Badge,
  Button,
  HStack,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  useDisclosure,
  EditIcon
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo, useState } from "react";
import { BiAddToQueue } from "react-icons/bi";
import { BsListUl } from "react-icons/bs";
import { LuListChecks, LuTrash } from "react-icons/lu";
import { useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { ConfirmDelete } from "~/components/Modals";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import type { AttributeCategory } from "~/modules/people/types";
import { path } from "~/utils/path";

type AttributeCategoriesTableProps = {
  data: AttributeCategory[];
  count: number;
  infinite: InfiniteOptions;
};

const AttributeCategoriesTable = memo(
  ({ data, count, infinite }: AttributeCategoriesTableProps) => {
    const { t } = useLingui();
    const navigate = useNavigate();
    const [params] = useUrlParams();
    const permissions = usePermissions();
    const deleteModal = useDisclosure();
    const [selectedCategory, setSelectedCategory] = useState<
      AttributeCategory | undefined
    >();

    const onDelete = (data: AttributeCategory) => {
      setSelectedCategory(data);
      deleteModal.onOpen();
    };

    const onDeleteCancel = () => {
      deleteModal.onClose();
    };

    const columns = useMemo<ColumnDef<AttributeCategory>[]>(() => {
      return [
        {
          accessorKey: "name",
          header: t`Category`,
          meta: { mobile: "P1" },
          cell: ({ row }) => (
            <Hyperlink to={row.original.id} className="flex items-center gap-2">
              {row.original.emoji ? (
                <span className="text-base">{row.original.emoji}</span>
              ) : (
                <LuListChecks />
              )}{" "}
              <span>{row.original.name}</span>
            </Hyperlink>
          )
        },
        {
          header: t`Attributes`,
          meta: { mobile: "P3" },
          cell: ({ row }) => (
            <HStack className="text-xs text-muted-foreground">
              <LuListChecks />
              <span>
                {Array.isArray(row.original.userAttribute)
                  ? (row.original.userAttribute?.length ?? 0)
                  : 0}{" "}
                <Trans>Attributes</Trans>
              </span>
              {/* Phones: line 2 sits under the row link, so this button is
                  hidden; the row menu's View Attributes opens the same list. */}
              <Button
                variant="secondary"
                size="sm"
                className="max-md:hidden"
                onClick={() => {
                  navigate(
                    `${path.to.attributeCategoryList(
                      row.original.id
                    )}?${params?.toString()}`
                  );
                }}
              >
                <Trans>Edit</Trans>
              </Button>
            </HStack>
          )
        },
        {
          accessorKey: "public",
          header: t`Visibility`,
          cell: (item) => {
            const isPublic = item.getValue<boolean>()?.toString() === "true";
            return (
              <Badge variant={isPublic ? undefined : "outline"}>
                {isPublic ? <Trans>Public</Trans> : <Trans>Private</Trans>}
              </Badge>
            );
          },
          meta: {
            mobile: "P2",
            filter: {
              type: "static",
              options: [
                { label: t`Public`, value: "true" },
                { label: t`Private`, value: "false" }
              ]
            },
            pluralHeader: t`Visibilities`
          }
        }
      ];
    }, [navigate, params, t]);

    const renderContextMenu = useCallback(
      (row: AttributeCategory) => {
        return (
          <>
            <MenuItem
              onClick={() => {
                navigate(
                  `${path.to.newAttributeForCategory(
                    row.id
                  )}?${params?.toString()}`
                );
              }}
            >
              <MenuIcon icon={<BiAddToQueue />} />
              <Trans>New Attribute</Trans>
            </MenuItem>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.view}
              onClick={() => {
                navigate(
                  `${path.to.attributeCategoryList(
                    row.id
                  )}?${params?.toString()}`
                );
              }}
            >
              <MenuIcon icon={<BsListUl />} />
              <Trans>View Attributes</Trans>
            </MenuItem>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.edit}
              onClick={() => {
                navigate(path.to.attributeCategory(row.id));
              }}
            >
              <MenuIcon icon={<EditIcon />} />
              <Trans>Edit Category</Trans>
            </MenuItem>
            <MenuItem
              shortcut={MENU_ITEM_SHORTCUTS.delete}
              destructive
              disabled={
                row.protected ||
                !permissions.has(Permissions.People.Attributes.Full)
              }
              onClick={() => onDelete(row)}
            >
              <MenuIcon icon={<LuTrash />} />
              <Trans>Delete Category</Trans>
            </MenuItem>
          </>
        );
      },

      // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
      [navigate, params, permissions]
    );

    return (
      <>
        <Table<AttributeCategory>
          data={data}
          infinite={infinite}
          columns={columns}
          count={count ?? 0}
          primaryAction={
            permissions.has(Permissions.People.Attributes.Edit) && (
              <New label={t`Category`} to={`new?${params.toString()}`} />
            )
          }
          renderContextMenu={renderContextMenu}
          title={t`Attributes`}
        />
        {selectedCategory && selectedCategory.id && (
          <ConfirmDelete
            action={path.to.deleteAttributeCategory(selectedCategory.id)}
            name={selectedCategory?.name ?? ""}
            text={t`Are you sure you want to deactivate the ${selectedCategory?.name} attribute category?`}
            isOpen={deleteModal.isOpen}
            onCancel={onDeleteCancel}
            onSubmit={onDeleteCancel}
          />
        )}
      </>
    );
  }
);

AttributeCategoriesTable.displayName = "AttributeCategoriesTable";
export default AttributeCategoriesTable;
