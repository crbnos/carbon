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
import { getTestId } from "@carbon/testing";
import { INPUT_FORMAT } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import { useFetcher } from "react-router";
import { DatePicker, Number, Submit } from "~/components/Form";
import { useCurrencyDecimals, usePermissions, useUser } from "~/hooks";
import { fixedAssetRegisterValidator } from "~/modules/accounting/accounting.models";

type FixedAssetRegisterFormProps = {
  open?: boolean;
  onClose: () => void;
};

const FixedAssetRegisterForm = ({
  open = true,
  onClose
}: FixedAssetRegisterFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const { company } = useUser();
  const currencyDecimals = useCurrencyDecimals(
    company?.baseCurrencyCode ?? "USD"
  );
  const fetcher = useFetcher();

  return (
    <ModalDrawerProvider type="drawer">
      <ModalDrawer
        open={open}
        onOpenChange={(open) => {
          if (!open) onClose?.();
        }}
      >
        <ModalDrawerContent>
          <ValidatedForm
            data-testid={getTestId("form", "fixedAsset.register")}
            validator={fixedAssetRegisterValidator}
            method="post"
            fetcher={fetcher}
            className="flex flex-col h-full"
            defaultValues={{
              acquisitionCost: 0,
              acquisitionDate: "",
              accumulatedDepreciation: 0,
              depreciationStartDate: ""
            }}
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>
                <Trans>Register Existing Asset</Trans>
              </ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <VStack spacing={4}>
                <Number
                  name="acquisitionCost"
                  label={t`Acquisition Cost`}
                  termId="fixed-asset-acquisition-cost"
                  minValue={0}
                  formatOptions={INPUT_FORMAT.money(
                    company?.baseCurrencyCode ?? "USD",
                    currencyDecimals
                  )}
                />
                <DatePicker
                  name="acquisitionDate"
                  label={t`Acquisition Date`}
                />
                <Number
                  name="accumulatedDepreciation"
                  label={t`Accumulated Depreciation`}
                  termId="fixed-asset-opening-accumulated-depreciation"
                  minValue={0}
                  formatOptions={INPUT_FORMAT.money(
                    company?.baseCurrencyCode ?? "USD",
                    currencyDecimals
                  )}
                />
                <DatePicker
                  name="depreciationStartDate"
                  label={t`Depreciation Start Date`}
                  termId="fixed-asset-depreciation-start-date"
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
                  <Trans>Register</Trans>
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

export default FixedAssetRegisterForm;
