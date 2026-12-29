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
  toast
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useNavigate } from "react-router";
import { Hidden, Submit } from "~/components/Form";
import { productionRecordActionValidator } from "~/modules/production/production.models";
import type { ProductionRecordVersion } from "~/modules/production/types";
import { path } from "~/utils/path";

/** Sends the version's id and hash so the server refuses a stale confirm. */
export default function ProductionRecordConfirmModal({
  open,
  jobId,
  record,
  onClose
}: {
  open: boolean;
  jobId: string;
  record: Pick<
    ProductionRecordVersion,
    "id" | "snapshotHash" | "version"
  > | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const version = record?.version;
  const fetcher = useAction<{ error?: { message: string } | null }>({
    // With no version in the address the page shows the live record once the
    // latest version is Confirmed, so open the version just confirmed.
    onSuccess: () => {
      onClose();
      toast.success(t`Version ${version} confirmed`);
      if (version !== undefined) {
        navigate(`${path.to.jobProductionRecord(jobId)}?version=${version}`, {
          replace: true
        });
      }
    }
  });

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
            <ModalTitle>{t`Confirm version ${version}`}</ModalTitle>
            <ModalDescription>
              <Trans>
                Confirm freezes this version. Nobody can change or delete it
                after that.
              </Trans>
            </ModalDescription>
          </ModalHeader>
          <ModalBody>
            <Hidden name="intent" value="confirm" />
            {record && (
              <>
                <Hidden name="recordId" value={record.id} />
                <Hidden name="snapshotHash" value={record.snapshotHash} />
              </>
            )}
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" onClick={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Submit>
              <Trans>Confirm</Trans>
            </Submit>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}
