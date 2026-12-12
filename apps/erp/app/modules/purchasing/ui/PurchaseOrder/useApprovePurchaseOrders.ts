// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useAction } from "@carbon/query";
import { toast } from "@carbon/react";
import { plural } from "@lingui/core/macro";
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

/** The most failed orders a toast names; the rest are counted. */
const MAX_NAMED_FAILURES = 3;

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
      const approvedText = t`${plural(approved.length, {
        one: "Approved # purchase order.",
        other: "Approved # purchase orders."
      })}`;
      if (failed.length > 0) {
        const named = failed
          .slice(0, MAX_NAMED_FAILURES)
          .map((row) => `${row.readableId}: ${row.message}`)
          .join("; ");
        const more = failed.length - MAX_NAMED_FAILURES;
        const failedText = t`${plural(failed.length, {
          one: "Could not approve # purchase order:",
          other: "Could not approve # purchase orders:"
        })}`;
        toast.error(
          `${approvedText} ${failedText} ${named}${more > 0 ? ` (+${more})` : ""}`
        );
      } else if (approved.length === 0) {
        toast.error(
          t`No purchase orders were approved: none of them are waiting for your approval.`
        );
      } else if (skipped.length > 0) {
        const skippedText = t`${plural(skipped.length, {
          one: "Skipped # you cannot approve or that no longer needs approval.",
          other: "Skipped # you cannot approve or that no longer need approval."
        })}`;
        toast.success(`${approvedText} ${skippedText}`);
      } else {
        toast.success(approvedText);
      }
    },
    onError: (result) => {
      if (showStart(result)) return;
      if (result.error?.message) toast.error(result.error.message);
    }
  });

  const submitRef = useRef(fetcher.submit);
  submitRef.current = fetcher.submit;
  /** `approvalRequestIds`: the pending requests the user saw, so an order
   *  resubmitted since is skipped. */
  const approve = useCallback(
    (
      ids: string[],
      options: { scope?: BulkActionScope; approvalRequestIds?: string[] } = {}
    ) => {
      const formData = appendBulkSelection(new FormData(), {
        scope: options.scope,
        idsField: "ids",
        ids
      });
      formData.append("field", "approve");
      for (const id of options.approvalRequestIds ?? []) {
        formData.append("approvalRequestIds", id);
      }
      submitRef.current(formData, {
        method: "post",
        action: path.to.bulkUpdatePurchaseOrder
      });
    },
    []
  );

  return { approve, isPending: fetcher.isPending };
}
