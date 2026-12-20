// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Badge,
  Button,
  HStack,
  RecordOutlet,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  VStack
} from "@carbon/react";
import { formatDate } from "@carbon/utils/date";
import { msg } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Link, useLoaderData } from "react-router";
import { z } from "zod";
import { Hyperlink } from "~/components";
import { usePermissions, useQuantityFormatter } from "~/hooks";
import type { PurchaseRequisition } from "~/modules/purchasing/purchasing.service";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

/**
 * My Requisitions: what this person asked purchasing for, and what became of it.
 * Every employee has it; it sits outside the Purchasing module's pages.
 */
export const handle: Handle = {
  breadcrumb: msg`My Requisitions`,
  to: path.to.myPurchaseRequisitions
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { api } = await authorize(request);
  const mine = await api.purchasing.getMyPurchaseRequisitions({ limit: 100 });
  if (mine.error) {
    throw data(mine.error.message, { status: mine.error.status });
  }
  return { rows: mine.data };
}

export async function action(args: ActionFunctionArgs) {
  const input = await validator(z.object({ id: z.string() })).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  const result = await api.purchasing.cancelPurchaseRequisition(input.data);
  return result.error
    ? data(result, { status: result.error.status })
    : result.data;
}

const statusVariant = {
  Open: "blue",
  Ordered: "green",
  Dismissed: "red",
  Cancelled: "gray"
} as const;

export default function MyPurchaseRequisitionsRoute() {
  const { rows } = useLoaderData<typeof loader>();
  const formatQuantity = useQuantityFormatter();
  const permissions = usePermissions();
  const isBuyer = permissions.has(Permissions.Purchasing.PurchaseOrders.View);
  const cancel = useAction();

  return (
    <VStack spacing={0} className="h-full overflow-auto">
      <HStack className="w-full justify-between px-4 py-3 border-b border-border">
        <h2 className="text-lg font-semibold">
          <Trans>My Requisitions</Trans>
        </h2>
        <Button asChild>
          <Link to={path.to.newPurchaseRequisition}>
            <Trans>New Requisition</Trans>
          </Link>
        </Button>
      </HStack>
      <Table>
        <Thead>
          <Tr>
            <Th>
              <Trans>Part</Trans>
            </Th>
            <Th>
              <Trans>Quantity</Trans>
            </Th>
            <Th>
              <Trans>Needed By</Trans>
            </Th>
            <Th>
              <Trans>Location</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
            </Th>
            <Th />
          </Tr>
        </Thead>
        <Tbody>
          {rows.length === 0 && (
            <Tr>
              <Td
                colSpan={6}
                className="py-8 text-center text-muted-foreground"
              >
                <Trans>You haven't requested anything yet</Trans>
              </Td>
            </Tr>
          )}
          {rows.map((row: PurchaseRequisition) => (
            <Tr key={row.id}>
              <Td>
                <div className="flex flex-col">
                  <span className="font-medium">{row.itemReadableId}</span>
                  <span className="text-xs text-muted-foreground">
                    {row.itemName}
                  </span>
                </div>
              </Td>
              <Td className="whitespace-nowrap">
                {formatQuantity(row.quantity)} {row.unitOfMeasureCode}
              </Td>
              <Td>{formatDate(row.neededBy)}</Td>
              <Td>{row.locationName}</Td>
              <Td>
                <div className="flex flex-col items-start gap-1">
                  <Badge variant={statusVariant[row.status]}>
                    {row.status}
                  </Badge>
                  {row.status === "Ordered" &&
                    row.purchaseOrderId &&
                    (isBuyer ? (
                      <Hyperlink
                        to={path.to.purchaseOrder(row.purchaseOrderId)}
                      >
                        {row.purchaseOrderReadableId}
                      </Hyperlink>
                    ) : (
                      <span className="text-xs">
                        {row.purchaseOrderReadableId}
                      </span>
                    ))}
                  {row.dismissedReason && (
                    <span className="text-xs text-muted-foreground">
                      {row.dismissedReason}
                    </span>
                  )}
                </div>
              </Td>
              <Td>
                {row.status === "Open" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    isDisabled={cancel.isPending}
                    onClick={() =>
                      cancel.submit({ id: row.id }, { method: "post" })
                    }
                  >
                    <Trans>Cancel</Trans>
                  </Button>
                )}
              </Td>
            </Tr>
          ))}
        </Tbody>
      </Table>
      <RecordOutlet />
    </VStack>
  );
}
