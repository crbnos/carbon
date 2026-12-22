// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { mustConfirmScan } from "@carbon/auth/middleware/security.server";
import { flash } from "@carbon/auth/session.server";
import { getLogger } from "@carbon/logger";
import { Loading, ScanConfirmation } from "@carbon/react";
import { redirect, redirectExternal } from "@carbon/utils/redirect";
import { useLingui } from "@lingui/react/macro";
import { Suspense } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Await, useLoaderData } from "react-router";
import { Redirect } from "~/components/Redirect";
import {
  type KanbanScan,
  scanKanban
} from "~/modules/inventory/inventory.server";
import { serviceContext } from "~/modules/service-context.server";
import { path } from "~/utils/path";

const logger = getLogger("erp", "kanban");

/** Where a scan's result opens. */
function destination(kanbanId: string, scan: KanbanScan): string {
  switch (scan.type) {
    case "collision":
      return path.to.api.kanbanCollision(kanbanId);
    case "job":
      if (!scan.operationId) return path.to.job(scan.jobId);
      return scan.startAs
        ? path.to.external.mesJobOperationStart(scan.operationId, scan.startAs)
        : path.to.external.mesJobOperation(scan.operationId);
    case "purchaseOrder":
      return path.to.purchaseOrder(scan.purchaseOrderId);
    case "stockTransfer":
      return path.to.stockTransfer(scan.stockTransferId);
  }
}

/** Replenishes the kanban: what scanning its card does. */
async function replenish(
  request: Request,
  id: string
): Promise<{ data: string; error: null } | { data: null; error: string }> {
  const auth = await authorize(request, {});
  const scanned = await scanKanban(serviceContext(auth), { kanbanId: id });
  // A redirect, not data(): the root's flash middleware clears a flash set on
  // this request.
  if (scanned.isErr()) return { data: null, error: scanned.error.message };
  if (scanned.value.type === "job" && scanned.value.message) {
    throw redirect(
      path.to.job(scanned.value.jobId),
      await flash(request, error(null, scanned.value.message))
    );
  }
  return { data: destination(id, scanned.value), error: null };
}

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { id } = params;
  if (!id) throw notFound("id not found");

  // Writes on GET. A link opened from outside Carbon writes nothing: the
  // person confirms from this page.
  if (mustConfirmScan(request)) {
    const { api } = await authorize(request, {});
    // Any employee may scan a card, but reading one takes View on kanbans:
    // without it the page names no item, and the scan still runs.
    const kanban = await api.inventory.getKanban({ kanbanId: id });
    if (kanban.error?.category === "notFound") {
      throw redirect(
        path.to.authenticatedRoot,
        await flash(request, error(kanban.error, "Kanban not found"))
      );
    }
    if (kanban.error && kanban.error.category !== "forbidden") {
      logger.warning("Kanban scan confirmation could not read the card", {
        kanbanId: id,
        error: kanban.error
      });
    }
    const card = kanban.data
      ? {
          kanbanId: kanban.data.kanbanId,
          readableIdWithRevision: kanban.data.readableIdWithRevision,
          name: kanban.data.name,
          quantity: kanban.data.quantity,
          locationName: kanban.data.locationName,
          storageUnitName: kanban.data.storageUnitName,
          // `scanKanban` starts a timer for such a card once it releases the job.
          startsTimer:
            kanban.data.replenishmentSystem === "Make" &&
            kanban.data.autoRelease &&
            kanban.data.autoStartJob
        }
      : null;
    return { confirm: { card }, data: null, error: null };
  }

  return { confirm: null, ...(await replenish(request, id)) };
}

/** The confirm on the page above, posted from this site. */
export async function action({ request, params }: ActionFunctionArgs) {
  const { id } = params;
  if (!id) throw notFound("id not found");

  const result = await replenish(request, id);
  if (result.error !== null) {
    throw redirect(
      path.to.authenticatedRoot,
      await flash(request, error(null, result.error))
    );
  }
  // MES links are built by the server, never taken from the request.
  throw result.data.startsWith("/")
    ? redirect(result.data)
    : redirectExternal(result.data);
}

export default function KanbanRedirectRoute() {
  const promise = useLoaderData<typeof loader>();
  const { t } = useLingui();

  if (promise.confirm) {
    const { card } = promise.confirm;
    return (
      <div className="flex h-screen w-screen">
        <ScanConfirmation
          title={card?.readableIdWithRevision ?? t`Kanban Card`}
          details={
            card
              ? [
                  card.kanbanId,
                  card.name,
                  card.quantity,
                  card.locationName,
                  card.storageUnitName
                ]
              : []
          }
          note={
            card?.startsTimer
              ? t`Releases the new job and starts a timer on its first operation`
              : null
          }
          confirmLabel={t`Replenish`}
          cancelTo={path.to.authenticatedRoot}
        />
      </div>
    );
  }

  return (
    <div className="flex h-screen w-screen items-center justify-center">
      <Suspense fallback={<Loading className="size-8" isLoading />}>
        <Await resolve={promise}>
          {(resolvedPromise) => {
            if (resolvedPromise.error) {
              return <div>{resolvedPromise.error}</div>;
            }
            return <Redirect path={resolvedPromise?.data ?? ""} />;
          }}
        </Await>
      </Suspense>
    </div>
  );
}
