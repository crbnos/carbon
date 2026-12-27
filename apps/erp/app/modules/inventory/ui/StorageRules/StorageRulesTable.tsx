// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Json } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import {
  Badge,
  MENU_ITEM_SHORTCUTS,
  MenuIcon,
  MenuItem,
  Status,
  EditIcon
} from "@carbon/react";
import type { TransactionSurface } from "@carbon/utils/rules";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useCallback, useMemo } from "react";
import { LuShieldCheck, LuTrash } from "react-icons/lu";
import { useNavigate } from "react-router";
import { Hyperlink, New, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { usePermissions, useUrlParams } from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import { path } from "~/utils/path";
import SurfaceChips from "./SurfaceChips";

type StorageRuleRowView = {
  id: string;
  name: string;
  targetType: "item" | "workCenter";
  severity: "error" | "warn";
  active: boolean;
  appliesToAll: boolean;
  description?: string | null;
  message: string;
  updatedAt?: string | null;
  customFields: Json;
  assignmentCount?: number;
  surfaces?: readonly TransactionSurface[];
};

const TARGET_TYPE_LABELS = {
  item: "Storage",
  workCenter: "Work center"
} as const;

type StorageRulesTableProps = {
  data: StorageRuleRowView[];
  count: number;
};

const StorageRulesTable = memo(({ data, count }: StorageRulesTableProps) => {
  const { t } = useLingui();
  const [params] = useUrlParams();
  const navigate = useNavigate();
  const permissions = usePermissions();
  const customColumns = useCustomColumns<StorageRuleRowView>("enforcementRule");

  const rows = useMemo(() => data, [data]);

  const columns = useMemo<ColumnDef<(typeof rows)[number]>[]>(() => {
    const defaults: ColumnDef<(typeof rows)[number]>[] = [
      {
        accessorKey: "name",
        header: t`Name`,
        cell: ({ row }) => (
          <Hyperlink
            to={`${path.to.storageRule(row.original.id)}?${params.toString()}`}
          >
            <Enumerable value={row.original.name} />
          </Hyperlink>
        ),
        meta: { mobile: "P1", icon: <LuShieldCheck /> }
      },
      {
        accessorKey: "targetType",
        header: t`Target`,
        cell: ({ row }) => (
          <Badge variant="secondary">
            {TARGET_TYPE_LABELS[row.original.targetType]}
          </Badge>
        ),
        meta: { mobile: "P3" }
      },
      {
        accessorKey: "severity",
        header: t`Severity`,
        cell: ({ row }) =>
          row.original.severity === "error" ? (
            <Badge variant="red">
              <Trans>Error</Trans>
            </Badge>
          ) : (
            <Badge variant="yellow">
              <Trans>Warn</Trans>
            </Badge>
          )
      },
      {
        accessorKey: "surfaces",
        header: t`Surfaces`,
        cell: ({ row }) => (
          <SurfaceChips
            surfaces={row.original.surfaces}
            targetType={row.original.targetType}
          />
        )
      },
      {
        accessorKey: "active",
        header: t`Status`,
        cell: ({ row }) =>
          row.original.active ? (
            <Status color="green">
              <Trans>Active</Trans>
            </Status>
          ) : (
            <Status color="gray">
              <Trans>Inactive</Trans>
            </Status>
          ),
        meta: { mobile: "P2" }
      },
      {
        accessorKey: "assignmentCount",
        header: t`Items`,
        cell: ({ row }) => (
          <span className="tabular-nums text-muted-foreground">
            {row.original.assignmentCount ?? 0}
          </span>
        )
      }
    ];
    return [...defaults, ...customColumns];
  }, [customColumns, params, t]);

  const renderContextMenu = useCallback(
    (row: (typeof rows)[number]) => (
      <>
        <MenuItem
          shortcut={MENU_ITEM_SHORTCUTS.edit}
          disabled={!permissions.has(Permissions.Inventory.StorageRules.Edit)}
          onClick={() => {
            navigate(`${path.to.storageRule(row.id)}?${params.toString()}`);
          }}
        >
          <MenuIcon icon={<EditIcon />} />
          <Trans>Edit Rule</Trans>
        </MenuItem>
        <MenuItem
          shortcut={MENU_ITEM_SHORTCUTS.delete}
          disabled={!permissions.has(Permissions.Inventory.StorageRules.Full)}
          destructive
          onClick={() => {
            navigate(
              `${path.to.deleteStorageRule(row.id)}?${params.toString()}`
            );
          }}
        >
          <MenuIcon icon={<LuTrash />} />
          <Trans>Delete Rule</Trans>
        </MenuItem>
      </>
    ),
    [navigate, params, permissions]
  );

  return (
    <Table<(typeof rows)[number]>
      data={data}
      columns={columns}
      count={count}
      primaryAction={
        permissions.has(Permissions.Inventory.StorageRules.Create) && (
          <New
            label={t`Rule`}
            to={`${path.to.newStorageRule}?${params.toString()}`}
          />
        )
      }
      renderContextMenu={renderContextMenu}
      title={t`Storage Rules`}
    />
  );
});

StorageRulesTable.displayName = "StorageRulesTable";
export default StorageRulesTable;
