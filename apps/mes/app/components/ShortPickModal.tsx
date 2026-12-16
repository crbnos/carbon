// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Hidden, NumberControlled, ValidatedForm } from "@carbon/form";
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
import { useEffect, useRef, useState } from "react";
import { useFetcher } from "react-router";
import { pickQuantityValidator } from "#/services/models";
import { path } from "#/utils/path";

type ShortPickModalProps = {
  pickingListId: string;
  lineId: string;
  itemName: string;
  quantityToPick: number;
  quantityPicked: number;
  unitOfMeasureCode?: string | null;
  open?: boolean;
  onClose: () => void;
};

export function ShortPickModal({
  open = true,
  onClose,
  ...props
}: ShortPickModalProps) {
  return (
    <Modal open={open} onOpenChange={(open) => !open && onClose()}>
      <ModalContent>
        <ShortPickBody onClose={onClose} {...props} />
      </ModalContent>
    </Modal>
  );
}

function ShortPickBody({
  pickingListId,
  lineId,
  itemName,
  quantityToPick,
  quantityPicked,
  unitOfMeasureCode,
  onClose
}: Omit<ShortPickModalProps, "open">) {
  const { t } = useLingui();
  const fetcher = useFetcher<{ success: boolean; message?: string }>();
  const [quantity, setQuantity] = useState(
    quantityPicked > 0 ? quantityPicked : quantityToPick
  );
  const submitted = useRef(false);
  const isSubmitting = fetcher.state !== "idle";

  useEffect(() => {
    if (submitted.current && fetcher.state === "idle") {
      if (fetcher.data?.success === false) toast.error(fetcher.data.message);
      onClose();
    }
  }, [fetcher.state, fetcher.data, onClose]);

  return (
    <ValidatedForm
      method="post"
      action={path.to.pickingLineQuantity(pickingListId)}
      validator={pickQuantityValidator}
      defaultValues={{
        pickingListLineId: lineId,
        quantity,
        markShort: "true"
      }}
      fetcher={fetcher}
      onSubmit={() => {
        submitted.current = true;
      }}
    >
      <ModalHeader>
        <ModalTitle>{t`Short pick ${itemName}`}</ModalTitle>
        <ModalDescription>
          <Trans>How many were actually picked?</Trans>
        </ModalDescription>
      </ModalHeader>
      <ModalBody>
        <Hidden name="pickingListLineId" />
        <Hidden name="markShort" value="true" />
        <NumberControlled
          name="quantity"
          label={
            unitOfMeasureCode
              ? `${t`Picked quantity`} (${unitOfMeasureCode})`
              : t`Picked quantity`
          }
          value={quantity}
          onChange={setQuantity}
          minValue={0}
          maxValue={quantityToPick}
          size="lg"
        />
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" size="lg" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" size="lg" isLoading={isSubmitting}>
          <Trans>Mark Short</Trans>
        </Button>
      </ModalFooter>
    </ValidatedForm>
  );
}

export default ShortPickModal;
