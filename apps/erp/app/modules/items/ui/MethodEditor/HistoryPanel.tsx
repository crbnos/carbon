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
import { useState } from "react";
import { EmployeeAvatar } from "~/components";
import { path } from "~/utils/path";
import type { MethodCommitEntry, RevisionChange } from "../../items.utils";
import { useMethodEditor } from "./context";

type CommitsPage = { commits: MethodCommitEntry[]; nextBefore: number | null };
type CommitDetail = MethodCommitEntry & { changes: RevisionChange[] };

/**
 * The method's commits, newest first, a page at a time; one opens into the
 * fields it changed. Each page and each commit is one read.
 */
export function HistoryPanel({
  open,
  onClose
}: {
  open: boolean;
  onClose: () => void;
}) {
  const root = useMethodEditor((s) => s.root);
  // The cursor of every page shown: the first page has none.
  const [pages, setPages] = useState<(number | undefined)[]>([undefined]);
  const [selected, setSelected] = useState<number | null>(null);

  return (
    <Drawer open={open} onOpenChange={(next) => !next && onClose()}>
      <DrawerContent size="md">
        <DrawerHeader>
          <DrawerTitle>
            <Trans>History</Trans>
          </DrawerTitle>
          <DrawerDescription>
            <Trans>Every saved change to this method, newest first.</Trans>
          </DrawerDescription>
        </DrawerHeader>
        <DrawerBody>
          <ul className="flex w-full flex-col gap-1">
            {open &&
              pages.map((before, index) => (
                <Page
                  key={before ?? "head"}
                  url={`${path.to.api.methodCommits(root.type, root.id)}${
                    before ? `?before=${before}` : ""
                  }`}
                  isLast={index === pages.length - 1}
                  selected={selected}
                  onSelect={(revision) =>
                    setSelected(selected === revision ? null : revision)
                  }
                  onMore={(next) => setPages((current) => [...current, next])}
                />
              ))}
          </ul>
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}

function Page({
  url,
  isLast,
  selected,
  onSelect,
  onMore
}: {
  url: string;
  isLast: boolean;
  selected: number | null;
  onSelect: (revision: number) => void;
  onMore: (before: number) => void;
}) {
  const query = useLoaderQuery<CommitsPage>(url);
  if (query.isPending) return <Spinner className="m-4 size-4" />;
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
        <CommitRow
          key={commit.revision}
          commit={commit}
          isOpen={selected === commit.revision}
          onToggle={() => onSelect(commit.revision)}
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

function CommitRow({
  commit,
  isOpen,
  onToggle
}: {
  commit: MethodCommitEntry;
  isOpen: boolean;
  onToggle: () => void;
}) {
  return (
    <li className="rounded-lg border border-border">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isOpen}
        className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left"
      >
        <span className="shrink-0 font-mono text-xs text-muted-foreground">
          r{commit.revision}
        </span>
        <EmployeeAvatar employeeId={commit.createdBy} size="xxs" />
        <span className="min-w-0 flex-1 truncate text-sm">
          {commit.message}
        </span>
        {commit.source !== "Editor" && (
          <Badge variant="gray" className="shrink-0">
            {commit.source}
          </Badge>
        )}
        <span className="shrink-0 text-xs text-muted-foreground">
          {formatRelativeTime(commit.createdAt)}
        </span>
      </button>
      {isOpen && <CommitChanges revision={commit.revision} />}
    </li>
  );
}

// Where a row sits and how it pairs: the change's entity already says it.
const STRUCTURAL_FIELDS = new Set([
  "id",
  "lineageId",
  "companyId",
  "makeMethodId",
  "quoteMakeMethodId",
  "jobMakeMethodId",
  "operationId",
  "methodOperationId",
  "quoteOperationId",
  "jobOperationId"
]);

const show = (value: unknown) =>
  value === null || value === undefined || value === ""
    ? "—"
    : typeof value === "object"
      ? JSON.stringify(value)
      : String(value);

function CommitChanges({ revision }: { revision: number }) {
  const { t } = useLingui();
  const root = useMethodEditor((s) => s.root);
  const query = useLoaderQuery<CommitDetail>(
    path.to.api.methodCommit(root.type, root.id, revision)
  );
  if (query.isPending) return <Spinner className="m-3 size-4" />;
  if (query.error || !query.data) {
    return (
      <p className="px-3 pb-2 text-sm text-red-600 dark:text-red-400">
        <Trans>The commit could not be read</Trans>
      </p>
    );
  }
  const ops: Record<RevisionChange["op"], string> = {
    create: t`Added`,
    update: t`Changed`,
    move: t`Moved`,
    delete: t`Deleted`
  };
  return (
    <ul className="flex flex-col gap-1 border-t border-border px-3 py-2 text-xs">
      {query.data.changes.map((change, index) => (
        <li
          // A commit's changes never reorder.
          key={`${change.entity}:${change.lineageId}:${index}`}
          className={cn(
            "flex flex-col",
            change.auto && "text-muted-foreground"
          )}
        >
          <span className="font-medium">
            {ops[change.op]} {change.entity}
          </span>
          {Object.entries(change.fields ?? {})
            .filter(([field]) => !STRUCTURAL_FIELDS.has(field))
            .map(([field, value]) => (
              <span key={field} className="truncate">
                {field}: {show(value.before)} → {show(value.after)}
              </span>
            ))}
        </li>
      ))}
    </ul>
  );
}
