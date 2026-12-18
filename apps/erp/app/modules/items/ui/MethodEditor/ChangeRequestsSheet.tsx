// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLoaderQuery } from "@carbon/query";
import {
  Badge,
  Button,
  Checkbox,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  Spinner
} from "@carbon/react";
import { formatRelativeTime } from "@carbon/utils/date";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { LuInbox } from "react-icons/lu";
import { useSearchParams } from "react-router";
import { EmployeeAvatar } from "~/components";
import { path } from "~/utils/path";
import { type ChangeRequestRow, useApproveRequests } from "./change-requests";
import { ChangeRequestReview } from "./ChangeRequestReview";
import { ChangeRequestStatus } from "./ChangeRequestStatus";
import type { MethodApproval } from "./ReviewSheet";
import { useMethodEditor, useMethodEditorStore } from "./state/hooks";
import { NEW_VERSION, TargetVersionPicker } from "./TargetVersionPicker";

/** Matches the most requests one approval takes, so "Approve all" covers every row shown. */
const PAGE_LIMIT = 100;

/**
 * The header button with the count of open requests. It opens the queue;
 * `?request=<id>` opens one request's review, from the queue or a link.
 */
export function RequestsButton({ approval }: { approval: MethodApproval }) {
  const [open, setOpen] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const requestId = searchParams.get("request");
  const showRequest = (id: string | null) =>
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (id) next.set("request", id);
        else next.delete("request");
        return next;
      },
      { replace: true, preventScrollReset: true }
    );

  return (
    <>
      <Button
        variant="secondary"
        leftIcon={<LuInbox />}
        onClick={() => setOpen(true)}
      >
        <Trans>Requests</Trans>
        {approval.openCount > 0 && (
          <Badge variant="secondary" className="ml-1 tabular-nums">
            {approval.openCount}
          </Badge>
        )}
      </Button>
      <ChangeRequestsSheet
        open={open}
        onOpenChange={setOpen}
        approval={approval}
        onOpenRequest={showRequest}
      />
      <ChangeRequestReview
        requestId={requestId}
        approval={approval}
        onClose={() => showRequest(null)}
      />
    </>
  );
}

function ChangeRequestsSheet({
  open,
  onOpenChange,
  approval,
  onOpenRequest
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  approval: MethodApproval;
  onOpenRequest: (id: string) => void;
}) {
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent size="lg">
        <DrawerHeader>
          <DrawerTitle>
            <Trans>Change requests</Trans>
          </DrawerTitle>
          <DrawerDescription>
            <Trans>
              Changes waiting on an approver or their author, oldest first.
            </Trans>
          </DrawerDescription>
        </DrawerHeader>
        <RequestQueue approval={approval} onOpenRequest={onOpenRequest} />
      </DrawerContent>
    </Drawer>
  );
}

/** Mounts with the sheet: the list is read again and the ticks start empty on each open. */
function RequestQueue({
  approval,
  onOpenRequest
}: {
  approval: MethodApproval;
  onOpenRequest: (id: string) => void;
}) {
  const { t } = useLingui();
  const root = useMethodEditor((s) => s.root);
  const url = `${path.to.api.methodChangeRequests(root.type, root.id)}?limit=${PAGE_LIMIT}`;
  const query = useLoaderQuery<ChangeRequestRow[]>(url, {
    refetchOnMount: "always"
  });
  // A request decided in its own review leaves this queue mounted: the
  // route's open count moves, so read the list again.
  const refetch = query.refetch;
  const openCount = approval.openCount;
  const seenCount = useRef(openCount);
  useEffect(() => {
    if (seenCount.current === openCount) return;
    seenCount.current = openCount;
    void refetch();
  }, [openCount, refetch]);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [target, setTarget] = useState(() =>
    approval.versions.some((v) => v.id === root.id && v.status === "Draft")
      ? root.id
      : NEW_VERSION
  );
  const editor = useMethodEditorStore();
  const approve = useApproveRequests(editor, () => {
    setTicked(new Set());
    void query.refetch();
  });

  const rows = query.data ?? [];
  // Only an Open request waits on an approver; a Returned one waits on its author.
  const openIds = rows.filter((r) => r.status === "Open").map((r) => r.id);
  const tickedIds = openIds.filter((id) => ticked.has(id));
  const tickedCount = tickedIds.length;
  const canApprove = approval.canApprove && root.type !== "quote";
  const toggle = (id: string) =>
    setTicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <>
      <DrawerBody>
        {query.isPending ? (
          <Spinner className="m-4 size-4" />
        ) : query.error ? (
          <p className="text-sm text-red-600 dark:text-red-400">
            <Trans>The requests could not be read</Trans>
          </p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <Trans>No requests are waiting.</Trans>
          </p>
        ) : (
          <ul className="flex w-full flex-col divide-y divide-border rounded-lg border border-border">
            {rows.map((row) => (
              <li key={row.id} className="flex items-center gap-3 px-3 py-2">
                {canApprove && (
                  <Checkbox
                    aria-label={t`Pick ${row.readableId}`}
                    disabled={row.status !== "Open"}
                    isChecked={ticked.has(row.id)}
                    onCheckedChange={() => toggle(row.id)}
                  />
                )}
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  onClick={() => onOpenRequest(row.id)}
                >
                  <EmployeeAvatar employeeId={row.createdBy} withName={false} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex min-w-0 items-center gap-2 text-sm">
                      <span className="whitespace-nowrap font-medium">
                        {row.readableId}
                      </span>
                      <span className="min-w-0 truncate">{row.message}</span>
                    </span>
                    <span className="text-xs text-muted-foreground">
                      <Plural
                        value={row.changeCount}
                        one="# change"
                        other="# changes"
                      />{" "}
                      · {formatRelativeTime(row.submittedAt)}
                    </span>
                  </span>
                  <span className="shrink-0">
                    <ChangeRequestStatus status={row.status} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {rows.length === PAGE_LIMIT && (
          <p className="mt-2 text-xs text-muted-foreground">
            <Trans>
              Showing the oldest {PAGE_LIMIT}. Approve these to see the rest.
            </Trans>
          </p>
        )}
      </DrawerBody>
      {canApprove && openIds.length > 0 && (
        <DrawerFooter className="flex-wrap gap-2">
          {approve.error && (
            <p
              role="alert"
              className="w-full text-sm text-red-600 dark:text-red-400"
            >
              {approve.error.message}
            </p>
          )}
          {root.type === "make" && (
            <TargetVersionPicker
              versions={approval.versions}
              value={target}
              onChange={setTarget}
              isDisabled={approve.isPending}
            />
          )}
          <Button
            variant="secondary"
            isDisabled={tickedIds.length === 0 || approve.isPending}
            isLoading={
              approve.isPending && approve.variables?.scope === "selected"
            }
            onClick={() =>
              approve.mutate({ ids: tickedIds, target, scope: "selected" })
            }
          >
            <Trans>Approve selected ({tickedCount})</Trans>
          </Button>
          <Button
            isDisabled={approve.isPending}
            isLoading={approve.isPending && approve.variables?.scope === "all"}
            onClick={() =>
              approve.mutate({ ids: openIds, target, scope: "all" })
            }
          >
            <Trans>Approve all</Trans>
          </Button>
        </DrawerFooter>
      )}
    </>
  );
}
