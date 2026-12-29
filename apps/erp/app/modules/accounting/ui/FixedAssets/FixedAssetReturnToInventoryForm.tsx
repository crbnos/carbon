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
import { useState } from "react";
import { useFetcher } from "react-router";
import type { z } from "zod";
import { DatePicker, Location, StorageUnit, Submit } from "~/components/Form";
import Money from "~/components/Money";
import { usePermissions, useUser } from "~/hooks";
import { fixedAssetReturnToInventoryValidator } from "~/modules/accounting/accounting.models";

type FixedAssetReturnToInventoryFormProps = {
  initialValues: z.infer<typeof fixedAssetReturnToInventoryValidator>;
  currentNBV: number;
  itemId: string;
  open?: boolean;
  onClose: () => void;
};

const FixedAssetReturnToInventoryForm = ({
  initialValues,
  currentNBV,
  itemId,
  open = true,
  onClose
}: FixedAssetReturnToInventoryFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const fetcher = useFetcher();
  const { company } = useUser();
  const [locationId, setLocationId] = useState(initialValues.locationId ?? "");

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
            validator={fixedAssetReturnToInventoryValidator}
            method="post"
            fetcher={fetcher}
            className="flex flex-col h-full"
            defaultValues={initialValues}
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>
                <Trans>Return to Inventory</Trans>
              </ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <VStack spacing={4}>
                <div className="text-sm text-muted-foreground">
                  <Trans>Current Net Book Value:</Trans>{" "}
                  <span className="font-medium text-foreground tabular-nums">
                    <Money
                      value={currentNBV}
                      currency={company.baseCurrencyCode}
                    />
                  </span>
                </div>
                <p className="text-sm text-muted-foreground">
                  <Trans>
                    The unit goes back into stock at its net book value and the
                    asset is closed with no gain or loss.
                  </Trans>
                </p>
                <Location
                  name="locationId"
                  label={t`Location`}
                  onChange={(value) => setLocationId(value?.value ?? "")}
                />
                <StorageUnit
                  name="storageUnitId"
                  label={t`Storage Unit`}
                  locationId={locationId}
                  itemId={itemId}
                  isOptional
                />
                <DatePicker name="transferDate" label={t`Transfer Date`} />
              </VStack>
            </ModalDrawerBody>
            <ModalDrawerFooter>
              <HStack>
                <Submit
                  isDisabled={
                    !permissions.has(Permissions.Accounting.Assets.Create)
                  }
                >
                  <Trans>Return to Inventory</Trans>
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

export default FixedAssetReturnToInventoryForm;
