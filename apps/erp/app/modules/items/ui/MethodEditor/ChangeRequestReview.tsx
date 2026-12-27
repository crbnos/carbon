// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { methodChangeRequestStatus } from "@carbon/database/lifecycle";
import { ValidatedForm } from "@carbon/form";
import { useLoaderQuery, useRevalidator } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  ChoiceCardGroup,
  type ChoiceCardOption,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  Spinner,
  cn,
  toast
} from "@carbon/react";
import { formatRelativeTime } from "@carbon/utils/date";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState
} from "react";
import { LuMonitorPlay } from "react-icons/lu";
import { Link } from "react-router";
import type { StoreApi } from "zustand";
import { EmployeeAvatar } from "~/components";
import { Hidden, Submit, TextArea } from "~/components/Form";
import { useUser } from "~/hooks";
import {
  type MethodChange,
  type MethodRoot,
  methodChangeDecisionValidator
} from "~/modules/items/items.models";
import {
  type MethodCommitPreview,
  type MethodRowEntity,
  type RequestConflict,
  requestConflictKey
} from "~/modules/items/items.utils";
import { path } from "~/utils/path";
import { postMethodJson, useApproveRequests } from "./change-requests";
import { changeSizeOfChangeset } from "./change-size";
import { ChangeRequestStatus } from "./ChangeRequestStatus";
import { ChangeSizeBadge } from "./ChangeSizeBadge";
import {
  ChangeStoryView,
  type RowSelection,
  usePlaceText,
  useValueText,
  useReviewLabels
} from "./ChangeStory";
import { ChangesAndFlow } from "./MethodFlow";
import {
  fieldSpec,
  placeOfRow,
  type ReviewContext,
  type ReviewRow,
  reviewContext,
  reviewGroups,
  reviewValue,
  rowNameOf
} from "./review-diff";
import { ShopFloorPreview } from "./ShopFloorPreview";
import {
  MethodEditorStoreProvider,
  useMethodEditor,
  useMethodEditorStore
} from "./state/hooks";
import { buildModel, type RowKey, rowKey } from "./state/model";
import { fetchWaitingHead } from "./state/reload";
import type { MethodEditorState } from "./state/store";

type RequestRow = Database["public"]["Tables"]["methodChangeRequest"]["Row"];

/** One request as `getMethodChangeRequest` reads it. */
export type ChangeRequestDetail = Omit<RequestRow, "changes" | "conflicts"> & {
  changes: { changes: MethodChange[]; baseValues: Record<string, unknown> };
  conflicts: RequestConflict[] | null;
  createdByName: string | null;
  decidedByName: string | null;
  approvalRequestId: string | null;
  canApprove: boolean;
  /** Its author, or anyone who may once no rule covers it: no approver can then decide. */
  canWithdraw: boolean;
};

/**
 * One request, as its changes would land on the method it names: the server's
 * dry run, row by row, and the operator's screen. An approver approves it,
 * some of its rows, or rejects it.
 */
/**
 * Where a review renders: its own drawer (a link or notification opens it),
 * or inline under its row in the requests queue.
 */
const ReviewFrame = createContext<"drawer" | "inline">("drawer");

function FrameBody({
  className,
  children
}: {
  className?: string;
  children: ReactNode;
}) {
  return useContext(ReviewFrame) === "inline" ? (
    <div className={cn("flex w-full flex-col items-start", className)}>
      {children}
    </div>
  ) : (
    <DrawerBody className={className}>{children}</DrawerBody>
  );
}

function FrameFooter({ children }: { children: ReactNode }) {
  return useContext(ReviewFrame) === "inline" ? (
    <div className="flex w-full flex-col gap-2 border-t border-border pt-3">
      {children}
    </div>
  ) : (
    <DrawerFooter className="sm:flex-col sm:space-x-0">{children}</DrawerFooter>
  );
}

/** One request's review under its row in the queue; `onDone` runs after a decision. */
export function ChangeRequestInline({
  requestId,
  onDone
}: {
  requestId: string;
  onDone: () => void;
}) {
  return (
    <ReviewFrame.Provider value="inline">
      <div className="flex w-full flex-col gap-4">
        <RequestLoader requestId={requestId} onClose={onDone} />
      </div>
    </ReviewFrame.Provider>
  );
}

