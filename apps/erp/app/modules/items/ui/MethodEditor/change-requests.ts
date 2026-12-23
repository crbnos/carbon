// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useRevalidator } from "@carbon/query";
import { toast } from "@carbon/react";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import type { StoreApi } from "zustand";
import type { MethodChangeSize } from "~/modules/items/items.utils";
import { path } from "~/utils/path";
import type { MethodChangeRequestStatus } from "./ChangeRequestStatus";
import { reloadHead } from "./state/reload";
import type { MethodEditorState } from "./state/store";

/** One row of a method's request list, as `getMethodChangeRequests` reads it. */
export type ChangeRequestRow = {
  id: string;
  readableId: string;
  status: MethodChangeRequestStatus;
  message: string;
  submittedAt: string;
  createdBy: string;
  createdByName: string | null;
  changeCount: number;
  /** How big the request is (`changeSizeOf` of its changes); absent from an older read. */
  changeSize?: MethodChangeSize | null;
};

/** What `approveMethodChanges` answers. */
export type ApproveResult = {
  approved: { requestId: string; revision: number }[];
  returned?: { requestId: string; conflicts: unknown[] };
  stopped?: { requestId: string; message: string };
};

type ErrorBody = { error?: { message?: string } } | null;

/** POSTs JSON to the method API; a refusal throws its message, else `fallback`. */
export async function postMethodJson<T>(
  url: string,
  body: unknown,
  fallback: string
): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    // A refusal carries the server's own message: show it, not the fallback.
    const refusal: unknown = await response.json().catch(() => null);
    throw new Error((refusal as ErrorBody)?.error?.message ?? fallback);
  }
  const json: unknown = await response.json().catch(() => null);
  return json as T;
}

/**
 * Approves a job method's requests, oldest first, in one call. A merge changes the method on
 * screen, so `editor` (the page's store, not a review's copy) reads its head
 * again and the route its counts.
 */
export function useApproveRequests(
  editor: StoreApi<MethodEditorState>,
  onDone: () => void
) {
  const { t } = useLingui();
  const { revalidate } = useRevalidator();
  return useMutation({
    mutationFn: async ({
      ids,
      rows,
      resolutions
    }: {
      ids: string[];
      rows?: string[];
      /** The approver's pick for each conflict, by `requestConflictKey`. Without it, a conflict returns the request to its author. */
      resolutions?: Record<string, "current" | "request">;
      /** Approve without picks: a conflict returns the request to its author. */
      sendBack?: boolean;
      /** Which button sent it, so only that one shows busy. */
      scope?: "selected" | "all";
    }) => {
      return postMethodJson<ApproveResult>(
        path.to.api.methodChangeRequestsApprove,
        {
          requestIds: ids,
          rows,
          ...(resolutions && { resolutions })
        },
        t`The requests were not approved`
      );
    },
    onSuccess: (result) => {
      const approved = result.approved.length;
      if (result.returned)
        toast.warning(
          t`A request conflicts with the version and went back to its author. ${approved} approved before it.`
        );
      else if (result.stopped)
        toast.error(
          t`${approved} approved, then one was refused: ${result.stopped.message}`
        );
      else
        toast.success(
          t`${plural(approved, { one: "# request approved", other: "# requests approved" })}`
        );
    },
    onSettled: () => {
      void reloadHead(editor);
      void revalidate();
      onDone();
    }
  });
}
