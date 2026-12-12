// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLoaderQuery } from "@carbon/query";
import { useFetcher } from "react-router";
import type { loader as deliveryLoader } from "#/routes/api+/material-request.$materialRequestId.delivery";
import type {
  MaterialRequestBin,
  MaterialRequestLot
} from "#/services/material-request.service";
import { path } from "#/utils/path";

export type Result = { success: boolean; message?: string };

/**
 * The fetchers a request's actions submit through. A request that closes
 * leaves the board and unmounts its card before its answer arrives, so the
 * page reads the answer by key (`useMaterialRequestToasts`).
 */
export const ACTION_KEYS = {
  deliver: "material-request-deliver",
  close: "material-request-close",
  dismiss: "material-request-dismiss"
} as const;

export const NO_BINS: MaterialRequestBin[] = [];
export const NO_LOTS: MaterialRequestLot[] = [];

/** The request a dialog acts on, and how the dialog names it. */
export type MaterialRequestTarget = {
  id: string;
  /** What was asked for: the part number, or the note of a note-only request. */
  what: string;
  /** The station that asked. */
  station: string | null;
};

/**
 * The request a dialog shows, read when it opens and again whenever the
 * request changes, and whether someone else closed it meanwhile. A request
 * this dialog is settling reads closed before its own answer lands, so
 * `settling` holds that off.
 */
export function useDialogRequest(materialRequestId: string, settling: boolean) {
  const query = useLoaderQuery<typeof deliveryLoader>(
    path.to.api.materialRequestDelivery(materialRequestId)
  );
  const request = query.data?.request ?? null;
  return {
    query,
    request,
    delivery: query.data?.delivery ?? null,
    bins: query.data?.bins ?? NO_BINS,
    lots: query.data?.lots ?? NO_LOTS,
    purchaseRequested: query.data?.purchaseRequested ?? false,
    closedElsewhere: !!request && request.status !== "Open" && !settling
  };
}

/** Is a keyed fetcher submitting to this action now? */
export function useSubmittingTo(key: string, action: string) {
  const fetcher = useFetcher<Result>({ key });
  return fetcher.state !== "idle" && fetcher.formAction === action;
}