export function ChangeRequestReview({
  requestId,
  onClose
}: {
  requestId: string | null;
  onClose: () => void;
}) {
  return (
    <Drawer
      open={requestId !== null}
      onOpenChange={(open) => !open && onClose()}
    >
      <DrawerContent size="full">
        {requestId && <RequestLoader requestId={requestId} onClose={onClose} />}
      </DrawerContent>
    </Drawer>
  );
}

const requestRoot = (request: ChangeRequestDetail): MethodRoot | null =>
  request.jobMakeMethodId
    ? { type: "job", id: request.jobMakeMethodId }
    : request.makeMethodId
      ? { type: "make", id: request.makeMethodId }
      : null;

/**
 * The method a request changes, with each correction's own rows on an item's
 * method: a request may change them. One that builds on its author's earlier
 * requests is shown with those in place. Null when it cannot be read.
 */
function useRequestHead(root: MethodRoot | null, requestId: string) {
  const { data, isPending } = useQuery({
    queryKey: ["methodChangeRequestHead", root?.type, root?.id, requestId],
    enabled: root !== null,
    // Read again on each open: an approval before this one moved the method.
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: () => fetchWaitingHead(root!, requestId)
  });
  return { head: data ?? null, isPending };
}

function RequestLoader({
  requestId,
  onClose
}: {
  requestId: string;
  onClose: () => void;
}) {
  // The page's store: a decision reloads it. The review edits only its own copy.
  const editor = useMethodEditorStore();
  const request = useLoaderQuery<ChangeRequestDetail>(
    path.to.api.methodChangeRequest(requestId),
    { refetchOnMount: "always" }
  );
  const root = request.data ? requestRoot(request.data) : null;
  const { head, isPending } = useRequestHead(root, requestId);

  if (request.isPending || (root && isPending)) {
    return (
      <FrameBody>
        <Spinner className="m-4 size-4" />
      </FrameBody>
    );
  }
  if (request.error || !request.data) {
    return (
      <FrameBody>
        <p className="text-sm text-red-600 dark:text-red-400">
          <Trans>The request could not be read</Trans>
        </p>
      </FrameBody>
    );
  }
  const data = request.data;
  if (!root) return <RequestWithoutVersion request={data} onClose={onClose} />;
  if (!head) {
    return (
      <FrameBody>
        <p className="text-sm text-muted-foreground">
          <Trans>The method could not be read</Trans>
        </p>
      </FrameBody>
    );
  }
  return (
    <MethodEditorStoreProvider
      key={`${data.id}:${data.submittedAt}`}
      root={root}
      head={head}
      draft={{
        baseRevision: data.baseRevision,
        changes: data.changes.changes,
        baseValues: data.changes.baseValues
      }}
      persist={false}
    >
      <RequestBody request={data} editor={editor} onClose={onClose} />
    </MethodEditorStoreProvider>
  );
}

/** Row keys as the server picks them: an operation's row also names its work instruction. */
const requestRowKeys = (keys: ReadonlySet<string>) =>
  [...keys].flatMap((key) =>
    key.startsWith("operation:")
      ? [key, `workInstruction:${key.slice("operation:".length)}`]
      : [key]
  );

/** The rows an approver ticked to approve alone; none when they cannot decide. */
function useTickedRows(canDecide: boolean) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const selection: RowSelection | undefined = canDecide
    ? {
        keys: ticked,
        onToggle: (key) =>
          setTicked((current) => {
            const next = new Set(current);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          })
      }
    : undefined;
  return { ticked, selection };
}

/** The approver's pick for each conflict: they have the final say on what changed under the request. */
function useConflictPicks(conflicts: readonly RequestConflict[]) {
  const [picks, setPicks] = useState<Record<string, Resolution>>({});
  const resolutions: Record<string, Resolution> | undefined =
    conflicts.length === 0
      ? undefined
      : Object.fromEntries(
          conflicts.map((c) => [
            requestConflictKey(c),
            // A removed row's change cannot land: it is dropped.
            c.field ? picks[requestConflictKey(c)] : "current"
          ])
        );
  const unpicked = conflicts.filter(
    (c) => c.field && !picks[requestConflictKey(c)]
  ).length;
  const onPick = (key: string, pick: Resolution) =>
    setPicks((current) => ({ ...current, [key]: pick }));
  return { picks, onPick, resolutions, unpicked };
}

