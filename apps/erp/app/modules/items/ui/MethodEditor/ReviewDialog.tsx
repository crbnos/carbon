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
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  toast
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { formatRelativeTime } from "@carbon/utils/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { nanoid } from "nanoid";
import { useMemo, useRef, useState } from "react";
import { EmployeeAvatar } from "~/components";
import { TextArea } from "~/components/Form";
import { useProcesses } from "~/components/Form/Process";
import { useWorkCenters } from "~/components/Form/WorkCenter";
import { path } from "~/utils/path";
import {
  type MethodChange,
  methodCommitMessageValidator
} from "../../items.models";
import {
  type MethodCommitSummary,
  type MethodConflict,
  type MethodDocumentJson,
  type MethodRefusal,
  methodDocumentFromJson
} from "../../items.utils";
import ChangeNoticeDiffViewer from "../ChangeNotice/ChangeNoticeDiffViewer";
import type { EditorConflict } from "./apply-changes";
import { useMethodEditor, useMethodEditorApi } from "./context";
import { reviewDiff } from "./review";

type CommitError = {
  error: {
    type: string;
    message: string;
    details: {
      head?: number;
      commits?: MethodCommitSummary[];
      conflicts?: MethodConflict[];
      refusals?: MethodRefusal[];
    } | null;
  };
};

/**
 * What saving changes, as a diff of the saved method, and the one place the
 * changes are committed. A conflict keeps the changes: the editor moves onto
 * the newer method and asks, field by field, whose value to keep.
 */
export function ReviewDialog({
  open,
  onClose
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const store = useMethodEditorApi();
  const { revalidate } = useRevalidator();
  const root = useMethodEditor((s) => s.root);
  const head = useMethodEditor((s) => s.head);
  const working = useMethodEditor((s) => s.working);
  const changes = useMethodEditor((s) => s.changes);
  const conflicts = useMethodEditor((s) => s.conflicts);
  const [isSaving, setIsSaving] = useState(false);
  const [laterCommits, setLaterCommits] = useState<MethodCommitSummary[]>([]);
  const [refusals, setRefusals] = useState<MethodRefusal[]>([]);
  // One key per changeset, so a retry after a dropped response is the same commit.
  const attempt = useRef<{ changes: MethodChange[]; key: string } | null>(null);

  const processes = useProcesses();
  const { options: workCenters } = useWorkCenters({});
  const labels = useMemo(
    () => ({
      processId: new Map(processes.map((o) => [o.value, o.label])),
      workCenterId: new Map(workCenters.map((o) => [o.value, o.label]))
    }),
    [processes, workCenters]
  );
  const diff = useMemo(
    () => (open ? reviewDiff(head, working, labels) : undefined),
    [open, head, working, labels]
  );
  const shownRefusals = refusals.length > 0 ? refusals : working.refusals;

  const readHead = async () => {
    const response = await fetch(
      path.to.api.methodDocument(root.type, root.id)
    );
    if (!response.ok) throw new Error(t`The method could not be read`);
    return methodDocumentFromJson(
      (await response.json()) as MethodDocumentJson
    );
  };

  const commit = async (message: string) => {
    if (attempt.current?.changes !== changes) {
      attempt.current = { changes, key: nanoid() };
    }
    setIsSaving(true);
    setRefusals([]);
    try {
      await store.getState().holdDraft();
      const response = await fetch(
        path.to.api.methodCommits(root.type, root.id),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": attempt.current.key
          },
          body: JSON.stringify({
            baseRevision: store.getState().baseRevision,
            message,
            changes
          })
        }
      );
      if (response.ok) {
        store.getState().committed(await readHead());
        attempt.current = null;
        setLaterCommits([]);
        toast.success(t`Method saved`);
        revalidate();
        onClose();
        return;
      }
      const { error } = (await response.json()) as CommitError;
      if (response.status === 409 && error.details?.conflicts) {
        const newHead = await readHead();
        store.getState().rebase(
          newHead,
          error.details.conflicts.map(
            ({ entity, lineageId, field }): EditorConflict =>
              field ? { entity, lineageId, field } : { entity, lineageId }
          )
        );
        setLaterCommits(error.details.commits ?? []);
        return;
      }
      if (error.details?.refusals) {
        setRefusals(error.details.refusals);
        return;
      }
      toast.error(error.message);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : t`The method was not saved`
      );
    } finally {
      setIsSaving(false);
      // Unsaved changes that stayed (a refusal, an error) go back to the draft.
      void store.getState().flushDraft();
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <ModalContent size="xxlarge">
        <ValidatedForm
          data-testid={getTestId("form", "method.commit")}
          validator={methodCommitMessageValidator}
          onSubmit={async (data, event) => {
            // The commit posts as JSON with its idempotency key, not as this form.
            event.preventDefault();
            await commit(data.message);
          }}
        >
          <ModalHeader>
            <ModalTitle>
              <Trans>Review Changes</Trans>
            </ModalTitle>
            <ModalDescription>
              <Trans>
                Every change below is saved together as one revision of the
                method.
              </Trans>
            </ModalDescription>
          </ModalHeader>
          <ModalBody>
            <div className="flex flex-col gap-4">
              {laterCommits.length > 0 && (
                <LaterCommits commits={laterCommits} />
              )}
              {conflicts.length > 0 && <Conflicts conflicts={conflicts} />}
              {shownRefusals.length > 0 && (
                <Alert variant="destructive">
                  <AlertTitle>
                    <Trans>These changes cannot be saved</Trans>
                  </AlertTitle>
                  <AlertDescription>
                    <ul className="list-disc pl-4">
                      {shownRefusals.map((refusal) => (
                        <li key={`${refusal.code}:${refusal.key}`}>
                          {refusal.message}
                        </li>
                      ))}
                    </ul>
                  </AlertDescription>
                </Alert>
              )}
              <div className="max-h-[50dvh] overflow-y-auto">
                <ChangeNoticeDiffViewer diff={diff} bare />
              </div>
              <TextArea
                name="message"
                label={t`What changed and why`}
                placeholder={t`For example: inspect edges before welding`}
              />
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" type="button" onClick={onClose}>
              <Trans>Keep Editing</Trans>
            </Button>
            <Button
              type="submit"
              data-testid={getTestId("action", "submit")}
              isLoading={isSaving}
              isDisabled={
                isSaving ||
                changes.length === 0 ||
                conflicts.length > 0 ||
                working.refusals.length > 0
              }
            >
              <Trans>Save</Trans>
            </Button>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}

