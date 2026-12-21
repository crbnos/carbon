// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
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
import { useFetcher } from "react-router";
import { DatePicker, Submit } from "~/components/Form";
import { useCompanyToday, usePermissions } from "~/hooks";
import { fixedAssetPlaceInServiceValidator } from "~/modules/accounting/accounting.models";

type FixedAssetPlaceInServiceFormProps = {
  /** The asset's acquisition date: the earliest day it can go into service. */
  acquisitionDate: string | null;
  open?: boolean;
  onClose: () => void;
};

const FixedAssetPlaceInServiceForm = ({
  acquisitionDate,
  open = true,
  onClose
}: FixedAssetPlaceInServiceFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const fetcher = useFetcher();
  const companyToday = useCompanyToday();

  return (
    <ModalDrawerProvider type="modal">
      <ModalDrawer
        open={open}
        onOpenChange={(open) => {
          if (!open) onClose?.();
        }}
      >
        <ModalDrawerContent>
          <ValidatedForm
            validator={fixedAssetPlaceInServiceValidator}
            method="post"
            fetcher={fetcher}
            className="flex flex-col h-full"
            defaultValues={{ inServiceDate: companyToday }}
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>
                <Trans>Place in Service</Trans>
              </ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <VStack spacing={4}>
                <p className="text-sm text-muted-foreground">
                  <Trans>
                    Depreciation starts in the month of this date. Until an
                    asset is placed in service it stays on the books at cost.
                  </Trans>
                </p>
                <DatePicker
                  name="inServiceDate"
                  label={t`In-Service Date`}
                  minValue={
                    acquisitionDate
                      ? parseDate(acquisitionDate.slice(0, 10))
                      : undefined
                  }
                  maxValue={parseDate(companyToday)}
                />
              </VStack>
            </ModalDrawerBody>
            <ModalDrawerFooter>
              <HStack>
                <Submit
                  isDisabled={
                    !permissions.has(Permissions.Accounting.Assets.Edit)
                  }
                >
                  <Trans>Place in Service</Trans>
                </Submit>
                <Button size="md" variant="solid" onClick={() => onClose?.()}>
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

export default FixedAssetPlaceInServiceForm;
