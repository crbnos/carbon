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
import { useEffect, useRef, useState } from "react";
import { LuTriangleAlert } from "react-icons/lu";
import { Submit, TextArea } from "~/components/Form";
import { methodCommitMessageValidator } from "~/modules/items/items.models";
import {
  changeSizeOf,
  METHOD_ROW_ENTITIES,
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
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok)
        throw new Error(
          messageOf(body) ?? t`Your changes could not be checked`
        );
      const preview = body as MethodCommitPreview;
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

function ReviewBody({
  approval,
  firstVersion,
  onClose
}: {
  approval?: MethodApproval;
  firstVersion: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const root = useMethodEditor((s) => s.root);
  const labels = useReviewLabels(useMethodEditor((s) => s.labels));
  const model = useMethodEditor((s) => s.model);
  // The model changes in place: `version` renders the rows again when it does.
  useMethodEditor((s) => s.version);
  const counts = useChangeCounts();
  // Whether there is anything to save; the number shown is the dry run's.
  const count = totalChanges(counts);

  const unapplied = model.extra.length;
  const preview = useCommitPreview(
    count > 0,
    root.type !== "make" && approval?.required === true
  );
  const commit = useMethodCommit({
    onRejected: () => void preview.refetch(),
    onSaved: onClose
  });
  const request = useMethodRequest({
    approval: approval ?? NO_APPROVAL,
    onSaved: onClose
  });
  // A returned request stays a request, even when no rule covers it now:
  // the server then refuses the resubmit and says to withdraw it. An item's
  // method always saves: its rule gates Make Active, not each save.
  const viaRequest =
    root.type !== "make" &&
    (approval?.required === true || approval?.resubmit !== undefined);
  const after: StoryMode = !viaRequest
    ? "save"
    : approval?.canApprove && !approval.resubmit
      ? "approve"
      : "submit";
  const sending = viaRequest ? request : commit;
  const rebase = useMutation({
    mutationFn: async (keepTheirs?: readonly MethodConflict[]) => {
      const head = await fetchHead(root);
      if (!head) throw new Error(t`The newer method could not be read`);
      store.getState().rebase(head, keepTheirs);
    }
  });

  const data = preview.data;
  const baseRevision = useMethodEditor((s) => s.baseRevision);
  // Someone saved since this draft began, and nothing overlaps: build on
  // their save at once. The dry run then runs again on the new base.
  const [caughtUp, setCaughtUp] = useState(false);
  const behind =
    !!data && data.head > baseRevision && data.conflicts.length === 0;
  const {
    mutate: catchUp,
    isPending: catchingUp,
    isError: catchUpFailed
  } = rebase;
  useEffect(() => {
    if (!behind || catchingUp || catchUpFailed) return;
    setCaughtUp(true);
    catchUp(undefined);
  }, [behind, catchingUp, catchUpFailed, data?.head, catchUp]);
  // The editor's own changes: operations go by the labels it shows ("Op 1b").
  const ctx = reviewContext(model, labels, data?.diff, true);
  const valueText = useValueText();
  const groups = data
    ? reviewGroups(ctx, data.diff, data.refusals, valueText)
    : [];
  // The changes the counts by kind show, so the title and button agree with
  // them; null until the dry run answers, or when it tells none.
  const told = data ? storyChangeCount(changeStory(groups)) : 0;
  const shownCount = told > 0 ? told : null;
  const refused = data?.refusals.length ?? 0;
  const conflicts = data?.conflicts ?? [];
  // The size the commit records: the dry run's rows, as the server sizes them.
  const size = data ? changeSizeOf(data.diff) : null;
  const blocked =
    !data || refused > 0 || conflicts.length > 0 || rebase.isPending || behind;

  return (
    <>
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
          {root.type === "make" ? (
            <Trans>
              Saving shares these changes with everyone. Jobs do not change
              until this version is released.
            </Trans>
          ) : root.type === "quote" ? (
            <Trans>Saving changes the method of this quote.</Trans>
          ) : (
            <Trans>Saving changes the method of this job.</Trans>
          )}
        </DrawerDescription>
        {firstVersion ? (
          // A div: the badge is a div, which a <p> may not hold.
          <div className="flex items-center gap-1.5 text-sm">
            <ChangeSizeBadge size="Major" firstVersion />
          </div>
        ) : (
          size && (
            <div className="flex items-center gap-1.5 text-sm">
              <Trans>
                This is a <ChangeSizeBadge size={size} /> change
              </Trans>
            </div>
          )
        )}
      </DrawerHeader>
      <DrawerBody className="gap-6">
        <FlowWarningsNote />
        {unapplied > 0 && (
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
                Another commit removed these rows, so these changes cannot be
                saved.
              </Trans>
              <Button
                type="button"
                variant="secondary"
                isDisabled={preview.isFetching}
                onClick={() => {
                  store.getState().dropUnapplied();
                  if (count > 0) void preview.refetch();
                }}
              >
                <Trans>Drop my changes to removed rows</Trans>
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {count === 0 ? (
          <p className="text-sm text-muted-foreground">
            <Trans>There are no changes to save.</Trans>
          </p>
        ) : preview.isPending ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner className="size-4" />
            <Trans>Checking your changes…</Trans>
          </div>
        ) : preview.error ? (
          <Alert variant="destructive">
            <AlertTitle>
              <Trans>Your changes could not be checked</Trans>
            </AlertTitle>
            <AlertDescription>{preview.error.message}</AlertDescription>
          </Alert>
        ) : (
          <>
            {data?.warning && (
              <Alert variant="warning">
                <AlertDescription>{data.warning}</AlertDescription>
              </Alert>
            )}
            {caughtUp && conflicts.length === 0 && (
              <Alert>
                <AlertDescription>
                  <Trans>
                    Someone saved this method while you worked. None of your
                    changes touch theirs, so yours now build on their save.
                  </Trans>
                </AlertDescription>
              </Alert>
            )}
            {conflicts.length > 0 && (
              <Conflicts
                ctx={ctx}
                conflicts={conflicts}
                isRebasing={rebase.isPending}
                error={rebase.error?.message}
                onContinue={(keepTheirs) => rebase.mutate(keepTheirs)}
              />
            )}
            <ChangesAndFlow>
              <ChangeStoryView groups={groups} rootType={root.type} />
            </ChangesAndFlow>
          </>
        )}
      </DrawerBody>
      <DrawerFooter className="sm:flex-col sm:space-x-0">
        <ValidatedForm
          data-testid={getTestId("form", "method.commit")}
          validator={methodCommitMessageValidator}
          className="flex w-full flex-col gap-3"
          onSubmit={async (values, event) => {
            // The commit posts JSON with its idempotency key, not this form.
            event.preventDefault();
            try {
              if (viaRequest) await request.mutateAsync(values.message);
              else await commit.mutateAsync(values.message);
            } catch {
              // Shown below from `commit.error`; the changes stay in the draft.
            }
          }}
        >
          <TextArea
            name="message"
            label={t`What changed and why`}
            placeholder={t`For example: inspect edges before welding`}
          />
          {sending.error && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {sending.error.message}
            </p>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
            <p className="text-sm text-muted-foreground sm:mr-auto">
              {refused > 0 ? (
                <Trans>
                  Fix or undo the{" "}
                  <Plural
                    value={refused}
                    one="change marked in red"
                    other="# changes marked in red"
                  />{" "}
                  before you save.
                </Trans>
              ) : conflicts.length > 0 ? (
                <Trans>Choose a value for each conflict, then continue.</Trans>
              ) : null}
            </p>
            <Button variant="secondary" type="button" onClick={onClose}>
              <Trans>Keep editing</Trans>
            </Button>
            <Submit isDisabled={blocked || count === 0}>
              {approval?.resubmit ? (
                <Trans>Resubmit {approval.resubmit.readableId}</Trans>
              ) : after === "submit" ? (
                <Trans>Submit for approval</Trans>
              ) : shownCount === null ? (
                <Trans>Save changes</Trans>
              ) : (
                <Trans>
                  Save{" "}
                  <Plural value={shownCount} one="# change" other="# changes" />
                </Trans>
              )}
            </Submit>
          </div>
        </ValidatedForm>
      </DrawerFooter>
    </>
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
