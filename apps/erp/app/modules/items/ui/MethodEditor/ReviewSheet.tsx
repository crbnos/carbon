// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import { useRevalidator } from "@carbon/query";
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
  toast
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { formatRelativeTime } from "@carbon/utils/date";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery } from "@tanstack/react-query";
import { nanoid } from "nanoid";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { LuTriangleAlert } from "react-icons/lu";
import { Submit, TextArea } from "~/components/Form";
import {
  type MethodRoot,
  methodCommitMessageValidator
} from "~/modules/items/items.models";
import {
  changeSizeOf,
  METHOD_ROW_ENTITIES,
  type MethodChangeSize,
  type MethodCommitPreview,
  type MethodConflict,
  type MethodConflictValues,
  type MethodLabels,
  type MethodRowEntity
} from "~/modules/items/items.utils";
import { usePeople } from "~/stores";
import { path } from "~/utils/path";
import { postMethodJson } from "./change-requests";
import { changeStory, storyChangeCount } from "./change-story";
import { ChangeSizeBadge } from "./ChangeSizeBadge";
import {
  ChangeStoryView,
  type StoryMode,
  usePlaceText,
  useReviewLabels,
  useValueText
} from "./ChangeStory";
import { ChangesAndFlow } from "./MethodFlow";
import { useMethodWarnings } from "./MethodWarnings";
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
import {
  useChangeCounts,
  useMethodEditor,
  useMethodEditorStore
} from "./state/hooks";
import {
  buildModel,
  type MethodModel,
  rowKey,
  rowValues,
  totalChanges
} from "./state/model";
import { fetchHead } from "./state/reload";

/**
 * The one place the editor's changes are saved: the server's dry run of them,
 * by operation and field, its refusals beside their rows, a choice for each
 * field someone else also changed, and the commit.
 */
export function ReviewSheet({
  open,
  onOpenChange,
  approval,
  firstVersion = false
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** When a rule covers the method: changes go to an approver. */
  approval?: MethodApproval;
  /** No version is Active: the Draft becomes the first, with nothing to size it by. */
  firstVersion?: boolean;
}) {
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent size="full">
        <ReviewBody
          approval={approval}
          firstVersion={firstVersion}
          onClose={() => onOpenChange(false)}
        />
      </DrawerContent>
    </Drawer>
  );
}

type ErrorBody = { error?: { message?: string } } | null;

const NO_APPROVAL: MethodApproval = {
  required: false,
  canApprove: false,
  openCount: 0
};

const messageOf = (body: unknown) => (body as ErrorBody)?.error?.message;

/** A 409 from saves made after the base that change none of the same fields. */
const isOnlyNewer = (body: unknown) => {
  const details = (body as { error?: { details?: { conflicts?: unknown } } })
    ?.error?.details;
  return Array.isArray(details?.conflicts) && details.conflicts.length === 0;
};

const isRowEntity = (entity: string): entity is MethodRowEntity =>
  (METHOD_ROW_ENTITIES as readonly string[]).includes(entity);

/**
 * The server's dry run of the changes, once per open and again after a
 * rebase (the key holds the base revision). Its refusals go to the store, so
 * the rows show them after the sheet closes.
 */
export function useCommitPreview(enabled: boolean, proposal = false) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const root = useMethodEditor((s) => s.root);
  const baseRevision = useMethodEditor((s) => s.baseRevision);
  // The sheet's body mounts on each open: a new key, one dry run.
  const [opened] = useState(nanoid);
  // A dry run: the POST carries the changes in its body and writes nothing.
  // react-doctor-disable-next-line react-doctor/query-no-usequery-for-mutation
  return useQuery({
    queryKey: [
      "methodCommitPreview",
      root.type,
      root.id,
      opened,
      baseRevision,
      proposal
    ],
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async ({ signal }) => {
      const { baseRevision, changes } = store.getState().changeset();
      const response = await fetch(
        path.to.api.methodCommitPreview(root.type, root.id),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ baseRevision, changes, proposal }),
          signal
        }
      );
      if (!response.ok) {
        // A refusal carries the server's own message: show it, not the fallback.
        const refusal: unknown = await response.json().catch(() => null);
        throw new Error(
          messageOf(refusal) ?? t`Your changes could not be checked`
        );
      }
      const preview = (await response
        .json()
        .catch(() => null)) as MethodCommitPreview;
      store.getState().setPreview(preview);
      return preview;
    }
  });
}

