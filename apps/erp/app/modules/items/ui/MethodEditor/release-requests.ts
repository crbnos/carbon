// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  getClientCache,
  LOADER,
  useLoaderQuery,
  useRevalidator
} from "@carbon/query";
import { toast } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import type {
  MethodChangeSize,
  RevisionChange
} from "~/modules/items/items.utils";
import { path } from "~/utils/path";

/** A release request is an approval request: Cancelled is the author's withdrawal. */
export type ReleaseRequestStatus =
  | "Pending"
  | "Approved"
  | "Rejected"
  | "Cancelled";

/** The request to make an item's Draft version Active, under an approval rule. */
export type MethodReleaseRequest = {
  id: string;
  status: ReleaseRequestStatus;
  requestedBy: string;
  requestedByName?: string | null;
  requestedAt: string;
  /** The author's "what changed and why". */
  note: string | null;
  decisionBy: string | null;
  decisionByName?: string | null;
  decisionAt: string | null;
  decisionNotes: string | null;
};

/** Who released a version and when; the approver when a request was approved. */
export type MethodReleased = {
  at: string;
  by: string;
  byName: string | null;
  versionLabel: string | null;
  /** The version's release note. */
  note: string | null;
  approvedBy: string | null;
  approvedByName: string | null;
};

/** What `methodRelease(makeMethodId)` reads for one version. */
export type MethodReleaseState = {
  /** The latest request for this version; null when none was made. */
  request: MethodReleaseRequest | null;
  /** Every request on this version, newest first. */
  requests: MethodReleaseRequest[];
  approval: { required: boolean; canApprove: boolean; approverNames: string[] };
  /** The label the version takes when made Active (`1.1.0`). */
  versionLabel: string;
  changeSize: MethodChangeSize | null;
  /** What changes from the item's Active version to this Draft. */
  diff: RevisionChange[];
  /** Null for a version never released (a version with no snapshot). */
  released: MethodReleased | null;
  /** A Draft's: open jobs made from the item's Active version. Null otherwise, or with no Active version. */
  jobImpact: { openJobs: number; fromVersionLabel: string | null } | null;
};

/** One row of `methodReleases(itemId)`, newest first. */
export type MethodReleaseRow = {
  makeMethodId: string;
  version: number;
  /** Null for a decided request on a Draft: it has no label until its release. */
  versionLabel: string | null;
  changeSize: MethodChangeSize | null;
  status: ReleaseRequestStatus;
  requestedBy: string;
  requestedByName?: string | null;
  requestedAt: string;
  note: string | null;
};

export type ReleaseIntent = "request" | "withdraw" | "approve" | "reject";

/** The release routes answer `{ success: true, data }` or `{ success: false, message }`. */
type Envelope<T> =
  | { success: true; data: T }
  | { success: false; message: string };

function useEnvelope<T>(
  url: string | null,
  options?: { refetchOnMount?: "always" }
) {
  const query = useLoaderQuery<Envelope<T>>(url, options);
  const body = query.data;
  return {
    data: body?.success ? body.data : undefined,
    error:
      query.error ?? (body && !body.success ? new Error(body.message) : null),
    isPending: query.isPending,
    isFetching: query.isFetching,
    refetch: query.refetch
  };
}

/** One version's release state. Null waits (not an item's method). */
export function useMethodRelease(
  makeMethodId: string | null,
  options?: { refetchOnMount?: "always" }
) {
  return useEnvelope<MethodReleaseState>(
    makeMethodId ? path.to.api.methodRelease(makeMethodId) : null,
    options
  );
}

/** Every release request of an item, newest first. */
export function useMethodReleases(
  itemId: string | null,
  options?: { refetchOnMount?: "always" }
) {
  return useEnvelope<MethodReleaseRow[]>(
    itemId ? path.to.api.methodReleases(itemId) : null,
    options
  );
}

type ReleaseResult =
  | { success: true; data?: unknown }
  | { success: false; message: string };

const refusalMessage = (result: ReleaseResult | null) =>
  result && !result.success ? result.message : null;

/**
 * Requests, withdraws, approves or rejects a version's release. The route
 * answers a refusal with its status, so this posts with `fetch` and then reads
 * again what it changed: every cached read (the version list, the lock, the
 * queue) and the page's loaders.
 */
export function useReleaseAction({
  onDone
}: {
  /** After the release changed; `intent` is what was done. */
  onDone?: (intent: ReleaseIntent) => void;
} = {}) {
  const { t } = useLingui();
  const { revalidate } = useRevalidator();
  const mutation = useMutation({
    mutationFn: async ({
      makeMethodId,
      intent,
      note,
      notes
    }: {
      makeMethodId: string;
      intent: ReleaseIntent;
      note?: string;
      notes?: string;
    }) => {
      const body = new FormData();
      body.set("intent", intent);
      if (note) body.set("note", note);
      if (notes) body.set("notes", notes);
      const response = await fetch(path.to.api.methodRelease(makeMethodId), {
        method: "POST",
        body
      });
      const fallback = t`The release was not changed`;
      if (!response.ok) {
        // A refusal carries the server's own message: show it, not the fallback.
        const refusal = (await response
          .json()
          .catch(() => null)) as ReleaseResult | null;
        throw new Error(refusalMessage(refusal) ?? fallback);
      }
      const result = (await response
        .json()
        .catch(() => null)) as ReleaseResult | null;
      if (!result?.success) throw new Error(refusalMessage(result) ?? fallback);
      return intent;
    },
    onSuccess: (intent) => {
      if (intent === "request") toast.success(t`Release requested`);
      else if (intent === "withdraw")
        toast.success(t`Release request withdrawn`);
      else if (intent === "approve") toast.success(t`Release approved`);
      else toast.success(t`Release request rejected`);
      onDone?.(intent);
    },
    onError: (error) => toast.error(error.message),
    onSettled: () => {
      void getClientCache()?.invalidateQueries({ queryKey: [LOADER] });
      void revalidate();
    }
  });
  const run = (
    makeMethodId: string,
    intent: ReleaseIntent,
    fields: { note?: string; notes?: string } = {}
  ) => mutation.mutate({ makeMethodId, intent, ...fields });
  return {
    run,
    isPending: mutation.isPending,
    /** The intent in flight, so only its button shows busy. */
    pendingIntent: mutation.isPending ? mutation.variables.intent : null
  };
}
