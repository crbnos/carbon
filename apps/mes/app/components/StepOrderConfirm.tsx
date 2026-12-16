// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle
} from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import type { OutOfOrderRefusal } from "#/services/models";

/** A timer response that refused a Start under step order Warn, or null. */
export function outOfOrderRefusal(data: unknown): OutOfOrderRefusal | null {
  return data && typeof data === "object" && "outOfOrder" in data
    ? (data as OutOfOrderRefusal)
    : null;
}

/** Asks before a Start under step order Warn; Start anyway resubmits it with `allowOutOfOrder`. */
export function StepOrderConfirm({
  open,
  steps,
  onConfirm,
  onCancel
}: {
  open: boolean;
  steps: string[];
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  return (
    <Modal open={open} onOpenChange={(open) => !open && onCancel()}>
      <ModalContent>
        <ModalHeader>
          <ModalTitle>{t`Start before earlier steps are finished?`}</ModalTitle>
          <ModalDescription>{t`These steps are not finished yet:`}</ModalDescription>
        </ModalHeader>
        <ModalBody>
          <ul className="list-disc pl-5 text-sm">
            {steps.map((step, index) => (
              <li key={`${index}-${step}`}>{step}</li>
            ))}
          </ul>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={onCancel}>
            {t`Cancel`}
          </Button>
          <Button onClick={onConfirm}>{t`Start anyway`}</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