/**
 * Commits the changes. One `Idempotency-Key` per attempt: a retry of the same
 * changes on the same base reuses it, so a commit whose answer was lost is not
 * made twice.
 */
function useMethodCommit({
  onRejected,
  onSaved
}: {
  onRejected: () => void;
  onSaved: () => void;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const { revalidate } = useRevalidator();
  const attempt = useRef<{
    version: number;
    baseRevision: number;
    key: string;
  } | null>(null);
  const send = async (message: string) => {
    const { root, version } = store.getState();
    const { baseRevision, changes } = store.getState().changeset();
    if (
      attempt.current?.version !== version ||
      attempt.current.baseRevision !== baseRevision
    )
      attempt.current = { version, baseRevision, key: nanoid() };
    return fetch(path.to.api.methodCommits(root.type, root.id), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": attempt.current.key
      },
      body: JSON.stringify({ baseRevision, message, changes })
    });
  };
  return useMutation({
    mutationFn: async (message: string) => {
      // No draft save may land after the commit removes the draft.
      await store.getState().hold();
      const { root } = store.getState();
      let response = await send(message);
      // Someone saved first, and none of their fields are ours: build on
      // their save and send again. A real conflict stays for the review.
      if (response.status === 409) {
        const body: unknown = await response
          .clone()
          .json()
          .catch(() => null);
        const head = isOnlyNewer(body) ? await fetchHead(root) : null;
        if (head) {
          store.getState().rebase(head);
          await store.getState().hold();
          response = await send(message);
        }
      }
      if (!response.ok) {
        const body: unknown = await response.json().catch(() => null);
        // A newer commit or a refused change: the dry run shows which.
        if (response.status === 409 || response.status === 422) onRejected();
        throw new Error(messageOf(body) ?? t`The method was not saved`);
      }
      const head = await fetchHead(root);
      if (!head)
        throw new Error(
          t`The method was saved, but could not be read again. Reload the page.`
        );
      store.getState().committed(head);
      attempt.current = null;
    },
    onSuccess: () => {
      toast.success(t`Method saved`);
      void revalidate();
      onSaved();
    },
    // The changes stay: put them back in the draft.
    onError: () => void store.getState().flush()
  });
}

/**
 * What the route knows about the approval a job method's changes need. An
 * item's method has none: its Draft saves directly, and the rule gates Make
 * Active instead (a release request).
 */
export type MethodApproval = {
  /** A rule covers the method: a save becomes a change request. */
  required: boolean;
  /** The user approves this method's changes; their own save merges at once. */
  canApprove: boolean;
  /** Requests waiting on an approver or their author. */
  openCount: number;
  /** The returned request the author is editing (`?edit=`). */
  resubmit?: { requestId: string; readableId: string };
};

type SubmitResult = {
  approval:
    | {
        outcome: "approved" | "partial";
        revision: number;
      }
    | { outcome: "conflict"; conflicts: unknown[] }
    | null;
} | null;

/**
 * Sends a job method's changes to an approver: a new request, the author's
 * resubmit of a returned one, or an approver's own change that merges at
 * once. One idempotency key per open of the sheet, so a submit whose answer
 * was lost opens no second request. The editor's changes then leave the
 * draft: they live on the request.
 */