type ConflictPicks = ReturnType<typeof useConflictPicks>;
type ApproveRequests = ReturnType<typeof useApproveRequests>;

const resubmitPath = (root: MethodRoot, requestId: string) =>
  `${path.to.method(root.type, root.id)}?${new URLSearchParams({ edit: requestId })}`;

const canDecideOn = (request: ChangeRequestDetail) =>
  request.canApprove &&
  methodChangeRequestStatus.next(request.status).includes("Approved");

const NOT_WAITING: RequestPreview["waitsFor"] = [];

/** The dry run of the request and its rows as the review tells them. */
function useRequestChanges(request: ChangeRequestDetail, pending: boolean) {
  const labels = useReviewLabels(useMethodEditor((s) => s.labels));
  const model = useMethodEditor((s) => s.model);
  const preview = useRequestPreview(request, pending);
  const data = preview.data;
  const ctx = reviewContext(model, labels, data?.diff);
  const valueText = useValueText();
  const groups = data
    ? reviewGroups(ctx, data.diff, data.refusals, valueText)
    : [];
  const changedOperations: ReadonlySet<RowKey> = new Set(
    groups.flatMap((g) => (g.operation ? [g.operation] : []))
  );
  return {
    preview,
    groups,
    changedOperations,
    conflicts: data?.requestConflicts ?? [],
    waitsFor: data?.waitsFor ?? NOT_WAITING
  };
}

function RequestBody({
  request,
  editor,
  onClose
}: {
  request: ChangeRequestDetail;
  editor: StoreApi<MethodEditorState>;
  onClose: () => void;
}) {
  const root = useMethodEditor((s) => s.root);
  // A decided request's changes are history: a dry run on today's method says nothing.
  const pending = methodChangeRequestStatus.is("authorOwns", request.status);
  const { preview, groups, changedOperations, conflicts, waitsFor } =
    useRequestChanges(request, pending);
  const awaitsApprover = methodChangeRequestStatus
    .next(request.status)
    .includes("Approved");
  const canDecide = canDecideOn(request);
  const { ticked, selection } = useTickedRows(canDecide);
  const [previewOpen, setPreviewOpen] = useState(false);
  const picking = useConflictPicks(conflicts);
  const approve = useApproveRequests(editor, onClose);
  const actions = useRequestActions(request, onClose);

  return (
    <>
      <RequestHeader request={request} />
      <FrameBody className="gap-6">
        <DecisionNotes request={request} />
        <ReturnedConflicts conflicts={request.conflicts} />
        {pending ? (
          <PreviewGate isPending={preview.isPending} error={preview.error}>
            {awaitsApprover && <WaitsFor requests={waitsFor} />}
            {/* Back with its author, the conflicts above say why. */}
            {conflicts.length > 0 && awaitsApprover && (
              <PreviewConflicts
                conflicts={conflicts}
                canDecide={canDecide}
                picking={picking}
              />
            )}
            <div>
              <Button
                variant="secondary"
                leftIcon={<LuMonitorPlay />}
                onClick={() => setPreviewOpen(true)}
              >
                <Trans>Preview on the shop floor</Trans>
              </Button>
            </div>
            <ChangesAndFlow>
              <ChangeStoryView
                groups={groups}
                rootType={root.type}
                selection={selection}
              />
            </ChangesAndFlow>
          </PreviewGate>
        ) : (
          <p className="text-sm text-muted-foreground">
            <Plural
              value={request.changes.changes.length}
              one="This request is decided. It held # change."
              other="This request is decided. It held # changes."
            />
          </p>
        )}
        <ShopFloorPreview
          open={previewOpen}
          onOpenChange={setPreviewOpen}
          changed={changedOperations}
        />
      </FrameBody>
      <RequestFooter
        request={request}
        root={root}
        canDecide={canDecide}
        approve={approve}
        actions={actions}
        isChecked={!!preview.data && waitsFor.length === 0}
        hasConflicts={conflicts.length > 0}
        ticked={ticked}
        picking={picking}
      />
    </>
  );
}

