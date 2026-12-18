// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useRevalidator } from "@carbon/query";
import { toast } from "@carbon/react";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import type { StoreApi } from "zustand";
import { path } from "~/utils/path";
import type { MethodChangeRequestStatus } from "./ChangeRequestStatus";
import { reloadHead } from "./state/reload";
import type { MethodEditorState } from "./state/store";
import { NEW_VERSION } from "./TargetVersionPicker";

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
};

/** What `approveMethodChanges` answers. */
export type ApproveResult = {
  approved: { requestId: string; revision: number }[];
  /** The version the item's requests merged into; a new one when asked. */
  targetMakeMethodId: string | null;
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
  const json: unknown = await response.json().catch(() => null);
  if (!response.ok)
    throw new Error((json as ErrorBody)?.error?.message ?? fallback);
  return json as T;
}

/**
 * What the server takes for an approval's target: the Draft picked, or a new
 * version the server copies in the approval's own transaction.
 */
export function mergeTargetBody(
  target: string
): { newVersion: true } | { targetMakeMethodId: string } {
  return target === NEW_VERSION
    ? { newVersion: true }
    : { targetMakeMethodId: target };
}

/**
 * Approves requests, oldest first, in one call. A merge changes the method on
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
      target,
      resolutions
    }: {
      ids: string[];
      rows?: string[];
      target: string;
      /** The approver's pick for each conflict, by `requestConflictKey`. Without it, a conflict returns the request to its author. */
      resolutions?: Record<string, "current" | "request">;
      /** Approve without picks: a conflict returns the request to its author. */
      sendBack?: boolean;
      /** Which button sent it, so only that one shows busy. */
      scope?: "selected" | "all";
    }) => {
      const { root } = editor.getState();
      return postMethodJson<ApproveResult>(
        path.to.api.methodChangeRequestsApprove,
        {
          requestIds: ids,
          rows,
          ...(resolutions && { resolutions }),
          ...(root.type === "make" ? mergeTargetBody(target) : {})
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