function useMethodRequest({
  approval,
  onSaved
}: {
  approval: MethodApproval;
  onSaved: () => void;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const { revalidate } = useRevalidator();
  const [idempotencyKey] = useState(nanoid);
  return useMutation({
    mutationFn: async (
      message: string
    ): Promise<"submitted" | "saved" | "returned"> => {
      await store.getState().hold();
      const { root } = store.getState();
      const { baseRevision, changes, baseValues } = store
        .getState()
        .changeset();
      const fallback = t`The change was not sent`;

      let outcome: "submitted" | "saved" | "returned" = "submitted";
      if (approval.resubmit) {
        await postMethodJson(
          path.to.api.methodChangeRequestAction(
            approval.resubmit.requestId,
            "resubmit"
          ),
          { baseRevision, changes, baseValues, message },
          fallback
        );
      } else {
        const result = await postMethodJson<SubmitResult>(
          path.to.api.methodChangeRequests(root.type, root.id),
          {
            baseRevision,
            changes,
            baseValues,
            message,
            idempotencyKey,
            approve: approval.canApprove ? {} : undefined
          },
          fallback
        );
        if (result?.approval?.outcome === "conflict") outcome = "returned";
        else if (result?.approval) outcome = "saved";
      }

      // The changes are on the request now: never send them again as a draft.
      const head = await fetchHead(root);
      if (head) store.getState().committed(head);
      else store.getState().discard();
      return outcome;
    },
    onSuccess: (outcome) => {
      if (outcome === "saved") toast.success(t`Method saved`);
      else if (outcome === "returned")
        toast.warning(
          t`The version changed under your change. It is a request now, returned to you with the conflicts.`
        );
      else toast.success(t`Submitted for approval`);
      void revalidate();
      onSaved();
    },
    onError: () => void store.getState().flush()
  });
}

/**
 * Whether the changes go to an approver, and what the button then does. A
 * returned request stays a request, even when no rule covers it now: the
 * server then refuses the resubmit and says to withdraw it. An item's method
 * always saves: its rule gates Make Active, not each save.
 */
function sendModeOf(
  rootType: MethodRoot["type"],
  approval: MethodApproval | undefined
): { viaRequest: boolean; after: StoryMode } {
  const viaRequest =
    rootType !== "make" &&
    (approval?.required === true || approval?.resubmit !== undefined);
  if (!viaRequest) return { viaRequest, after: "save" };
  return {
    viaRequest,
    after: approval?.canApprove && !approval.resubmit ? "approve" : "submit"
  };
}

/**
 * Moves the editor's changes onto a newer save. When someone saved since this
 * draft began and nothing overlaps, it does so at once; the dry run then runs
 * again on the new base.
 */
function useRebase(preview: MethodCommitPreview | undefined) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const root = useMethodEditor((s) => s.root);
  const baseRevision = useMethodEditor((s) => s.baseRevision);
  const [caughtUp, setCaughtUp] = useState(false);
  // Reads the head and moves the editor's own store: it writes nothing a
  // cache holds, and the dry run's key holds the base revision it changes.
  // react-doctor-disable-next-line react-doctor/query-mutation-missing-invalidation
  const rebase = useMutation({
    mutationFn: async (keepTheirs?: readonly MethodConflict[]) => {
      const head = await fetchHead(root);
      if (!head) throw new Error(t`The newer method could not be read`);
      store.getState().rebase(head, keepTheirs);
    },
    // Only the catch-up sends no choices: a conflict's Continue sends a list.
    onMutate: (keepTheirs) => {
      if (keepTheirs === undefined) setCaughtUp(true);
    }
  });
  const head = preview?.head;
  const behind =
    !!preview && preview.head > baseRevision && preview.conflicts.length === 0;
  const { mutate: catchUp, isPending, isError } = rebase;
  useEffect(() => {
    if (!behind || isPending || isError) return;
    // Sets no state: it starts the read of the newer head, once per answer of the dry run.
    // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change
    catchUp(undefined);
  }, [behind, isPending, isError, head, catchUp]);
  return { rebase, moving: isPending || behind, caughtUp };
}

/** The dry run's rows as the review tells them, and how many changes that is. */
function useReviewedChanges(preview: MethodCommitPreview | undefined) {
  const labels = useReviewLabels(useMethodEditor((s) => s.labels));
  const model = useMethodEditor((s) => s.model);
  // The model changes in place: `version` renders the rows again when it does.
  useMethodEditor((s) => s.version);
  // The editor's own changes: operations go by the labels it shows ("Op 1b").
  const ctx = reviewContext(model, labels, preview?.diff, true);
  const valueText = useValueText();
  const groups = preview
    ? reviewGroups(ctx, preview.diff, preview.refusals, valueText)
    : [];
  // The changes the counts by kind show, so the title and button agree with
  // them; null until the dry run answers, or when it tells none.
  const told = preview ? storyChangeCount(changeStory(groups)) : 0;
  return { model, ctx, groups, shownCount: told > 0 ? told : null };
}

/** The save: a commit, or a request when the changes go to an approver. */
function useSend({
  approval,
  onRejected,
  onSaved
}: {
  approval: MethodApproval | undefined;
  onRejected: () => void;
  onSaved: () => void;
}) {
  const rootType = useMethodEditor((s) => s.root.type);
  const commit = useMethodCommit({ onRejected, onSaved });
  const request = useMethodRequest({
    approval: approval ?? NO_APPROVAL,
    onSaved
  });
  const { viaRequest, after } = sendModeOf(rootType, approval);
  return {
    after,
    error: (viaRequest ? request : commit).error,
    send: (message: string): Promise<unknown> =>
      viaRequest ? request.mutateAsync(message) : commit.mutateAsync(message)
  };
}

