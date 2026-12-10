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
import { Trans, useLingui } from "@lingui/react/macro";
import { nanoid } from "nanoid";
import { useState } from "react";
import type { z } from "zod";
import {
  DatePicker,
  Hidden,
  Item,
  Location,
  Number,
  Submit,
  TextArea
} from "~/components/Form";
import { purchaseRequisitionValidator } from "~/modules/purchasing/purchasing.models";
import { path } from "~/utils/path";

type PurchaseRequisitionFormProps = {
  initialValues: Omit<z.infer<typeof purchaseRequisitionValidator>, "id">;
  /** The job's readable id, shown when the request is for a job. */
  jobReadableId?: string | null;
  open?: boolean;
  onClose: () => void;
};

const PurchaseRequisitionForm = ({
  initialValues,
  jobReadableId,
  open = true,
  onClose
}: PurchaseRequisitionFormProps) => {
  const { t } = useLingui();
  // One id per opened form: a double submit or a retry finds the first request.
  const [id] = useState(() => `preq_${nanoid()}`);

  return (
    <ModalDrawerProvider type="modal">
      <ModalDrawer
        open={open}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <ModalDrawerContent>
          <ValidatedForm
            validator={purchaseRequisitionValidator}
            method="post"
            action={path.to.newPurchaseRequisition}
            defaultValues={{ ...initialValues, id }}
            className="flex flex-col h-full"
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>
                <Trans>Request Purchase</Trans>
              </ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <Hidden name="id" />
              <Hidden name="jobId" />
              <VStack spacing={4}>
                <Item
                  name="itemId"
                  label={t`Part`}
                  type="Item"
                  validItemTypes={["Part", "Material", "Tool", "Consumable"]}
                  replenishmentSystem="Buy"
                  latestRevisionOnly
                />
                <Number name="quantity" label={t`Quantity`} minValue={0} />
                <DatePicker name="neededBy" label={t`Needed By`} />
                <Location name="locationId" label={t`Location`} />
                {jobReadableId && (
                  <p className="text-sm text-muted-foreground">
                    <Trans>For job {jobReadableId}</Trans>
                  </p>
                )}
                <TextArea name="note" label={t`Note`} />
              </VStack>
            </ModalDrawerBody>
            <ModalDrawerFooter>
              <HStack>
                <Submit hideShortcutKey>
                  <Trans>Send Requisition</Trans>
                </Submit>
                <Button size="md" variant="solid" onClick={() => onClose()}>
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

export default PurchaseRequisitionForm;
