// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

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
  ModalTitle
} from "@carbon/react";
import { Trans } from "@lingui/react/macro";
import { LuArrowUpRight, LuKeyRound } from "react-icons/lu";
import { path } from "#/utils/path";

/** Asks the signed-in account before this browser becomes a shared terminal. */
export function ConsoleModeConfirm({
  open,
  onClose,
  onConfirm,
  isPending,
  stationHasPin
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  isPending: boolean;
  /** Whether the signed-in account has a console PIN to leave console mode by. */
  stationHasPin: boolean;
}) {
  return (
    <Modal open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            <Trans>Turn on console mode?</Trans>
          </ModalTitle>
          <ModalDescription>
            {stationHasPin ? (
              <Trans>
                Operators will pin in here with their own PIN. To leave console
                mode later, enter your console PIN.
              </Trans>
            ) : (
              <Trans>Operators will pin in here with their own PIN.</Trans>
            )}
          </ModalDescription>
        </ModalHeader>
        {!stationHasPin && (
          <ModalBody>
            <Alert variant="warning">
              <LuKeyRound aria-hidden />
              <AlertTitle>
                <Trans>You have no console PIN</Trans>
              </AlertTitle>
              <AlertDescription className="text-pretty">
                <Trans>
                  Without one, signing out is the only way to leave console
                  mode.
                </Trans>{" "}
                <a
                  href={path.to.erpAccounts}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 whitespace-nowrap font-medium underline underline-offset-4"
                >
                  <Trans>Set one in Users › Accounts</Trans>
                  <LuArrowUpRight className="size-3" aria-hidden />
                </a>
              </AlertDescription>
            </Alert>
          </ModalBody>
        )}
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