/** What the dry run says of the changes; nothing is ready before it answers. */
function previewFacts(preview: MethodCommitPreview | undefined) {
  const refused = preview?.refusals.length ?? 0;
  const conflicts = preview?.conflicts ?? [];
  return {
    refused,
    conflicts,
    // The size the commit records: the dry run's rows, as the server sizes them.
    size: preview ? changeSizeOf(preview.diff) : null,
    ready: !!preview && refused === 0 && conflicts.length === 0
  };
}

function ReviewBody({
  approval,
  firstVersion,
  onClose
}: {
  approval?: MethodApproval;
  firstVersion: boolean;
  onClose: () => void;
}) {
  const store = useMethodEditorStore();
  const root = useMethodEditor((s) => s.root);
  const counts = useChangeCounts();
  // Whether there is anything to save; the number shown is the dry run's.
  const count = totalChanges(counts);

  const preview = useCommitPreview(
    count > 0,
    root.type !== "make" && approval?.required === true
  );
  const sending = useSend({
    approval,
    onRejected: () => void preview.refetch(),
    onSaved: onClose
  });
  const data = preview.data;
  const { rebase, moving, caughtUp } = useRebase(data);
  const { model, ctx, groups, shownCount } = useReviewedChanges(data);
  const unapplied = model.extra.length;
  const { refused, conflicts, size, ready } = previewFacts(data);

  return (
    <>
      <ReviewHeader
        rootType={root.type}
        shownCount={shownCount}
        firstVersion={firstVersion}
        size={size}
      />
      <DrawerBody className="gap-6">
        <FlowWarningsNote />
        {unapplied > 0 && (
          <UnappliedAlert
            unapplied={unapplied}
            isDisabled={preview.isFetching}
            onDrop={() => {
              store.getState().dropUnapplied();
              if (count > 0) void preview.refetch();
            }}
          />
        )}
        <CheckedChanges
          hasChanges={count > 0}
          isPending={preview.isPending}
          error={preview.error}
        >
          <ReviewedChanges
            warning={data?.warning}
            caughtUp={caughtUp}
            conflicts={conflicts}
            ctx={ctx}
            rebase={rebase}
          />
          <ChangesAndFlow>
            <ChangeStoryView groups={groups} rootType={root.type} />
          </ChangesAndFlow>
        </CheckedChanges>
      </DrawerBody>
      <ReviewFooter
        onSend={sending.send}
        error={sending.error}
        refused={refused}
        hasConflicts={conflicts.length > 0}
        isDisabled={!ready || moving || count === 0}
        onClose={onClose}
      >
        <SubmitLabel
          resubmit={approval?.resubmit}
          after={sending.after}
          shownCount={shownCount}
        />
      </ReviewFooter>
    </>
  );
}

/** What stands above the changes: the server's warning, a catch-up, the conflicts to settle. */
function ReviewedChanges({
  warning,
  caughtUp,
  conflicts,
  ctx,
  rebase
}: {
  warning: MethodCommitPreview["warning"] | undefined;
  caughtUp: boolean;
  conflicts: MethodConflictValues[];
  ctx: ReviewContext;
  rebase: ReturnType<typeof useRebase>["rebase"];
}) {
  return (
    <>
      {warning && (
        <Alert variant="warning">
          <AlertDescription>{warning}</AlertDescription>
        </Alert>
      )}
      {caughtUp && conflicts.length === 0 && <CaughtUpNote />}
      {conflicts.length > 0 && (
        <Conflicts
          ctx={ctx}
          conflicts={conflicts}
          isRebasing={rebase.isPending}
          error={rebase.error?.message}
          onContinue={(keepTheirs) => rebase.mutate(keepTheirs)}
        />
      )}
    </>
  );
}

function ReviewHeader({
  rootType,
  shownCount,
  firstVersion,
  size
}: {
  rootType: MethodRoot["type"];
  shownCount: number | null;
  firstVersion: boolean;
  size: MethodChangeSize | null;
}) {
  return (
    <DrawerHeader>
      <DrawerTitle>
        {shownCount === null ? (
          <Trans>Review and save changes</Trans>
        ) : (
          <Trans>
            Review and save{" "}
            <Plural value={shownCount} one="# change" other="# changes" />
          </Trans>
        )}
      </DrawerTitle>
      <DrawerDescription>
        <SaveEffect rootType={rootType} />
      </DrawerDescription>
      <SizeNote firstVersion={firstVersion} size={size} />
    </DrawerHeader>
  );
}

