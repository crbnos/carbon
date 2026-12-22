// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import { toastServiceError } from "@carbon/query";
import {
  Badge,
  Button,
  HStack,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Spinner,
  toast,
  VStack
} from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useEffect } from "react";
import { useFetcher } from "react-router";
import { DateTime } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { Number, Submit, TextArea } from "~/components/Form";
import { usePermissions } from "~/hooks";
import { stockMovementCorrectionValidator } from "~/modules/inventory/inventory.models";
import type { StockMovement } from "~/modules/inventory/types";
import { path } from "~/utils/path";

type StockMovementCorrectionModalProps = {
  movement: StockMovement;
  open?: boolean;
  onClose: () => void;
};

// Correct a posted stock movement: the user enters the SIGNED quantity the
// movement should have been; the server books one opposite (delta) movement
// linked to the original, dated with the original's postingDate.
//
// The pre-filled effective quantity (original + all prior corrections) is
// LOADED from the route's loader, never derived from the visible page — the
// page can miss off-page corrections, and a correction row has no on-page
// descendants of its own, so a client-side sum could silently submit an
// unintended delta.
const StockMovementCorrectionModal = ({
  open = true,
  onClose,
  ...props
}: StockMovementCorrectionModalProps) => {
  return (
    <Modal
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ModalContent>
        <StockMovementCorrectionBody onClose={onClose} {...props} />
      </ModalContent>
    </Modal>
  );
};

const StockMovementCorrectionBody = ({
  movement,
  onClose
}: Omit<StockMovementCorrectionModalProps, "open">) => {
  const { t } = useLingui();
  const permissions = usePermissions();

  const effectiveFetcher = useFetcher<{ effectiveQuantity: number | null }>();
  const submitFetcher = useFetcher<{
    error: { message: string } | null;
    data: { id: string } | null;
  }>();

  const correctionPath = path.to.stockMovementCorrect(movement.id!);

  useEffect(() => {
    if (effectiveFetcher.state === "idle" && effectiveFetcher.data == null) {
      effectiveFetcher.load(correctionPath);
    }
  }, [effectiveFetcher, correctionPath]);

  useEffect(() => {
    if (submitFetcher.state !== "idle" || !submitFetcher.data) return;
    if (submitFetcher.data.error) {
      toastServiceError(submitFetcher.data);
    } else {
      toast.success(t`Stock movement corrected`);
      onClose();
    }
  }, [submitFetcher.state, submitFetcher.data, onClose, t]);

  const effectiveQuantity = effectiveFetcher.data?.effectiveQuantity ?? null;
  const isLoaded = effectiveQuantity !== null;

  return (
    <>
      {isLoaded ? (
        <ValidatedForm
          validator={stockMovementCorrectionValidator}
          method="post"
          action={correctionPath}
          defaultValues={{ correctedQuantity: effectiveQuantity }}
          fetcher={submitFetcher}
        >
          <ModalHeader>
            <ModalTitle>{t`Correct Stock Movement`}</ModalTitle>
          </ModalHeader>
          <ModalBody>
            <VStack spacing={4}>
              <HStack spacing={2} className="text-sm">
                <Enumerable value={movement.entryType} />
                <span className="text-muted-foreground">
                  <DateTime value={movement.postingDate} variant="date" />
                </span>
                <Badge variant="secondary">
                  {t`Current quantity`}: {effectiveQuantity}
                </Badge>
              </HStack>
              <p className="text-sm text-muted-foreground">
                {t`Enter the quantity this movement should have been. An opposite movement for the difference is posted next to the original, in the original's time period.`}
              </p>
              <Number
                name="correctedQuantity"
                label={t`Corrected Quantity`}
                helperText={t`Signed quantity — negative for outbound movements`}
              />
              <TextArea name="comment" label={t`Reason`} />
            </VStack>
          </ModalBody>
          <ModalFooter>
            <HStack>
              <Submit
                isDisabled={
                  !permissions.has(Permissions.Inventory.Movements.Edit) ||
                  submitFetcher.state !== "idle"
                }
              >
                {t`Correct`}
              </Submit>
              <Button variant="secondary" onClick={onClose}>
                {t`Cancel`}
              </Button>
            </HStack>
          </ModalFooter>
        </ValidatedForm>
      ) : (
        <>
          <ModalHeader>
            <ModalTitle>{t`Correct Stock Movement`}</ModalTitle>
          </ModalHeader>
          <ModalBody>
            <HStack
              spacing={2}
              className="justify-center py-8 text-muted-foreground"
            >
              <Spinner />
              <span>{t`Loading current quantity…`}</span>
            </HStack>
          </ModalBody>
        </>
      )}
    </>
  );
};

export default StockMovementCorrectionModal;
