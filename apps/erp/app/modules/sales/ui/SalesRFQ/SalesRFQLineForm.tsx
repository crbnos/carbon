// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { Permissions } from "@carbon/database/access";
import { useAutofillQuery, ValidatedForm } from "@carbon/form";
import {
  Badge,
  CardAction,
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
  useDisclosure,
  VStack
} from "@carbon/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { BsThreeDotsVertical } from "react-icons/bs";
import { LuTrash } from "react-icons/lu";
import { useParams } from "react-router";
import type { z } from "zod";
import {
  ArrayNumeric,
  CustomFormFields,
  Hidden,
  InputControlled,
  Item,
  Submit,
  UnitOfMeasure
} from "~/components/Form";
import { usePermissions, useRouteData, useUser } from "~/hooks";
import {
  isSalesRfqLocked,
  salesRfqLineValidator
} from "~/modules/sales/sales.models";
import type { SalesRFQ, SalesRFQLine } from "~/modules/sales/types";
import { useItems } from "~/stores";
import { path } from "~/utils/path";
import DeleteSalesRFQLine from "./DeleteSalesRFQLine";

type SalesRFQLineFormProps = {
  initialValues: z.infer<typeof salesRfqLineValidator>;
  type?: "card" | "modal";
  open?: boolean;
  onClose?: () => void;
};

