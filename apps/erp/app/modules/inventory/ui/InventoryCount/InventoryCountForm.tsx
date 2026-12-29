// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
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
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { z } from "zod";
import {
  Boolean,
  Location,
  Select,
  StorageUnit,
  Submit,
  TextArea
} from "~/components/Form";
import { usePermissions } from "~/hooks";
import {
  inventoryCountValidator,
  inventoryItemTypes
} from "~/modules/inventory/inventory.models";
import { path } from "~/utils/path";

type InventoryCountFormProps = {
  initialValues: z.infer<typeof inventoryCountValidator>;
  open?: boolean;
  onClose: () => void;
};

const InventoryCountForm = ({
  initialValues,
  open = true,
  onClose
}: InventoryCountFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  // A refused create is toasted; success opens the new count.
  const fetcher = useAction();

  const [locationId, setLocationId] = useState(initialValues.locationId ?? "");

  const itemTypeOptions = inventoryItemTypes.map((type) => ({
    label: type,
    value: type
  }));

  return (
    <ModalDrawerProvider type="drawer">
      <ModalDrawer
        open={open}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <ModalDrawerContent>
          <ValidatedForm
            validator={inventoryCountValidator}
            method="post"
            action={path.to.newInventoryCount}
            defaultValues={initialValues}
            fetcher={fetcher}
            className="flex flex-col h-full"
          >
            <ModalDrawerHeader>
              <ModalDrawerTitle>{t`New Inventory Count`}</ModalDrawerTitle>
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <VStack spacing={4}>
                <Location
                  name="locationId"
                  label={t`Location`}
                  onChange={(location) => setLocationId(location?.value ?? "")}
                />
                <StorageUnit
                  name="storageUnitIds"
                  label={t`Storage Unit (optional)`}
                  locationId={locationId}
                />
                <Select
                  name="itemType"
                  label={t`Item Type (optional)`}
                  options={itemTypeOptions}
                  placeholder={t`All item types`}
                />
                <Boolean
                  name="isBlind"
                  label={t`Blind Count`}
                  description={t`Hide system quantities until the review step`}
                  bordered
                />
                <TextArea name="notes" label={t`Notes`} />
              </VStack>
            </ModalDrawerBody>
            <ModalDrawerFooter>
              <HStack>
                <Submit
                  isDisabled={
                    !permissions.has(
                      Permissions.Inventory.InventoryCount.Create
                    )
                  }
                  isLoading={fetcher.state !== "idle"}
                >
                  {t`Create & Snapshot`}
                </Submit>
                <Button size="md" variant="solid" onClick={onClose}>
                  {t`Cancel`}
                </Button>
              </HStack>
            </ModalDrawerFooter>
          </ValidatedForm>
        </ModalDrawerContent>
      </ModalDrawer>
    </ModalDrawerProvider>
  );
};

export default InventoryCountForm;
