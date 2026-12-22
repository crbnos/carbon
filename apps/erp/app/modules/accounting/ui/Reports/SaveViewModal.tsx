// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Button,
  HStack,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { Hidden, Input, Select, Submit } from "~/components/Form";
import { useUser } from "~/hooks";
import type {
  AnalyticsReportKey,
  CloseReportKey,
  CloseReportView,
  PivotState
} from "~/modules/accounting/accounting.models";
import {
  reportViewValidator,
  reportViewVisibilities
} from "~/modules/accounting/accounting.models";
import type { ReportView } from "~/modules/accounting/types";

type SaveViewModalProps = {
  reportKey: AnalyticsReportKey | CloseReportKey;
  /** The report's current state — saved as the view's config */
  state: PivotState | CloseReportView;
  /** The active saved view, if any. Editable only when owned by the current user. */
  view?: ReportView;
  open?: boolean;
  onClose: () => void;
};

const SaveViewModal = ({
  open = true,
  onClose,
  ...props
}: SaveViewModalProps) => (
  <Modal
    open={open}
    onOpenChange={(open) => {
      if (!open) onClose();
    }}
  >
    <ModalContent>
      <SaveViewBody onClose={onClose} {...props} />
    </ModalContent>
  </Modal>
);

const SaveViewBody = ({
  reportKey,
  state,
  view,
  onClose
}: Omit<SaveViewModalProps, "open">) => {
  const { t } = useLingui();
  const { id: userId } = useUser();
  const fetcher = useAction({ onSuccess: () => onClose() });

  // Only the owner edits (RLS enforces this server-side too); a shared view
  // someone else created is saved as a new view instead.
  const isEditing = !!view && view.createdBy === userId;

  const visibilityOptions = reportViewVisibilities.map((visibility) => ({
    value: visibility,
    label: visibility === "Private" ? t`Private` : t`Company`
  }));

  const onDelete = () => {
    if (!isEditing || !view) return;
    fetcher.submit({ intent: "delete-view", id: view.id }, { method: "post" });
  };

  return (
    <ValidatedForm
      validator={reportViewValidator}
      method="post"
      defaultValues={{
        id: isEditing ? view.id : undefined,
        reportKey,
        name: isEditing ? view.name : "",
        visibility: isEditing ? view.visibility : "Private",
        config: JSON.stringify(state)
      }}
      fetcher={fetcher}
      className="flex flex-col h-full"
    >
      <ModalHeader>
        <ModalTitle>
          {isEditing ? <Trans>Edit View</Trans> : <Trans>Save View</Trans>}
        </ModalTitle>
      </ModalHeader>
      <ModalBody>
        {isEditing && <Hidden name="id" />}
        <Hidden name="intent" value="save-view" />
        <Hidden name="reportKey" value={reportKey} />
        <Hidden name="config" value={JSON.stringify(state)} />
        <VStack spacing={4}>
          <Input name="name" label={t`Name`} />
          <Select
            name="visibility"
            label={t`Visibility`}
            options={visibilityOptions}
          />
        </VStack>
      </ModalBody>
      <ModalFooter>
        <HStack className="w-full justify-between">
          <div>
            {isEditing && (
              <Button
                variant="destructive"
                isLoading={
                  fetcher.state !== "idle" &&
                  fetcher.formData?.get("intent") === "delete-view"
                }
                onClick={onDelete}
              >
                <Trans>Delete</Trans>
              </Button>
            )}
          </div>
          <HStack>
            <Submit>
              <Trans>Save</Trans>
            </Submit>
            <Button size="md" variant="solid" onClick={() => onClose()}>
              <Trans>Cancel</Trans>
            </Button>
          </HStack>
        </HStack>
      </ModalFooter>
    </ValidatedForm>
  );
};

export default SaveViewModal;
