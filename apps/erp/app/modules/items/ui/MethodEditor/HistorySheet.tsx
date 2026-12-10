// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLoaderQuery } from "@carbon/query";
import {
  Badge,
  Button,
  cn,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  Spinner
} from "@carbon/react";
import { formatRelativeTime } from "@carbon/utils/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";
import { LuChevronDown, LuChevronRight, LuHistory } from "react-icons/lu";
import { Link } from "react-router";
import { EmployeeAvatar } from "~/components";
import { usePeople } from "~/stores";
import { path } from "~/utils/path";
import type {
  MethodCommitEntry,
  MethodRevisionSource,
  RevisionChange
} from "../../items.utils";
import {
  type ReviewGroup,
  type ReviewRow,
  reviewContext,
  reviewGroups
} from "./review-diff";
import { useValueText } from "./ReviewSheet";
import { useMethodEditor } from "./state/hooks";

type CommitsPage = { commits: MethodCommitEntry[]; nextBefore: number | null };
type CommitDetail = MethodCommitEntry & { changes: RevisionChange[] };

/** The header button that opens the method's history. */
export function HistoryButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="secondary"
        leftIcon={<LuHistory />}
        onClick={() => setOpen(true)}
      >
        <Trans>History</Trans>
      </Button>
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
            <Trans>Every saved change to this method, newest first.</Trans>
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
        <EmployeeAvatar
          employeeId={commit.createdBy}
          size="xxs"
          withName={false}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm">
            <span className="font-medium">
              <Trans>Revision {revision}</Trans>
            </span>
            <span className="text-xs text-muted-foreground">
              {who} · {when} · <SourceText source={commit.source} />
            </span>
          </span>
          {commit.message && (
            <span className="text-sm text-muted-foreground">
              {commit.message}
            </span>
          )}
        </span>
        {isOpen ? (
          <LuChevronDown className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        ) : (
          <LuChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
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
  const labels = useMethodEditor((s) => s.labels);
  // A commit never changes: the default lifetime is right.
  const query = useLoaderQuery<CommitDetail>(
    path.to.api.methodCommit(root.type, root.id, revision)
  );
  const changes = query.data?.changes;
  // Rows and names come from the method now; a row removed since names itself from the change.
  const groups = useMemo(
    () =>
      changes
        ? reviewGroups(reviewContext(model, labels, changes), changes, [])
        : [],
    [model, labels, changes]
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
      {groups.map((group) => (
        <Group key={group.operation ?? "method"} group={group} />
      ))}
    </div>
  );
}

function Group({ group }: { group: ReviewGroup }) {
  const { order, name } = group;
  return (
    <section className="flex flex-col gap-1">
      <h4 className="text-xs font-medium text-muted-foreground">
        {order !== null ? (
          name ? (
            <Trans>
              Op {order} · {name}
            </Trans>
          ) : (
            <Trans>Op {order}</Trans>
          )
        ) : group.operation ? (
          <Trans>An operation no longer on the method</Trans>
        ) : (
          <Trans>Whole method</Trans>
        )}
      </h4>
      <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
        {group.rows.map((row) => (
          <Change key={row.key} row={row} />
        ))}
      </ul>
    </section>
  );
}

/** Text for a review value: names, numbers with units, Yes or No. */
function Change({ row }: { row: ReviewRow }) {
  const { i18n } = useLingui();
  const valueText = useValueText();
  const from = row.move ? valueText(row.move.from) : "";
  const to = row.move ? valueText(row.move.to) : "";
  return (
    <li
      className={cn("px-3 py-2 text-sm", row.auto && "text-muted-foreground")}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 truncate font-medium">
          <ChangeTitle row={row} />
        </span>
        <ChangeBadge row={row} />
        {row.move && (
          <Badge variant="blue">
            <Trans>
              Moved from {from} to {to}
            </Trans>
          </Badge>
        )}
        {row.reordered && !row.move && (
          <Badge variant="blue">
            <Trans>New position</Trans>
          </Badge>
        )}
        {row.auto && (
          <span className="text-xs text-muted-foreground">
            <Trans>Followed another change</Trans>
          </span>
        )}
      </div>
      {row.fields.length > 0 && (
        <dl className="mt-1 grid grid-cols-[minmax(8rem,auto)_1fr] gap-x-4 gap-y-0.5">
          {row.fields.map((field) => {
            const before = valueText(field.before);
            const after = valueText(field.after);
            return (
              <div key={field.field} className="contents">
                <dt className="text-muted-foreground">{i18n._(field.label)}</dt>
                <dd className="min-w-0 truncate">
                  {row.op === "create" ? (
                    after
                  ) : (
                    <>
                      <span className="text-muted-foreground line-through">
                        {before}
                      </span>{" "}
                      → {after}
                    </>
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
    </li>
  );
}

function ChangeBadge({ row }: { row: ReviewRow }) {
  const isLink =
    row.entity === "toolStep" ||
    row.entity === "materialStep" ||
    row.entity === "materialUse";
  if (row.op === "create")
    return (
      <Badge variant="green">
        {isLink ? <Trans>Linked</Trans> : <Trans>Added</Trans>}
      </Badge>
    );
  if (row.op === "delete")
    return (
      <Badge variant="red">
        {isLink ? <Trans>Unlinked</Trans> : <Trans>Removed</Trans>}
      </Badge>
    );
  return null;
}

function ChangeTitle({ row }: { row: ReviewRow }) {
  const name = row.name ?? "—";
  const step = row.step ?? "—";
  switch (row.entity) {
    case "operation":
      return <Trans>Operation · {name}</Trans>;
    case "step":
      return (
        <Trans>
          Step {step} · {name}
        </Trans>
      );
    case "tool":
      return <Trans>Tool · {name}</Trans>;
    case "material":
      return <Trans>Part · {name}</Trans>;
    case "parameter":
      return <Trans>Parameter · {name}</Trans>;
    case "slide":
      return <Trans>Slide · {name}</Trans>;
    case "toolStep":
      return (
        <Trans>
          Tool {name} on step {step}
        </Trans>
      );
    case "materialStep":
      return (
        <Trans>
          Part {name} on step {step}
        </Trans>
      );
    case "materialUse":
      return (
        <Trans>
          Point of use: {name} at step {step}
        </Trans>
      );
  }
}
