// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { Permissions } from "@carbon/database/access";
import { DatePicker, useAutofillQuery, ValidatedForm } from "@carbon/form";
import {
  Badge,
  CardAction,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuIcon,
  DropdownMenuItem,
  DropdownMenuTrigger,
  HStack,
  IconButton,
  MENU_ITEM_SHORTCUTS,
  ModalCard,
  ModalCardBody,
  ModalCardContent,
  ModalCardDescription,
  ModalCardFooter,
  ModalCardHeader,
  ModalCardProvider,
  ModalCardTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useDisclosure,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { BsThreeDotsVertical } from "react-icons/bs";
import { LuBox, LuReceipt, LuTrash } from "react-icons/lu";
import { useParams } from "react-router";
import type { z } from "zod";
import {
  Account,
  ArrayNumeric,
  ConversionFactor,
  CostCenter,
  CustomFormFields,
  Hidden,
  InputControlled,
  Item,
  Submit,
  UnitOfMeasure
} from "~/components/Form";
import { usePermissions, useRouteData, useUser } from "~/hooks";
import { purchaseLineAccountClasses } from "~/modules/invoicing/invoicing.models";
import { EACH_UNIT_OF_MEASURE_CODE } from "~/modules/items/items.models";
import {
  isSupplierQuoteLocked,
  supplierQuoteLineValidator
} from "~/modules/purchasing/purchasing.models";
import type { SupplierQuote } from "~/modules/purchasing/types";
import type { MethodItemType } from "~/modules/shared/types";
import { path } from "~/utils/path";
import DeleteSupplierQuoteLine from "./DeleteSupplierQuoteLine";

type SupplierQuoteLineFormProps = {
  initialValues: z.infer<typeof supplierQuoteLineValidator> & {
    itemType: MethodItemType;
  };
  type?: "card" | "modal";
  open?: boolean;
  onClose?: () => void;
};

const SupplierQuoteLineForm = ({
  initialValues,
  type,
  open = true,
  onClose
}: SupplierQuoteLineFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const { company } = useUser();
  const { carbon } = useCarbon();

  const { id } = useParams();

  if (!id) throw new Error("id not found");

  const routeData = useRouteData<{
    quote: SupplierQuote;
  }>(path.to.supplierQuote(id));

  const isLocked = isSupplierQuoteLocked(routeData?.quote?.status);

  const isEditing = initialValues.id !== undefined;
  const isGLAccount = initialValues.supplierQuoteLineType === "G/L Account";
  const [activeTab, setActiveTab] = useState<"direct" | "indirect">(
    isGLAccount ? "indirect" : "direct"
  );

  const [indirectData, setIndirectData] = useState<{
    accountId: string;
    costCenterId: string;
    description: string;
    requiredDate: string | null;
  }>({
    accountId: initialValues.accountId ?? "",
    costCenterId: initialValues.costCenterId ?? "",
    description: initialValues.description ?? "",
    requiredDate: initialValues.requiredDate ?? null
  });

  const [itemType, setItemType] = useState(initialValues.itemType);
  // The state is typed as a method item type, but an existing line (or a
  // selected item) can be a Service at runtime.
  const isService = (itemType as string) === "Service";
  const [itemData, setItemData] = useState<{
    supplierPartId: string;
    description: string;
    itemId: string;
    inventoryUom: string;
    purchaseUom: string;
    conversionFactor: number;
  }>({
    supplierPartId: initialValues.supplierPartId ?? "",
    itemId: initialValues.itemId ?? "",
    description: initialValues.description ?? "",
    inventoryUom: initialValues.inventoryUnitOfMeasureCode ?? "",
    purchaseUom: initialValues.purchaseUnitOfMeasureCode ?? "",
    conversionFactor: initialValues.conversionFactor ?? 1
  });

  const supplierId = routeData?.quote?.supplierId;

  // Picking a part fills its description and units, and the supplier's part
  // number while that is empty.
  const itemAutofill = useAutofillQuery({
    key: ["supplier-quote-line", itemData.itemId],
    enabled: Boolean(itemData.itemId),
    query: async () => {
      const [item, supplierPart] = await Promise.all([
        carbon
          .from("item")
          .select("name, readableIdWithRevision, type, unitOfMeasureCode")
          .eq("id", itemData.itemId)
          .eq("companyId", company.id)
          .single(),
        carbon
          .from("supplierPart")
          .select("supplierPartId, supplierUnitOfMeasureCode, conversionFactor")
          .eq("itemId", itemData.itemId)
          .eq("supplierId", supplierId ?? "")
          .maybeSingle()
      ]);
      if (item.error) throw item.error;
      return { item: item.data, supplierPart: supplierPart.data };
    },
    values: itemData,
    fields: ({ item, supplierPart }) => {
      // A service is always bought and "stocked" in EA, 1:1.
      const isServiceItem = item.type === "Service";
      return {
        description: item.name ?? "",
        inventoryUom: isServiceItem
          ? EACH_UNIT_OF_MEASURE_CODE
          : (item.unitOfMeasureCode ?? "EA"),
        purchaseUom: isServiceItem
          ? EACH_UNIT_OF_MEASURE_CODE
          : (supplierPart?.supplierUnitOfMeasureCode ??
            item.unitOfMeasureCode ??
            "EA"),
        conversionFactor: isServiceItem
          ? 1
          : (supplierPart?.conversionFactor ?? 1),
        ...(supplierPart && !itemData.supplierPartId
          ? { supplierPartId: supplierPart.supplierPartId ?? "" }
          : {})
      };
    },
    onFill: (patch, { item }) => {
      setItemData((d) => ({ ...d, ...patch }));
      if (item.type) setItemType(item.type as MethodItemType);
    }
  });

  // A supplier part number typed while no part is picked picks its part.
  const [typedPartNumber, setTypedPartNumber] = useState("");
  useAutofillQuery({
    key: ["supplier-quote-line-part-number", typedPartNumber],
    enabled: Boolean(typedPartNumber && supplierId),
    query: async () => {
      const supplierPart = await carbon
        .from("supplierPart")
        .select("itemId")
        .eq("supplierPartId", typedPartNumber)
        .eq("supplierId", supplierId ?? "")
        .maybeSingle();
      if (supplierPart.error) throw supplierPart.error;
      return supplierPart.data;
    },
    values: itemData,
    fields: (part): Partial<typeof itemData> =>
      part?.itemId && !itemData.itemId ? { itemId: part.itemId } : {},
    onFill: (patch) => setItemData((d) => ({ ...d, ...patch }))
  });

  const deleteDisclosure = useDisclosure();

  return (
    <>
      <Tabs
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as "direct" | "indirect")}
        className="w-full"
      >
        <ModalCardProvider type={type}>
          <ModalCard
            open={open}
            onClose={onClose}
            defaultCollapsed={false}
            isCollapsible={isEditing}
          >
            <ModalCardContent size="xxlarge">
              <ValidatedForm
                data-testid={getTestId("form", "supplierQuote.line")}
                defaultValues={initialValues}
                validator={supplierQuoteLineValidator}
                method="post"
                action={
                  isEditing
                    ? path.to.supplierQuoteLine(id, initialValues.id!)
                    : path.to.newSupplierQuoteLine(id)
                }
                className="w-full"
                isDisabled={isEditing && isLocked}
                onSubmit={() => {
                  if (type === "modal") onClose?.();
                }}
              >
                <HStack
                  className={cn(
                    "w-full justify-between items-start",
                    type === "modal" && "pr-16",
                    type !== "modal" && isEditing && "pr-6"
                  )}
                >
                  <ModalCardHeader className="flex flex-1">
                    <ModalCardTitle>
                      {isEditing
                        ? "Supplier Quote Line"
                        : "New Supplier Quote Line"}
                    </ModalCardTitle>
                    <ModalCardDescription>
                      {isEditing ? (
                        <div className="flex flex-col items-start gap-1">
                          <span>{itemData?.description}</span>
                          <div className="flex items-center gap-2">
                            <Badge variant="outline">
                              {initialValues?.quantity.join(", ")}
                            </Badge>
                          </div>
                        </div>
                      ) : (
                        "A quote line contains pricing and lead times for a particular part"
                      )}
                    </ModalCardDescription>
                  </ModalCardHeader>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    {!isEditing && (
                      <TabsList>
                        <TabsTrigger value="direct">
                          <LuBox className="mr-1" />
                          <Trans>Direct</Trans>
                        </TabsTrigger>
                        <TabsTrigger value="indirect">
                          <LuReceipt className="mr-1" />
                          <Trans>Indirect</Trans>
                        </TabsTrigger>
                      </TabsList>
                    )}
                    {isEditing &&
                      !isLocked &&
                      permissions.has(
                        Permissions.Purchasing.SupplierQuotes.Edit
                      ) && (
                        <CardAction>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <IconButton
                                icon={<BsThreeDotsVertical />}
                                aria-label={t`More`}
                                variant="ghost"
                              />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem
                                shortcut={MENU_ITEM_SHORTCUTS.delete}
                                destructive
                                onClick={deleteDisclosure.onOpen}
                              >
                                <DropdownMenuIcon icon={<LuTrash />} />
                                <Trans>Delete Line</Trans>
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </CardAction>
                      )}
                  </div>
                </HStack>
                <ModalCardBody>
                  <Hidden name="id" />
                  <Hidden name="supplierQuoteId" />

                  <TabsContent value="direct">
                    <Hidden name="supplierQuoteLineType" value={itemType} />
                    <Hidden
                      name="inventoryUnitOfMeasureCode"
                      value={
                        isService
                          ? EACH_UNIT_OF_MEASURE_CODE
                          : itemData?.inventoryUom
                      }
                    />
                    {/* A service is always bought in EA, so no unit of
                        measure or conversion factor is asked for. */}
                    {isService && (
                      <>
                        <Hidden
                          name="purchaseUnitOfMeasureCode"
                          value={EACH_UNIT_OF_MEASURE_CODE}
                        />
                        <Hidden name="conversionFactor" value={1} />
                      </>
                    )}
                    <VStack>
                      <div className="grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-3">
                        <div className="col-span-2 max-md:col-span-full grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-2 auto-rows-min">
                          <Item
                            autoFocus
                            name="itemId"
                            label={t`Part`}
                            type={itemType}
                            value={itemData.itemId}
                            includeInactive
                            isLoading={itemAutofill.isFetching}
                            onChange={(value) => {
                              setItemData((d) => ({
                                ...d,
                                itemId: (value?.value as string) ?? ""
                              }));
                            }}
                            onTypeChange={(type) => {
                              setItemType(type as MethodItemType);
                              setItemData({
                                ...itemData,
                                itemId: "",
                                description: "",
                                inventoryUom: "",
                                purchaseUom: "",
                                conversionFactor: 1,
                                supplierPartId: ""
                              });
                            }}
                          />

                          <InputControlled
                            name="description"
                            label={t`Short Description`}
                            value={itemData.description}
                            onChange={(description) =>
                              setItemData((d) => ({ ...d, description }))
                            }
                          />

                          <InputControlled
                            name="supplierPartId"
                            label={t`Supplier Part Number`}
                            termId="supplier-part-id"
                            value={itemData.supplierPartId}
                            onChange={(newValue) => {
                              setItemData((d) => ({
                                ...d,
                                supplierPartId: newValue
                              }));
                            }}
                            onBlur={(e) => setTypedPartNumber(e.target.value)}
                          />
                          {!isService && (
                            <>
                              <UnitOfMeasure
                                name="purchaseUnitOfMeasureCode"
                                label={t`Purchase Unit of Measure`}
                                termId="item-purchasing-uom"
                                value={itemData.purchaseUom}
                                onChange={(newValue) => {
                                  if (newValue) {
                                    setItemData((d) => ({
                                      ...d,
                                      purchaseUom: newValue?.value as string
                                    }));
                                  }
                                }}
                              />
                              <ConversionFactor
                                name="conversionFactor"
                                termId="conversion-factor"
                                purchasingCode={itemData.purchaseUom}
                                inventoryCode={itemData.inventoryUom}
                                value={itemData.conversionFactor}
                                onChange={(value) => {
                                  setItemData((d) => ({
                                    ...d,
                                    conversionFactor: value
                                  }));
                                }}
                              />
                            </>
                          )}

                          <CustomFormFields table="supplierQuoteLine" />
                        </div>
                        <div className="flex gap-y-4">
                          <ArrayNumeric
                            name="quantity"
                            label={t`Quantity`}
                            termId="quantity-breaks"
                            defaults={[1, 25, 50, 100]}
                            isDisabled={isLocked}
                          />
                        </div>
                      </div>
                    </VStack>
                  </TabsContent>

                  <TabsContent value="indirect">
                    <Hidden name="supplierQuoteLineType" value="G/L Account" />
                    <VStack>
                      <div className="grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-3">
                        <div className="col-span-2 max-md:col-span-full grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-2 auto-rows-min">
                          <Account
                            name="accountId"
                            label={t`GL Account`}
                            termId="purchase-indirect-gl-account"
                            classes={purchaseLineAccountClasses}
                            isOptional={false}
                          />

                          <InputControlled
                            label={t`Description`}
                            name="description"
                            value={indirectData.description}
                            isOptional={false}
                            onChange={(newValue) =>
                              setIndirectData((d) => ({
                                ...d,
                                description: newValue
                              }))
                            }
                          />
                          <CostCenter
                            name="costCenterId"
                            label={t`Cost Center`}
                            termId="cost-center"
                            isOptional
                          />
                          <DatePicker
                            name="requiredDate"
                            label={t`Required Date`}
                            value={indirectData.requiredDate ?? undefined}
                            onChange={(date) => {
                              setIndirectData((d) => ({
                                ...d,
                                requiredDate: date
                              }));
                            }}
                          />
                          <CustomFormFields table="supplierQuoteLine" />
                        </div>
                        <div className="flex gap-y-4">
                          <ArrayNumeric
                            name="quantity"
                            label={t`Quantity`}
                            defaults={[1, 25, 50, 100]}
                            isDisabled={isLocked}
                          />
                        </div>
                      </div>
                    </VStack>
                  </TabsContent>
                </ModalCardBody>
                <ModalCardFooter>
                  <Submit
                    isDisabled={
                      isLocked ||
                      (isEditing
                        ? !permissions.has(
                            Permissions.Purchasing.SupplierQuotes.Edit
                          )
                        : !permissions.has(
                            Permissions.Purchasing.SupplierQuotes.Create
                          ))
                    }
                  >
                    <Trans>Save</Trans>
                  </Submit>
                </ModalCardFooter>
              </ValidatedForm>
            </ModalCardContent>
          </ModalCard>
        </ModalCardProvider>
      </Tabs>
      {isEditing && initialValues.id && (
        <DeleteSupplierQuoteLine
          isOpen={deleteDisclosure.isOpen}
          line={{
            itemId: itemData.itemId ?? "",
            id: initialValues.id
          }}
          onCancel={deleteDisclosure.onClose}
        />
      )}
    </>
  );
};

export default SupplierQuoteLineForm;
