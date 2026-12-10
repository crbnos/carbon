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
import { formatRelativeTime } from "@carbon/utils/date";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { LuMonitorPlay } from "react-icons/lu";
import type { StoreApi } from "zustand";
import { EmployeeAvatar } from "~/components";
import { Hidden, Submit, TextArea } from "~/components/Form";
import { path } from "~/utils/path";
import {
  type MethodChange,
  type MethodRoot,
  methodChangeDecisionValidator
} from "../../items.models";
import {
  type MethodDocumentJson,
  methodDocumentFromJson,
  type RequestConflict
} from "../../items.utils";
import { postMethodJson, useApproveRequests } from "./change-requests";
import { ChangeRequestStatus } from "./ChangeRequestStatus";
import { reviewContext, reviewGroups } from "./review-diff";
import {
  type MethodApproval,
  ReviewGroups,
  type RowSelection,
  useCommitPreview
} from "./ReviewSheet";
import { ShopFloorPreview } from "./ShopFloorPreview";
import {
  MethodEditorStoreProvider,
  useMethodEditor,
  useMethodEditorStore
} from "./state/hooks";
import type { RowKey } from "./state/model";
import type { MethodEditorState } from "./state/store";
import { NEW_VERSION, TargetVersionPicker } from "./TargetVersionPicker";

type RequestRow = Database["public"]["Tables"]["methodChangeRequest"]["Row"];

/** One request as `getMethodChangeRequest` reads it. */
export type ChangeRequestDetail = Omit<RequestRow, "changes" | "conflicts"> & {
  changes: { changes: MethodChange[]; baseValues: Record<string, unknown> };
  conflicts: RequestConflict[] | null;
  createdByName: string | null;
  decidedByName: string | null;
  approvalRequestId: string | null;
  canApprove: boolean;
};

/**
 * One request, as its changes would land on the method it names: the server's
 * dry run, row by row, and the operator's screen. An approver approves it,
 * some of its rows, or rejects it.
 */
