// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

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
import { Input, Select, Submit, TextArea } from "~/components/Form";
import Confirm from "~/components/Modals/Confirm/Confirm";
import { useUser } from "~/hooks";
import type { DocumentForceDeleteRequest } from "~/modules/invoicing/invoicing.service";
import {
  type ForceDeleteApproval,
  type ForceDeleteDocumentType,
  forceDeleteRequestValidator
} from "~/modules/shared/shared.models";
import { path } from "~/utils/path";

/** What a document's page loads for the override. */
export type DocumentForceDeleteData = {
  isAdmin: boolean;
  forceDeleteApproval: ForceDeleteApproval;
  forceDeleteRequest: DocumentForceDeleteRequest | null;
};

export function ForceDeleteApprovalNote({
  approval
}: {
  approval: ForceDeleteApproval;
}) {
  const names = approval.approvers.map((a) => a.name).join(", ");
  return approval.mode === "nobody" ? (
    <Trans>
      Nobody in this account can approve a force delete, so it cannot be
      requested. Carbon staff do not approve them: one of the company's own
      Admins must ask.
    </Trans>
  ) : approval.mode === "self" ? (
    <Trans>
      You are the only Admin who can approve it, so no approval is needed: it is
      deleted as soon as you confirm.
    </Trans>
  ) : (
    <Trans>
      Nothing is deleted yet. It is deleted when one of these Admins approves
      it: {names}.
    </Trans>
  );
}

export function ForceDeleteApproverSelect({
  approval
}: {
  approval: ForceDeleteApproval;
}) {
  const { t } = useLingui();
  if (approval.mode !== "others" || approval.approvers.length < 2) return null;
  return (
    <Select
      name="approverId"
      label={t`Approver`}
      placeholder={t`Any of these Admins`}
      isClearable
      options={approval.approvers.map((a) => ({ value: a.id, label: a.name }))}
    />
  );
}

export function ForceDeleteWaitingOn({
  approval,
  isRequester
}: {
  approval: ForceDeleteApproval;
  isRequester: boolean;
}) {
  const names = approval.approvers.map((a) => a.name).join(", ");
  return (
    <>
      <AlertTitle>
        {approval.mode === "self" ? (
          <Trans>Force delete waiting for the requester's approval</Trans>
        ) : (
          <Trans>Force delete waiting for an Admin's approval</Trans>
        )}
      </AlertTitle>
      <AlertDescription>
        <p className="text-sm">
          {approval.mode === "nobody" ? (
            <Trans>
              Nobody in this account can approve it now. Cancel it, or make one
              of the company's own people an Admin.
            </Trans>
          ) : approval.mode === "self" && isRequester ? (
            <Trans>
              You are the only Admin, so you approve it yourself: Approve and
              Delete below.
            </Trans>
          ) : approval.mode === "self" ? (
            <Trans>
              The Admin who asked is the only one who can approve it.
            </Trans>
          ) : approval.approvers.length === 1 ? (
            <Trans>{names} can approve it.</Trans>
          ) : (
            <Trans>Any of these Admins can approve it: {names}.</Trans>
          )}
        </p>
      </AlertDescription>
    </>
  );
}

export function ForceDeleteAlternatives({ onVoid }: { onVoid?: () => void }) {
  if (!onVoid) return null;
  return (
    <Alert variant="info">
      <LuInfo />
      <AlertTitle>
        <Trans>Try this first</Trans>
      </AlertTitle>
      <AlertDescription>
        <VStack spacing={2}>
          <p>
            <Trans>
              Voiding reverses its postings and keeps it on record. That is
              usually all a mistake needs, and it needs no approval.
            </Trans>
          </p>
          <Button variant="secondary" onClick={onVoid}>
            <Trans>Void Instead</Trans>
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
  status,
  onClick
}: {
  forceDelete: DocumentForceDeleteData | undefined;
  status: string;
  onClick: () => void;
}) {
  if (!forceDelete?.isAdmin || status === "Draft") return null;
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
  approval,
  onVoid,
  open,
  onClose
}: DocumentRef & {
  approval: ForceDeleteApproval;
  onVoid?: () => void;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const fetcher = useFetcher<{}>();
  const voidInstead = onVoid
    ? () => {
        onClose();
        onVoid();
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
              <ForceDeleteAlternatives onVoid={voidInstead} />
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
                    <li>
                      <ForceDeleteApprovalNote approval={approval} />
                    </li>
                    {isPosted(status) && (
                      <li>
                        <Trans>
                          It is {status}: it is voided before it is deleted,
                          which reverses its postings. If the void refuses, its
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
              <ForceDeleteApproverSelect approval={approval} />
            </VStack>
          </ModalBody>
          <ModalFooter>
            <HStack>
              <Button variant="secondary" onClick={onClose}>
                <Trans>Cancel</Trans>
              </Button>
              <Submit
                variant="destructive"
                isDisabled={
                  fetcher.state !== "idle" || approval.mode === "nobody"
                }
              >
                {approval.mode === "self" ? (
                  <Trans>Force Delete</Trans>
                ) : (
                  <Trans>Request Force Delete</Trans>
                )}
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
 * Reject for the other Admins and Cancel for the one who asked.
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

  const isAdmin = forceDelete.isAdmin;
  const approval = forceDelete.forceDeleteApproval;
  const isRequester = request.requestedBy === user.id;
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
      <ForceDeleteWaitingOn approval={approval} isRequester={isRequester} />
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
              {approval.canApprove && (
                <Button
                  variant="destructive"
                  isDisabled={busy}
                  onClick={approveModal.onOpen}
                >
                  <Trans>Approve and Delete</Trans>
                </Button>
              )}
              {!isRequester && approval.canApprove && (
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
