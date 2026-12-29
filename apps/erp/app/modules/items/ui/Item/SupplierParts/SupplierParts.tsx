// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { anyOf, ITEM_PAGES } from "@carbon/database/access";
import { Card, CardContent, CardHeader, CardTitle, cn } from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo } from "react";
import { LuTrash } from "react-icons/lu";
import { Outlet, useNavigate } from "react-router";
import { SupplierAvatar } from "~/components";
import Grid from "~/components/Grid";
import Hyperlink from "~/components/Hyperlink";
import { ConfirmDelete } from "~/components/Modals";
import { usePermissions } from "~/hooks";
import { useCustomColumns } from "~/hooks/useCustomColumns";
import { useDrawerItem } from "~/hooks/useDrawerItem";
import type { SupplierPart } from "~/modules/items/types";
import { useSuppliers } from "~/stores/suppliers";
import SupplierPartPrice from "./SupplierPartPrice";

type Part = Pick<
  SupplierPart,
  | "id"
  | "supplierId"
  | "supplierPartId"
  | "currencyCode"
  | "supplierUnitPrice"
  | "supplierUnitOfMeasureCode"
  | "minimumOrderQuantity"
  | "conversionFactor"
  | "customFields"
>;

type SupplierPartsProps = {
  supplierParts: Part[];
  compact?: boolean;
  deleteSupplierPath?: (id: string) => string;
  // Suppresses the add row + delete column regardless of permissions — for
  // read-only contexts like a locked (Done/Cancelled) change notice.
  isReadOnly?: boolean;
  // Rendered beside the title when the embedding surface locked this card.
  titleExtras?: React.ReactNode;
};

const SupplierParts = ({
  supplierParts,
  compact = false,
  deleteSupplierPath,
  isReadOnly = false,
  titleExtras
}: SupplierPartsProps) => {
  const navigate = useNavigate();
  const { t } = useLingui();
  const permissions = usePermissions();
  const canEdit = permissions.has(anyOf(ITEM_PAGES, "Edit")) && !isReadOnly;
  const canDelete = permissions.has(anyOf(ITEM_PAGES, "Full")) && !isReadOnly;
  const customColumns = useCustomColumns<Part>("supplierPart");
  const [suppliers] = useSuppliers();

  const {
    item: deleteTarget,
    isOpen: isDeleteOpen,
    open: openDelete,
    close: closeDelete
  } = useDrawerItem<Part>();

  const supplierName = (supplierId: string | null) => {
    if (!supplierId || !suppliers) return t`this supplier`;
    return suppliers.find((s) => s.id === supplierId)?.name ?? t`this supplier`;
  };

  const columns = useMemo<ColumnDef<Part>[]>(() => {
    const defaultColumns: ColumnDef<Part>[] = [
      {
        accessorKey: "supplierId",
        header: t`Supplier`,
        cell: ({ row }) => (
          <Hyperlink to={row.original.id!}>
            <SupplierAvatar supplierId={row.original.supplierId} />
          </Hyperlink>
        )
      },
      {
        accessorKey: "supplierPartId",
        header: t`Supplier Part ID`,
        cell: (item) => item.getValue()
      },
      {
        // In each supplier part's own currency, so a column total would add
        // euros to dollars — there is none.
        accessorKey: "supplierUnitPrice",
        header: t`Unit Price`,
        cell: ({ row }) => (
          <SupplierPartPrice
            price={row.original.supplierUnitPrice}
            currencyCode={row.original.currencyCode}
          />
        )
      },
      {
        accessorKey: "supplierUnitOfMeasureCode",
        header: t`Unit of Measure`,
        cell: (item) => item.getValue()
      },
      {
        accessorKey: "minimumOrderQuantity",
        header: t`Minimum Order Quantity`,
        cell: (item) => item.getValue()
      },
      {
        accessorKey: "conversionFactor",
        header: t`Conversion Factor`,
        cell: (item) => item.getValue()
      }
    ];

    const cols = [...defaultColumns, ...customColumns];

    if (canDelete && deleteSupplierPath) {
      cols.push({
        id: "delete",
        header: "",
        size: 40,
        cell: ({ row }) => (
          <button
            type="button"
            aria-label={t`Delete supplier`}
            className="text-muted-foreground hover:text-destructive transition-colors p-1 rounded"
            onClick={(e) => {
              e.stopPropagation();
              openDelete(row.original);
            }}
          >
            <LuTrash className="w-4 h-4" />
          </button>
        )
      });
    }

    return cols;
  }, [customColumns, t, canDelete, deleteSupplierPath, openDelete]);

  return (
    <>
      <Card className={cn(compact && "border-none p-0 dark:shadow-none")}>
        <CardHeader className={cn(compact && "px-0")}>
          <CardTitle className="flex flex-row items-center gap-2">
            <Trans>Supplier Parts</Trans>
            {titleExtras}
          </CardTitle>
        </CardHeader>
        <CardContent className={cn(compact && "px-0")}>
          <Grid<Part>
            data={supplierParts}
            columns={columns}
            canEdit={false}
            onNewRow={canEdit ? () => navigate("new") : undefined}
          />
        </CardContent>
      </Card>
      <Outlet />
      {deleteTarget && deleteSupplierPath && deleteTarget.id && (
        <ConfirmDelete
          action={deleteSupplierPath(deleteTarget.id)}
          name={t`Supplier Part`}
          text={t`Are you sure you want to remove ${supplierName(deleteTarget.supplierId)} as a supplier for this item? This cannot be undone.`}
          isOpen={isDeleteOpen}
          onCancel={closeDelete}
          onSubmit={closeDelete}
        />
      )}
    </>
  );
};

export default SupplierParts;
