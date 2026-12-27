// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLoaderQuery } from "@carbon/query";
import {
  Badge,
  Button,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  IconButton,
  Spinner,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@carbon/react";
import { formatRelativeTime } from "@carbon/utils/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import {
  LuChevronDown,
  LuChevronRight,
  LuHistory,
  LuTag
} from "react-icons/lu";
import { Link } from "react-router";
import { EmployeeAvatar } from "~/components";
import type {
  MethodCommitEntry,
  MethodRevisionSource,
  RevisionChange
} from "~/modules/items/items.utils";
import { usePeople } from "~/stores";
import { path } from "~/utils/path";
import { ChangeSizeBadge } from "./ChangeSizeBadge";
import { ChangeStoryView, useValueText, useReviewLabels } from "./ChangeStory";
import {
  type ReleaseRequestStatus,
  useMethodRelease
} from "./release-requests";
import { reviewContext, reviewGroups } from "./review-diff";
import { useMethodEditor } from "./state/hooks";

type CommitsPage = { commits: MethodCommitEntry[]; nextBefore: number | null };
type CommitDetail = MethodCommitEntry & { changes: RevisionChange[] };

/** The header button that opens the method's history. */
export function HistoryButton() {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <IconButton
            aria-label={t`History`}
            variant="secondary"
            icon={<LuHistory />}
            onClick={() => setOpen(true)}
          />
        </TooltipTrigger>
        <TooltipContent>
          <Trans>History</Trans>
        </TooltipContent>
      </Tooltip>
      <HistorySheet open={open} onOpenChange={setOpen} />
    </>
  );
}

/**
 * The method's commits, newest first, a page at a time; one opens into what
 * it changed, in the review's words. Each page and each commit is one read.
 */