function SaveEffect({ rootType }: { rootType: MethodRoot["type"] }) {
  if (rootType === "make")
    return (
      <Trans>
        Saving shares these changes with everyone. Jobs do not change until this
        version is released.
      </Trans>
    );
  return rootType === "quote" ? (
    <Trans>Saving changes the method of this quote.</Trans>
  ) : (
    <Trans>Saving changes the method of this job.</Trans>
  );
}

function SizeNote({
  firstVersion,
  size
}: {
  firstVersion: boolean;
  size: MethodChangeSize | null;
}) {
  if (firstVersion)
    return (
      // A div: the badge is a div, which a <p> may not hold.
      <div className="flex items-center gap-1.5 text-sm">
        <ChangeSizeBadge size="Major" firstVersion />
      </div>
    );
  if (!size) return null;
  return (
    <div className="flex items-center gap-1.5 text-sm">
      <Trans>
        This is a <ChangeSizeBadge size={size} /> change
      </Trans>
    </div>
  );
}

function UnappliedAlert({
  unapplied,
  isDisabled,
  onDrop
}: {
  unapplied: number;
  isDisabled: boolean;
  onDrop: () => void;
}) {
  return (
    <Alert variant="warning">
      <AlertTitle>
        <Plural
          value={unapplied}
          one="# change is to a row that was removed"
          other="# changes are to rows that were removed"
        />
      </AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">
        <Trans>
          Another commit removed these rows, so these changes cannot be saved.
        </Trans>
        <Button
          type="button"
          variant="secondary"
          isDisabled={isDisabled}
          onClick={onDrop}
        >
          <Trans>Drop my changes to removed rows</Trans>
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** The dry run's answer, once it has one: until then that it runs, or why it failed. */
function CheckedChanges({
  hasChanges,
  isPending,
  error,
  children
}: {
  hasChanges: boolean;
  isPending: boolean;
  error: Error | null;
  children: ReactNode;
}) {
  if (!hasChanges)
    return (
      <p className="text-sm text-muted-foreground">
        <Trans>There are no changes to save.</Trans>
      </p>
    );
  if (isPending)
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner className="size-4" />
        <Trans>Checking your changes…</Trans>
      </div>
    );
  if (error)
    return (
      <Alert variant="destructive">
        <AlertTitle>
          <Trans>Your changes could not be checked</Trans>
        </AlertTitle>
        <AlertDescription>{error.message}</AlertDescription>
      </Alert>
    );
  return <>{children}</>;
}

function CaughtUpNote() {
  return (
    <Alert>
      <AlertDescription>
        <Trans>
          Someone saved this method while you worked. None of your changes touch
          theirs, so yours now build on their save.
        </Trans>
      </AlertDescription>
    </Alert>
  );
}

/** The message and the buttons; `children` is the save button's label. */
function ReviewFooter({
  onSend,
  error,
  refused,
  hasConflicts,
  isDisabled,
  onClose,
  children
}: {
  onSend: (message: string) => Promise<unknown>;
  error: Error | null;
  refused: number;
  hasConflicts: boolean;
  isDisabled: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useLingui();
  return (
    <DrawerFooter className="sm:flex-col sm:space-x-0">
      <ValidatedForm
        data-testid={getTestId("form", "method.commit")}
        validator={methodCommitMessageValidator}
        className="flex w-full flex-col gap-3"
        onSubmit={async (values, event) => {
          // The commit posts JSON with its idempotency key, not this form.
          event.preventDefault();
          try {
            await onSend(values.message);
          } catch {
            // Shown below from `error`; the changes stay in the draft.
          }
        }}
      >
        <TextArea
          name="message"
          label={t`What changed and why`}
          placeholder={t`For example: inspect edges before welding`}
        />
        {error && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {error.message}
          </p>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
          <p className="text-sm text-muted-foreground sm:mr-auto">
            <BlockedNote refused={refused} hasConflicts={hasConflicts} />
          </p>
          <Button variant="secondary" type="button" onClick={onClose}>
            <Trans>Keep editing</Trans>
          </Button>
          <Submit isDisabled={isDisabled}>{children}</Submit>
        </div>
      </ValidatedForm>
    </DrawerFooter>
  );
}

/** What stops the save, in words. */
function BlockedNote({
  refused,
  hasConflicts
}: {
  refused: number;
  hasConflicts: boolean;
}) {
  if (refused > 0)
    return (
      <Trans>
        Fix or undo the{" "}
        <Plural
          value={refused}
          one="change marked in red"
          other="# changes marked in red"
        />{" "}
        before you save.
      </Trans>
    );
  if (hasConflicts)
    return <Trans>Choose a value for each conflict, then continue.</Trans>;
  return null;
}

function SubmitLabel({
  resubmit,
  after,
  shownCount
}: {
  resubmit: MethodApproval["resubmit"];
  after: StoryMode;
  shownCount: number | null;
}) {
  if (resubmit) return <Trans>Resubmit {resubmit.readableId}</Trans>;
  if (after === "submit") return <Trans>Submit for approval</Trans>;
  return shownCount === null ? (
    <Trans>Save changes</Trans>
  ) : (
    <Trans>
      Save <Plural value={shownCount} one="# change" other="# changes" />
    </Trans>
  );
}

type Choice = "base" | "theirs" | "yours";
const conflictKey = (c: MethodConflictValues) =>
  `${c.entity}:${c.lineageId}:${c.field ?? ""}`;

function Conflicts({
  ctx,
  conflicts,
  isRebasing,
  error,
  onContinue
}: {
  ctx: ReviewContext;
  conflicts: MethodConflictValues[];
  isRebasing: boolean;
  error: string | undefined;
  /** Continue on the newer method; `keepTheirs`: the moved rows whose newer place wins. */
  onContinue: (keepTheirs: MethodConflict[]) => void;
}) {
  const store = useMethodEditorStore();
  const root = useMethodEditor((s) => s.root);
  const moves = conflicts.some((c) => c.field === POSITION);
  // A move is shown as two places: theirs in the newer method, yours here.
  const newer = useQuery({
    queryKey: [
      "methodConflictHead",
      root.type,
      root.id,
      Math.max(...conflicts.map((c) => c.revision))
    ],
    enabled: moves,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    queryFn: async () => {
      const head = await fetchHead(root);
      return head ? { model: buildModel(head), labels: head.labels } : null;
    }
  });
  // The user's own choices; the values come from the dry run.
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const open = conflicts.filter(
    (c) => c.field && isRowEntity(entityOf(c)) && !choices[conflictKey(c)]
  );

  const choose = (conflict: MethodConflictValues, choice: Choice) => {
    setChoices((current) => ({ ...current, [conflictKey(conflict)]: choice }));
    const value =
      choice === "base"
        ? conflict.base
        : choice === "theirs"
          ? conflict.theirs
          : conflict.yours;
    const entity = entityOf(conflict);
    // A place is kept or dropped when the changes move onto the newer method.
    if (conflict.field === POSITION) return;
    if (conflict.field && isRowEntity(entity))
      store.getState().setFields(rowKey(entity, conflict.lineageId), {
        [conflict.field]: value ?? null
      });
  };

  return (
    <section className="flex w-full flex-col gap-4">
      {conflicts.map((conflict) =>
        conflict.field === POSITION ? (
          <MoveConflictCard
            key={conflictKey(conflict)}
            conflict={conflict}
            newer={newer.data ?? null}
            choice={choices[conflictKey(conflict)]}
            onChoose={(choice) => choose(conflict, choice)}
          />
        ) : (
          <ConflictCard
            key={conflictKey(conflict)}
            ctx={ctx}
            conflict={conflict}
            choice={choices[conflictKey(conflict)]}
            onChoose={(choice) => choose(conflict, choice)}
          />
        )
      )}
      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      <div>
        <Button
          type="button"
          isDisabled={open.length > 0}
          isLoading={isRebasing}
          onClick={() =>
            onContinue(
              conflicts.filter(
                (c) =>
                  c.field === POSITION && choices[conflictKey(c)] === "theirs"
              )
            )
          }
        >
          <Trans>Continue with these values</Trans>
        </Button>
      </div>
    </section>
  );
}

/** The field a conflict names for a row's place: a move, or a new order. */
const POSITION = "position";

/** Two people moved the same row: keep their place or yours. */
function MoveConflictCard({
  conflict,
  newer,
  choice,
  onChoose
}: {
  conflict: MethodConflictValues;
  newer: { model: MethodModel; labels: MethodLabels } | null;
  choice: Choice | undefined;
  onChoose: (choice: Choice) => void;
}) {
  const { t } = useLingui();
  const [people] = usePeople();
  const placeText = usePlaceText();
  const model = useMethodEditor((s) => s.model);
  const labels = useMethodEditor((s) => s.labels);
  const name =
    people.find((p) => p.id === conflict.commit.createdBy)?.name ?? t`Someone`;
  const when = formatRelativeTime(conflict.commit.createdAt);
  const entity = entityOf(conflict);
  const key = rowKey(entity as MethodRowEntity, conflict.lineageId);
  const row = model.rows.get(key);
  const rowName =
    (row &&
      rowNameOf(
        labels,
        entity as ReviewRow["entity"],
        rowValues(row, model.edits.get(key))
      )) ??
    t`This row`;
  const options: ChoiceCardOption<Choice>[] = [
    {
      value: "theirs",
      title: t`Where ${name} put it`,
      description: newer
        ? `${placeText(placeOfRow(newer.model, newer.labels, key))} · ${when}`
        : t`Loading…`,
      disabled: !newer
    },
    {
      value: "yours",
      title: t`Where you put it`,
      description: placeText(placeOfRow(model, labels, key))
    }
  ];
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border p-4">
      <h3 className="text-sm font-medium">
        <Trans>{name} moved the same row. Choose where it goes.</Trans>
      </h3>
      <p className="text-xs text-muted-foreground">{rowName}</p>
      <ChoiceCardGroup<Choice | "">
        value={choice ?? ""}
        onChange={(value) => value && onChoose(value)}
        options={options}
        direction="row"
      />
    </div>
  );
}

const entityOf = (c: MethodConflictValues) =>
  c.entity === "workInstruction" ? "operation" : c.entity;

function ConflictCard({
  ctx,
  conflict,
  choice,
  onChoose
}: {
  ctx: ReviewContext;
  conflict: MethodConflictValues;
  choice: Choice | undefined;
  onChoose: (choice: Choice) => void;
}) {
  const { t, i18n } = useLingui();
  const valueText = useValueText();
  const [people] = usePeople();
  const name =
    people.find((p) => p.id === conflict.commit.createdBy)?.name ?? t`Someone`;
  const when = formatRelativeTime(conflict.commit.createdAt);
  const { field } = conflict;
  const entity = entityOf(conflict);

  if (!field) {
    return (
      <Alert variant="warning">
        <AlertTitle>
          <Trans>{name} removed a row you changed</Trans>
        </AlertTitle>
        <AlertDescription>
          <Trans>
            Your changes to it cannot be saved. Continue, then drop them.
          </Trans>
        </AlertDescription>
      </Alert>
    );
  }

  const spec = fieldSpec(entity, field);
  const label = spec ? i18n._(spec.label) : t`A field`;
  const show = (value: unknown) =>
    valueText(reviewValue(ctx, entity, field, value));
  const canChoose = isRowEntity(entity);
  const options: ChoiceCardOption<Choice>[] = [
    {
      value: "base",
      title: t`Before either of you changed it`,
      description: show(conflict.base),
      disabled: !canChoose
    },
    {
      value: "theirs",
      title: t`${name}'s value`,
      description: `${show(conflict.theirs)} · ${when}`,
      disabled: !canChoose
    },
    { value: "yours", title: t`Your value`, description: show(conflict.yours) }
  ];
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border p-4">
      <h3 className="text-sm font-medium">
        <Trans>
          {name} changed the same field. Choose which value to keep.
        </Trans>
      </h3>
      <p className="text-xs text-muted-foreground">{label}</p>
      <ChoiceCardGroup<Choice | "">
        value={choice ?? ""}
        onChange={(value) => value && onChoose(value)}
        options={options}
        direction="row"
      />
    </div>
  );
}

/** The method's warnings, as a count: advisory, so the save stays open. */
function FlowWarningsNote() {
  const count = useMethodWarnings().length;
  if (count === 0) return null;
  return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground">
      <LuTriangleAlert className="size-4 shrink-0" />
      <Plural
        value={count}
        one="The method has # warning. It does not stop the save."
        other="The method has # warnings. They do not stop the save."
      />
    </p>
  );
}
