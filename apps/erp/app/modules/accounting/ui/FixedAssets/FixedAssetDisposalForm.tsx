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
import { Trans, useLingui } from "@lingui/react/macro";
import { useFetcher } from "react-router";
import { DatePicker, Submit } from "~/components/Form";
import Money from "~/components/Money";
import { usePermissions, useUser } from "~/hooks";
import { fixedAssetDisposalValidator } from "~/modules/accounting/accounting.models";

type FixedAssetDisposalFormProps = {
  currentNBV: number;
  open?: boolean;
  onClose: () => void;
};

const FixedAssetDisposalForm = ({
  currentNBV,
  open = true,
  onClose
}: FixedAssetDisposalFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const fetcher = useFetcher();
  const { company } = useUser();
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
            validator={fixedAssetDisposalValidator}
            method="post"
            fetcher={fetcher}
            className="flex flex-col h-full"
            defaultValues={{
              disposalDate: ""
            }}
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>
                <Trans>Dispose Asset</Trans>
              </ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <VStack spacing={4}>
                <div className="text-sm text-muted-foreground">
                  <Trans>Current Net Book Value:</Trans>{" "}
                  <span className="font-medium text-foreground">
                    <Money
                      value={currentNBV}
                      currency={company.baseCurrencyCode}
                    />
                  </span>
                </div>
                <p className="text-sm text-muted-foreground">
                  <Trans>
                    This will write off the remaining book value of the asset.
                  </Trans>
                </p>
                <DatePicker
                  name="disposalDate"
                  label={t`Disposal Date`}
                  termId="fixed-asset-disposal-date"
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
                  <Trans>Dispose</Trans>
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

export default FixedAssetDisposalForm;
