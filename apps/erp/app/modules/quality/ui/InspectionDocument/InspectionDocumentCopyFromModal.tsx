// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  FieldEmptyState,
  useControlField,
  useFormContext,
  ValidatedForm
} from "@carbon/form";
import { useAction, useLoaderQuery } from "@carbon/query";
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
  ModalOverlay,
  ModalTitle,
  toast,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import { LuTriangleAlert } from "react-icons/lu";
import { Combobox, InspectionDocument, Submit } from "~/components/Form";
import { inspectionDocumentCopyFromValidator } from "~/modules/quality/quality.models";
import type { getInspectionPlanPartsList } from "~/modules/quality/quality.service";
import { path } from "~/utils/path";

type InspectionDocumentCopyFromModalProps = {
  /** The Draft version the copy overwrites. */
  id: string;
  /** The part that version is a plan of. */
  partId: string | null;
  open: boolean;
  onClose: () => void;
  /** The plan was overwritten on the server. */
  onCopied: () => void;
};

/**
 * The plan editor's Copy From window: pick a part, then one of its inspection
 * plan versions, and the Draft plan on screen becomes a copy of it.
 */
export default function InspectionDocumentCopyFromModal({
  id,
  partId,
  open,
  onClose,
  onCopied
}: InspectionDocumentCopyFromModalProps) {
  const { t } = useLingui();
  // Held here, not in the window's body: the body goes away when the window
  // closes, and a copy that ends unheard leaves the editor on the plan as it
  // was, whose next save then writes over the copy.
  const fetcher = useAction({
    onSuccess: () => {
      toast.success(t`Inspection plan copied`);
      onCopied();
      onClose();
    }
  });

  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        // Escape and the close button wait for a copy in flight, as Cancel does.
        if (!open && !fetcher.isPending) onClose();
      }}
    >
      <ModalOverlay />
      <ModalContent>
        <CopyFromBody
          id={id}
          partId={partId}
          fetcher={fetcher}
          onClose={onClose}
        />
      </ModalContent>
    </Modal>
  );
}

function CopyFromBody({
  id,
  partId,
  fetcher,
  onClose
}: Pick<InspectionDocumentCopyFromModalProps, "id" | "partId" | "onClose"> & {
  fetcher: ReturnType<typeof useAction>;
}) {
  const { t } = useLingui();

  return (
    <ValidatedForm
      data-testid={getTestId("form", "inspectionPlan.copyFrom")}
      validator={inspectionDocumentCopyFromValidator}
      method="post"
      action={path.to.inspectionDocumentCopyFrom(id)}
      defaultValues={{ partId: "", copyFromId: "" }}
      fetcher={fetcher}
      className="flex flex-col h-full"
    >
      <ModalHeader>
        <ModalTitle>{t`Copy From Inspection Plan`}</ModalTitle>
        <ModalDescription>
          {t`Pick a part, then the inspection plan version to copy into this plan.`}
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        <VStack spacing={4}>
          <CopyFromFields id={id} ownPartId={partId} />
          <Alert variant="warning">
            <LuTriangleAlert />
            <AlertTitle>{t`Everything on this plan is replaced`}</AlertTitle>
            <AlertDescription>
              {t`Its drawing or model, balloons, characteristics, parameters, sampling rule and work instructions are deleted and replaced with a copy of the plan you pick. Its name and part stay. This cannot be undone.`}
            </AlertDescription>
          </Alert>
        </VStack>
      </ModalBody>
      <ModalFooter>
        <Button
          variant="secondary"
          isDisabled={fetcher.isPending}
          onClick={onClose}
        >
          {t`Cancel`}
        </Button>
        <Submit withBlocker={false}>{t`Copy`}</Submit>
      </ModalFooter>
    </ValidatedForm>
  );
}

/**
 * The part, then its plans: another part's plans are another list. Only a
 * part that has a plan to copy is offered, an inactive revision too: the
 * revision before a new one is often retired. The plan's own part is left out
 * when this version is the only plan version it has.
 */
function CopyFromFields({
  id,
  ownPartId
}: {
  id: string;
  ownPartId: string | null;
}) {
  const { t } = useLingui();
  const { clearError } = useFormContext();
  const [partId] = useControlField<string | undefined>("partId");
  const [, setCopyFromId] = useControlField<string>("copyFromId");
  const parts = useLoaderQuery<
    Awaited<ReturnType<typeof getInspectionPlanPartsList>>
  >(path.to.api.inspectionPlanParts);
  const partOptions = useMemo(
    () =>
      (parts.data?.data ?? [])
        .filter((part) => part.id !== ownPartId || part.versionCount > 1)
        .map((part) => ({
          value: part.id,
          label: part.partReadableId,
          helper: part.partName
        })),
    [parts.data, ownPartId]
  );

  return (
    <>
      {/* A pick is a hidden input, so nothing re-validates it: each pick
          clears the "is required" a failed submit left under it. */}
      <Combobox
        name="partId"
        label={t`Part`}
        options={partOptions}
        isLoading={parts.isFetching}
        itemHeight={44}
        emptyMessage={
          <FieldEmptyState
            title={t`No inspection plan to copy`}
            description={t`Make an inspection plan for another part, then copy it here.`}
          />
        }
        onChange={() => {
          setCopyFromId("");
          clearError("partId");
        }}
      />
      <InspectionDocument
        name="copyFromId"
        label={t`Inspection Plan`}
        itemId={partId || undefined}
        isOptional={false}
        isReadOnly={!partId}
        emptyMessage={
          <FieldEmptyState
            title={t`No other inspection plan`}
            description={t`This plan is the only one this part has.`}
          />
        }
        includeArchived
        excludeId={id}
        onChange={() => clearError("copyFromId")}
      />
    </>
  );
}
