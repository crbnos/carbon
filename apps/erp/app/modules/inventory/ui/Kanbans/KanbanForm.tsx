// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import {
  Boolean,
  Hidden,
  SelectControlled,
  useAutofillQuery,
  ValidatedForm
} from "@carbon/form";
import {
  Button,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  HStack,
  toastError,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { z } from "zod";
import { Enumerable } from "~/components/Enumerable";
import {
  ConversionFactor,
  Item,
  Location,
  Number,
  SequenceOrCustomId,
  StorageUnit,
  Submit,
  Supplier,
  UnitOfMeasure
} from "~/components/Form";
import { useUser } from "~/hooks";
import {
  kanbanReplenishmentSystemTypes,
  kanbanValidator
} from "~/modules/inventory/inventory.models";
import type { MethodItemType } from "~/modules/shared/types";

type KanbanFormValues = z.infer<typeof kanbanValidator>;

type KanbanFormProps = {
  initialValues: KanbanFormValues;
  locationId?: string;
  open?: boolean;
  onClose: () => void;
};

const KanbanForm = ({
  initialValues,
  open = true,
  onClose
}: KanbanFormProps) => {
  const { t } = useLingui();
  const [selectedReplenishmentSystem, setSelectedReplenishmentSystem] =
    useState<string>(initialValues.replenishmentSystem || "Buy");

  const isEditing = !!initialValues.id;

  const [storageUnitId, setStorageUnitId] = useState<string | null>(
    initialValues.storageUnitId || null
  );
  const [fromStorageUnitId, setFromStorageUnitId] = useState<string | null>(
    initialValues.fromStorageUnitId || null
  );
  const [itemType, setItemType] = useState<MethodItemType | "Item">("Item");
  const [itemId, setItemId] = useState<string>(initialValues.itemId || "");

  const [supplierId, setSupplierId] = useState<string>(
    initialValues.supplierId || ""
  );
  const [purchaseUnitOfMeasureCode, setPurchaseUnitOfMeasureCode] =
    useState<string>(initialValues.purchaseUnitOfMeasureCode || "");
  const [inventoryUnitOfMeasureCode, setInventoryUnitOfMeasureCode] =
    useState<string>("");
  const [conversionFactor, setConversionFactor] = useState<number>(
    initialValues.conversionFactor || 1
  );

  const { carbon } = useCarbon();
  const { company } = useUser();

  const [locationId, setLocationId] = useState<string>(
    initialValues.locationId || ""
  );

  const [autoRelease, setAutoRelease] = useState<boolean>(
    initialValues.autoRelease || false
  );
  const [autoStartJob, setAutoStartJob] = useState<boolean>(
    initialValues.autoStartJob || false
  );

  // The fields a picked item or supplier fills.
  const filled = {
    replenishmentSystem: selectedReplenishmentSystem,
    storageUnitId,
    inventoryUnitOfMeasureCode,
    purchaseUnitOfMeasureCode,
    conversionFactor
  };
  const fill = (patch: Partial<typeof filled>) => {
    if (patch.replenishmentSystem !== undefined)
      setSelectedReplenishmentSystem(patch.replenishmentSystem);
    if (patch.storageUnitId !== undefined)
      setStorageUnitId(patch.storageUnitId);
    if (patch.inventoryUnitOfMeasureCode !== undefined)
      setInventoryUnitOfMeasureCode(patch.inventoryUnitOfMeasureCode);
    if (patch.purchaseUnitOfMeasureCode !== undefined)
      setPurchaseUnitOfMeasureCode(patch.purchaseUnitOfMeasureCode);
    if (patch.conversionFactor !== undefined)
      setConversionFactor(patch.conversionFactor);
  };

  // Picking an item fills its replenishment, its default storage unit at the
  // location, its unit, and the purchase unit of the picked supplier's part.
  const itemAutofill = useAutofillQuery({
    key: ["kanban-item", itemId],
    enabled: !!itemId,
    query: async () => {
      const [item, storageUnit] = await Promise.all([
        carbon
          .from("item")
          .select("replenishmentSystem, unitOfMeasureCode")
          .eq("id", itemId)
          .single(),
        carbon
          .from("pickMethod")
          .select("defaultStorageUnitId")
          .eq("itemId", itemId)
          .eq("companyId", company.id)
          .eq("locationId", locationId)
          .maybeSingle()
      ]);
      if (item.error) throw item.error;
      if (!supplierId) {
        return {
          item: item.data,
          storageUnit: storageUnit.data,
          supplierPart: null,
          supplierPartError: null
        };
      }
      const { data: supplierPart, error: supplierPartError } = await carbon
        .from("supplierPart")
        .select("supplierUnitOfMeasureCode, conversionFactor")
        .eq("itemId", itemId)
        .eq("supplierId", supplierId)
        .eq("companyId", company.id)
        .maybeSingle();
      return {
        item: item.data,
        storageUnit: storageUnit.data,
        supplierPart,
        supplierPartError
      };
    },
    values: filled,
    fields: ({ item, storageUnit, supplierPart }): Partial<typeof filled> => {
      const itemUnitOfMeasure = item.unitOfMeasureCode || "";
      return {
        // The item-level enum can be "Buy and Make", which a kanban cannot be —
        // map anything other than "Make" (incl. "Buy and Make"/null) to "Buy".
        // A user who already chose Transfer keeps it: the item's own
        // replenishment says nothing about moving stock between storage units.
        replenishmentSystem:
          selectedReplenishmentSystem === "Transfer"
            ? undefined
            : item.replenishmentSystem === "Make"
              ? "Make"
              : "Buy",
        storageUnitId: storageUnit?.defaultStorageUnitId || undefined,
        inventoryUnitOfMeasureCode: itemUnitOfMeasure,
        purchaseUnitOfMeasureCode:
          supplierPart?.supplierUnitOfMeasureCode || itemUnitOfMeasure,
        conversionFactor: supplierPart?.conversionFactor || 1
      };
    },
    onFill: (patch, { supplierPartError }) => {
      fill(patch);
      if (supplierPartError) {
        toastError(t`Failed to load the supplier part`, supplierPartError);
      }
    }
  });

  // Picking a supplier for a picked item fills the purchase unit of its part.
  const supplierAutofill = useAutofillQuery({
    key: ["kanban-supplier", supplierId],
    enabled: !!supplierId,
    query: async () => {
      if (!itemId) return { itemId, supplierPart: null };
      const { data, error } = await carbon
        .from("supplierPart")
        .select("supplierUnitOfMeasureCode, conversionFactor")
        .eq("itemId", itemId)
        .eq("supplierId", supplierId)
        .eq("companyId", company.id)
        .maybeSingle();
      if (error) throw error;
      return { itemId, supplierPart: data };
    },
    values: filled,
    // An answer for an item the person has since replaced fills nothing.
    fields: (answer): Partial<typeof filled> =>
      answer.supplierPart && answer.itemId === itemId
        ? {
            purchaseUnitOfMeasureCode:
              answer.supplierPart.supplierUnitOfMeasureCode ||
              inventoryUnitOfMeasureCode,
            conversionFactor: answer.supplierPart.conversionFactor || 1
          }
        : {},
    onFill: fill
  });

  const onLocationChange = (value: { value: string } | null) => {
    setLocationId(value?.value || "");
    setStorageUnitId(null);
    setFromStorageUnitId(null);
  };

  const isTransfer = selectedReplenishmentSystem === "Transfer";

  return (
    <Drawer
      open={open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerContent>
        <ValidatedForm
          data-testid={getTestId("form", "kanban")}
          method="post"
          validator={kanbanValidator}
          defaultValues={initialValues}
          className="flex flex-col h-full"
        >
          <DrawerHeader>
            <DrawerTitle>
              {isEditing ? t`Edit Kanban` : t`New Kanban`}
            </DrawerTitle>
            <DrawerDescription>
              {isEditing
                ? t`Update the kanban information for scan-based replenishment.`
                : t`Create a new kanban card for scan-based replenishment.`}
            </DrawerDescription>
          </DrawerHeader>
          <DrawerBody>
            {isEditing && <Hidden name="id" value={initialValues.id} />}
            {selectedReplenishmentSystem === "Make" && (
              <Hidden
                name="purchaseUnitOfMeasureCode"
                value={purchaseUnitOfMeasureCode}
              />
            )}
            <VStack spacing={4}>
              <div className="grid grid-cols-1 gap-4 w-full">
                <Item
                  name="itemId"
                  label={t`Item`}
                  type={itemType}
                  locationId={locationId || undefined}
                  onTypeChange={(t) => setItemType(t as MethodItemType)}
                  isLoading={itemAutofill.isFetching}
                  onChange={(value) => {
                    if (value) setItemId(value.value);
                  }}
                  isReadOnly={isEditing}
                />

                {!isTransfer && (
                  <Number
                    name="quantity"
                    label={t`Quantity`}
                    minValue={1}
                    helperText={t`The quantity of the item to be reordered on scan-based replenishment.`}
                  />
                )}

                <SelectControlled
                  value={selectedReplenishmentSystem}
                  name="replenishmentSystem"
                  label={t`Replenishment System`}
                  termId="replenishment-system"
                  onChange={(value) => {
                    if (value) {
                      setSelectedReplenishmentSystem(value.value);
                    }
                  }}
                  options={kanbanReplenishmentSystemTypes.map((type) => ({
                    value: type,
                    label: <Enumerable value={type} />
                  }))}
                />

                {selectedReplenishmentSystem === "Buy" && (
                  <>
                    <Supplier
                      name="supplierId"
                      label={t`Supplier`}
                      value={supplierId}
                      isLoading={supplierAutofill.isFetching}
                      onChange={(value) => {
                        setSupplierId(value?.value || "");
                        // A cleared supplier leaves the inventory unit.
                        if (!value?.value) {
                          setPurchaseUnitOfMeasureCode(
                            inventoryUnitOfMeasureCode
                          );
                          setConversionFactor(1);
                        }
                      }}
                    />

                    <UnitOfMeasure
                      name="purchaseUnitOfMeasureCode"
                      label={t`Purchase Unit of Measure`}
                      termId="purchase-unit-of-measure"
                      value={purchaseUnitOfMeasureCode}
                      onChange={(value) => {
                        if (
                          value &&
                          typeof value === "object" &&
                          "value" in value
                        ) {
                          setPurchaseUnitOfMeasureCode(value.value);
                        } else {
                          setPurchaseUnitOfMeasureCode("");
                        }
                      }}
                    />

                    <ConversionFactor
                      name="conversionFactor"
                      label={t`Conversion Factor`}
                      termId="conversion-factor"
                      inventoryCode={inventoryUnitOfMeasureCode}
                      purchasingCode={purchaseUnitOfMeasureCode}
                      value={conversionFactor}
                      onChange={setConversionFactor}
                      helperText={t`Number of inventory units per purchase unit`}
                    />
                  </>
                )}

                <Location
                  name="locationId"
                  label={t`Location`}
                  onChange={onLocationChange}
                  isReadOnly={isEditing}
                />

                {isTransfer && (
                  <StorageUnit
                    name="fromStorageUnitId"
                    label={t`From Storage Unit`}
                    locationId={locationId}
                    value={fromStorageUnitId ?? undefined}
                    onChange={(value) =>
                      setFromStorageUnitId(value?.id ?? null)
                    }
                  />
                )}

                <StorageUnit
                  name="storageUnitId"
                  label={isTransfer ? t`To Storage Unit` : t`Storage Unit`}
                  locationId={locationId}
                  value={storageUnitId ?? undefined}
                  onChange={(value) => setStorageUnitId(value?.id ?? null)}
                />

                {isTransfer && (
                  <>
                    <Number
                      name="quantity"
                      label={t`Quantity`}
                      minValue={1}
                      helperText={t`The quantity moved from the From storage unit on each signal.`}
                    />
                    <Number
                      name="replenishmentLevel"
                      label={t`Replenishment Level`}
                      termId="kanban-replenishment-level"
                      minValue={0}
                      helperText={t`When the projected quantity in the To storage unit drops below this level, a Released stock transfer for Quantity is created. Leave blank for scan-only.`}
                    />
                  </>
                )}

                {selectedReplenishmentSystem === "Make" && (
                  <>
                    <Boolean
                      name="autoRelease"
                      label={t`Auto Release`}
                      termId="kanban-auto-release"
                      bordered
                      value={autoRelease}
                      onChange={(value) => {
                        setAutoRelease(value);
                        if (!value) {
                          setAutoStartJob(false);
                        }
                      }}
                      description={t`Automatically release the job when the kanban is scanned`}
                    />
                    <Boolean
                      name="autoStartJob"
                      label={t`Auto Start Job`}
                      termId="kanban-auto-start-job"
                      bordered
                      value={autoStartJob}
                      onChange={setAutoStartJob}
                      isDisabled={!autoRelease}
                      description={
                        autoRelease
                          ? t`Automatically start the job when the kanban is scanned`
                          : t`Auto release must be enabled to start a job automatically`
                      }
                    />
                    <SequenceOrCustomId
                      name="completedBarcodeOverride"
                      label={t`Completion Barcode`}
                      termId="kanban-completion-barcode"
                      table="kanban"
                      placeholder={t`Auto-generated QR Code`}
                    />
                  </>
                )}
              </div>
            </VStack>
          </DrawerBody>
          <DrawerFooter>
            <HStack>
              <Button type="button" variant="ghost" onClick={onClose}>
                <Trans>Cancel</Trans>
              </Button>
              <Submit withBlocker={false}>
                {isEditing ? (
                  <Trans>Update Kanban</Trans>
                ) : (
                  <Trans>Create Kanban</Trans>
                )}
              </Submit>
            </HStack>
          </DrawerFooter>
        </ValidatedForm>
      </DrawerContent>
    </Drawer>
  );
};

export default KanbanForm;