/** The author's earlier requests this one builds on: it cannot be approved before them. */
function WaitsFor({ requests }: { requests: RequestPreview["waitsFor"] }) {
  if (requests.length === 0) return null;
  const names = requests.map((r) => r.readableId).join(", ");
  return (
    <Alert>
      <AlertTitle>
        <Trans>Approve {names} first</Trans>
      </AlertTitle>
      <AlertDescription>
        <Trans>
          This request builds on it, so the changes below are shown with it in
          place. "Approve all" takes them in order.
        </Trans>
      </AlertDescription>
    </Alert>
  );
}

/** The conflicts that sent the request back to its author. */
function ReturnedConflicts({
  conflicts
}: {
  conflicts: ChangeRequestDetail["conflicts"];
}) {
  if (!conflicts || conflicts.length === 0) return null;
  return (
    <RequestConflicts
      conflicts={conflicts}
      title={<Trans>The version changed under this request</Trans>}
    />
  );
}

/** The author's buttons, or the approver's: an approver's own request shows the approver's. */
function RequestFooter({
  request,
  root,
  canDecide,
  approve,
  actions,
  isChecked,
  hasConflicts,
  ticked,
  picking
}: {
  request: ChangeRequestDetail;
  root: MethodRoot;
  canDecide: boolean;
  approve: ApproveRequests;
  actions: RequestActions;
  /** The dry run answered, and no earlier request must be approved first: else nothing is approved. */
  isChecked: boolean;
  hasConflicts: boolean;
  ticked: ReadonlySet<string>;
  picking: ConflictPicks;
}) {
  const [rejecting, setRejecting] = useState(false);
  const { reject, withdraw, canWithdraw, canResubmit } = actions;
  if (!canDecide) {
    if (!canWithdraw && !canResubmit) return null;
    return (
      <AuthorFooter
        withdraw={withdraw}
        canWithdraw={canWithdraw}
        resubmitTo={canResubmit ? resubmitPath(root, request.id) : null}
      />
    );
  }
  const busy = approve.isPending || reject.isPending || withdraw.isPending;
  return (
    <FrameFooter>
      {rejecting ? (
        <RejectForm
          request={request}
          reject={reject}
          isDisabled={busy}
          onBack={() => setRejecting(false)}
        />
      ) : (
        <DecideButtons
          requestId={request.id}
          approve={approve}
          withdraw={withdraw}
          canWithdraw={canWithdraw}
          busy={busy}
          isChecked={isChecked}
          hasConflicts={hasConflicts}
          ticked={ticked}
          picking={picking}
          onReject={() => setRejecting(true)}
        />
      )}
    </FrameFooter>
  );
}

/** The dry run's answer, once it has one: until then that it runs, or why it failed. */
function PreviewGate({
  isPending,
  error,
  children
}: {
  isPending: boolean;
  error: Error | null;
  children: ReactNode;
}) {
  if (isPending)
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner className="size-4" />
        <Trans>Checking the changes…</Trans>
      </div>
    );
  if (error)
    return (
      <Alert variant="destructive">
        <AlertTitle>
          <Trans>The changes could not be checked</Trans>
        </AlertTitle>
        <AlertDescription>{error.message}</AlertDescription>
      </Alert>
    );
  return <>{children}</>;
}

/** What the dry run found changed under the request; an approver picks what to keep. */
function PreviewConflicts({
  conflicts,
  canDecide,
  picking
}: {
  conflicts: readonly RequestConflict[];
  canDecide: boolean;
  picking: ConflictPicks;
}) {
  return (
    <RequestConflicts
      conflicts={conflicts}
      title={
        canDecide ? (
          <Trans>
            This version changed under the request. Choose what to keep, then
            approve.
          </Trans>
        ) : (
          <Trans>
            This version changed under the request. The approver chooses what to
            keep.
          </Trans>
        )
      }
      choose={
        canDecide ? { picks: picking.picks, onPick: picking.onPick } : undefined
      }
    />
  );
}

