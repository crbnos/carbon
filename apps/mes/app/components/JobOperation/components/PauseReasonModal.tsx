// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Hidden, Submit, TextArea, ValidatedForm } from "@carbon/form";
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
import type { FetcherWithComponents } from "react-router";
import { pauseValidator } from "#/services/models";
import { path } from "#/utils/path";
import { presentFields, type TimerFields } from "#/utils/startGates";
import PauseReason from "./PauseReason";

/**
 * The Pause while the company requires a reason: posts the End through the
 * timer control's own fetcher, so its optimistic "paused" state still shows.
 */
export function PauseReasonModal({
  open,
  fetcher,
  fields,
  onClose
}: {
  open: boolean;
  fetcher: FetcherWithComponents<unknown>;
  /** The timer form's own fields; the End ignores all but the event id. */
  fields: TimerFields;
  onClose: () => void;
}) {
  const { t } = useLingui();
  return (
    <Modal open={open} onOpenChange={(open) => !open && onClose()}>
      <ModalContent>
        <ValidatedForm
          action={path.to.productionEvent}
          method="post"
          validator={pauseValidator}
          fetcher={fetcher}
          onSubmit={onClose}
        >
          <ModalHeader>
            <ModalTitle>{t`Pause`}</ModalTitle>
            <ModalDescription>{t`Why are you pausing?`}</ModalDescription>
          </ModalHeader>
          <ModalBody>
            {presentFields({ ...fields, action: "End" }).map(
              ([name, value]) => (
                <Hidden key={name} name={name} value={value} />
              )
            )}
            <div className="flex flex-col gap-4">
              <PauseReason
                name="pauseReasonId"
                label={t`Pause reason`}
                size="lg"
              />
              <TextArea name="notes" label={t`Note`} size="lg" />
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="secondary" onClick={onClose}>
              {t`Cancel`}
            </Button>
            <Submit>{t`Pause`}</Submit>
          </ModalFooter>
        </ValidatedForm>
      </ModalContent>
    </Modal>
  );
}
