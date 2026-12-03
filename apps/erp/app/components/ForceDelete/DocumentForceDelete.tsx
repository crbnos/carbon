// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { adminApprovalApproverIds } from "@carbon/ee/approvals";
import { Hidden, ValidatedForm } from "@carbon/form";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  DropdownMenuIcon,
  DropdownMenuItem,
  HStack,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  useDisclosure,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { LuInfo, LuShieldAlert, LuTriangleAlert } from "react-icons/lu";
import { useFetcher } from "react-router";
import { EmployeeAvatar } from "~/components";
import { Input, Submit, TextArea } from "~/components/Form";
import Confirm from "~/components/Modals/Confirm/Confirm";
import { useUser } from "~/hooks";
import type { DocumentForceDeleteRequest } from "~/modules/invoicing/invoicing.service";
import {
  type ForceDeleteDocumentType,
  forceDeleteApprovalRefusal,
  forceDeleteRequestValidator
} from "~/modules/shared/shared.models";
import { usePeople } from "~/stores";
import { path } from "~/utils/path";

/** What a document's page loads for the override. */
export type DocumentForceDeleteData = {
  isAdmin: boolean;
  /** The company's approvers (`getAdminApprovers`). */
  approverIds: string[];
  forceDeleteRequest: DocumentForceDeleteRequest | null;
};

/**
 * Who a request by `requestedBy` waits on, by name. A UI hint only: the
 * service decides (`forceDeleteApprovalRefusal`).
 */
function useForceDeleteApprovers(approverIds: string[], requestedBy: string) {
  const [people] = usePeople();
  const ids = adminApprovalApproverIds(approverIds, requestedBy);
  const wanted = new Set(ids);
  const names = people
    .filter((p) => wanted.has(p.id))
    .map((p) => p.name)
    .join(", ");
  return {
    names,
    nobody: ids.length === 0,
    selfApproves: ids.length === 1 && ids[0] === requestedBy
  };
}

/**
 * What the request modal says about its approval, for the Admin asking.
 * `blocked` when nobody could approve it (the service refuses it too).
 */
export function useForceDeleteApprovalNote(approverIds: string[]) {
  const user = useUser();
  const { names, nobody, selfApproves } = useForceDeleteApprovers(
    approverIds,
    user.id
  );
  const note = nobody ? (
    <Trans>
      Nobody in this account can approve a force delete, so it cannot be
      requested. Carbon staff do not approve them: one of the company's own
      Admins must ask.
    </Trans>
  ) : selfApproves ? (
    <Trans>
      Nothing is deleted yet. You are the only Admin, so nobody else can approve
      it: once you send the request, approve it yourself from this page.
    </Trans>
  ) : (
    <Trans>
      Nothing is deleted yet. It is deleted when one of these Admins approves
      it: {names}.
    </Trans>
  );
  return { note, blocked: nobody };
}

/** The pending request's title and who it waits on, for its banner. */
export function ForceDeleteWaitingOn({
  approverIds,
  requestedBy
}: {
  approverIds: string[];
  requestedBy: string;
}) {
  const user = useUser();
  const { names, nobody, selfApproves } = useForceDeleteApprovers(
    approverIds,
    requestedBy
  );
  return (
    <>
      <AlertTitle>
        {selfApproves ? (
          <Trans>Force delete waiting for the requester's approval</Trans>
        ) : (
          <Trans>Force delete waiting for an Admin's approval</Trans>
        )}
      </AlertTitle>
      <AlertDescription>
        <p className="text-sm">
          {nobody ? (
            <Trans>
              Nobody in this account can approve it now. Cancel it, or make one
              of the company's own people an Admin.
            </Trans>
          ) : selfApproves && requestedBy === user.id ? (
            <Trans>
              You are the only Admin, so you approve it yourself: Approve and
              Delete below.
            </Trans>
          ) : selfApproves ? (
            <Trans>
              The Admin who asked is the only one who can approve it.
            </Trans>
          ) : (
            <Trans>Any of these Admins can approve it: {names}.</Trans>
          )}
        </p>
      </AlertDescription>
    </>
  );
}

/**
 * What to try before a force delete: voiding keeps the record and reverses
 * its postings, and a Draft deletes without an approval.
 */