export function ChangeRequestReview({
  requestId,
  approval,
  onClose
}: {
  requestId: string | null;
  approval: MethodApproval;
  onClose: () => void;
}) {
  return (
    <Drawer
      open={requestId !== null}
      onOpenChange={(open) => !open && onClose()}
    >
      <DrawerContent size="full">
        {requestId && (
          <RequestLoader
            requestId={requestId}
            approval={approval}
            onClose={onClose}
          />
        )}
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

function RequestLoader({
  requestId,
  approval,
  onClose
}: {
  requestId: string;
  approval: MethodApproval;
  onClose: () => void;
}) {
  // The page's store: a decision reloads it. The review edits only its own copy.
  const editor = useMethodEditorStore();
  const request = useLoaderQuery<ChangeRequestDetail>(
    path.to.api.methodChangeRequest(requestId),
    { refetchOnMount: "always" }
  );
  const root = request.data ? requestRoot(request.data) : null;
  const document = useLoaderQuery<MethodDocumentJson>(
    root ? path.to.api.methodDocument(root.type, root.id) : null,
    { refetchOnMount: "always" }
  );
  const head = useMemo(
    () => (document.data ? methodDocumentFromJson(document.data) : null),
    [document.data]
  );

  if (request.isPending || (root && document.isPending)) {
    return (
      <DrawerBody>
        <Spinner className="m-4 size-4" />
      </DrawerBody>
    );
  }
  if (request.error || !request.data) {
    return (
      <DrawerBody>
        <p className="text-sm text-red-600 dark:text-red-400">
          <Trans>The request could not be read</Trans>
        </p>
      </DrawerBody>
    );
  }
  const data = request.data;
  if (!root || !head) {
    return (
      <DrawerBody>
        <p className="text-sm text-muted-foreground">
          {root ? (
            <Trans>The method could not be read</Trans>
          ) : (
            <Trans>The version this request names was deleted.</Trans>
          )}
        </p>
      </DrawerBody>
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
      <RequestBody
        request={data}
        approval={approval}
        editor={editor}
        onClose={onClose}
      />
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

function RequestBody({
  request,
  approval,
  editor,
  onClose
}: {
  request: ChangeRequestDetail;
  approval: MethodApproval;
  editor: StoreApi<MethodEditorState>;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const root = useMethodEditor((s) => s.root);
  const labels = useMethodEditor((s) => s.labels);
  const model = useMethodEditor((s) => s.model);
  const { revalidate } = useRevalidator();

  // A decided request's changes are history: a dry run on today's method says nothing.
  const pending = methodChangeRequestStatus.is("authorOwns", request.status);
  const preview = useCommitPreview(pending);
  const data = preview.data;
  const ctx = reviewContext(model, labels, data?.diff);
  const groups = data ? reviewGroups(ctx, data.diff, data.refusals) : [];
  const changedOperations: ReadonlySet<RowKey> = new Set(
    groups.flatMap((g) => (g.operation ? [g.operation] : []))
  );

  const canDecide =
    request.canApprove &&
    methodChangeRequestStatus.next(request.status).includes("Approved");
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
  const [target, setTarget] = useState(() =>
    approval.versions.some((v) => v.id === root.id && v.status === "Draft")
      ? root.id
      : NEW_VERSION
  );
  const [rejecting, setRejecting] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);

  const approve = useApproveRequests(editor, approval, onClose);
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
  const tickedCount = ticked.size;
  const busy = approve.isPending || reject.isPending;

  return (
    <>
      <DrawerHeader>
        <DrawerTitle className="flex items-center gap-2">
          <span className="whitespace-nowrap">{request.readableId}</span>
          <ChangeRequestStatus status={request.status} />
        </DrawerTitle>
        <DrawerDescription className="flex flex-wrap items-center gap-2">
          <EmployeeAvatar employeeId={request.createdBy} size="xs" />
          <span>{formatRelativeTime(request.submittedAt)}</span>
          <span className="min-w-0 basis-full text-foreground">
            {request.message}
          </span>
        </DrawerDescription>
      </DrawerHeader>
      <DrawerBody className="gap-6">
        {request.decisionNotes && (
          <Alert
            variant={request.status === "Rejected" ? "destructive" : "default"}
          >
            <AlertTitle>
              {request.decidedByName ? (
                <Trans>Notes from {request.decidedByName}</Trans>
              ) : (
                <Trans>Notes</Trans>
              )}
            </AlertTitle>
            <AlertDescription>{request.decisionNotes}</AlertDescription>
          </Alert>
        )}
        {!pending ? (
          <p className="text-sm text-muted-foreground">
            <Plural
              value={request.changes.changes.length}
              one="This request is decided. It held # change."
              other="This request is decided. It held # changes."
            />
          </p>
        ) : preview.isPending ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner className="size-4" />
            <Trans>Checking the changes…</Trans>
          </div>
        ) : preview.error ? (
          <Alert variant="destructive">
            <AlertTitle>
              <Trans>The changes could not be checked</Trans>
            </AlertTitle>
            <AlertDescription>{preview.error.message}</AlertDescription>
          </Alert>
        ) : (
          <>
            <div>
              <Button
                variant="secondary"
                leftIcon={<LuMonitorPlay />}
                onClick={() => setPreviewOpen(true)}
              >
                <Trans>Preview on the shop floor</Trans>
              </Button>
            </div>
            <ReviewGroups
              groups={groups}
              rootType={root.type}
              selection={selection}
            />
          </>
        )}
        <ShopFloorPreview
          open={previewOpen}
          onOpenChange={setPreviewOpen}
          operation={null}
          changed={changedOperations}
          readOnly
        />
      </DrawerBody>
      {canDecide && (
        <DrawerFooter className="sm:flex-col sm:space-x-0">
          {rejecting ? (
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
                <p
                  role="alert"
                  className="text-sm text-red-600 dark:text-red-400"
                >
                  {reject.error.message}
                </p>
              )}
              <div className="flex justify-end gap-2">
                <Button
                  variant="secondary"
                  type="button"
                  onClick={() => setRejecting(false)}
                >
                  <Trans>Back</Trans>
                </Button>
                <Submit variant="destructive" isDisabled={busy}>
                  <Trans>Reject {request.readableId}</Trans>
                </Submit>
              </div>
            </ValidatedForm>
          ) : (
            <div className="flex w-full flex-col gap-2">
              {approve.error && (
                <p
                  role="alert"
                  className="text-sm text-red-600 dark:text-red-400"
                >
                  {approve.error.message}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  variant="destructive"
                  className="sm:mr-auto"
                  isDisabled={busy}
                  onClick={() => setRejecting(true)}
                >
                  <Trans>Reject</Trans>
                </Button>
                {root.type === "make" && (
                  <TargetVersionPicker
                    versions={approval.versions}
                    value={target}
                    onChange={setTarget}
                    isDisabled={busy}
                  />
                )}
                <Button
                  variant="secondary"
                  isDisabled={tickedCount === 0 || busy || !data}
                  isLoading={approve.isPending && !!approve.variables?.rows}
                  onClick={() =>
                    approve.mutate({
                      ids: [request.id],
                      rows: requestRowKeys(ticked),
                      target
                    })
                  }
                >
                  <Trans>Approve ticked rows ({tickedCount})</Trans>
                </Button>
                <Button
                  isDisabled={busy || !data}
                  isLoading={approve.isPending && !approve.variables?.rows}
                  onClick={() => approve.mutate({ ids: [request.id], target })}
                >
                  <Trans>Approve</Trans>
                </Button>
              </div>
            </div>
          )}
        </DrawerFooter>
      )}
    </>
  );
}
