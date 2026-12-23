// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import {
  Avatar,
  HStack,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  EditIcon
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo } from "react";
import { LuTrash } from "react-icons/lu";
import { useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { usePermissions, useUrlParams } from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import type { Partner } from "~/modules/resources/types";
import { useSuppliers } from "~/stores";
import { path } from "~/utils/path";

type PartnersTableProps = {
  data: Partner[];
  count: number;
  // The loader read SINGLE_LOAD_LIMIT rows: more may match.
  isTruncated?: boolean;
  // abilities: Partial<Ability>[];
};

const PartnersTable = memo((props: PartnersTableProps) => {
  const { data, count, isTruncated } = props;
  const { t } = useLingui();
  const navigate = useNavigate();
  const permissions = usePermissions();
  const [params] = useUrlParams();
  const [suppliers] = useSuppliers();

  const customColumns = useCustomColumns<Partner>("partner");
  const columns = useMemo<ColumnDef<Partner>[]>(() => {
    const defaultColumns: ColumnDef<Partner>[] = [
      {
        accessorKey: "supplierName",
        header: t`Supplier`,
        cell: ({ row }) => (
          <HStack>
            <Avatar size="sm" name={row.original.supplierName ?? ""} />

            <Hyperlink
              to={`${path.to.partner(
                row.original.supplierLocationId!,
                row.original.abilityId!
              )}?${params.toString()}`}
            >
              {row.original.supplierName}
            </Hyperlink>
          </HStack>
        ),
        meta: {
          mobile: "P1",
          filter: {
            type: "static",
            options: suppliers.map((supplier) => ({
              value: supplier.name,
              label: supplier.name
            }))
          }
        }
      },
      {
        header: t`Location`,
        cell: ({ row }) => `${row.original.city}, ${row.original.state}`,
        meta: { mobile: "P3" }
      },
      // {
      //   accessorKey: "abilityName",
      //   header: "Ability",
      //   cell: (item) => <Enumerable value={item.getValue<string>()} />,
      //   meta: {
      //     filter: {
      //       type: "static",
      //       options: abilities.map((ability) => ({
      //         value: ability.name!,
      //         label: <Enumerable value={ability.name!} />,
      //       })),
      //     },
      //   },
      // },
      {
        accessorKey: "hoursPerWeek",
        header: t`Hours per Week`,
        cell: (item) => item.getValue(),
        meta: { mobile: "P2" }
      }
    ];

    return [...defaultColumns, ...customColumns];
  }, [params, customColumns, suppliers, t]);

  const renderContextMenu = useCallback(
    (row: Partner) => {
      return (
        <>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.edit}
            onClick={() => {
              navigate(
                `${path.to.partner(
                  row.supplierLocationId!,
                  row.abilityId!
                )}?${params.toString()}`
              );
            }}
          >
            <MenuIcon icon={<EditIcon />} />
            <Trans>Edit Partner</Trans>
          </MenuItem>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            destructive
            disabled={!permissions.has(Permissions.Resources.Abilities.Full)}
            onClick={() => {
              navigate(
                `${path.to.deletePartner(
                  row.supplierLocationId!
                )}?${params.toString()}`
              );
            }}
          >
            <MenuIcon icon={<LuTrash />} />
            <Trans>Delete Partner</Trans>
          </MenuItem>
        </>
      );
    },
    [navigate, params, permissions]
  );

  return (
    <Table<Partner>
      data={data}
      count={count}
      isTruncated={isTruncated}
      columns={columns}
      primaryAction={
        permissions.has(Permissions.Resources.Abilities.Create) && (
          <New label={t`Partner`} to={`new?${params.toString()}`} />
        )
      }
      renderContextMenu={renderContextMenu}
      title={t`Partners`}
    />
  );
});

PartnersTable.displayName = "PartnersTable";
export default PartnersTable;