export function HistorySheet({
  open,
  onOpenChange
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent size="lg">
        <DrawerHeader>
          <DrawerTitle>
            <Trans>History</Trans>
          </DrawerTitle>
          <DrawerDescription>
            <Trans>
              Its release and every saved change to this version, newest first.
            </Trans>
          </DrawerDescription>
        </DrawerHeader>
        <DrawerBody>
          <HistoryList />
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}

/** Mounts with the sheet: its pages and open commit start over on each open. */
function HistoryList() {
  const root = useMethodEditor((s) => s.root);
  const [people] = usePeople();
  const names = useMemo(
    () => new Map(people.map((p) => [p.id, p.name])),
    [people]
  );
  // The cursor of every page shown: the first page has none.
  const [pages, setPages] = useState<(number | undefined)[]>([undefined]);
  const [opened, setOpened] = useState<number | null>(null);
  const base = path.to.api.methodCommits(root.type, root.id);

  return (
    <ul className="flex w-full flex-col gap-2">
      {root.type === "make" && <ReleaseEvents makeMethodId={root.id} />}
      {pages.map((before, index) => (
        <Page
          key={before ?? "head"}
          url={
            before
              ? `${base}?${new URLSearchParams({ before: String(before) })}`
              : base
          }
          isLast={index === pages.length - 1}
          names={names}
          opened={opened}
          onToggle={(revision) =>
            setOpened((current) => (current === revision ? null : revision))
          }
          onMore={(next) => setPages((current) => [...current, next])}
        />
      ))}
    </ul>
  );
}

function Page({
  url,
  isLast,
  names,
  opened,
  onToggle,
  onMore
}: {
  url: string;
  isLast: boolean;
  names: ReadonlyMap<string, string>;
  opened: number | null;
  onToggle: (revision: number) => void;
  onMore: (before: number) => void;
}) {
  // A commit made in this tab shows the next time the sheet opens.
  const query = useLoaderQuery<CommitsPage>(url, { refetchOnMount: "always" });
  if (query.isPending)
    return (
      <li>
        <Spinner className="m-4 size-4" />
      </li>
    );
  if (query.error || !query.data) {
    return (
      <li className="text-sm text-red-600 dark:text-red-400">
        <Trans>The history could not be read</Trans>
      </li>
    );
  }
  const { commits, nextBefore } = query.data;
  return (
    <>
      {commits.length === 0 && isLast && (
        <li className="text-sm text-muted-foreground">
          <Trans>No changes saved yet</Trans>
        </li>
      )}
      {commits.map((commit) => (
        <Commit
          key={commit.revision}
          commit={commit}
          author={names.get(commit.createdBy) ?? commit.createdByName}
          isOpen={opened === commit.revision}
          onToggle={() => onToggle(commit.revision)}
        />
      ))}
      {isLast && nextBefore !== null && (
        <li>
          <Button variant="ghost" onClick={() => onMore(nextBefore)}>
            <Trans>Show older</Trans>
          </Button>
        </li>
      )}
    </>
  );
}

/**
 * The version's release and its release requests, above its commits: who
 * released it and who approved it, and each request that was turned down,
 * withdrawn or still waits. An approved request is told by the release.
 */
function ReleaseEvents({ makeMethodId }: { makeMethodId: string }) {
  const { t } = useLingui();
  const release = useMethodRelease(makeMethodId);
  const state = release.data;
  if (!state) return null;
  const { released } = state;
  const open = state.requests.filter((r) => r.status !== "Approved");
  // Approving a request is what releases the version: the releaser approved it.
  const approved = state.requests.find((r) => r.status === "Approved");
  return (
    <>
      {released && (
        <li className="flex items-start gap-3 rounded-lg border border-border px-3 py-2">
          {/* As tall as the entry's first line, so the avatar is centred on it. */}
          <span className="flex h-6 shrink-0 items-center">
            <EmployeeAvatar
              employeeId={released.by}
              size="xxs"
              withName={false}
            />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 text-sm">
              <Badge variant="green" className="shrink-0">
                <LuTag className="mr-1 size-3" />
                {released.versionLabel
                  ? `v${released.versionLabel}`
                  : t`Released`}
              </Badge>
              <span className="font-medium">
                {released.byName ?? t`Someone`}
              </span>
              <span className="text-xs text-muted-foreground">
                <Trans>released it</Trans> · {formatRelativeTime(released.at)}
              </span>
            </span>
            {released.note && (
              <span className="text-sm text-muted-foreground">
                {released.note}
              </span>
            )}
            <span className="text-xs text-muted-foreground">
              {approved ? (
                approved.requestedBy === released.by ? (
                  <Trans>Released by an approver of this item</Trans>
                ) : (
                  <Trans>
                    Requested by {approved.requestedByName ?? t`Someone`},
                    approved by {released.byName ?? t`Someone`}
                  </Trans>
                )
              ) : (
                <Trans>Released without an approval request</Trans>
              )}
            </span>
          </span>
        </li>
      )}
      {open.map((request) => (
        <li
          key={request.id}
          className="flex items-start gap-3 rounded-lg border border-border px-3 py-2"
        >
          {/* As tall as the entry's first line, so the avatar is centred on it. */}
          <span className="flex h-6 shrink-0 items-center">
            <EmployeeAvatar
              employeeId={request.requestedBy}
              size="xxs"
              withName={false}
            />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 text-sm">
              <ReleaseRequestBadge status={request.status} />
              <span className="font-medium">
                {request.requestedByName ?? t`Someone`}
              </span>
              <span className="text-xs text-muted-foreground">
                <Trans>asked for its release</Trans> ·{" "}
                {formatRelativeTime(request.requestedAt)}
              </span>
            </span>
            {request.note && (
              <span className="text-sm text-muted-foreground">
                {request.note}
              </span>
            )}
            {request.status === "Rejected" && (
              <span className="text-xs text-muted-foreground">
                {request.decisionNotes ? (
                  <Trans>
                    Turned down by {request.decisionByName ?? t`Someone`}:{" "}
                    {request.decisionNotes}
                  </Trans>
                ) : (
                  <Trans>
                    Turned down by {request.decisionByName ?? t`Someone`}
                  </Trans>
                )}
              </span>
            )}
          </span>
        </li>
      ))}
    </>
  );
}

function ReleaseRequestBadge({ status }: { status: ReleaseRequestStatus }) {
  switch (status) {
    case "Pending":
      return (
        <Badge variant="yellow" className="shrink-0">
          <Trans>Release requested</Trans>
        </Badge>
      );
    case "Rejected":
      return (
        <Badge variant="red" className="shrink-0">
          <Trans>Release turned down</Trans>
        </Badge>
      );
    case "Cancelled":
      return (
        <Badge variant="gray" className="shrink-0">
          <Trans>Release withdrawn</Trans>
        </Badge>
      );
    case "Approved":
      return (
        <Badge variant="green" className="shrink-0">
          <Trans>Release approved</Trans>
        </Badge>
      );
    default:
      return status satisfies never;
  }
}

function SourceText({ source }: { source: MethodRevisionSource }) {
  switch (source) {
    case "Editor":
      return <Trans>in Carbon</Trans>;
    case "API":
      return <Trans>through the API</Trans>;
    case "Sync":
      return <Trans>by a sync</Trans>;
    case "Copy":
      return <Trans>by a copy</Trans>;
    case "Upgrade":
      return <Trans>by an upgrade</Trans>;
    case "Change Notice":
      return <Trans>by a change notice</Trans>;
    case "Approval":
      return <Trans>from a change request</Trans>;
    default:
      // A new source with no label fails typecheck here, not as a blank in History.
      return source satisfies never;
  }
}

function Commit({
  commit,
  author,
  isOpen,
  onToggle
}: {
  commit: MethodCommitEntry;
  author: string | null;
  isOpen: boolean;
  onToggle: () => void;
}) {
  const { t } = useLingui();
  const revision = commit.revision;
  const who = author ?? t`Someone`;
  const when = formatRelativeTime(commit.createdAt);
  return (
    <li className="rounded-lg border border-border">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isOpen}
        className="flex w-full min-w-0 items-start gap-3 px-3 py-2 text-left hover:bg-accent/50"
      >
        {/* As tall as the entry's first line, so the avatar is centred on it. */}
        <span className="flex h-6 shrink-0 items-center">
          <EmployeeAvatar
            employeeId={commit.createdBy}
            size="xxs"
            withName={false}
          />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 text-sm">
            <ChangeSizeBadge size={commit.changeSize} />
            <span className="font-medium">{who}</span>
            <span className="text-xs text-muted-foreground">
              {when} · <SourceText source={commit.source} />
            </span>
          </span>
          {/* A copy's message is the server's own name for the copy, not words a person wrote: "by a copy" says it. */}
          {commit.message && commit.source !== "Copy" && (
            <span className="text-sm text-muted-foreground">
              {commit.message}
            </span>
          )}
        </span>
        {isOpen ? (
          <LuChevronDown className="mt-1 size-4 shrink-0 text-muted-foreground" />
        ) : (
          <LuChevronRight className="mt-1 size-4 shrink-0 text-muted-foreground" />
        )}
      </button>
      {commit.approvedBy && <ApprovalLine commit={commit} />}
      {isOpen && <CommitChanges revision={revision} />}
    </li>
  );
}

