// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import { useRevalidator } from "@carbon/query";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Checkbox,
  ChoiceCardGroup,
  type ChoiceCardOption,
  cn,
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
import { SCALE_FORMAT } from "@carbon/utils/format";
import { plural } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useNumberFormatter } from "@react-aria/i18n";
import { useMutation, useQuery } from "@tanstack/react-query";
import { nanoid } from "nanoid";
import { useRef, useState } from "react";
import { Submit, TextArea } from "~/components/Form";
import { usePeople } from "~/stores";
import { path } from "~/utils/path";
import {
  type MethodRoot,
  methodCommitMessageValidator
} from "../../items.models";
import {
  METHOD_ROW_ENTITIES,
  type MethodCommitPreview,
  type MethodConflictValues,
  type MethodRowEntity
} from "../../items.utils";
import { mergeTargetBody, postMethodJson } from "./change-requests";
import {
  fieldSpec,
  type ReviewContext,
  type ReviewGroup,
  type ReviewRow,
  type ReviewValue,
  reviewContext,
  reviewGroups,
  reviewValue
} from "./review-diff";
import {
  useChangeCounts,
  useMethodEditor,
  useMethodEditorStore
} from "./state/hooks";
import { rowKey } from "./state/model";
import { fetchHead } from "./state/reload";
import {
  NEW_VERSION,
  type MethodVersion,
  TargetVersionPicker
} from "./TargetVersionPicker";

/**
 * The one place the editor's changes are saved: the server's dry run of them,
 * by operation and field, its refusals beside their rows, a choice for each
 * field someone else also changed, and the commit.
 */
export function ReviewSheet({
  open,
  onOpenChange,
  approval
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** When a rule covers the method: changes go to an approver. */
  approval?: MethodApproval;
}) {
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent size="full">
        <ReviewBody approval={approval} onClose={() => onOpenChange(false)} />
      </DrawerContent>
    </Drawer>
  );
}

type ErrorBody = { error?: { message?: string } } | null;

const NO_APPROVAL: MethodApproval = {
  required: false,
  canApprove: false,
  openCount: 0,
  versions: []
};

