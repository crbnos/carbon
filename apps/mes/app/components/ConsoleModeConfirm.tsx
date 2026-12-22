// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Button,
  Modal,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle
} from "@carbon/react";
import { Trans } from "@lingui/react/macro";

/** Asks before this browser becomes a shared terminal. */
export function ConsoleModeConfirm({
  open,
  onClose,
  onConfirm,
  isPending,
  stationName
}: {
  /** The account signed in on this browser: the one whose PIN leaves console mode. */
  stationName: string;
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  isPending: boolean;
}) {
  return (
    <Modal open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            <Trans>Turn on console mode?</Trans>
          </ModalTitle>
          <ModalDescription>
            <Trans>
              This browser becomes a shared terminal signed in as {stationName}.
              Operators pin in with their own PIN. To leave console mode, enter
              the console PIN of {stationName}, or sign out of the terminal.
            </Trans>
          </ModalDescription>
        </ModalHeader>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button onClick={onConfirm} isLoading={isPending}>
            <Trans>Turn on console mode</Trans>
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
