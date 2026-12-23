// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLoaderQuery } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  cn,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  Label,
  Spinner,
  Status,
  Textarea
} from "@carbon/react";
import { formatRelativeTime } from "@carbon/utils/date";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useId, useMemo, useState } from "react";
import { LuChevronRight, LuFactory, LuInbox } from "react-icons/lu";
import { useNavigate, useParams } from "react-router";
import { EmployeeAvatar } from "~/components";
import { useUser } from "~/hooks";
import {
  type MethodDocumentJson,
  methodDocumentFromJson
} from "~/modules/items/items.utils";
import { usePeople } from "~/stores";
import { path } from "~/utils/path";
import { ChangeSizeBadge } from "./ChangeSizeBadge";
import { ChangeStoryView, useValueText } from "./ChangeStory";
import { ChangesAndFlow } from "./MethodFlow";
import {
  type MethodReleaseRow,
  type MethodReleaseState,
  type ReleaseRequestStatus,
  useMethodRelease,
  useMethodReleases,
  useReleaseAction
} from "./release-requests";
import { reviewContext, reviewGroups } from "./review-diff";
import { MethodEditorStoreProvider, useMethodEditor } from "./state/hooks";

const STATUS_COLOR = {
  Pending: "yellow",
  Approved: "green",
  Rejected: "red",
  Cancelled: "gray"
} as const satisfies Record<ReleaseRequestStatus, string>;

/** A release request's status pill. Cancelled reads as the author's withdrawal. */
export function ReleaseRequestStatusPill({
  status
}: {
  status: ReleaseRequestStatus;
}) {
  const { t } = useLingui();
  const labels: Record<ReleaseRequestStatus, string> = {
    Pending: t`Pending`,
    Approved: t`Approved`,
    Rejected: t`Rejected`,
    Cancelled: t`Withdrawn`
  };
  return <Status color={STATUS_COLOR[status]}>{labels[status]}</Status>;
}

/**
 * An item method's Requests button: the item's release requests, with the
 * count of those waiting on an approver.
 */
export function ReleaseRequestsButton({ itemId }: { itemId: string }) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const releases = useMethodReleases(itemId);
  const pending = (releases.data ?? []).filter(
    (r) => r.status === "Pending"
  ).length;
  return (
    <>
      <Button
        aria-label={t`Requests`}
        variant="secondary"
        leftIcon={<LuInbox />}
        onClick={() => setOpen(true)}
      >
        <span className="hidden @min-[72rem]:inline">
          <Trans>Requests</Trans>
        </span>
        {pending > 0 && (
          <Badge variant="secondary" className="ml-1 tabular-nums">
            {pending}
          </Badge>
        )}
      </Button>
      <Drawer open={open} onOpenChange={setOpen}>
        <DrawerContent size="xl">
          <DrawerHeader>
            <DrawerTitle>
              <Trans>Release requests</Trans>
            </DrawerTitle>
            <DrawerDescription>
              <Trans>
                Requests to make a Draft version Active, newest first.
              </Trans>
            </DrawerDescription>
          </DrawerHeader>
          <DrawerBody>
            <ReleaseQueue itemId={itemId} />
          </DrawerBody>
        </DrawerContent>
      </Drawer>
    </>
  );
}

const rowKey = (row: MethodReleaseRow) =>
  `${row.makeMethodId}:${row.requestedAt}`;