const SalesRFQLineForm = ({
  initialValues,
  type,
  open = true,
  onClose
}: SalesRFQLineFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const { company } = useUser();
  const { carbon } = useCarbon();

  const { rfqId } = useParams();

  if (!rfqId) throw new Error("rfqId not found");

  const routeData = useRouteData<{
    rfqSummary: SalesRFQ;
  }>(path.to.salesRfq(rfqId));

  const isLocked = isSalesRfqLocked(routeData?.rfqSummary?.status);

  const isEditing = initialValues.id !== undefined;

  const [items] = useItems();

  const [itemData, setItemData] = useState<{
    customerPartId: string;
    customerPartRevision: string;
    itemId: string;
    description: string;
    unitOfMeasureCode: string;
    modelUploadId: string | null;
  }>({
    customerPartId: initialValues.customerPartId ?? "",
    customerPartRevision: initialValues.customerPartRevision ?? "",
    itemId: initialValues.itemId ?? "",
    description: initialValues.description ?? "",
    unitOfMeasureCode: initialValues.unitOfMeasureCode ?? "EA",
    modelUploadId: initialValues.modelUploadId ?? null
  });

  // A service is always sold in "EA", so it has no unit of measure to pick
  const isService =
    items.find((i) => i.id === itemData.itemId)?.type === "Service";

  const customerId = routeData?.rfqSummary?.customerId;

  // Picking a part fills its description, unit and customer part.
  const itemAutofill = useAutofillQuery({
    key: ["sales-rfq-line", itemData.itemId],
    enabled: Boolean(itemData.itemId),
    query: async () => {
      const [item, customerPart] = await Promise.all([
        carbon
          .from("item")
          .select("name, type, unitOfMeasureCode, modelUploadId")
          .eq("id", itemData.itemId)
          .eq("companyId", company.id)
          .single(),
        carbon
          .from("customerPartToItem")
          .select("customerPartId, customerPartRevision")
          .eq("itemId", itemData.itemId)
          .eq("customerId", customerId ?? "")
          .maybeSingle()
      ]);
      if (item.error) throw item.error;
      return { item: item.data, customerPart: customerPart.data };
    },
    values: itemData,
    fields: ({ item, customerPart }) => ({
      description: item.name ?? "",
      unitOfMeasureCode:
        item.type === "Service" ? "EA" : (item.unitOfMeasureCode ?? "EA"),
      modelUploadId: item.modelUploadId ?? null,
      ...(customerPart && !itemData.customerPartId
        ? {
            customerPartId: customerPart.customerPartId,
            customerPartRevision: customerPart.customerPartRevision ?? ""
          }
        : {})
    }),
    onFill: (patch) => setItemData((d) => ({ ...d, ...patch }))
  });

  // A customer part number typed while no part is picked picks its part.
  const [typedCustomerPart, setTypedCustomerPart] = useState({
    id: "",
    revision: ""
  });
  useAutofillQuery({
    key: [
      "sales-rfq-line-customer-part",
      typedCustomerPart.id,
      typedCustomerPart.revision
    ],
    enabled: Boolean(typedCustomerPart.id && customerId),
    query: async () => {
      const customerPart = await carbon
        .from("customerPartToItem")
        .select("itemId")
        .eq("customerPartId", typedCustomerPart.id)
        .eq("customerPartRevision", typedCustomerPart.revision)
        .eq("customerId", customerId ?? "")
        .maybeSingle();
      if (customerPart.error) throw customerPart.error;
      return customerPart.data;
    },
    values: itemData,
    fields: (part): Partial<typeof itemData> =>
      part?.itemId && !itemData.itemId ? { itemId: part.itemId } : {},
    onFill: (patch) => setItemData((d) => ({ ...d, ...patch }))
  });

  const deleteDisclosure = useDisclosure();

  return (
    <>
      <ModalCardProvider type={type}>
        <ModalCard
          open={open}
          onClose={onClose}
          isCollapsible={isEditing}
          defaultCollapsed={false}
        >
          <ModalCardContent>
            <ValidatedForm
              defaultValues={initialValues}
              validator={salesRfqLineValidator}
              method="post"
              action={
                isEditing
                  ? path.to.salesRfqLine(rfqId, initialValues.id!)
                  : path.to.newSalesRFQLine(rfqId)
              }
              className="w-full"
              isDisabled={isEditing && isLocked}
              onSubmit={() => {
                if (type === "modal") onClose?.();
              }}
            >
              <HStack className="w-full justify-between items-start">
                <ModalCardHeader>
                  <ModalCardTitle>
                    {isEditing
                      ? `${itemData?.customerPartId}${
                          itemData?.customerPartRevision
                            ? `.${itemData?.customerPartRevision}`
                            : ""
                        }`
                      : "New RFQ Line"}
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
                      "An RFQ line contains part and quantity information about the requested item"
                    )}
                  </ModalCardDescription>
                </ModalCardHeader>
                {isEditing &&
                  permissions.has(Permissions.Sales.Rfqs.Edit) &&
                  !isLocked && (
                    <CardAction className="pr-12">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <IconButton
                            icon={<BsThreeDotsVertical />}
                            aria-label="More"
                            variant="ghost"
                          />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            shortcut={MENU_ITEM_SHORTCUTS.delete}
                            onClick={deleteDisclosure.onOpen}
                          >
                            <DropdownMenuIcon icon={<LuTrash />} />
                            Delete Line
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </CardAction>
                  )}
              </HStack>
              <ModalCardBody>
                <Hidden name="id" />
                <Hidden name="salesRfqId" />
                <Hidden name="order" />
                <Hidden
                  name="modelUploadId"
                  value={itemData.modelUploadId ?? undefined}
                />
                {isService && <Hidden name="unitOfMeasureCode" value="EA" />}
                <VStack>
                  <div className="grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-3">
                    <div className="col-span-2 max-md:col-span-full grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-2 auto-rows-min">
                      <InputControlled
                        name="customerPartId"
                        label={t`Customer Part Number`}
                        value={itemData.customerPartId}
                        onChange={(newValue) => {
                          setItemData((d) => ({
                            ...d,
                            customerPartId: newValue
                          }));
                        }}
                        onBlur={(e) =>
                          setTypedCustomerPart({
                            id: e.target.value,
                            revision: itemData.customerPartRevision
                          })
                        }
                        autoFocus
                        termId="customer-part-id"
                      />
                      <InputControlled
                        name="customerPartRevision"
                        label={t`Customer Part Revision`}
                        value={itemData.customerPartRevision}
                        onChange={(newValue) => {
                          setItemData((d) => ({
                            ...d,
                            customerPartRevision: newValue
                          }));
                        }}
                        onBlur={(e) =>
                          setTypedCustomerPart({
                            id: itemData.customerPartId,
                            revision: e.target.value
                          })
                        }
                        termId="customer-part-revision"
                      />
                      <Item
                        name="itemId"
                        label={t`Part`}
                        type="Part"
                        value={itemData.itemId}
                        includeInactive
                        locationId={
                          routeData?.rfqSummary?.locationId ?? undefined
                        }
                        isLoading={itemAutofill.isFetching}
                        onChange={(value) => {
                          setItemData((d) => ({
                            ...d,
                            itemId: (value?.value as string) ?? ""
                          }));
                        }}
                      />
                      <InputControlled
                        name="description"
                        label={t`Description`}
                        value={itemData.description}
                        onChange={(description) =>
                          setItemData((d) => ({ ...d, description }))
                        }
                        isReadOnly={!!itemData.itemId}
                      />
                      {!isService && (
                        <UnitOfMeasure
                          name="unitOfMeasureCode"
                          value={itemData.unitOfMeasureCode}
                          onChange={(newValue) =>
                            setItemData((d) => ({
                              ...d,
                              unitOfMeasureCode: newValue?.value ?? "EA"
                            }))
                          }
                        />
                      )}

                      <CustomFormFields table="salesRfqLine" />
                    </div>
                    <div className="flex gap-y-4">
                      <ArrayNumeric
                        name="quantity"
                        label={t`Quantity`}
                        defaults={[1, 25, 50, 100]}
                        termId="quantity-breaks"
                      />
                    </div>
                  </div>
                </VStack>
              </ModalCardBody>
              <ModalCardFooter>
                <Submit
                  isDisabled={
                    isLocked ||
                    (isEditing
                      ? !permissions.has(Permissions.Sales.Rfqs.Edit)
                      : !permissions.has(Permissions.Sales.Rfqs.Create))
                  }
                >
                  <Trans>Save</Trans>
                </Submit>
              </ModalCardFooter>
            </ValidatedForm>
          </ModalCardContent>
        </ModalCard>
      </ModalCardProvider>
      {isEditing && (
        <DeleteSalesRFQLine
          isOpen={deleteDisclosure.isOpen}
          line={initialValues as SalesRFQLine}
          onCancel={deleteDisclosure.onClose}
        />
      )}
    </>
  );
};

export default SalesRFQLineForm;
