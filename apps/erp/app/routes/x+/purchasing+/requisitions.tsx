// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { validator } from "@carbon/form";
import { Button, Combobox, HStack, VStack } from "@carbon/react";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, Link, useLoaderData, useSearchParams } from "react-router";
import { z } from "zod";
import { useLocations } from "~/components/Form/Location";
import { purchaseRequisitionIdsValidator } from "~/modules/purchasing/purchasing.models";
import PurchaseRequisitionQueue from "~/modules/purchasing/ui/PurchaseRequisitions/PurchaseRequisitionQueue";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const handle: Handle = {
  appBarSubtitle: msg`Purchasing`,
  breadcrumb: msg`Requisitions`,
  to: path.to.purchaseRequisitions
};

/** The queue's limit: a buyer works it down, so one page is the whole queue. */
const QUEUE_LIMIT = 200;

export async function loader({ request }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Purchasing.PurchaseOrders.View
  );
  const locationId = new URL(request.url).searchParams.get("location");
  const queue = await api.purchasing.getPurchaseRequisitions({
    locationId,
    limit: QUEUE_LIMIT
  });
  if (queue.error) {
    throw data(queue.error.message, { status: queue.error.status });
  }
  return { rows: queue.data, limit: QUEUE_LIMIT };
}

// The queue posts JSON: an `action` and its payload. Each operation checks
// the caller's permission itself.
const ids = purchaseRequisitionIdsValidator;
const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("order"), ids }),
  z.object({ action: z.literal("setSupplier"), ids, supplierId: z.string() }),
  z.object({ action: z.literal("dismiss"), ids, reason: z.string() })
]);

export async function action(args: ActionFunctionArgs) {
  const input = await validator(body).request(args);
  if ("invalid" in input) {
    return data(
      { success: false, message: "The request is not valid" },
      { status: 400 }
    );
  }
  const { purchasing } = (await authorize(args.request)).api;
  const request = input.data;
  switch (request.action) {
    case "order":
      return reply(
        await purchasing.orderPurchaseRequisitions({ ids: request.ids })
      );
    case "setSupplier":
      return reply(
        await purchasing.setPurchaseRequisitionSupplier({
          ids: request.ids,
          supplierId: request.supplierId
        })
      );
    case "dismiss":
      return reply(
        await purchasing.dismissPurchaseRequisitions({
          ids: request.ids,
          reason: request.reason
        })
      );
  }
}

/** A service result as `useAction` reads it: the data, or the error with its status. */
function reply<T>(result: {
  data: T | null;
  error: { status: number } | null;
}) {
  return result.error
    ? data(result, { status: result.error.status })
    : result.data;
}

export default function PurchaseRequisitionsRoute() {
  const { rows, limit } = useLoaderData<typeof loader>();
  const { t } = useLingui();
  const locations = useLocations();
  const [searchParams, setSearchParams] = useSearchParams();

  return (
    <VStack spacing={0} className="h-full overflow-auto">
      <HStack className="w-full justify-between px-4 py-3 border-b border-border">
        <div className="w-64">
          <Combobox
            size="sm"
            isClearable
            placeholder={t`All locations`}
            value={searchParams.get("location") ?? undefined}
            options={locations}
            onChange={(locationId) =>
              setSearchParams((params) => {
                if (locationId) params.set("location", locationId);
                else params.delete("location");
                return params;
              })
            }
          />
        </div>
        <Button asChild variant="secondary">
          <Link to={path.to.newPurchaseRequisition}>
            <Trans>New Requisition</Trans>
          </Link>
        </Button>
      </HStack>
      <PurchaseRequisitionQueue
        rows={rows}
        showLocation={!searchParams.get("location")}
      />
      {rows.length === limit && (
        <p className="px-4 py-2 text-xs text-muted-foreground">
          <Trans>
            Showing the {limit} soonest needed. Order or dismiss some to see the
            rest.
          </Trans>
        </p>
      )}
    </VStack>
  );
}
