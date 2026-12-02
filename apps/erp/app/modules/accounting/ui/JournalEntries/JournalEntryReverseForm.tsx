// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ValidatedForm } from "@carbon/form";
import {
  Button,
  HStack,
  ModalDrawer,
  ModalDrawerBody,
  ModalDrawerContent,
  ModalDrawerFooter,
  ModalDrawerHeader,
  ModalDrawerProvider,
  ModalDrawerTitle,
  VStack
} from "@carbon/react";
import { parseDate } from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { DatePicker, Submit } from "~/components/Form";
import { useCompanyToday } from "~/hooks";
import { journalEntryReverseValidator } from "../../accounting.models";
import { latestReversalDate } from "../../accounting.utils";

type JournalEntryReverseFormProps = {
  action: string;
  journalEntryId: string;
  /** The original's posting date: the earliest date a reversal can take. */
  postingDate: string;
  onClose: () => void;
};

const JournalEntryReverseForm = ({
  action,
  journalEntryId,
  postingDate,
  onClose
}: JournalEntryReverseFormProps) => {
  const { t } = useLingui();
  const companyToday = useCompanyToday();
  // Today, unless the entry is dated later than today.
  const defaultDate = companyToday < postingDate ? postingDate : companyToday;

  return (
    <ModalDrawerProvider type="modal">
      <ModalDrawer
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <ModalDrawerContent>
          <ValidatedForm
            validator={journalEntryReverseValidator}
            method="post"
            action={action}
            className="flex flex-col h-full"
            defaultValues={{ postingDate: defaultDate }}
            // The action redirects back to this page, so close the dialog;
            // a refusal shows as the flash.
            onAfterSubmit={onClose}
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>
                <Trans>Reverse {journalEntryId}</Trans>
              </ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <VStack spacing={4}>
                <p className="text-sm text-muted-foreground">
                  <Trans>
                    Posts a new entry with every amount negated, on the date you
                    choose, and marks this entry Reversed. The date cannot be
                    before this entry's posting date or in a closed period.
                  </Trans>
                </p>
                <DatePicker
                  name="postingDate"
                  label={t`Reversal Date`}
                  minValue={parseDate(postingDate)}
                  maxValue={parseDate(
                    latestReversalDate(postingDate, companyToday)
                  )}
                />
              </VStack>
            </ModalDrawerBody>
            <ModalDrawerFooter>
              <HStack>
                <Submit>
                  <Trans>Reverse Entry</Trans>
                </Submit>
                <Button size="md" variant="solid" onClick={onClose}>
                  <Trans>Cancel</Trans>
                </Button>
              </HStack>
            </ModalDrawerFooter>
          </ValidatedForm>
        </ModalDrawerContent>
      </ModalDrawer>
    </ModalDrawerProvider>
  );
};

export default JournalEntryReverseForm;