const messageOf = (body: unknown) => (body as ErrorBody)?.error?.message;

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
  return useMutation({
    mutationFn: async (message: string) => {
      // No draft save may land after the commit removes the draft.
      await store.getState().hold();
      const { root, version } = store.getState();
      const { baseRevision, changes } = store.getState().changeset();
      if (
        attempt.current?.version !== version ||
        attempt.current.baseRevision !== baseRevision
      )
        attempt.current = { version, baseRevision, key: nanoid() };
      const response = await fetch(
        path.to.api.methodCommits(root.type, root.id),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": attempt.current.key
          },
          body: JSON.stringify({ baseRevision, message, changes })
        }
      );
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

/** What the route knows about the approval a method's changes need. */
export type MethodApproval = {
  /** A rule covers the method: a save becomes a change request. */
  required: boolean;
  /** The user approves this method's changes; their own save merges at once. */
  canApprove: boolean;
  /** Requests waiting on an approver or their author. */
  openCount: number;
  /** The item's versions, for an approver to pick where a change merges. */
  versions: MethodVersion[];
  /** The returned request the author is editing (`?edit=`). */
  resubmit?: { requestId: string; readableId: string };
};

type SubmitResult = {
  approval:
    | {
        outcome: "approved" | "partial";
        revision: number;
        makeMethodId: string;
      }
    | { outcome: "conflict"; conflicts: unknown[] }
    | null;
} | null;

/**
 * Sends the changes to an approver: a new request, the author's resubmit of
 * a returned one, or an approver's own change that merges at once into
 * `target` (a Draft version, or a new one the server makes in the same
 * transaction). One idempotency key per open of the sheet, so a submit whose
 * answer was lost opens no second request. The editor's changes then leave
 * the draft: they live on the request.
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
    mutationFn: async ({
      message,
      target
    }: {
      message: string;
      target: string;
    }): Promise<"submitted" | "saved" | "returned"> => {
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
            approve: approval.canApprove
              ? root.type === "make"
                ? mergeTargetBody(target)
                : {}
              : undefined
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

/** Formats one review value (names, numbers with their unit, Yes/No) for the review and the history. */
export function useValueText() {
  const { t } = useLingui();
  const number = useNumberFormatter(SCALE_FORMAT);
  return (value: ReviewValue): string => {
    switch (value.type) {
      case "empty":
        return "—";
      case "text":
        return value.text;
      case "number": {
        const amount = number.format(value.value);
        return value.unit ? `${amount} ${value.unit}` : amount;
      }
      case "boolean":
        return value.value ? t`Yes` : t`No`;
      case "operation": {
        const order = value.order;
        return order === null ? t`Whole method` : t`Op ${order}`;
      }
      case "count":
        return t`${plural(value.value, { one: "# entry", other: "# entries" })}`;
      case "attached":
        return t`Attached`;
    }
  };
}

function ReviewBody({
  approval,
  onClose
}: {
  approval?: MethodApproval;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const store = useMethodEditorStore();
  const root = useMethodEditor((s) => s.root);
  const labels = useMethodEditor((s) => s.labels);
  const model = useMethodEditor((s) => s.model);
  // The model changes in place: `version` renders the rows again when it does.
  useMethodEditor((s) => s.version);
  const counts = useChangeCounts();
  const count = counts.edited + counts.created + counts.moved + counts.deleted;

  const unapplied = model.extra.length;
  const preview = useCommitPreview(count > 0, approval?.required === true);
  const commit = useMethodCommit({
    onRejected: () => void preview.refetch(),
    onSaved: onClose
  });
  const request = useMethodRequest({
    approval: approval ?? NO_APPROVAL,
    onSaved: onClose
  });
  // A returned request stays a request, even when no rule covers it now:
  // the server then refuses the resubmit and says to withdraw it.
  const viaRequest =
    approval?.required === true || approval?.resubmit !== undefined;
  const after: ReviewAfter = !viaRequest
    ? "save"
    : approval?.canApprove && !approval.resubmit
      ? "approve"
      : "submit";
  const picksTarget =
    viaRequest &&
    approval.canApprove &&
    !approval.resubmit &&
    root.type === "make";
  // The version being edited, when it is a Draft; else a new version.
  const [target, setTarget] = useState(() =>
    approval?.versions.some((v) => v.id === root.id && v.status === "Draft")
      ? root.id
      : NEW_VERSION
  );
  const sending = viaRequest ? request : commit;
  const rebase = useMutation({
    mutationFn: async () => {
      const head = await fetchHead(root);
      if (!head) throw new Error(t`The newer method could not be read`);
      store.getState().rebase(head);
    }
  });

  const data = preview.data;
  const ctx = reviewContext(model, labels, data?.diff);
  const groups = data ? reviewGroups(ctx, data.diff, data.refusals) : [];
  const refused = data?.refusals.length ?? 0;
  const conflicts = data?.conflicts ?? [];
  const blocked =
    !data || refused > 0 || conflicts.length > 0 || rebase.isPending;

  return (
    <>
      <DrawerHeader>
        <DrawerTitle>
          <Trans>
            Review and save{" "}
            <Plural value={count} one="# change" other="# changes" />
          </Trans>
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
      </DrawerHeader>
      <DrawerBody className="gap-6">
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
            {conflicts.length > 0 && (
              <Conflicts
                ctx={ctx}
                conflicts={conflicts}
                isRebasing={rebase.isPending}
                error={rebase.error?.message}
                onContinue={() => rebase.mutate()}
              />
            )}
            <ReviewGroups groups={groups} rootType={root.type} after={after} />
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
              if (viaRequest)
                await request.mutateAsync({ message: values.message, target });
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
            {picksTarget && approval && (
              <TargetVersionPicker
                versions={approval.versions}
                value={target}
                onChange={setTarget}
              />
            )}
            <Submit isDisabled={blocked || count === 0}>
              {approval?.resubmit ? (
                <Trans>Resubmit {approval.resubmit.readableId}</Trans>
              ) : after === "submit" ? (
                <Trans>Submit for approval</Trans>
              ) : (
                <Trans>
                  Save <Plural value={count} one="# change" other="# changes" />
                </Trans>
              )}
            </Submit>
          </div>
        </ValidatedForm>
      </DrawerFooter>
    </>
  );
}

/** Ticked rows of a review, for an approver who approves some of a request. */
export type RowSelection = {
  keys: ReadonlySet<string>;
  onToggle: (key: string) => void;
};

/** What lands the changes, as the last column names it. */
export type ReviewAfter = "save" | "approve" | "submit";

/** The dry run's rows by operation; with `selection`, each row the user can pick has a tick box. */
export function ReviewGroups({
  groups,
  rootType,
  after,
  selection
}: {
  groups: readonly ReviewGroup[];
  rootType: MethodRoot["type"];
  after: ReviewAfter;
  selection?: RowSelection;
}) {
  return groups.map((group) => (
    <GroupTable
      key={group.operation ?? "method"}
      group={group}
      rootType={rootType}
      after={after}
      selection={selection}
    />
  ));
}

function GroupTable({
  group,
  rootType,
  after,
  selection
}: {
  group: ReviewGroup;
  rootType: MethodRoot["type"];
  after: ReviewAfter;
  selection?: RowSelection;
}) {
  const { order, name } = group;
  return (
    <section className="w-full">
      <h3 className="mb-2 text-sm font-medium">
        {order !== null ? (
          name ? (
            <Trans>
              Op {order} · {name}
            </Trans>
          ) : (
            <Trans>Op {order}</Trans>
          )
        ) : rootType === "make" ? (
          <Trans>Materials for the whole method</Trans>
        ) : (
          <Trans>Materials and other changes</Trans>
        )}
      </h3>
      <div className="overflow-hidden rounded-lg border border-border">
        <div className="hidden grid-cols-[minmax(12rem,1.2fr)_1fr_1fr] gap-4 border-b border-border bg-muted/40 px-3 py-2 text-xs font-medium text-muted-foreground md:grid">
          <span>
            <Trans>Change</Trans>
          </span>
          <span>
            <Trans>Saved now</Trans>
          </span>
          <span>
            {after === "approve" ? (
              <Trans>After you approve</Trans>
            ) : after === "submit" ? (
              <Trans>If it is approved</Trans>
            ) : (
              <Trans>After you save</Trans>
            )}
          </span>
        </div>
        {group.rows.map((row) => (
          <RowChanges key={row.key} row={row} selection={selection} />
        ))}
      </div>
    </section>
  );
}

function RowChanges({
  row,
  selection
}: {
  row: ReviewRow;
  selection?: RowSelection;
}) {
  const { t, i18n } = useLingui();
  const valueText = useValueText();
  const refused = row.refusals.length > 0;
  return (
    <div
      className={cn(
        "border-b border-border px-3 py-2 last:border-b-0",
        refused && "border-l-2 border-l-red-500 bg-red-500/5",
        row.auto && "text-muted-foreground"
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
        {/* A row the server made follows the row that caused it. */}
        {selection && !row.auto && (
          <Checkbox
            aria-label={t`Approve this row`}
            isChecked={selection.keys.has(row.key)}
            onCheckedChange={() => selection.onToggle(row.key)}
          />
        )}
        <span className="min-w-0 truncate font-medium">
          <RowTitle row={row} />
        </span>
        <RowStatus row={row} valueText={valueText} />
      </div>
      {row.refusals.map((refusal) => (
        <p
          key={`${refusal.code}:${refusal.key}`}
          className="mt-1 text-sm text-red-600 dark:text-red-400"
        >
          {refusal.message}
        </p>
      ))}
      {row.fields.length > 0 && (
        <dl className="mt-1 flex flex-col gap-1">
          {row.fields.map((field) => (
            <div
              key={field.field}
              className="grid grid-cols-1 gap-x-4 text-sm md:grid-cols-[minmax(12rem,1.2fr)_1fr_1fr]"
            >
              <dt className="text-muted-foreground">{i18n._(field.label)}</dt>
              <dd className="min-w-0 truncate text-muted-foreground">
                {valueText(field.before)}
              </dd>
              <dd className="min-w-0 truncate tabular-nums">
                {valueText(field.after)}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function RowTitle({ row }: { row: ReviewRow }) {
  const name = row.name ?? "—";
  const step = row.step ?? "—";
  const isNew = row.op === "create";
  switch (row.entity) {
    case "operation":
      return isNew ? (
        <Trans>New operation · {name}</Trans>
      ) : (
        <Trans>Operation · {name}</Trans>
      );
    case "step":
      return isNew ? (
        <Trans>
          New step {step} · {name}
        </Trans>
      ) : (
        <Trans>
          Step {step} · {name}
        </Trans>
      );
    case "tool":
      return isNew ? (
        <Trans>New tool · {name}</Trans>
      ) : (
        <Trans>Tool · {name}</Trans>
      );
    case "material":
      return isNew ? (
        <Trans>New part · {name}</Trans>
      ) : (
        <Trans>Part · {name}</Trans>
      );
    case "parameter":
      return isNew ? (
        <Trans>New parameter · {name}</Trans>
      ) : (
        <Trans>Parameter · {name}</Trans>
      );
    case "slide":
      return isNew ? (
        <Trans>New slide · {name}</Trans>
      ) : (
        <Trans>Slide · {name}</Trans>
      );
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

function RowStatus({
  row,
  valueText
}: {
  row: ReviewRow;
  valueText: (value: ReviewValue) => string;
}) {
  const isLink =
    row.entity === "toolStep" ||
    row.entity === "materialStep" ||
    row.entity === "materialUse";
  return (
    <>
      {row.op === "create" && (
        <Badge variant="green">
          {isLink ? <Trans>Linked</Trans> : <Trans>New</Trans>}
        </Badge>
      )}
      {row.op === "delete" && (
        <Badge variant="red">
          {isLink ? <Trans>Unlinked</Trans> : <Trans>Removed</Trans>}
        </Badge>
      )}
      {row.move && <MoveBadge move={row.move} valueText={valueText} />}
      {row.reordered && !row.move && (
        <Badge variant="blue">
          <Trans>New position</Trans>
        </Badge>
      )}
      {row.auto && (
        <span className="text-xs text-muted-foreground">
          <Trans>Follows another change</Trans>
        </span>
      )}
    </>
  );
}

function MoveBadge({
  move,
  valueText
}: {
  move: NonNullable<ReviewRow["move"]>;
  valueText: (value: ReviewValue) => string;
}) {
  const from = valueText(move.from);
  const to = valueText(move.to);
  return (
    <Badge variant="blue">
      <Trans>
        Moved from {from} to {to}
      </Trans>
    </Badge>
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
  onContinue: () => void;
}) {
  const store = useMethodEditorStore();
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
    if (conflict.field && isRowEntity(entity))
      store.getState().setFields(rowKey(entity, conflict.lineageId), {
        [conflict.field]: value ?? null
      });
  };

  return (
    <section className="flex w-full flex-col gap-4">
      {conflicts.map((conflict) => (
        <ConflictCard
          key={conflictKey(conflict)}
          ctx={ctx}
          conflict={conflict}
          choice={choices[conflictKey(conflict)]}
          onChoose={(choice) => choose(conflict, choice)}
        />
      ))}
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
          onClick={onContinue}
        >
          <Trans>Continue with these values</Trans>
        </Button>
      </div>
    </section>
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
