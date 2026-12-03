// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { subjectGates } from "@carbon/ee/permission-grants";
import { MENU_ITEM_SHORTCUTS, MenuIcon, MenuItem } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo } from "react";
import { BsPeopleFill } from "react-icons/bs";
import { LuPencil, LuTrash, LuUserCog, LuUsers } from "react-icons/lu";
import { Link, useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import type { InfiniteOptions } from "~/components/Table";
import { usePermissions, useUrlParams } from "~/hooks";
import type { EmployeeType } from "~/modules/users/types";
import { path } from "~/utils/path";

type EmployeeTypesTableProps = {
  data: EmployeeType[];
  count: number;
  infinite: InfiniteOptions;
  /** Per role, how many active members have their own settings. */
  overrideCounts?: Record<string, number>;
};

const EmployeeTypesTable = memo((props: EmployeeTypesTableProps) => {
  const { data, count, infinite, overrideCounts } = props;
  const { t } = useLingui();
  const [params] = useUrlParams();
  const navigate = useNavigate();
  const permissions = usePermissions();

  const columns = useMemo<ColumnDef<(typeof data)[number]>[]>(() => {
    // Overrides don't apply on the Admin type, so its count says nothing.
    const ownSettingsOf = (row: (typeof data)[number]) =>
      row.systemType === "Admin" ? 0 : (overrideCounts?.[row.id] ?? 0);
    return [
      {
        accessorKey: "name",
        header: t`Employee Type`,
        cell: ({ row, getValue }) => (
          <Hyperlink to={row.original.id}>
            <Enumerable value={row.original.name} className="cursor-pointer" />
          </Hyperlink>
        ),

        meta: {
          mobile: "P1",
          icon: <LuUsers />
        }
      },
      {
        id: "ownSettings",
        header: t`People with own settings`,
        enableSorting: false,
        cell: ({ row }) => {
          const people = ownSettingsOf(row.original);
          return people > 0 ? (
            <Link
              to={path.to.employeeTypeOverrides(row.original.id)}
              className="tabular-nums underline"
            >
              {people}
            </Link>
          ) : null;
        },
        meta: {
          icon: <LuUserCog />,
          exportValue: (row) => ownSettingsOf(row)
        }
      }
    ];
  }, [t, overrideCounts]);

  const renderContextMenu = useCallback(
    (row: (typeof data)[number]) => {
      return (
        <>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.view}
            onClick={() => {
              navigate(
                `${path.to.employeeAccounts}?filter=employeeTypeId:eq:${row.id}`
              );
            }}
          >
            <MenuIcon icon={<BsPeopleFill />} />
            <Trans>View Employees</Trans>
          </MenuItem>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.edit}
            disabled={!permissions.has(subjectGates("Edit").role)}
            onClick={() => {
              navigate(`${path.to.employeeType(row.id)}?${params.toString()}`);
            }}
          >
            <MenuIcon icon={<LuPencil />} />
            <Trans>Edit Employee Type</Trans>
          </MenuItem>
          <MenuItem
            shortcut={MENU_ITEM_SHORTCUTS.delete}
            destructive
            disabled={
              row.protected || !permissions.has(subjectGates("Full").role)
            }
            onClick={() => {
              navigate(
                `${path.to.deleteEmployeeType(row.id)}?${params.toString()}`
              );
            }}
          >
            <MenuIcon icon={<LuTrash />} />
            <Trans>Delete Employee Type</Trans>
          </MenuItem>
        </>
      );
    },
    [navigate, params, permissions]
  );

  return (
    <Table<(typeof data)[number]>
      data={data}
      infinite={infinite}
      columns={columns}
      count={count}
      primaryAction={
        permissions.has(subjectGates("Edit").role) && (
          <New label={t`Employee Type`} to={`new?${params.toString()}`} />
        )
      }
      renderContextMenu={renderContextMenu}
      title={t`Employee Types`}
    />
  );
});

EmployeeTypesTable.displayName = "EmployeeTypesTable";
export default EmployeeTypesTable;