export function ForceDeleteAlternatives({
  onVoid,
  onDelete
}: {
  onVoid?: () => void;
  onDelete?: () => void;
}) {
  if (!onVoid && !onDelete) return null;
  return (
    <Alert variant="info">
      <LuInfo />
      <AlertTitle>
        <Trans>Try this first</Trans>
      </AlertTitle>
      <AlertDescription>
        <VStack spacing={2}>
          <p>
            {onVoid ? (
              <Trans>
                Voiding reverses its postings and keeps it on record. That is
                usually all a mistake needs, and it needs no approval.
              </Trans>
            ) : (
              <Trans>
                It is a Draft, so you can delete it now without an approval.
              </Trans>
            )}
          </p>
          <Button variant="secondary" onClick={onVoid ?? onDelete}>
            {onVoid ? (
              <Trans>Void Instead</Trans>
            ) : (
              <Trans>Delete Instead</Trans>
            )}
          </Button>
        </VStack>
      </AlertDescription>
    </Alert>
  );
}

type DocumentRef = {
  documentType: ForceDeleteDocumentType;
  documentId: string;
  readableId: string;
  /** The document's status now: a posted one is voided first. */
  status: string;
};

function isPosted(status: string) {
  return status !== "Draft" && status !== "Voided";
}

/**
 * "Force Delete (Admin)" for a document header's menu: Admins only, disabled
 * while a request is open. An Admin holds Full on every page, so it needs no
 * delete check of its own.
 */
export function DocumentForceDeleteMenuItem({
  forceDelete,
  onClick
}: {
  forceDelete: DocumentForceDeleteData | undefined;
  onClick: () => void;
}) {
  if (!forceDelete?.isAdmin) return null;
  return (
    <DropdownMenuItem
      disabled={!!forceDelete.forceDeleteRequest}
      destructive
      onClick={onClick}
    >
      <DropdownMenuIcon icon={<LuShieldAlert />} />
      <Trans>Force Delete (Admin)</Trans>
    </DropdownMenuItem>
  );
}

/**
 * Asks to force delete a purchase invoice, sales invoice, receipt or payment.
 * The warning says what the override does and what it never does; the Admin
 * types the document's number to confirm.
 */