/** Who approved a merged change request; the author approving their own says so. */
function ApprovalLine({ commit }: { commit: MethodCommitEntry }) {
  const { t } = useLingui();
  const approver = commit.approvedByName ?? t`Someone`;
  const requestId = commit.changeRequestId;
  const readableId = commit.changeRequestReadableId;
  return (
    <p className="flex flex-wrap items-center gap-x-2 px-3 pb-2 pl-10 text-xs text-muted-foreground">
      {commit.approvedBy === commit.createdBy ? (
        <Trans>Self-approved</Trans>
      ) : (
        <Trans>Approved by {approver}</Trans>
      )}
      {requestId && readableId && (
        <Link
          to={{ search: `?${new URLSearchParams({ request: requestId })}` }}
          className="font-medium text-foreground underline-offset-2 hover:underline"
        >
          {readableId}
        </Link>
      )}
    </p>
  );
}

function CommitChanges({ revision }: { revision: number }) {
  const root = useMethodEditor((s) => s.root);
  const model = useMethodEditor((s) => s.model);
  const labels = useReviewLabels(useMethodEditor((s) => s.labels));
  // A commit never changes: the default lifetime is right.
  const query = useLoaderQuery<CommitDetail>(
    path.to.api.methodCommit(root.type, root.id, revision)
  );
  const changes = query.data?.changes;
  // Rows and names come from the method now; a row removed since names itself from the change.
  const valueText = useValueText();
  const groups = useMemo(
    () =>
      changes
        ? reviewGroups(
            reviewContext(model, labels, changes),
            changes,
            [],
            valueText
          )
        : [],
    [model, labels, changes, valueText]
  );
  if (query.isPending) return <Spinner className="m-3 size-4" />;
  if (query.error || !query.data) {
    return (
      <p className="px-3 pb-2 text-sm text-red-600 dark:text-red-400">
        <Trans>The commit could not be read</Trans>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3 border-t border-border px-3 py-3">
      {groups.length === 0 && (
        <p className="text-sm text-muted-foreground">
          <Trans>This commit changed nothing shown here</Trans>
        </p>
      )}
      {groups.length > 0 && (
        <ChangeStoryView groups={groups} rootType={root.type} />
      )}
    </div>
  );
}