/** An approver's buttons: reject, withdraw their own, send back, or approve all or the ticked rows. */
function DecideButtons({
  requestId,
  approve,
  withdraw,
  canWithdraw,
  busy,
  isChecked,
  hasConflicts,
  ticked,
  picking,
  onReject
}: {
  requestId: string;
  approve: ApproveRequests;
  withdraw: RequestActions["withdraw"];
  canWithdraw: boolean;
  busy: boolean;
  /** The dry run answered, and no earlier request must be approved first: else nothing is approved. */
  isChecked: boolean;
  hasConflicts: boolean;
  ticked: ReadonlySet<string>;
  picking: ConflictPicks;
  onReject: () => void;
}) {
  const { resolutions, unpicked } = picking;
  const tickedCount = ticked.size;
  const error = approve.error ?? withdraw.error;
  const blocked = busy || !isChecked;
  const sent = approve.isPending ? approve.variables : undefined;
  return (
    <div className="flex w-full flex-col gap-2">
      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error.message}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          variant="destructive"
          className="sm:mr-auto"
          isDisabled={busy}
          onClick={onReject}
        >
          <Trans>Reject</Trans>
        </Button>
        {canWithdraw && (
          <Button
            variant="secondary"
            isDisabled={busy}
            isLoading={withdraw.isPending}
            onClick={() => withdraw.mutate()}
          >
            <Trans>Withdraw</Trans>
          </Button>
        )}
        {hasConflicts && (
          <Button
            variant="secondary"
            isDisabled={blocked}
            isLoading={sent?.sendBack === true}
            onClick={() => approve.mutate({ ids: [requestId], sendBack: true })}
          >
            <Trans>Send back to author</Trans>
          </Button>
        )}
        <Button
          variant="secondary"
          isDisabled={tickedCount === 0 || blocked || unpicked > 0}
          isLoading={!!sent?.rows}
          onClick={() =>
            approve.mutate({
              ids: [requestId],
              rows: requestRowKeys(ticked),
              resolutions
            })
          }
        >
          <Trans>Approve ticked rows ({tickedCount})</Trans>
        </Button>
        <Button
          isDisabled={blocked || unpicked > 0}
          isLoading={approve.isPending && !sent?.rows && !sent?.sendBack}
          onClick={() => approve.mutate({ ids: [requestId], resolutions })}
        >
          <Trans>Approve</Trans>
        </Button>
      </div>
    </div>
  );
}

type Resolution = "current" | "request";

/**
 * What changed on the version under a request: each field or place, with the
 * value on the version now and the request's. With `choose`, the approver
 * picks which to keep; without, it is read only.
 */
function RequestConflicts({
  conflicts,
  title,
  choose
}: {
  conflicts: readonly RequestConflict[];
  title: ReactNode;
  choose?: {
    picks: Readonly<Record<string, Resolution>>;
    onPick: (key: string, pick: Resolution) => void;
  };
}) {
  const { t, i18n } = useLingui();
  const model = useMethodEditor((s) => s.model);
  const labels = useReviewLabels(useMethodEditor((s) => s.labels));
  const head = useMethodEditor((s) => s.head);
  const valueText = useValueText();
  const placeText = usePlaceText();
  const ctx: ReviewContext = reviewContext(model, labels);
  // The version as it is now, for where a moved row sits on it.
  const current = useMemo(() => buildModel(head, head.levels), [head]);
  return (
    <Alert variant="warning">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="flex w-full flex-col gap-3">
        {conflicts.map((conflict) => {
          const entity =
            conflict.entity === "workInstruction"
              ? "operation"
              : conflict.entity;
          const key = requestConflictKey(conflict);
          if (!conflict.field)
            return (
              <p key={key}>
                <Trans>
                  A row this request changes was removed from the version. Its
                  change is dropped.
                </Trans>
              </p>
            );
          const field = conflict.field;
          const row = rowKey(
            entity as MethodRowEntity,
            conflict.lineageId,
            conflict.correctionId
              ? rowKey("correction", conflict.correctionId)
              : null
          );
          const isPlace = field === "position";
          const spec = isPlace ? null : fieldSpec(entity, field);
          const show = (value: unknown) =>
            valueText(reviewValue(ctx, entity, field, value));
          const name = isPlace
            ? (rowNameOf(
                labels,
                entity as ReviewRow["entity"],
                model.rows.get(row)?.data ?? {}
              ) ?? t`A row`)
            : spec
              ? i18n._(spec.label)
              : t`A field`;
          const now = isPlace
            ? placeText(placeOfRow(current, head.labels, row))
            : show(conflict.theirs);
          const requested = isPlace
            ? placeText(placeOfRow(model, labels, row))
            : show(conflict.yours);
          if (!choose)
            return (
              <div key={key} className="grid gap-x-4 text-sm md:grid-cols-3">
                <span className="font-medium">{name}</span>
                <span>
                  <Trans>On the version now: {now}</Trans>
                </span>
                <span>
                  <Trans>In the request: {requested}</Trans>
                </span>
              </div>
            );
          const options: ChoiceCardOption<Resolution>[] = [
            {
              value: "current",
              title: isPlace
                ? t`Keep where it is now`
                : t`Keep the value on the version`,
              description: now
            },
            {
              value: "request",
              title: isPlace
                ? t`Move it as the request does`
                : t`Use the request's value`,
              description: requested
            }
          ];
          return (
            <div key={key} className="flex flex-col gap-1">
              <span className="text-sm font-medium">{name}</span>
              <ChoiceCardGroup<Resolution | "">
                value={choose.picks[key] ?? ""}
                onChange={(value) => value && choose.onPick(key, value)}
                options={options}
                direction="row"
              />
            </div>
          );
        })}
      </AlertDescription>
    </Alert>
  );
}