export function DocumentForceDeleteModal({
  documentType,
  documentId,
  readableId,
  status,
  approverIds,
  onVoid,
  onDelete,
  open,
  onClose
}: DocumentRef & {
  approverIds: string[];
  /** Opens the document's own void, offered instead (`ForceDeleteAlternatives`). */
  onVoid?: () => void;
  /** Opens the document's own delete, offered instead for a Draft. */
  onDelete?: () => void;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const fetcher = useFetcher<{}>();
  const approval = useForceDeleteApprovalNote(approverIds);
  const instead = (open?: () => void) =>
    open
      ? () => {
          onClose();
          open();
        }
      : undefined;

  const cleanup: Record<ForceDeleteDocumentType, string> = {
    purchaseInvoice: t`Payments and memos applied to it are unapplied first: each payment stays posted, as unapplied credit you can apply elsewhere or force delete. Value it added to a capitalized fixed asset is taken back out; depreciation already posted stays.`,
    salesInvoice: t`Payments and memos applied to it are unapplied first: each payment stays posted, as unapplied credit you can apply elsewhere or force delete. Revenue already recognized from it is reversed.`,
    payment: t`Other payments it funds or refunds are unapplied from it first; they stay posted.`,
    receipt: t`Its stock is taken back out, even if it was used since (on-hand can go negative), and what it received is given back to its order.`
  };

  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <ModalContent
        // Opened from the header's menu, which gives focus back to its trigger
        // as it closes: an auto-focused Reason was blurred, so validated, and
        // showed its error before anything was typed.
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <ValidatedForm
          method="post"
          validator={forceDeleteRequestValidator}
          action={path.to.documentForceDelete(documentType, documentId)}
          defaultValues={{ intent: "request", reason: "", confirmation: "" }}
          fetcher={fetcher}
          onSubmit={onClose}
        >
          <ModalHeader>
            <ModalTitle>
              <Trans>Force delete {readableId}</Trans>
            </ModalTitle>
          </ModalHeader>
          <ModalBody>
            <Hidden name="intent" />
            <VStack spacing={4}>
              <ForceDeleteAlternatives
                onVoid={instead(onVoid)}
                onDelete={instead(onDelete)}
              />
              <Alert variant="destructive">
                <LuTriangleAlert />
                <AlertTitle>
                  <Trans>This is an Admin override</Trans>
                </AlertTitle>
                <AlertDescription>
                  <ul className="list-disc pl-4 space-y-1">
                    <li>
                      <Trans>
                        It permanently deletes {readableId}, whatever its
                        status. It cannot be undone.
                      </Trans>
                    </li>
                    <li>{approval.note}</li>
                    {isPosted(status) && (
                      <li>
                        <Trans>
                          It is {status}: approving voids it first, which
                          reverses its postings. If the void refuses, its
                          postings are reversed by journal instead.
                        </Trans>
                      </li>
                    )}
                    <li>{cleanup[documentType]}</li>
                    <li>
                      <Trans>
                        Your reason and the decision are kept in the audit log.
                      </Trans>
                    </li>
                  </ul>
                </AlertDescription>
              </Alert>
              <TextArea
                name="reason"
                label={t`Reason`}
                placeholder={t`What was entered wrongly, and why it cannot be corrected or voided instead`}
              />
              <Input
                name="confirmation"
                label={t`Type ${readableId} to confirm`}
                autoComplete="off"
              />
            </VStack>
          </ModalBody>
          <ModalFooter>
            <HStack>
              <Button variant="secondary" onClick={onClose}>
                <Trans>Cancel</Trans>
              </Button>
              <Submit
                variant="destructive"
                isDisabled={fetcher.state !== "idle" || approval.blocked}
              >
                <Trans>Request Force Delete</Trans>
              </Submit>
            </HStack>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}

/**
 * The document's pending force delete: who asked and why, with Approve /
 * Reject for its approvers and Cancel for the one who asked.
 */
export function DocumentForceDeleteBanner({
  documentType,
  documentId,
  readableId,
  status,
  forceDelete
}: DocumentRef & { forceDelete: DocumentForceDeleteData | undefined }) {
  const { t } = useLingui();
  const user = useUser();
  const fetcher = useFetcher<{}>();
  const approveModal = useDisclosure();
  const request = forceDelete?.forceDeleteRequest;
  if (!request) return null;

  const isAdmin = forceDelete?.isAdmin ?? false;
  const approverIds = forceDelete?.approverIds ?? [];
  const isRequester = request.requestedBy === user.id;
  const canApprove =
    forceDeleteApprovalRefusal({
      status: "Pending",
      requestedBy: request.requestedBy,
      userId: user.id,
      approverIds
    }) === null;
  // Another Admin's approval is running: nothing to decide until it ends.
  // A claim older than ten minutes is an approval that stopped: approving
  // again is allowed (the service decides).
  const approving = request.status === "Approving" && !request.claimExpired;
  const busy = fetcher.state !== "idle" || approving;
  const action = path.to.documentForceDelete(documentType, documentId);

  const submit = (intent: "reject" | "cancel") => {
    fetcher.submit(
      { intent, requestId: request.id },
      { method: "post", action }
    );
  };

  return (
    <Alert variant="destructive">
      <LuShieldAlert />
      <ForceDeleteWaitingOn
        approverIds={approverIds}
        requestedBy={request.requestedBy}
      />
      <AlertDescription>
        <VStack spacing={2} className="w-full">
          <HStack spacing={2} className="text-sm">
            <span>
              <Trans>Requested by</Trans>
            </span>
            <EmployeeAvatar employeeId={request.requestedBy} />
          </HStack>
          <p className="text-sm whitespace-pre-wrap">{request.reason}</p>
          {approving && (
            <p className="text-sm font-medium">
              <Trans>Being approved now…</Trans>
            </p>
          )}
          {isAdmin && (
            <HStack spacing={2}>
              {canApprove && (
                <Button
                  variant="destructive"
                  isDisabled={busy}
                  onClick={approveModal.onOpen}
                >
                  <Trans>Approve and Delete</Trans>
                </Button>
              )}
              {!isRequester && (
                <Button
                  variant="secondary"
                  isDisabled={busy}
                  onClick={() => submit("reject")}
                >
                  <Trans>Reject</Trans>
                </Button>
              )}
              {isRequester && (
                <Button
                  variant="secondary"
                  isDisabled={busy}
                  onClick={() => submit("cancel")}
                >
                  <Trans>Cancel Request</Trans>
                </Button>
              )}
            </HStack>
          )}
        </VStack>
        <Confirm
          action={action}
          isOpen={approveModal.isOpen}
          title={t`Approve and delete`}
          text={
            isPosted(status)
              ? t`Approving voids ${readableId}, which reverses its postings, then deletes it. This cannot be undone.`
              : t`Approving deletes ${readableId} now. This cannot be undone.`
          }
          confirmText={t`Approve and Delete`}
          confirmVariant="destructive"
          cancelText={t`Back`}
          onCancel={approveModal.onClose}
          onSubmit={approveModal.onClose}
        >
          <input type="hidden" name="intent" value="approve" />
          <input type="hidden" name="requestId" value={request.id} />
        </Confirm>
      </AlertDescription>
    </Alert>
  );
}
