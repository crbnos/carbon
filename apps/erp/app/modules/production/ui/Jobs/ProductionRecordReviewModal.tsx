// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useNavigate } from "react-router";
import { Hidden, Submit, TextArea } from "~/components/Form";
import { productionRecordActionValidator } from "~/modules/production/production.models";
import { path } from "~/utils/path";

/** A correction of a Confirmed version needs a reason; the server checks it too. */
export default function ProductionRecordReviewModal({
  open,
  jobId,
  hasConfirmed,
  hasReviewed,
  onClose
}: {
  open: boolean;
  jobId: string;
  hasConfirmed: boolean;
  hasReviewed: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const fetcher = useAction<{
    data?: { version: number } | null;
    error?: { message: string } | null;
  }>({
    // Confirm shows only on the Reviewed version, so open the one just saved.
    onSuccess: (result) => {
      onClose();
      const version = result.data?.version;
      if (version !== undefined) {
        navigate(`${path.to.jobProductionRecord(jobId)}?version=${version}`, {
          replace: true
        });
      }
    }
  });

  const needsReason = hasConfirmed && !hasReviewed;
  const title = needsReason
    ? t`Review a correction`
    : hasReviewed
      ? t`Review again`
      : t`Review`;
  const description = needsReason
    ? t`The correction becomes the next version. The confirmed version stays as it is.`
    : hasReviewed
      ? t`Replaces the reviewed snapshot with the current data of the Job.`
      : t`Saves the record as a version that waits for confirmation.`;

  return (
    <Modal open={open} onOpenChange={(open) => !open && onClose()}>
      <ModalContent>
        <ValidatedForm
          validator={productionRecordActionValidator}
          method="post"
          action={path.to.jobProductionRecord(jobId)}
          fetcher={fetcher}
        >
          <ModalHeader>
            <ModalTitle>{title}</ModalTitle>
            <ModalDescription>{description}</ModalDescription>
          </ModalHeader>
          <ModalBody>
            <Hidden name="intent" value="review" />
            <Hidden name="requiresReason" value={String(needsReason)} />
            {needsReason && (
              <VStack spacing={4}>
                <TextArea
                  name="correctionReason"
                  label={t`Correction reason`}
                />
              </VStack>
            )}
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" onClick={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Submit>{title}</Submit>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}