type RequestPreview = MethodCommitPreview & {
  requestConflicts: RequestConflict[];
  /** The author's earlier requests to approve first. */
  waitsFor: { id: string; readableId: string }[];
};

/** The server's dry run of approving the request onto its method. */
function useRequestPreview(request: ChangeRequestDetail, enabled: boolean) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  return useQuery({
    queryKey: ["methodChangeRequestPreview", request.id, request.submittedAt],
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const preview = await postMethodJson<RequestPreview>(
        path.to.api.methodChangeRequestAction(request.id, "preview"),
        {},
        t`The changes could not be checked`
      );
      store.getState().setPreview(preview);
      return preview;
    }
  });
}

/** Reject, withdraw and resubmit, as the request's status and its reader allow. */
function useRequestActions(request: ChangeRequestDetail, onClose: () => void) {
  const { t } = useLingui();
  const { revalidate } = useRevalidator();
  const isAuthor = useUser().id === request.createdBy;
  const next = methodChangeRequestStatus.next(request.status);
  // No cache to update: `revalidate` moves the route's open count, the queue
  // reads its list again when that moves, and a review reads on each mount.
  // react-doctor-disable-next-line react-doctor/query-mutation-missing-invalidation
  const reject = useMutation({
    mutationFn: (notes: string | undefined) =>
      postMethodJson(
        path.to.api.methodChangeRequestAction(request.id, "reject"),
        { notes },
        t`The request was not rejected`
      ),
    onSuccess: () => {
      toast.success(t`Request rejected`);
      void revalidate();
      onClose();
    }
  });
  // The same refresh as `reject`.
  // react-doctor-disable-next-line react-doctor/query-mutation-missing-invalidation
  const withdraw = useMutation({
    mutationFn: () =>
      postMethodJson(
        path.to.api.methodChangeRequestAction(request.id, "withdraw"),
        {},
        t`The request was not withdrawn`
      ),
    onSuccess: () => {
      toast.success(t`Request withdrawn`);
      void revalidate();
      onClose();
    }
  });
  return {
    reject,
    withdraw,
    canWithdraw: request.canWithdraw && next.includes("Withdrawn"),
    canResubmit: isAuthor && next.includes("Open")
  };
}

type RequestActions = ReturnType<typeof useRequestActions>;

function RequestHeader({ request }: { request: ChangeRequestDetail }) {
  // Inline, the queue's row is the header.
  if (useContext(ReviewFrame) === "inline") return null;
  return (
    <DrawerHeader>
      <DrawerTitle className="flex items-center gap-2">
        <span className="whitespace-nowrap">{request.readableId}</span>
        <ChangeRequestStatus status={request.status} />
        <ChangeSizeBadge
          size={changeSizeOfChangeset(request.changes.changes)}
        />
      </DrawerTitle>
      <DrawerDescription className="flex flex-wrap items-center gap-2">
        <EmployeeAvatar employeeId={request.createdBy} size="xs" />
        <span>{formatRelativeTime(request.submittedAt)}</span>
        <span className="min-w-0 basis-full text-foreground">
          {request.message}
        </span>
      </DrawerDescription>
    </DrawerHeader>
  );
}

