// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { Permissions } from "@carbon/database/access";
import { useRuleViolations } from "@carbon/ee/rules";
import { TextArea, useAutofillQuery, ValidatedForm } from "@carbon/form";
import {
  Badge,
  Button,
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
  toastError,
  useDisclosure,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { INPUT_FORMAT, INPUT_STEP } from "@carbon/utils/format";
import { distinctItemText, getItemReadableId } from "@carbon/utils/items";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { BsThreeDotsVertical } from "react-icons/bs";
import { LuTrash } from "react-icons/lu";
import { Link, useParams } from "react-router";
import type { z } from "zod";
import { MethodIcon, MethodItemTypeIcon } from "~/components";
import { ConfiguratorModal } from "~/components/Configurator/ConfiguratorForm";
import {
  ArrayNumeric,
  CustomFormFields,
  Hidden,
  InputControlled,
  Item,
  NumberControlled,
  Select,
  SelectControlled,
  Submit,
  TaxCode
} from "~/components/Form";
import { itemTypeLabel } from "~/components/Form/itemTypeLabel";
import { useTaxCodeRateOn } from "~/components/Form/RecoverableTax";
import { QuoteLineStatusIcon } from "~/components/Icons";
import {
  useCompanyToday,
  usePercentFormatter,
  usePermissions,
  useRouteData,
  useUser
} from "~/hooks";
import type {
  ConfigurationParameter,
  ConfigurationParameterGroup
} from "~/modules/items/types";
import { getLinkToItemDetails } from "~/modules/items/ui/Item/ItemForm";
import {
  isQuoteLocked,
  quoteLineStatusType,
  quoteLineValidator
} from "~/modules/sales/sales.models";
import { methodTakesConfiguration } from "~/modules/sales/sales.utils";
import type { Quotation, QuotationLine } from "~/modules/sales/types";
import { itemType, methodType } from "~/modules/shared/shared.models";
import type { ItemType } from "~/modules/shared/types";
import type { action } from "~/routes/x+/quote+/$quoteId.new";
import { useItems } from "~/stores";
import { path } from "~/utils/path";
import DeleteQuoteLine from "./DeleteQuoteLine";

type QuoteLineFormProps = {
  initialValues: z.infer<typeof quoteLineValidator>;
  type?: "card" | "modal";
  open?: boolean;
  onClose?: () => void;
};

const QuoteLineForm = ({
  initialValues,
  type,
  open = true,
  onClose
}: QuoteLineFormProps) => {
  const { t, i18n } = useLingui();
  const permissions = usePermissions();
  const { company } = useUser();
  const { carbon } = useCarbon();

  const { quoteId } = useParams();

  if (!quoteId) throw new Error("quoteId not found");

  // Sales-rule enforcement: submissions run through the violation hook's
  // fetcher so a blocked response opens {rules.violationModal} with an
  // acknowledge-and-resubmit path for warns. Modal close happens on success
  // (not on submit) so violations can surface first.
  const rules = useRuleViolations<typeof action>({
    action: initialValues.id
      ? path.to.quoteLine(quoteId, initialValues.id)
      : path.to.newQuoteLine(quoteId),
    onSuccess: () => {
      if (type === "modal") onClose?.();
    }
  });
  const fetcher = rules.fetcher;

  const [items] = useItems();
  const routeData = useRouteData<{
    quote: Quotation;
    taxDate: string | null;
  }>(path.to.quote(quoteId));
  // A picked code's rate on the document's date, not today's.
  const companyToday = useCompanyToday();
  const taxCodeRateOn = useTaxCodeRateOn(routeData?.taxDate ?? companyToday);

  const isLocked = isQuoteLocked(routeData?.quote?.status);
  const isEditable = !isLocked;

  const isEditing = initialValues.id !== undefined;

  // Quantity breaks are always presented least-to-greatest, regardless of the
  // order they were entered/stored in.
  const sortedQuantity = [...(initialValues.quantity ?? [])].sort(
    (a, b) => a - b
  );

  const [taxPercent, setTaxPercent] = useState(initialValues.taxPercent ?? 0);
  const [taxCodeId, setTaxCodeId] = useState(initialValues.taxCodeId ?? "");

  const [itemData, setItemData] = useState<{
    customerPartId: string;
    customerPartRevision: string;
    description: string;
    itemId: string;
    methodType: string;
    modelUploadId: string | null;
    uom: string;
  }>({
    customerPartId: initialValues.customerPartId ?? "",
    customerPartRevision: initialValues.customerPartRevision ?? "",
    itemId: initialValues.itemId ?? "",
    description: initialValues.description ?? "",
    methodType: initialValues.methodType ?? "",
    uom: initialValues.unitOfMeasureCode ?? "",
    modelUploadId: initialValues.modelUploadId ?? null
  });

  const [lineType, setLineType] = useState<ItemType>(
    (initialValues.itemType as ItemType) ?? "Part"
  );
  // The picker's type filter. It starts on every item type; the line's own
  // type is a real enum value — "Item" is not one — and follows the selected
  // item.
  const [itemFilter, setItemFilter] = useState<ItemType | "Item">("Item");

  const onTypeChange = (t: ItemType | "Item") => {
    setItemFilter(t);
    // "Item" is the "All Items" filter, always compatible with the selection.
    if (t === "Item") return;
    setLineType(t);
    if (itemData.itemId) {
      const currentType = items.find((i) => i.id === itemData.itemId)?.type;
      if (currentType === t) return;
      setItemData({
        customerPartId: "",
        customerPartRevision: "",
        itemId: "",
        description: "",
        methodType: "",
        uom: "EA",
        modelUploadId: null
      });
      // Clearing the item must also clear its configuration — otherwise a
      // configured Part's stale parameters/values remain submittable after
      // switching to a different item type.
      setItemRequiresConfiguration(false);
      setIsConfigured(false);
      setConfigurationParameters(null);
      setConfigurationValues("");
    }
  };

  const configurationDisclosure = useDisclosure();
  const [itemRequiresConfiguration, setItemRequiresConfiguration] =
    useState(false);
  const requiresConfiguration =
    itemRequiresConfiguration && methodTakesConfiguration(itemData.methodType);
  const [isConfigured, setIsConfigured] = useState(false);
  const [configurationParameters, setConfigurationParameters] = useState<{
    parameters: ConfigurationParameter[];
    groups: ConfigurationParameterGroup[];
  } | null>(null);
  const [configurationValues, setConfigurationValues] = useState<
    Record<string, any> | ""
  >("");

  const percentFormatter = usePercentFormatter();

  const customerId = routeData?.quote?.customerId;

  // Picking an item fills its description, method, unit and customer part,
  // and loads its configuration parameters when it needs configuring.
  const itemAutofill = useAutofillQuery({
    key: ["quote-line", itemData.itemId],
    enabled: Boolean(itemData.itemId),
    query: async () => {
      const [item, customerPart, itemReplenishment] = await Promise.all([
        carbon
          .from("item")
          .select(
            "name, readableIdWithRevision, type, defaultMethodType, unitOfMeasureCode, modelUploadId, taxable"
          )
          .eq("id", itemData.itemId)
          .eq("companyId", company.id)
          .single(),
        carbon
          .from("customerPartToItem")
          .select("customerPartId, customerPartRevision")
          .eq("itemId", itemData.itemId)
          .eq("customerId", customerId ?? "")
          .maybeSingle(),
        carbon
          .from("itemReplenishment")
          .select("requiresConfiguration")
          .eq("itemId", itemData.itemId)
          .maybeSingle()
      ]);
      if (item.error) throw item.error;

      const requiresConfiguration = Boolean(
        itemReplenishment.data?.requiresConfiguration
      );
      if (!requiresConfiguration) {
        return {
          item: item.data,
          customerPart: customerPart.data,
          requiresConfiguration,
          configuration: null,
          configurationError: null
        };
      }

      const [parameters, groups] = await Promise.all([
        carbon
          .from("configurationParameter")
          .select("*")
          .eq("itemId", itemData.itemId)
          .eq("companyId", company.id),
        carbon
          .from("configurationParameterGroup")
          .select("*")
          .eq("itemId", itemData.itemId)
          .eq("companyId", company.id)
      ]);
      const configurationError = parameters.error ?? groups.error;
      return {
        item: item.data,
        customerPart: customerPart.data,
        requiresConfiguration,
        configuration: configurationError
          ? null
          : { parameters: parameters.data ?? [], groups: groups.data ?? [] },
        configurationError
      };
    },
    values: itemData,
    fields: ({ item, customerPart }) => ({
      description: item.name ?? "",
      methodType: item.defaultMethodType ?? "",
      // A service is always sold in "EA"
      uom: item.type === "Service" ? "EA" : (item.unitOfMeasureCode ?? ""),
      modelUploadId: item.modelUploadId ?? null,
      ...(customerPart && !itemData.customerPartId
        ? {
            customerPartId: customerPart.customerPartId,
            customerPartRevision: customerPart.customerPartRevision ?? ""
          }
        : {})
    }),
    onFill: (patch, answer) => {
      setItemData((d) => ({ ...d, ...patch }));
      if (answer.item.type) setLineType(answer.item.type as ItemType);
      // A non-taxable item takes no tax.
      if (answer.item.taxable === false) {
        setTaxCodeId("");
        setTaxPercent(0);
      }
      setItemRequiresConfiguration(answer.requiresConfiguration);
      if (answer.configurationError) {
        toastError(
          t`Failed to load configuration parameters`,
          answer.configurationError
        );
      } else {
        setConfigurationParameters(answer.configuration);
      }
    }
  });

  // A customer part number typed while no item is picked picks its item.
  const [typedCustomerPart, setTypedCustomerPart] = useState({
    id: "",
    revision: ""
  });
  useAutofillQuery({
    key: [
      "quote-line-customer-part",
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

  const unit = lineType === "Service" ? "" : itemData.uom;
  const quantityLabel = unit ? t`Quantity (${unit})` : t`Quantity`;

  return (
    <>
      <ModalCardProvider type={type}>
        <ModalCard
          open={open}
          onClose={onClose}
          defaultCollapsed={false}
          isCollapsible={isEditing}
        >
          <ModalCardContent size="xxlarge">
            <ValidatedForm
              data-testid={getTestId("form", "quote.line")}
              fetcher={fetcher}
              defaultValues={{ ...initialValues, quantity: sortedQuantity }}
              validator={quoteLineValidator}
              method="post"
              action={
                isEditing
                  ? path.to.quoteLine(quoteId, initialValues.id!)
                  : path.to.newQuoteLine(quoteId)
              }
              className="w-full"
              isDisabled={isEditing && isLocked}
            >
              <HStack className="w-full justify-between items-start">
                <ModalCardHeader>
                  <ModalCardTitle>
                    {isEditing ? (
                      (getItemReadableId(items, itemData?.itemId) ?? (
                        <Trans>Quote Line</Trans>
                      ))
                    ) : (
                      <Trans>New Quote Line</Trans>
                    )}
                  </ModalCardTitle>
                  <ModalCardDescription>
                    {isEditing ? (
                      <div className="flex flex-col items-start gap-1">
                        {distinctItemText(
                          getItemReadableId(items, itemData?.itemId),
                          itemData?.description
                        ) && <span>{itemData?.description}</span>}
                        <div className="flex items-center gap-2">
                          <Badge
                            variant="outline"
                            className="flex items-center gap-2"
                          >
                            <MethodIcon type={itemData.methodType} />
                            {sortedQuantity.join(", ")}
                          </Badge>
                          {initialValues?.taxPercent > 0 ? (
                            <Badge variant="red">
                              {percentFormatter.format(
                                initialValues?.taxPercent
                              )}{" "}
                              <Trans>Tax</Trans>
                            </Badge>
                          ) : null}
                        </div>
                      </div>
                    ) : (
                      <Trans>
                        A quote line contains pricing and lead times for a
                        particular part
                      </Trans>
                    )}
                  </ModalCardDescription>
                </ModalCardHeader>
                {isEditing &&
                  permissions.has(Permissions.Sales.Quotes.Edit) && (
                    <CardAction className="pr-12">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <IconButton
                            icon={<BsThreeDotsVertical />}
                            aria-label={t`More`}
                            variant="ghost"
                          />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {!isLocked && (
                            <DropdownMenuItem
                              shortcut={MENU_ITEM_SHORTCUTS.delete}
                              destructive
                              onClick={deleteDisclosure.onOpen}
                            >
                              <DropdownMenuIcon icon={<LuTrash />} />
                              <Trans>Delete Line</Trans>
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem
                            shortcut={MENU_ITEM_SHORTCUTS.view}
                            asChild
                          >
                            <Link
                              to={getLinkToItemDetails(
                                lineType,
                                itemData.itemId!
                              )}
                            >
                              <DropdownMenuIcon
                                icon={<MethodItemTypeIcon type={lineType} />}
                              />
                              <Trans>View Item Master</Trans>
                            </Link>
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </CardAction>
                  )}
              </HStack>
              <ModalCardBody>
                <Hidden name="id" />
                <Hidden name="quoteId" />
                <Hidden name="itemType" value={lineType} />
                <Hidden
                  name="unitOfMeasureCode"
                  value={lineType === "Service" ? "EA" : itemData?.uom}
                />
                <Hidden
                  name="modelUploadId"
                  value={itemData?.modelUploadId ?? undefined}
                />
                {!isEditing && requiresConfiguration && (
                  <Hidden
                    name="configuration"
                    value={JSON.stringify(configurationValues)}
                  />
                )}
                <VStack>
                  <div className="grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-3">
                    <div className="col-span-2 max-md:col-span-full grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-2 auto-rows-min">
                      <Item
                        autoFocus
                        name="itemId"
                        label={i18n._(itemTypeLabel(itemFilter))}
                        type={itemFilter}
                        // The line type is posted separately; the filter is
                        // not it.
                        typeFieldName="itemFilter"
                        validItemTypes={[...itemType]}
                        value={itemData.itemId}
                        includeInactive
                        locationId={routeData?.quote?.locationId ?? undefined}
                        isLoading={itemAutofill.isFetching}
                        onChange={(value) => {
                          setItemData((d) => ({
                            ...d,
                            itemId: (value?.value as string) ?? ""
                          }));
                        }}
                        onTypeChange={onTypeChange}
                      />

                      <InputControlled
                        name="description"
                        label={t`Short Description`}
                        value={itemData.description}
                        onChange={(description) =>
                          setItemData((d) => ({ ...d, description }))
                        }
                      />

                      <SelectControlled
                        name="methodType"
                        label={t`Method`}
                        options={
                          methodType.map((m) => ({
                            label: (
                              <span className="flex items-center gap-2">
                                <MethodIcon type={m} />
                                {m}
                              </span>
                            ),
                            value: m
                          })) ?? []
                        }
                        value={itemData.methodType}
                        onChange={(newValue) => {
                          if (newValue)
                            setItemData((d) => ({
                              ...d,
                              methodType: newValue?.value
                            }));
                        }}
                      />

                      <Select
                        name="status"
                        label={t`Line Status`}
                        termId="quote-line-status"
                        options={quoteLineStatusType.map((s) => ({
                          label: (
                            <span className="flex items-center gap-2">
                              <QuoteLineStatusIcon status={s} />
                              {s}
                            </span>
                          ),
                          value: s
                        }))}
                      />

                      <InputControlled
                        name="customerPartId"
                        label={t`Customer Part Number`}
                        termId="customer-part-id"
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
                      />
                      <InputControlled
                        name="customerPartRevision"
                        label={t`Customer Part Revision`}
                        termId="customer-part-revision"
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
                      />
                      <TaxCode
                        name="taxCodeId"
                        label={t`Tax Code`}
                        value={taxCodeId}
                        onChange={(option) => {
                          setTaxCodeId(option?.value ?? "");
                          if (option)
                            setTaxPercent(
                              taxCodeRateOn(option.value) ?? option.rate
                            );
                        }}
                      />
                      <NumberControlled
                        name="taxPercent"
                        label={t`Tax Percent`}
                        value={taxPercent}
                        onChange={setTaxPercent}
                        minValue={0}
                        maxValue={1}
                        step={INPUT_STEP.percent}
                        formatOptions={INPUT_FORMAT.percent}
                      />

                      <CustomFormFields table="quoteLine" />
                      {initialValues.status === "No Quote" && (
                        <TextArea
                          name="noQuoteReason"
                          label={t`No Quote Reason`}
                          termId="quote-line-no-quote-reason"
                        />
                      )}
                    </div>
                    <div className="flex gap-y-4">
                      <ArrayNumeric
                        name="quantity"
                        label={quantityLabel}
                        termId="quantity-breaks"
                        defaults={[1, 25, 50, 100]}
                        isDisabled={!isEditable}
                      />
                    </div>
                  </div>
                </VStack>
              </ModalCardBody>
              <ModalCardFooter>
                {!isEditing && (
                  <Button variant="secondary" onClick={onClose}>
                    <Trans>Cancel</Trans>
                  </Button>
                )}
                {!isEditing && requiresConfiguration && (
                  <Button
                    variant={isConfigured ? "secondary" : "primary"}
                    isLoading={fetcher.state !== "idle"}
                    type="button"
                    isDisabled={
                      !isEditable ||
                      (isEditing
                        ? !permissions.has(Permissions.Sales.Quotes.Edit)
                        : !permissions.has(Permissions.Sales.Quotes.Create))
                    }
                    onClick={() => {
                      configurationDisclosure.onOpen();
                    }}
                  >
                    <Trans>Configure</Trans>
                  </Button>
                )}

                <Submit
                  isLoading={fetcher.state !== "idle"}
                  isDisabled={
                    (requiresConfiguration && !isConfigured) ||
                    !isEditable ||
                    (isEditing
                      ? !permissions.has(Permissions.Sales.Quotes.Edit)
                      : !permissions.has(Permissions.Sales.Quotes.Create))
                  }
                >
                  <Trans>Save</Trans>
                </Submit>
              </ModalCardFooter>
            </ValidatedForm>
          </ModalCardContent>
        </ModalCard>
      </ModalCardProvider>
      {rules.violationModal}
      {isEditing && (
        <DeleteQuoteLine
          isOpen={deleteDisclosure.isOpen}
          line={initialValues as QuotationLine}
          onCancel={deleteDisclosure.onClose}
        />
      )}
      {requiresConfiguration && configurationParameters && (
        <ConfiguratorModal
          open={configurationDisclosure.isOpen}
          initialValues={configurationValues || {}}
          groups={configurationParameters.groups ?? []}
          parameters={configurationParameters.parameters ?? []}
          onClose={configurationDisclosure.onClose}
          onSubmit={(config: Record<string, any>) => {
            setConfigurationValues(config);
            setIsConfigured(true);
            configurationDisclosure.onClose();
          }}
        />
      )}
    </>
  );
};

export default QuoteLineForm;
