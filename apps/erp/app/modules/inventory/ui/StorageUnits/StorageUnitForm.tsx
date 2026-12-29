// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Button,
  FormControl,
  FormHelperText,
  FormLabel,
  HStack,
  Input as InputBase,
  ModalDrawer,
  ModalDrawerBody,
  ModalDrawerContent,
  ModalDrawerFooter,
  ModalDrawerHeader,
  ModalDrawerProvider,
  ModalDrawerTitle,
  useViewport,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import type { z } from "zod";
import { PrintButton } from "~/components";
import {
  Boolean,
  Hidden,
  Input,
  Location,
  StorageTypes,
  Submit,
  WorkCenter
} from "~/components/Form";
import { usePermissions } from "~/hooks";
import { storageUnitValidator } from "~/modules/inventory/inventory.models";
import { path } from "~/utils/path";
import { StorageUnitParentSelect } from "./StorageUnitParentSelect";

type StorageUnitFormProps = {
  locationId: string;
  initialValues: z.infer<typeof storageUnitValidator>;
  type?: "modal" | "drawer";
  open?: boolean;
  onClose: () => void;
  inheritedWorkCenter?: {
    workCenterId: string;
    workCenterName: string | null;
  } | null;
  /** What makes this unit non-nettable when its own flag says nettable. */
  inheritedNonNettable?: { via: "storageType" | "parent"; name: string } | null;
};

const StorageUnitForm = ({
  locationId,
  initialValues,
  open = true,
  type = "drawer",
  onClose,
  inheritedWorkCenter,
  inheritedNonNettable = null
}: StorageUnitFormProps) => {
  // A modal closes once the unit exists, so the picker that opened it can
  // select it; an error is toasted and the form stays.
  const fetcher = useAction({
    onSuccess: () => {
      if (type === "modal") onClose?.();
    }
  });
  const { t } = useLingui();
  const sourceName = inheritedNonNettable?.name;

  const permissions = usePermissions();
  const isEditing = !!initialValues?.id;
  const isDisabled = isEditing
    ? !permissions.has(Permissions.Inventory.StorageUnits.Edit)
    : !permissions.has(Permissions.Inventory.StorageUnits.Create);

  // Phones, edit only: a full-height sheet with Save in its header.
  const { isPhone } = useViewport();
  const isPhoneEdit = isEditing && isPhone;

  const saveButton = (
    <Submit isDisabled={isDisabled}>
      <Trans>Save</Trans>
    </Submit>
  );
  const printButton =
    isEditing && initialValues.id ? (
      <PrintButton
        sourceDocument="StorageUnit"
        sourceDocumentId={initialValues.id}
        locationId={locationId || undefined}
        context="inventory"
        fileRoutes={{
          pdf: (id: string, opts?: { labelSize?: string }) =>
            path.to.file.storageUnitLabelsPdf(id, opts),
          zpl: (id: string, opts?: { labelSize?: string }) =>
            path.to.file.storageUnitLabelsZpl(id, opts)
        }}
        label={isPhoneEdit ? t`Print label` : undefined}
      />
    ) : null;

  return (
    <ModalDrawerProvider type={type}>
      <ModalDrawer
        open={open}
        onOpenChange={(open) => {
          if (!open) onClose?.();
        }}
      >
        <ModalDrawerContent size={isPhoneEdit ? "full" : undefined}>
          <ValidatedForm
            data-testid={getTestId("form", "storageUnit")}
            validator={storageUnitValidator}
            method="post"
            action={
              isEditing
                ? path.to.storageUnit(initialValues.id!)
                : path.to.newStorageUnit
            }
            defaultValues={initialValues}
            fetcher={fetcher}
            className="flex flex-col h-full"
          >
            <ModalDrawerHeader
              className={
                isPhoneEdit
                  ? "max-md:flex-row max-md:items-center max-md:justify-between max-md:gap-3"
                  : undefined
              }
            >
              <ModalDrawerTitle>
                {isEditing ? t`Edit Storage Unit` : t`New Storage Unit`}
              </ModalDrawerTitle>
              {/* Last in the row, so it sits left of the sheet's × */}
              {isPhoneEdit ? (
                <div className="order-last shrink-0">{saveButton}</div>
              ) : null}
            </ModalDrawerHeader>
            <ModalDrawerBody>
              <Hidden name="id" />
              <Hidden name="type" value={type} />

              <VStack spacing={4}>
                <Input name="name" label={t`Name`} />
                <Location
                  isReadOnly={isEditing}
                  name="locationId"
                  label={t`Location`}
                />
                <StorageUnitParentSelect
                  name="parentId"
                  label={t`Parent Storage Unit`}
                  termId="storage-unit-parent"
                  locationId={locationId}
                  isOptional
                  helperText={t`Must be in the same location`}
                  excludeDescendantsOf={initialValues.id}
                />
                <StorageTypes
                  name="storageTypeIds"
                  label={t`Storage Types`}
                  termId="storage-unit-storage-types"
                  isOptional
                />
                {inheritedWorkCenter ? (
                  <FormControl>
                    <FormLabel htmlFor="workCenterId-inherited">
                      {t`Work Center`}
                    </FormLabel>
                    <InputBase
                      id="workCenterId-inherited"
                      value={inheritedWorkCenter.workCenterName ?? t`Unknown`}
                      isReadOnly
                      className="text-muted-foreground"
                    />
                    <FormHelperText>{t`Inherited from parent`}</FormHelperText>
                  </FormControl>
                ) : (
                  <WorkCenter
                    name="workCenterId"
                    label={t`Work Center`}
                    termId="storage-unit-work-center"
                    locationId={locationId}
                    isOptional
                    helperText={t`Assigns this storage unit to a work center (lineside)`}
                  />
                )}
                <Boolean
                  name="nonNettable"
                  label={t`Non-nettable`}
                  termId="non-nettable"
                  bordered
                  description={
                    inheritedNonNettable?.via === "storageType"
                      ? t`Already non-nettable through its storage type ${sourceName}`
                      : inheritedNonNettable?.via === "parent"
                        ? t`Already non-nettable through its parent ${sourceName}`
                        : t`MRP and picking ignore the stock in this unit and the units inside it. Use it for quarantine and hold areas.`
                  }
                />
                <Boolean
                  name="kitRack"
                  label={t`Kit rack`}
                  bordered
                  description={t`Holds built kits, which wait here until a station needs them. A kit rack cannot be lineside.`}
                />
              </VStack>
            </ModalDrawerBody>
            <ModalDrawerFooter>
              {isPhoneEdit ? (
                // Save is in the header; × and the overlay close the sheet.
                <div className="w-full [&>button]:w-full">{printButton}</div>
              ) : (
                <HStack>
                  {saveButton}
                  <Button size="md" variant="solid" onClick={onClose}>
                    <Trans>Cancel</Trans>
                  </Button>
                  {printButton}
                </HStack>
              )}
            </ModalDrawerFooter>
          </ValidatedForm>
        </ModalDrawerContent>
      </ModalDrawer>
    </ModalDrawerProvider>
  );
};

export default StorageUnitForm;