function DecisionNotes({ request }: { request: ChangeRequestDetail }) {
  if (!request.decisionNotes) return null;
  return (
    <Alert variant={request.status === "Rejected" ? "destructive" : "default"}>
      <AlertTitle>
        {request.decidedByName ? (
          <Trans>Notes from {request.decidedByName}</Trans>
        ) : (
          <Trans>Notes</Trans>
        )}
      </AlertTitle>
      <AlertDescription>{request.decisionNotes}</AlertDescription>
    </Alert>
  );
}

function RejectForm({
  request,
  reject,
  isDisabled,
  onBack,
  children
}: {
  request: ChangeRequestDetail;
  reject: RequestActions["reject"];
  isDisabled: boolean;
  onBack?: () => void;
  /** More buttons, before Reject. */
  children?: ReactNode;
}) {
  const { t } = useLingui();
  return (
    <ValidatedForm
      validator={methodChangeDecisionValidator}
      className="flex w-full flex-col gap-3"
      onSubmit={async (values, event) => {
        event.preventDefault();
        try {
          await reject.mutateAsync(values.notes || undefined);
        } catch {
          // Shown below from `reject.error`.
        }
      }}
    >
      <Hidden name="requestId" value={request.id} />
      <TextArea
        name="notes"
        label={t`Why you reject it`}
        placeholder={t`The author reads this`}
      />
      {reject.error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {reject.error.message}
        </p>
      )}
      <div className="flex justify-end gap-2">
        {onBack && (
          <Button variant="secondary" type="button" onClick={onBack}>
            <Trans>Back</Trans>
          </Button>
        )}
        {children}
        <Submit variant="destructive" isDisabled={isDisabled}>
          <Trans>Reject {request.readableId}</Trans>
        </Submit>
      </div>
    </ValidatedForm>
  );
}

function AuthorFooter({
  withdraw,
  canWithdraw,
  resubmitTo
}: {
  withdraw: RequestActions["withdraw"];
  canWithdraw: boolean;
  resubmitTo: string | null;
}) {
  return (
    <FrameFooter>
      {withdraw.error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {withdraw.error.message}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {canWithdraw && (
          <Button
            variant="secondary"
            isDisabled={withdraw.isPending}
            isLoading={withdraw.isPending}
            onClick={() => withdraw.mutate()}
          >
            <Trans>Withdraw</Trans>
          </Button>
        )}
        {resubmitTo && (
          <Button asChild>
            <Link to={resubmitTo}>
              <Trans>Edit and resubmit</Trans>
            </Link>
          </Button>
        )}
      </div>
    </FrameFooter>
  );
}

/**
 * A request whose version was deleted: nothing to merge into, so no preview
 * and no Approve. An approver still rejects it, and its author withdraws it.
 */
function RequestWithoutVersion({
  request,
  onClose
}: {
  request: ChangeRequestDetail;
  onClose: () => void;
}) {
  const { reject, withdraw, canWithdraw } = useRequestActions(request, onClose);
  const canReject =
    request.canApprove &&
    methodChangeRequestStatus.next(request.status).includes("Rejected");
  return (
    <>
      <RequestHeader request={request} />
      <FrameBody className="gap-6">
        <DecisionNotes request={request} />
        <Alert variant="warning">
          <AlertTitle>
            <Trans>The version this request names was deleted</Trans>
          </AlertTitle>
          <AlertDescription>
            <Plural
              value={request.changes.changes.length}
              one="Its # change cannot be shown or merged."
              other="Its # changes cannot be shown or merged."
            />
          </AlertDescription>
        </Alert>
      </FrameBody>
      {canReject ? (
        <FrameFooter>
          <RejectForm
            request={request}
            reject={reject}
            isDisabled={reject.isPending || withdraw.isPending}
          >
            {canWithdraw && (
              <Button
                variant="secondary"
                type="button"
                isDisabled={reject.isPending || withdraw.isPending}
                isLoading={withdraw.isPending}
                onClick={() => withdraw.mutate()}
              >
                <Trans>Withdraw</Trans>
              </Button>
            )}
          </RejectForm>
        </FrameFooter>
      ) : canWithdraw ? (
        <AuthorFooter
          withdraw={withdraw}
          canWithdraw={canWithdraw}
          resubmitTo={null}
        />
      ) : null}
    </>
  );
}
