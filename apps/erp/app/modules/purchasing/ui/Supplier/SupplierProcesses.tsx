// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { Permissions } from "@carbon/database/access";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  MENU_ITEM_SHORTCUTS,
  EditIcon
} from "@carbon/react";
import { INPUT_FORMAT } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { useCallback, useMemo } from "react";
import { LuEllipsisVertical, LuTrash } from "react-icons/lu";
import { useNavigate, useParams } from "react-router";
import { New } from "~/components";
import { EditableNumber } from "~/components/Editable";
import Grid from "~/components/Grid";
import Money from "~/components/Money";
import { useCurrencyDecimals, usePermissions, useUser } from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import type { SupplierProcess } from "~/modules/purchasing/types";
import { path } from "~/utils/path";

type SupplierProccessesProps = {
  processes: SupplierProcess[];
};

const SupplierProccesses = ({ processes }: SupplierProccessesProps) => {
  const { supplierId } = useParams();
  if (!supplierId) throw new Error("supplierId not found");
  const { id: userId, company } = useUser();

  const { t } = useLingui();
  const navigate = useNavigate();
  const permissions = usePermissions();

  const canEdit = permissions.has(Permissions.Purchasing.Suppliers.Edit);
  const canDelete = permissions.has(Permissions.Purchasing.Suppliers.Full);
  const { carbon } = useCarbon();

  const baseCurrency = company?.baseCurrencyCode ?? "USD";
  const currencyDecimals = useCurrencyDecimals(baseCurrency);

  const onCellEdit = useCallback(
    async (id: string, value: unknown, row: SupplierProcess) => {
      if (!carbon) throw new Error("Carbon client not found");
      if (typeof value !== "number") throw new Error(`Invalid ${id}`);
      if (id !== "minimumCost" && id !== "leadTime") {
        throw new Error(`${id} cannot be edited`);
      }
      return await carbon
        .from("supplierProcess")
        .update({
          ...(id === "minimumCost"
            ? { minimumCost: value }
            : { leadTime: value }),
          updatedBy: userId
        })
        .eq("id", row.id!);
    },
    [carbon, userId]
  );

  const customColumns = useCustomColumns<SupplierProcess>("supplierProcess");

  // minimumCost is a RATE — its own edit form (SupplierProcessForm) already uses INPUT_FORMAT.rate
  const columns = useMemo<ColumnDef<SupplierProcess>[]>(() => {
    const defaultColumns: ColumnDef<SupplierProcess>[] = [
      {
        accessorKey: "proccessName",
        header: t`Process`,
        cell: ({ row }) => (
          <HStack className="justify-between min-w-[100px]">
            <span>{row.original.processName}</span>
            <div className="relative w-6 h-5">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton
                    aria-label={t`Edit supplier process`}
                    icon={<LuEllipsisVertical />}
                    size="md"
                    className="absolute right-[-1px] top-[-6px]"
                    variant="ghost"
                    onClick={(e) => e.stopPropagation()}
                  />
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuItem
                    shortcut={MENU_ITEM_SHORTCUTS.edit}
                    onClick={() =>
                      navigate(
                        path.to.supplierProcess(supplierId, row.original.id!)
                      )
                    }
                    disabled={!canEdit}
                  >
                    <DropdownMenuIcon icon={<EditIcon />} />
                    <Trans>Edit Process</Trans>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    shortcut={MENU_ITEM_SHORTCUTS.delete}
                    onClick={() =>
                      navigate(
                        path.to.deleteSupplierProcess(
                          supplierId,
                          row.original.id!
                        )
                      )
                    }
                    destructive
                    disabled={!canDelete}
                  >
                    <DropdownMenuIcon icon={<LuTrash />} />
                    <Trans>Delete Process</Trans>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </HStack>
        )
      },

      {
        accessorKey: "minimumCost",
        header: t`Minimum Cost`,
        cell: ({ row }) => (
          <Money
            value={row.original.minimumCost ?? 0}
            currency={baseCurrency}
            rate
          />
        )
      },
      {
        accessorKey: "leadTime",
        header: t`Lead Time`,
        cell: (item) => item.getValue()
      }
    ];
    return [...defaultColumns, ...customColumns];
  }, [
    customColumns,
    canEdit,
    canDelete,
    navigate,
    supplierId,
    t,
    baseCurrency
  ]);

  const editableComponents = useMemo(
    () => ({
      minimumCost: EditableNumber(onCellEdit, {
        formatOptions: INPUT_FORMAT.rate(baseCurrency, currencyDecimals)
      }),
      leadTime: EditableNumber(onCellEdit)
    }),
    [onCellEdit, baseCurrency]
  );

  return (
    <>
      <Card className="w-full h-full min-h-[50vh]">
        <HStack className="justify-between items-start">
          <CardHeader>
            <CardTitle>
              <Trans>Supplier Processes</Trans>
            </CardTitle>
          </CardHeader>
          <CardAction>{canEdit && <New to="new" />}</CardAction>
        </HStack>

        <CardContent>
          <Grid<SupplierProcess>
            data={processes ?? []}
            columns={columns}
            canEdit={canEdit}
            editableComponents={editableComponents}
            onNewRow={canEdit ? () => navigate("new") : undefined}
          />
        </CardContent>
      </Card>
    </>
  );
};

export default SupplierProccesses;