function LaterCommits({ commits }: { commits: MethodCommitSummary[] }) {
  return (
    <Alert variant="warning">
      <AlertTitle>
        <Trans>The method was saved by someone else while you edited</Trans>
      </AlertTitle>
      <AlertDescription>
        <ul className="flex flex-col gap-1">
          {commits.map((commit) => (
            <li
              key={commit.revision}
              className="flex min-w-0 items-center gap-2"
            >
              <EmployeeAvatar employeeId={commit.createdBy} size="xxs" />
              <span className="min-w-0 flex-1 truncate">{commit.message}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {formatRelativeTime(commit.createdAt)}
              </span>
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

function Conflicts({ conflicts }: { conflicts: EditorConflict[] }) {
  const store = useMethodEditorApi();
  const rows = useMethodEditor((s) => s.working.doc.rows);
  const nameOf = (conflict: EditorConflict) => {
    const entity =
      conflict.entity === "workInstruction" ? "operation" : conflict.entity;
    const list = rows[entity as keyof typeof rows] ?? [];
    const row = list.find((r) => r.lineageId === conflict.lineageId);
    return String(row?.description ?? row?.name ?? row?.key ?? conflict.entity);
  };
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">
        <Trans>Choose which value to keep</Trans>
      </h3>
      <ul className="flex flex-col gap-1">
        {conflicts.map((conflict) => {
          const name = nameOf(conflict);
          const field = conflict.field;
          return (
            <li
              key={`${conflict.entity}:${conflict.lineageId}:${field ?? ""}`}
              className="flex min-w-0 items-center gap-2 rounded-lg border border-border px-3 py-2"
            >
              <span className="min-w-0 flex-1 truncate text-sm">
                {field ? (
                  <Trans>
                    {name}: {field} was changed by both of you
                  </Trans>
                ) : (
                  <Trans>{name} was deleted while you changed it</Trans>
                )}
              </span>
              <Button
                variant="secondary"
                size="sm"
                type="button"
                onClick={() => store.getState().resolveConflict(conflict)}
              >
                <Trans>Keep Mine</Trans>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                type="button"
                onClick={() => store.getState().takeTheirs(conflict)}
              >
                <Trans>Take Theirs</Trans>
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