/** Mounts with the sheet: the list is read again on each open. */
function ReleaseQueue({ itemId }: { itemId: string }) {
  const query = useMethodReleases(itemId, { refetchOnMount: "always" });
  const [people] = usePeople();
  // One review open at a time, under its row.
  const [expanded, setExpanded] = useState<string | null>(null);

  if (query.isPending) return <Spinner className="m-4 size-4" />;
  if (query.error)
    return (
      <p className="text-sm text-red-600 dark:text-red-400">
        <Trans>The requests could not be read</Trans>
      </p>
    );
  const rows = query.data ?? [];
  if (rows.length === 0)
    return (
      <p className="text-sm text-muted-foreground">
        <Trans>No release has been requested.</Trans>
      </p>
    );

  return (
    <ul className="flex w-full flex-col divide-y divide-border rounded-lg border border-border">
      {rows.map((row) => {
        const key = rowKey(row);
        const isOpen = expanded === key;
        const who =
          people.find((p) => p.id === row.requestedBy)?.name ??
          row.requestedByName ??
          null;
        return (
          <li key={key} className="flex flex-col">
            <button
              type="button"
              className="flex min-w-0 items-center gap-3 px-3 py-2 text-left"
              aria-expanded={isOpen}
              onClick={() => setExpanded(isOpen ? null : key)}
            >
              <LuChevronRight
                aria-hidden
                className={cn(
                  "size-4 shrink-0 text-muted-foreground transition-transform",
                  isOpen && "rotate-90"
                )}
              />
              <EmployeeAvatar employeeId={row.requestedBy} withName={false} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex min-w-0 items-center gap-2 text-sm">
                  {row.versionLabel && (
                    <span className="whitespace-nowrap font-medium">
                      v{row.versionLabel}
                    </span>
                  )}
                  <ChangeSizeBadge size={row.changeSize} />
                  {row.note && (
                    <span className="min-w-0 truncate">{row.note}</span>
                  )}
                </span>
                <span className="text-xs text-muted-foreground">
                  {who ? `${who} · ` : ""}
                  {formatRelativeTime(row.requestedAt)}
                </span>
              </span>
              <span className="shrink-0">
                <ReleaseRequestStatusPill status={row.status} />
              </span>
            </button>
            {isOpen && (
              <div className="border-t border-border bg-muted/30 px-3 py-4">
                <ReleaseReview row={row} onDone={() => setExpanded(null)} />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * One release request under its row: the author's note, what changes from
 * the Active version, and the decision. The Draft's own method backs the
 * review, so its names and its Flow are the Draft's, whatever version the
 * editor shows.
 */
function ReleaseReview({
  row,
  onDone
}: {
  row: MethodReleaseRow;
  onDone: () => void;
}) {
  const release = useMethodRelease(row.makeMethodId);
  const document = useLoaderQuery<MethodDocumentJson>(
    row.status === "Pending"
      ? path.to.api.methodDocument("make", row.makeMethodId)
      : null
  );
  const head = useMemo(
    () => (document.data ? methodDocumentFromJson(document.data) : null),
    [document.data]
  );

  if (release.isPending || (row.status === "Pending" && document.isPending))
    return <Spinner className="size-4" />;
  if (release.error || !release.data)
    return (
      <p className="text-sm text-red-600 dark:text-red-400">
        <Trans>The request could not be read</Trans>
      </p>
    );
  const state = release.data;
  // The read names the version's latest request: an older row is history.
  const current =
    state.request?.requestedAt === row.requestedAt ? state.request : null;

  return (
    <div className="flex w-full flex-col gap-4">
      {row.note && <p className="text-sm">{row.note}</p>}
      {current?.decisionNotes && (
        <Alert
          variant={current.status === "Rejected" ? "destructive" : "default"}
        >
          <AlertTitle>
            <Trans>Notes from the approver</Trans>
          </AlertTitle>
          <AlertDescription>{current.decisionNotes}</AlertDescription>
        </Alert>
      )}
      {row.status !== "Pending" || !current ? (
        <p className="text-sm text-muted-foreground">
          <Trans>This request is decided.</Trans>
        </p>
      ) : head ? (
        <MethodEditorStoreProvider
          root={{ type: "make", id: row.makeMethodId }}
          head={head}
          draft={null}
          persist={false}
        >
          <ReleaseChanges state={state} />
        </MethodEditorStoreProvider>
      ) : (
        <p className="text-sm text-muted-foreground">
          <Trans>The method could not be read</Trans>
        </p>
      )}
      {current?.status === "Pending" && (
        <ReleaseDecision
          makeMethodId={row.makeMethodId}
          state={state}
          requestedBy={current.requestedBy}
          onDone={onDone}
        />
      )}
    </div>
  );
}

/** The release's changes from the Active version, as History and a review show a change. */
function ReleaseChanges({ state }: { state: MethodReleaseState }) {
  const model = useMethodEditor((s) => s.model);
  const labels = useMethodEditor((s) => s.labels);
  const valueText = useValueText();
  const groups = useMemo(
    () =>
      reviewGroups(
        reviewContext(model, labels, state.diff),
        state.diff,
        [],
        valueText
      ),
    [model, labels, state.diff, valueText]
  );
  return (
    <ChangesAndFlow>
      {groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <Trans>Nothing changes from the Active version.</Trans>
        </p>
      ) : (
        <ChangeStoryView groups={groups} rootType="make" />
      )}
    </ChangesAndFlow>
  );
}

/** Approve or reject for an approver; withdraw for the author. */
function ReleaseDecision({
  makeMethodId,
  state,
  requestedBy,
  onDone
}: {
  makeMethodId: string;
  state: MethodReleaseState;
  requestedBy: string;
  onDone: () => void;
}) {
  const { t } = useLingui();
  const userId = useUser().id;
  const notesId = useId();
  const navigate = useNavigate();
  const params = useParams();
  const action = useReleaseAction({
    onDone: (intent) => {
      onDone();
      // Approved from another version's page: that version is now Archived,
      // so go to the one just made Active.
      if (
        intent === "approve" &&
        params.rootType === "make" &&
        params.rootId !== makeMethodId
      )
        navigate(path.to.method("make", makeMethodId));
    }
  });
  const [rejecting, setRejecting] = useState(false);
  const [notes, setNotes] = useState("");
  const canApprove = state.approval.canApprove;
  const isAuthor = userId === requestedBy;
  // With no rule left over the item, the request has no approver: anyone
  // who edits the method may withdraw it.
  const canWithdraw = isAuthor || !state.approval.required;
  if (!canApprove && !canWithdraw) return null;

  if (rejecting)
    return (
      <div className="flex w-full flex-col gap-3 border-t border-border pt-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={notesId}>
            <Trans>Why you reject it</Trans>
          </Label>
          <Textarea
            id={notesId}
            value={notes}
            placeholder={t`The author reads this`}
            onChange={(event) => setNotes(event.target.value)}
          />
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setRejecting(false)}>
            <Trans>Back</Trans>
          </Button>
          <Button
            variant="destructive"
            isDisabled={action.isPending}
            isLoading={action.pendingIntent === "reject"}
            onClick={() =>
              action.run(makeMethodId, "reject", { notes: notes.trim() })
            }
          >
            <Trans>Reject v{state.versionLabel}</Trans>
          </Button>
        </div>
      </div>
    );

  return (
    <div className="flex w-full flex-col gap-3 border-t border-border pt-3">
      {canApprove && <JobImpactNote state={state} />}
      <div className="flex w-full flex-wrap items-center justify-end gap-2">
        {canApprove && (
          <Button
            variant="destructive"
            className="sm:mr-auto"
            isDisabled={action.isPending}
            onClick={() => setRejecting(true)}
          >
            <Trans>Reject</Trans>
          </Button>
        )}
        {canWithdraw && (
          <Button
            variant="secondary"
            isDisabled={action.isPending}
            isLoading={action.pendingIntent === "withdraw"}
            onClick={() => action.run(makeMethodId, "withdraw")}
          >
            <Trans>Withdraw</Trans>
          </Button>
        )}
        {canApprove && (
          <Button
            isDisabled={action.isPending}
            isLoading={action.pendingIntent === "approve"}
            onClick={() => action.run(makeMethodId, "approve")}
          >
            <Trans>Approve and release v{state.versionLabel}</Trans>
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * What a release does to the open jobs made from the item's Active version:
 * a Patch moves the ones without their own edits to it at once; a Minor or
 * Major change leaves them on the version they run until someone rolls it out.
 */
export function JobImpactNote({
  state
}: {
  state: Pick<MethodReleaseState, "jobImpact" | "changeSize" | "versionLabel">;
}) {
  const impact = state.jobImpact;
  if (!impact) return null;
  const jobs = impact.openJobs;
  const from = impact.fromVersionLabel ? `v${impact.fromVersionLabel}` : "";
  const to = `v${state.versionLabel}`;
  return (
    <p className="flex items-start gap-2 rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground text-pretty">
      <LuFactory className="mt-px size-3.5 shrink-0" />
      <span>
        {jobs === 0 ? (
          <Trans>No open jobs run {from}, so no job changes.</Trans>
        ) : state.changeSize === "Patch" ? (
          <Plural
            value={jobs}
            one={`# open job runs ${from}. Without its own edits it moves to ${to} when this is released; with them it waits for review.`}
            other={`# open jobs run ${from}. Those without their own edits move to ${to} when this is released; the rest wait for review.`}
          />
        ) : (
          <Plural
            value={jobs}
            one={`# open job runs ${from} and keeps it. Roll ${to} out to it from the version menu.`}
            other={`# open jobs run ${from} and keep it. Roll ${to} out to them from the version menu.`}
          />
        )}
      </span>
    </p>
  );
}

/**
 * Over a Draft that waits on release approval: the editor is read only, so
 * the approver approves exactly what they saw. Its author can withdraw.
 */
export function ReleaseLockBar({
  makeMethodId,
  state
}: {
  makeMethodId: string;
  state: MethodReleaseState;
}) {
  const userId = useUser().id;
  const [people] = usePeople();
  const action = useReleaseAction();
  const request = state.request;
  if (!request) return null;
  const isAuthor = request.requestedBy === userId;
  const canWithdraw =
    isAuthor || state.approval.canApprove || !state.approval.required;
  const who =
    people.find((p) => p.id === request.requestedBy)?.name ??
    request.requestedByName ??
    null;
  return (
    <span className="flex flex-wrap items-center gap-x-2">
      {!state.approval.required ? (
        <Trans>
          v{state.versionLabel} waits on a release request, but no approval rule
          covers this item any more. Withdraw it to edit the version.
        </Trans>
      ) : isAuthor ? (
        <Trans>
          You asked to release v{state.versionLabel}. It is read only until an
          approver decides.
        </Trans>
      ) : who ? (
        <Trans>
          {who} asked to release v{state.versionLabel}. It is read only until an
          approver decides.
        </Trans>
      ) : (
        <Trans>
          v{state.versionLabel} is waiting for release approval. It is read only
          until an approver decides.
        </Trans>
      )}
      {canWithdraw && (
        <Button
          variant="link"
          size="sm"
          className="h-auto p-0"
          isDisabled={action.isPending}
          isLoading={action.isPending}
          onClick={() => action.run(makeMethodId, "withdraw")}
        >
          <Trans>Withdraw</Trans>
        </Button>
      )}
    </span>
  );
}
