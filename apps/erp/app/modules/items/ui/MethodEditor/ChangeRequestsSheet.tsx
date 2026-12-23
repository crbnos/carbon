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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Spinner,
  cn
} from "@carbon/react";
import { formatRelativeTime } from "@carbon/utils/date";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { LuChevronDown, LuChevronRight, LuInbox, LuTag } from "react-icons/lu";
import { useSearchParams } from "react-router";
import { EmployeeAvatar } from "~/components";
import { path } from "~/utils/path";
import { type ChangeRequestRow, useApproveRequests } from "./change-requests";
import {
  ChangeRequestInline,
  ChangeRequestReview
} from "./ChangeRequestReview";
import { ChangeRequestStatus } from "./ChangeRequestStatus";
import { ChangeSizeBadge } from "./ChangeSizeBadge";
import { useMethodReleases } from "./release-requests";
import { ReleaseRequestsSheet } from "./ReleaseRequestsSheet";
import type { MethodApproval } from "./ReviewSheet";
import { useMethodEditor, useMethodEditorStore } from "./state/hooks";

/** Matches the most requests one approval takes, so "Approve all" covers every row shown. */
const PAGE_LIMIT = 100;

/**
 * The header's one button for what waits on an approver, with the count of
 * both: a version's change requests and its item's release requests. With
 * both it opens a menu, with one the queue itself. In the queue a request's
 * review drops down under its row; `?request=<id>` (a link or notification)
 * opens one review in its own drawer.
 */
export function RequestsButton({
  approval,
  releasesOf
}: {
  /** Null when no rule covers the method and no change request waits. */
  approval: MethodApproval | null;
  /** The item whose releases a rule gates, else null. */
  releasesOf: string | null;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState<"changes" | "releases" | null>(null);
  const releases = useMethodReleases(releasesOf);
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
  if (!approval && !releasesOf) return null;

  const changeCount = approval?.openCount ?? 0;
  const releaseCount = (releases.data ?? []).filter(
    (r) => r.status === "Pending"
  ).length;
  const hasBoth = approval !== null && releasesOf !== null;
  const button = (
    <Button
      aria-label={t`Requests`}
      variant="secondary"
      leftIcon={<LuInbox />}
      rightIcon={hasBoth ? <LuChevronDown /> : undefined}
      onClick={
        hasBoth ? undefined : () => setOpen(approval ? "changes" : "releases")
      }
    >
      <span className="hidden @min-[60rem]:inline">
        <Trans>Requests</Trans>
      </span>
      <RequestCount
        count={changeCount + releaseCount}
        className="@min-[60rem]:ml-1.5"
      />
    </Button>
  );

  return (
    <>
      {hasBoth ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[220px]">
            <DropdownMenuItem onClick={() => setOpen("changes")}>
              <DropdownMenuIcon icon={<LuInbox />} />
              <Trans>Change requests</Trans>
              <RequestCount count={changeCount} className="ml-auto" />
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setOpen("releases")}>
              <DropdownMenuIcon icon={<LuTag />} />
              <Trans>Release requests</Trans>
              <RequestCount count={releaseCount} className="ml-auto" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        button
      )}
      {approval && (
        <ChangeRequestsSheet
          open={open === "changes"}
          onOpenChange={(next) => setOpen(next ? "changes" : null)}
          approval={approval}
        />
      )}
      {releasesOf && (
        <ReleaseRequestsSheet
          itemId={releasesOf}
          open={open === "releases"}
          onOpenChange={(next) => setOpen(next ? "releases" : null)}
        />
      )}
      <ChangeRequestReview
        requestId={requestId}
        onClose={() => showRequest(null)}
      />
    </>
  );
}

/** How many wait; nothing at zero. */
function RequestCount({
  count,
  className
}: {
  count: number;
  className?: string;
}) {
  if (count === 0) return null;
  return (
    <Badge variant="secondary" className={cn("tabular-nums", className)}>
      {count}
    </Badge>
  );
}

function ChangeRequestsSheet({
  open,
  onOpenChange,
  approval
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  approval: MethodApproval;
}) {
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent size="xl">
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
        <RequestQueue approval={approval} />
      </DrawerContent>
    </Drawer>
  );
}

/** Mounts with the sheet: the list is read again and the ticks start empty on each open. */
function RequestQueue({ approval }: { approval: MethodApproval }) {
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
  // One review open at a time, under its row.
  const [expanded, setExpanded] = useState<string | null>(null);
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
              <li key={row.id} className="flex flex-col">
                <div className="flex items-center gap-3 px-3 py-2">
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
                    aria-expanded={expanded === row.id}
                    onClick={() =>
                      setExpanded((current) =>
                        current === row.id ? null : row.id
                      )
                    }
                  >
                    <LuChevronRight
                      aria-hidden
                      className={cn(
                        "size-4 shrink-0 text-muted-foreground transition-transform",
                        expanded === row.id && "rotate-90"
                      )}
                    />
                    <EmployeeAvatar
                      employeeId={row.createdBy}
                      withName={false}
                    />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex min-w-0 items-center gap-2 text-sm">
                        <span className="whitespace-nowrap font-medium">
                          {row.readableId}
                        </span>
                        <ChangeSizeBadge size={row.changeSize} />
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
                </div>
                {expanded === row.id && (
                  <div className="border-t border-border bg-muted/30 px-3 py-4">
                    <ChangeRequestInline
                      requestId={row.id}
                      onDone={() => {
                        setExpanded(null);
                        void query.refetch();
                      }}
                    />
                  </div>
                )}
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
          <Button
            variant="secondary"
            isDisabled={tickedIds.length === 0 || approve.isPending}
            isLoading={
              approve.isPending && approve.variables?.scope === "selected"
            }
            onClick={() =>
              approve.mutate({ ids: tickedIds, scope: "selected" })
            }
          >
            <Trans>Approve selected ({tickedCount})</Trans>
          </Button>
          <Button
            isDisabled={approve.isPending}
            isLoading={approve.isPending && approve.variables?.scope === "all"}
            onClick={() => approve.mutate({ ids: openIds, scope: "all" })}
          >
            <Trans>Approve all</Trans>
          </Button>
        </DrawerFooter>
      )}
    </>
  );
}
