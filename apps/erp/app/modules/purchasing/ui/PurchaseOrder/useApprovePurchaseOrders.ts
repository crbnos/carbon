// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useAction } from "@carbon/query";
import { toast } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useCallback, useRef } from "react";
import type { BulkActionScope } from "~/components/Table";
import { useBulkStartToast } from "~/hooks/useBulkAction";
import { appendBulkSelection } from "~/utils/bulk-selection";
import { path } from "~/utils/path";

/** `approvePurchaseOrders`' answer, or a background start. */
type ApproveResult = {
  data?: {
    approved: string[];
    skipped: { readableId: string }[];
    failed: { readableId: string; message: string }[];
  } | null;
  error?: { message: string } | null;
  success?: boolean;
  background?: boolean;
  message?: string;
};

/**
 * Approves the pending approval requests of several purchase orders and
 * toasts what happened. The server decides each order (tier, promised date,
 * signature); a selection past one request's size runs in the background.
 */
export function useApprovePurchaseOrders() {
  const { t } = useLingui();
  const showStart = useBulkStartToast();
  const fetcher = useAction<ApproveResult>({
    onSuccess: (result) => {
      if (showStart(result) || !result.data) return;
      const { approved, skipped, failed } = result.data;
      const approvedCount = approved.length;
      const skippedCount = skipped.length;
      if (failed.length > 0) {
        const reasons = failed
          .map((row) => `${row.readableId}: ${row.message}`)
          .join("\n");
        toast.error(
          t`Approved ${approvedCount}. Could not approve ${failed.length}:\n${reasons}`
        );
      } else if (skippedCount > 0) {
        toast.success(
          t`Approved ${approvedCount}. Skipped ${skippedCount} you cannot approve or that no longer need approval.`
        );
      } else {
        toast.success(t`Approved ${approvedCount} purchase orders`);
      }
    },
    onError: (result) => {
      if (showStart(result)) return;
      if (result.error?.message) toast.error(result.error.message);
    }
  });

  const submitRef = useRef(fetcher.submit);
  submitRef.current = fetcher.submit;
  const approve = useCallback((ids: string[], scope?: BulkActionScope) => {
    const formData = appendBulkSelection(new FormData(), {
      scope,
      idsField: "ids",
      ids
    });
    formData.append("field", "approve");
    submitRef.current(formData, {
      method: "post",
      action: path.to.bulkUpdatePurchaseOrder
    });
  }, []);

  return { approve, isPending: fetcher.isPending };
}
