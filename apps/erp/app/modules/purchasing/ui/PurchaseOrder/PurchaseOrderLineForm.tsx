// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import type { Database } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { round } from "@carbon/database/precision";
import { convertUnitPrice } from "@carbon/database/supplier-part-price";
import {
  Combobox,
  DatePicker,
  InputControlled,
  TextAreaControlled,
  useAutofillQuery,
  ValidatedForm
} from "@carbon/form";
import { useLoaderQuery } from "@carbon/query";
import {
  Badge,
  Button,
  cn,
  FormControl,
  FormLabel,
  HStack,
  IconButton,
  Label,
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
  Textarea,
  toast,
  useDisclosure,
  useMount,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { INPUT_FORMAT } from "@carbon/utils/format";
import { distinctItemText, getItemReadableId } from "@carbon/utils/items";
import { taxPairFromPercent } from "@carbon/utils/tax";
import { getLocalTimeZone, today } from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import type { PostgrestResponse, SupabaseClient } from "@supabase/supabase-js";
import { useMemo, useState } from "react";
import { LuBox, LuChevronRight, LuLandmark, LuReceipt } from "react-icons/lu";
import { useFetcher, useParams } from "react-router";
import type { z } from "zod";
import { ItemLifecycleBadge } from "~/components";
import {
  Account,
  ChargeNumber,
  ConversionFactor,
  CostCenter,
  CustomFormFields,
  FormSection,
  Hidden,
  Item,
  Location,
  NumberControlled,
  PartNumberDisplay,
  StorageUnit,
  Submit,
  TaxCode,
  TaxFields,
  UnitOfMeasure,
  useTaxPair
} from "~/components/Form";
import { itemTypeLabel } from "~/components/Form/itemTypeLabel";
import {
  RecoverableTax,
  useIsReverseCharge,
  useTaxCodeRateOn
} from "~/components/Form/RecoverableTax";
import Money from "~/components/Money";
import {
  useCompanyToday,
  useCurrencyDecimals,
  usePercentFormatter,
  usePermissions,
  useRouteData,
  useUser
} from "~/hooks";
import type { LineTaxDecision } from "~/modules/accounting/accounting.utils";
import { purchaseLineAccountClasses } from "~/modules/invoicing/invoicing.models";
import { EACH_UNIT_OF_MEASURE_CODE } from "~/modules/items/items.models";
import { getSupplierPartPricing } from "~/modules/items/items.utils";
import {
  isPurchaseOrderEditLocked,
  purchaseOrderLineValidator,
  purchaseOrderPartNumberRefusal
} from "~/modules/purchasing/purchasing.models";
import type {
  PurchaseOrder,
  PurchaseOrderLine
} from "~/modules/purchasing/types";
import {
  itemType,
  type SupplierPartPricing
} from "~/modules/shared/shared.models";
import { resolveSupplierPrice } from "~/modules/shared/shared.utils";
import type { ItemType } from "~/modules/shared/types";
import type { action } from "~/routes/x+/purchase-order+/$orderId.$lineId.details";
import { useItems } from "~/stores";
import { path } from "~/utils/path";
import DeletePurchaseOrderLine from "./DeletePurchaseOrderLine";
import { PurchaseOrderLineDateFields } from "./PurchaseOrderLineDates";

type PurchaseOrderLineFormProps = {
  initialValues: z.infer<typeof purchaseOrderLineValidator> & {
    assetReadableId?: string;
    assetName?: string;
  };
  lineDates?: {
    receivedComplete: boolean;
    requiredDate: string | null;
    promisedDate: string | null;
    receivedDate: string | null;
  };
  /**
   * Something was received or invoiced on the line: its item, unit of
   * measure and conversion factor are what the postings name, so they stay.
   */
  isReceived?: boolean;
  type?: "card" | "modal";
  open?: boolean;
  onClose?: () => void;
};

const PurchaseOrderLineForm = ({
  initialValues,
  lineDates,
  isReceived = false,
  type,
  open = true,
  onClose
}: PurchaseOrderLineFormProps) => {
  const { t, i18n } = useLingui();
  const permissions = usePermissions();
  const { carbon } = useCarbon();
  const [items] = useItems();
  const { company } = useUser();
  const { orderId } = useParams();
  const fetcher = useFetcher<typeof action>();

  if (!orderId) throw new Error("orderId not found");

  const routeData = useRouteData<{
    purchaseOrder: PurchaseOrder;
    currency: { decimalPlaces: number } | null;
    resolvedTax: LineTaxDecision | null;
    taxDate: string;
  }>(path.to.purchaseOrder(orderId));

  // A tax code's rate is the one in force on the order's date.
  const companyToday = useCompanyToday();
  const taxDate = routeData?.taxDate ?? companyToday;
  const taxCodeRateOn = useTaxCodeRateOn(taxDate);
  // A Reverse Charge supplier charges no tax: picking one zeroes the amount
  // (its charged rate is 0) and locks it.
  const isReverseCharge = useIsReverseCharge();
  // What a line takes before anyone picks: the supplier's code, else its
  // bare percent.
  const defaultTax = {
    taxCodeId: routeData?.resolvedTax?.taxCodeId ?? "",
    taxPercent: round(routeData?.resolvedTax?.taxPercent ?? 0)
  };

  // Settlement decimals come from the document currency's row (loader data);
  // 2 is only the last resort for a currency-less document
  // The loader's currency row is the primary source — it is correct on first
  // paint, which matters because these formatters take part in the blur commit.
  // The hook covers documents whose loader doesn't carry the row; the single
  // documented last-resort lives inside it rather than as a literal here.
  const orderCurrency =
    routeData?.purchaseOrder?.currencyCode ?? company.baseCurrencyCode;
  const configuredDecimals = useCurrencyDecimals(orderCurrency);
  const currencyDecimals =
    routeData?.currency?.decimalPlaces ?? configuredDecimals;

  const isOutsideProcessing =
    routeData?.purchaseOrder?.purchaseOrderType === "Outside Processing";
  const isLocked = isPurchaseOrderEditLocked(routeData?.purchaseOrder?.status);
  const isPartNumberDisplayLocked =
    purchaseOrderPartNumberRefusal(routeData?.purchaseOrder?.status) !== null;

  const [lineType, setLineType] = useState<ItemType>(
    initialValues.purchaseOrderLineType as ItemType
  );
  // The picker's type filter. It starts on every item type; the line's own
  // type (above) is a real enum value — "Item" is not one — and follows the
  // selected item.
  const [itemFilter, setItemFilter] = useState<ItemType | "Item">("Item");
  const isService = lineType === "Service";
  const hasUnitOfMeasure = [
    "Item",
    "Part",
    "Material",
    "Consumable",
    "Tool",
    "Fixture"
  ].includes(lineType);
  // Outside processing is not received into a location.
  const isReceivedToLocation =
    [
      "Item",
      "Part",
      "Service",
      "Material",
      "Tool",
      "Consumable",
      "Fixture"
    ].includes(lineType) && !isOutsideProcessing;
  const [locationId, setLocationId] = useState(initialValues.locationId);
  const [itemData, setItemData] = useState<{
    itemId: string;
    conversionFactor: number;
    description: string;
    // In the ORDER's currency: the price used when the supplier part has none
    // for the quantity.
    fallbackUnitPrice: number;
    inventoryUom: string;
    minimumOrderQuantity?: number;
    pricing: SupplierPartPricing | null;
    purchaseQuantity: number;
    purchaseUom: string;
    requiredDate: string | null;
    storageUnitId: string | null;
    supplierPartId: string;
    supplierShippingCost: number;
    supplierTaxAmount: number;
    supplierUnitPrice: number;
    taxCodeId: string;
    taxPercent: number;
  }>({
    itemId: initialValues.itemId ?? "",
    conversionFactor: initialValues.conversionFactor ?? 1,
    description: initialValues.description ?? "",
    fallbackUnitPrice: initialValues.supplierUnitPrice ?? 0,
    inventoryUom: initialValues.inventoryUnitOfMeasureCode ?? "",
    minimumOrderQuantity: undefined,
    purchaseQuantity: initialValues.purchaseQuantity ?? 1,
    purchaseUom: initialValues.purchaseUnitOfMeasureCode ?? "",
    pricing: null,
    requiredDate: initialValues?.requiredDate ?? null,
    storageUnitId: initialValues.storageUnitId ?? "",
    supplierPartId: initialValues.supplierPartId ?? "",
    supplierShippingCost: initialValues.supplierShippingCost ?? 0,
    supplierTaxAmount: initialValues.supplierTaxAmount ?? 0,
    supplierUnitPrice: initialValues.supplierUnitPrice ?? 0,
    taxCodeId: initialValues.taxCodeId ?? "",
    taxPercent: initialValues.taxPercent ?? 0
  });

  const itemTax = useTaxPair({
    unitPrice: itemData.supplierUnitPrice,
    quantity: itemData.purchaseQuantity,
    shippingCost: itemData.supplierShippingCost,
    percent: itemData.taxPercent,
    amount: itemData.supplierTaxAmount,
    currency: orderCurrency,
    currencyDecimals,
    onChange: ({ percent, amount }) =>
      setItemData((d) => ({
        ...d,
        taxPercent: percent,
        supplierTaxAmount: amount
      }))
  });

  const isEditing = initialValues.id !== undefined;
  const isGLAccount = initialValues.purchaseOrderLineType === "G/L Account";
  const isFixedAsset = initialValues.purchaseOrderLineType === "Fixed Asset";
  const [activeTab, setActiveTab] = useState<"item" | "gl-account" | "asset">(
    isFixedAsset ? "asset" : isGLAccount ? "gl-account" : "item"
  );

  const [indirectData, setIndirectData] = useState<{
    accountId: string;
    assetId: string;
    costCenterId: string;
    description: string;
    purchaseQuantity: number;
    requiredDate: string | null;
    supplierUnitPrice: number;
    supplierShippingCost: number;
    supplierTaxAmount: number;
    taxCodeId: string;
    taxPercent: number;
  }>({
    accountId: initialValues.accountId ?? "",
    assetId: initialValues.assetId ?? "",
    costCenterId: initialValues.costCenterId ?? "",
    description: initialValues.description ?? "",
    purchaseQuantity: initialValues.purchaseQuantity ?? 1,
    requiredDate: initialValues.requiredDate ?? null,
    supplierUnitPrice: initialValues.supplierUnitPrice ?? 0,
    supplierShippingCost: initialValues.supplierShippingCost ?? 0,
    supplierTaxAmount: initialValues.supplierTaxAmount ?? 0,
    taxCodeId: initialValues.taxCodeId ?? "",
    taxPercent: initialValues.taxPercent ?? 0
  });

  const indirectTax = useTaxPair({
    unitPrice: indirectData.supplierUnitPrice,
    quantity: indirectData.purchaseQuantity,
    shippingCost: indirectData.supplierShippingCost,
    percent: indirectData.taxPercent,
    amount: indirectData.supplierTaxAmount,
    currency: orderCurrency,
    currencyDecimals,
    onChange: ({ percent, amount }) =>
      setIndirectData((d) => ({
        ...d,
        taxPercent: percent,
        supplierTaxAmount: amount
      }))
  });

  // Picking a code sets the rate, and the pair derives the amount. Clearing
  // it keeps the rate, which the user can then type.
  const onItemTaxCodeChange = (
    code: { value: string; rate: number } | null
  ) => {
    setItemData((d) => ({ ...d, taxCodeId: code?.value ?? "" }));
    if (code) {
      itemTax.onChange(
        taxPairFromPercent(
          itemTax.subtotal,
          taxCodeRateOn(code.value) ?? round(code.rate),
          currencyDecimals
        )
      );
    }
  };
  const onIndirectTaxCodeChange = (
    code: { value: string; rate: number } | null
  ) => {
    setIndirectData((d) => ({ ...d, taxCodeId: code?.value ?? "" }));
    if (code) {
      indirectTax.onChange(
        taxPairFromPercent(
          indirectTax.subtotal,
          taxCodeRateOn(code.value) ?? round(code.rate),
          currencyDecimals
        )
      );
    }
  };

  const costsDisclosure = useDisclosure();
  const indirectCostsDisclosure = useDisclosure();

  const [assetOptions, setAssetOptions] = useState<
    { value: string; label: string; locationId: string | null }[]
  >([]);

  useMount(() => {
    (async () => {
      const assets = await carbon
        .from("fixedAsset")
        .select("id, fixedAssetId, name, locationId")
        .eq("companyId", company.id)
        // Under Construction too: a CIP asset collects purchased cost.
        .in("status", ["Draft", "Under Construction"])
        .order("fixedAssetId");
      const options = (assets.data ?? []).map((a) => ({
        value: a.id,
        label: `${a.fixedAssetId} — ${a.name}`,
        locationId: a.locationId
      }));
      if (
        initialValues.assetId &&
        !options.some((o) => o.value === initialValues.assetId)
      ) {
        const current = await carbon
          .from("fixedAsset")
          .select("id, fixedAssetId, name, locationId")
          .eq("id", initialValues.assetId)
          .single();
        if (current.data) {
          options.unshift({
            value: current.data.id,
            label: `${current.data.fixedAssetId} — ${current.data.name}`,
            locationId: current.data.locationId
          });
        }
      }
      setAssetOptions(options);
    })();
  });

  // The order's currency and rate: what a supplier part's price converts into.
  const orderCurrencyRate = {
    currencyCode: orderCurrency,
    exchangeRate: routeData?.purchaseOrder?.exchangeRate ?? 1
  };

  useMount(() => {
    if (!initialValues.itemId) return;
    const supplierId = routeData?.purchaseOrder?.supplierId;
    if (!supplierId) return;

    (async () => {
      const supplierPart = await carbon
        .from("supplierPart")
        .select("id, companyId, currencyCode, supplierUnitPrice")
        .eq("itemId", initialValues.itemId!)
        .eq("companyId", company.id)
        .eq("supplierId", supplierId)
        .maybeSingle();

      if (supplierPart?.data?.id) {
        const pricing = await getSupplierPartPricing(
          carbon,
          supplierPart.data,
          company.baseCurrencyCode,
          orderCurrency
        );
        if (pricing.data) {
          setItemData((d) => ({
            ...d,
            pricing: { ...pricing.data, supplierUnitPrice: null }
          }));
        }
      }
    })();
  });

  const isDisabled = isEditing
    ? !permissions.has(Permissions.Purchasing.PurchaseOrders.Edit)
    : !permissions.has(Permissions.Purchasing.PurchaseOrders.Create);

  const deleteDisclosure = useDisclosure();
  // These badges render DOCUMENT-currency values, so both formatters take the
  // document's currency and decimals. Defaulting to base currency is what
  // printed a JPY shipping cost as "$20.00".
  const percentFormatter = usePercentFormatter();

  const onTypeChange = (t: ItemType | "Item") => {
    if (t === itemFilter) return;
    setItemFilter(t);
    // Widening to every type keeps the selected item; narrowing to another
    // type clears it.
    if (t === "Item" || t === lineType) return;
    setLineType(t as ItemType);
    setItemData({
      itemId: "",
      conversionFactor: 1,
      description: "",
      fallbackUnitPrice: 0,
      inventoryUom: "",
      minimumOrderQuantity: undefined,
      pricing: null,
      purchaseQuantity: 1,
      purchaseUom: "",
      requiredDate: routeData?.purchaseOrder?.receiptRequestedDate ?? null,
      storageUnitId: "",
      supplierPartId: "",
      supplierShippingCost: 0,
      supplierTaxAmount: 0,
      supplierUnitPrice: 0,
      ...defaultTax
    });
  };

  const supplierId = routeData?.purchaseOrder?.supplierId;

  // Picking an item fills its description, price, units, dates and tax. A
  // field the person changed since the pick keeps their value.
  const itemAutofill = useAutofillQuery({
    key: ["purchase-order-line", itemData.itemId],
    enabled: Boolean(itemData.itemId),
    query: () =>
      getPurchaseLineDefaults(carbon, {
        itemId: itemData.itemId,
        supplierId,
        companyId: company.id,
        baseCurrencyCode: company.baseCurrencyCode,
        orderCurrencyRate,
        receiptRequestedDate:
          routeData?.purchaseOrder?.receiptRequestedDate ?? null,
        defaultTax
      }),
    values: itemData,
    fields: (answer) => ({
      ...answer.values,
      // Without a location there is no storage unit to look up.
      ...(locationId ? {} : { storageUnitId: null })
    }),
    onFill: (patch, answer) => {
      setItemData((d) => ({ ...d, ...patch }));
      if (answer.itemType) setLineType(answer.itemType);
      if (answer.pricingError) toast.error(answer.pricingError);
    },
    fallback: {
      values: {
        description: "",
        supplierUnitPrice: 0,
        fallbackUnitPrice: 0,
        pricing: null,
        purchaseUom: "EA",
        inventoryUom: "EA",
        conversionFactor: 1,
        supplierPartId: "",
        storageUnitId: null
      },
      onFill: (patch) => setItemData((d) => ({ ...d, ...patch }))
    }
  });

  // The storage unit is the item's default at the delivery location.
  const storageUnitAutofill = useAutofillQuery({
    key: ["purchase-order-line-storage-unit", itemData.itemId, locationId],
    enabled: Boolean(itemData.itemId && locationId),
    query: async () => {
      const { data, error } = await carbon
        .from("pickMethod")
        .select("defaultStorageUnitId")
        .eq("itemId", itemData.itemId)
        .eq("companyId", company.id)
        .eq("locationId", locationId!)
        .maybeSingle();
      if (error) throw error;
      return { storageUnitId: data?.defaultStorageUnitId ?? "" };
    },
    values: itemData,
    fields: (answer) => answer,
    onFill: (patch) => setItemData((d) => ({ ...d, ...patch }))
  });

  const collapsedTaxPercent = initialValues?.taxPercent ?? 0;

  const savedLineDates =
    isEditing && lineDates ? (
      <FormSection title={t`Dates`}>
        <PurchaseOrderLineDateFields
          line={{
            id: initialValues.id!,
            purchaseOrderId: orderId,
            ...lineDates
          }}
          order={routeData?.purchaseOrder}
        />
      </FormSection>
    ) : null;

  const lineSubtitle = isFixedAsset
    ? initialValues.assetName || indirectData.description
    : isGLAccount
      ? "G/L Account"
      : distinctItemText(
          getItemReadableId(items, itemData?.itemId),
          itemData?.description
        );

  return (
    <>
      <Tabs
        value={activeTab}
        onValueChange={(v) =>
          setActiveTab(v as "item" | "gl-account" | "asset")
        }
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
                data-testid={getTestId("form", "purchaseOrder.line")}
                defaultValues={initialValues}
                validator={purchaseOrderLineValidator}
                method="post"
                action={
                  isEditing
                    ? path.to.purchaseOrderLine(orderId, initialValues.id!)
                    : path.to.newPurchaseOrderLine(orderId)
                }
                className="w-full"
                fetcher={fetcher}
                isDisabled={isLocked}
                onSubmit={() => {
                  if (type === "modal") onClose?.();
                }}
              >
                <HStack
                  className={cn(
                    "w-full justify-between items-start max-md:flex-col max-md:items-stretch max-md:space-x-0",
                    type === "modal" && "pr-16"
                  )}
                >
                  <ModalCardHeader className="flex flex-1">
                    <ModalCardTitle
                      className={cn(
                        isEditing &&
                          !isGLAccount &&
                          !isFixedAsset &&
                          !itemData?.itemId &&
                          "text-muted-foreground"
                      )}
                    >
                      {isEditing ? (
                        isFixedAsset ? (
                          initialValues.assetReadableId || "Fixed Asset"
                        ) : isGLAccount ? (
                          indirectData.description || "G/L Account"
                        ) : (
                          <span className="inline-flex items-center gap-2">
                            {getItemReadableId(items, itemData?.itemId) ||
                              "..."}
                            <ItemLifecycleBadge
                              mode={
                                items.find((i) => i.id === itemData?.itemId)
                                  ?.supersessionMode
                              }
                            />
                          </span>
                        )
                      ) : (
                        "New Purchase Order Line"
                      )}
                    </ModalCardTitle>
                    <ModalCardDescription>
                      {isOutsideProcessing ? (
                        <Badge variant="default">Outside Processing</Badge>
                      ) : isEditing ? (
                        <div className="flex flex-col items-start gap-1">
                          {lineSubtitle && <span>{lineSubtitle}</span>}
                          <div className="flex items-center gap-2">
                            <Badge variant="outline">
                              {initialValues?.purchaseQuantity}
                            </Badge>
                            <Badge variant="green">
                              <span>
                                <Money
                                  value={
                                    (initialValues?.supplierUnitPrice ?? 0) +
                                    (initialValues?.supplierShippingCost ?? 0)
                                  }
                                  currency={orderCurrency}
                                  rate
                                  decimalPlaces={currencyDecimals}
                                />{" "}
                                {initialValues?.purchaseUnitOfMeasureCode}
                              </span>
                            </Badge>
                            {collapsedTaxPercent > 0 ? (
                              <Badge variant="red">
                                {percentFormatter.format(collapsedTaxPercent)}{" "}
                                Tax
                              </Badge>
                            ) : null}
                          </div>
                        </div>
                      ) : (
                        "A purchase order line contains order details for a particular item"
                      )}
                    </ModalCardDescription>
                  </ModalCardHeader>
                  <div className="flex-shrink-0 max-md:min-w-0 max-md:overflow-x-auto max-md:scroll-fade-x max-md:px-4 max-md:pb-2 max-md:empty:hidden">
                    {!isEditing && (
                      <TabsList>
                        <TabsTrigger value="item">
                          <LuBox className="mr-1" />
                          <Trans>Item</Trans>
                        </TabsTrigger>
                        <TabsTrigger value="gl-account">
                          <LuReceipt className="mr-1" />
                          <Trans>GL Account</Trans>
                        </TabsTrigger>
                        <TabsTrigger value="asset">
                          <LuLandmark className="mr-1" />
                          <Trans>Asset</Trans>
                        </TabsTrigger>
                      </TabsList>
                    )}
                  </div>
                </HStack>
                <ModalCardBody>
                  <Hidden name="id" />
                  <Hidden name="purchaseOrderId" />
                  <Hidden
                    name="exchangeRate"
                    value={routeData?.purchaseOrder?.exchangeRate ?? 1}
                  />

                  <TabsContent value="item">
                    <Hidden name="purchaseOrderLineType" value={lineType} />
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
                    <VStack spacing={4}>
                      <FormSection title={t`Details`}>
                        <Item
                          autoFocus={!isEditing}
                          name="itemId"
                          isReadOnly={isReceived}
                          label={i18n._(itemTypeLabel(itemFilter))}
                          type={itemFilter}
                          validItemTypes={[...itemType]}
                          locationId={locationId}
                          replenishmentSystem={
                            isOutsideProcessing ? undefined : "Buy"
                          }
                          // itemId is optional on the schema object and made
                          // required by a refine, so the field can't infer its
                          // own requiredness — every item-typed line needs one.
                          isOptional={false}
                          isLoading={itemAutofill.isFetching}
                          onChange={(value) => {
                            setItemData((d) => ({
                              ...d,
                              itemId: (value?.value as string) ?? ""
                            }));
                          }}
                          // No type switch on a received line: the type
                          // decides what the write keeps, and the server
                          // refuses a change anyway.
                          onTypeChange={isReceived ? undefined : onTypeChange}
                        />

                        <TextAreaControlled
                          label={t`Description`}
                          name="description"
                          value={itemData.description}
                        />

                        <InputControlled
                          name="supplierPartId"
                          label={t`Supplier Part Number`}
                          termId="supplier-part-id"
                          value={itemData.supplierPartId}
                          onChange={(value) =>
                            setItemData((d) => ({
                              ...d,
                              supplierPartId: value
                            }))
                          }
                        />

                        {/* Empty on a new line: the supplier's choice, else the
                            company default. A save never clears a saved line's
                            choice, so its select has nothing to clear. */}
                        <PartNumberDisplay
                          party="supplier"
                          name="partNumberDisplay"
                          label={t`Part Numbers`}
                          isOptional={!isEditing}
                          isReadOnly={isPartNumberDisplayLocked}
                          placeholder={
                            isEditing
                              ? t`Not set: prints as before`
                              : t`Supplier or company default`
                          }
                        />

                        <NumberControlled
                          minValue={itemData.minimumOrderQuantity}
                          name="purchaseQuantity"
                          label={t`Quantity`}
                          value={itemData.purchaseQuantity}
                          onChange={(value) => {
                            setItemData((d) => ({
                              ...d,
                              purchaseQuantity: value,
                              supplierUnitPrice: resolveSupplierPrice(
                                d.pricing,
                                value,
                                orderCurrencyRate,
                                d.fallbackUnitPrice
                              )
                            }));
                          }}
                        />

                        {hasUnitOfMeasure && (
                          <UnitOfMeasure
                            name="purchaseUnitOfMeasureCode"
                            label={t`Unit of Measure`}
                            isReadOnly={isReceived}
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
                        )}
                        <NumberControlled
                          name="supplierUnitPrice"
                          label={t`Unit Price`}
                          value={itemData.supplierUnitPrice}
                          formatOptions={INPUT_FORMAT.rate(
                            orderCurrency,
                            currencyDecimals
                          )}
                          onChange={(value) =>
                            setItemData((d) => ({
                              ...d,
                              supplierUnitPrice: value
                            }))
                          }
                        />
                        {hasUnitOfMeasure && (
                          // Its own row, one column wide.
                          <div className="col-span-full grid grid-cols-1 lg:grid-cols-3 gap-x-8">
                            <ConversionFactor
                              name="conversionFactor"
                              termId="conversion-factor"
                              isReadOnly={isReceived}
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
                          </div>
                        )}
                        {isOutsideProcessing && (
                          <JobOperationSelect jobId={initialValues.jobId} />
                        )}
                        {!isOutsideProcessing && (
                          <ChargeNumber label={t`Charge Number`} isOptional />
                        )}
                        <CustomFormFields table="purchaseOrderLine" />
                      </FormSection>

                      {isReceivedToLocation && (
                        <FormSection title={t`Receiving`}>
                          <Location
                            name="locationId"
                            label={t`Delivery Location`}
                            termId="purchase-order-line-delivery-location"
                            value={locationId}
                            isLoading={storageUnitAutofill.isFetching}
                            onChange={(newLocation) => {
                              if (typeof newLocation?.value === "string") {
                                setLocationId(newLocation.value);
                              }
                            }}
                          />
                          {lineType !== "Service" && (
                            <StorageUnit
                              name="storageUnitId"
                              label={t`Storage Unit`}
                              termId="purchase-order-line-storage-unit"
                              locationId={locationId}
                              value={itemData.storageUnitId ?? undefined}
                              onChange={(newValue) => {
                                if (newValue) {
                                  setItemData((d) => ({
                                    ...d,
                                    storageUnitId: newValue?.id
                                  }));
                                }
                              }}
                            />
                          )}
                        </FormSection>
                      )}

                      {isEditing ? (
                        savedLineDates
                      ) : (
                        <NewLineDates
                          requiredDate={itemData.requiredDate}
                          onRequiredDateChange={(date) =>
                            setItemData((d) => ({ ...d, requiredDate: date }))
                          }
                        />
                      )}

                      <div className="w-full border border-border rounded-md shadow-sm p-4 flex flex-col gap-4">
                        <HStack
                          className="w-full justify-between cursor-pointer"
                          onClick={costsDisclosure.onToggle}
                        >
                          <Label>
                            <Trans>Tax &amp; Shipping</Trans>
                          </Label>
                          <HStack>
                            {itemData.taxPercent > 0 && (
                              <Badge variant="red">
                                {percentFormatter.format(itemData.taxPercent)}{" "}
                                <Trans>Tax</Trans>
                              </Badge>
                            )}
                            {itemData.supplierShippingCost > 0 && (
                              <Badge variant="secondary">
                                <Money
                                  value={itemData.supplierShippingCost}
                                  currency={orderCurrency}
                                  decimalPlaces={currencyDecimals}
                                />
                              </Badge>
                            )}
                            <IconButton
                              aria-expanded={costsDisclosure.isOpen}
                              icon={<LuChevronRight />}
                              aria-label={
                                costsDisclosure.isOpen
                                  ? t`Collapse Costs`
                                  : t`Expand Costs`
                              }
                              variant="ghost"
                              size="md"
                              onClick={(e) => {
                                e.stopPropagation();
                                costsDisclosure.onToggle();
                              }}
                              className={`transition-transform ${costsDisclosure.isOpen ? "rotate-90" : ""}`}
                            />
                          </HStack>
                        </HStack>
                        <div
                          className={`grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-3 pb-4 ${
                            costsDisclosure.isOpen ? "" : "hidden"
                          }`}
                        >
                          <NumberControlled
                            name="supplierShippingCost"
                            label={t`Shipping`}
                            termId="purchase-order-line-shipping"
                            minValue={0}
                            value={itemData.supplierShippingCost}
                            formatOptions={INPUT_FORMAT.money(
                              orderCurrency,
                              currencyDecimals
                            )}
                            onChange={(value) =>
                              setItemData((d) => ({
                                ...d,
                                supplierShippingCost: value
                              }))
                            }
                          />
                          <TaxCode
                            name="taxCodeId"
                            label={t`Tax Code`}
                            isOptional
                            value={itemData.taxCodeId}
                            onChange={onItemTaxCodeChange}
                          />
                          <TaxFields
                            {...itemTax}
                            amountName="supplierTaxAmount"
                            percentName="taxPercent"
                            isReadOnly={isReverseCharge(itemData.taxCodeId)}
                          />
                          <RecoverableTax
                            taxCodeId={itemData.taxCodeId}
                            subtotal={itemTax.subtotal}
                            taxAmount={itemTax.amount}
                            date={taxDate}
                            currency={orderCurrency}
                            currencyDecimals={currencyDecimals}
                          />
                        </div>
                      </div>
                    </VStack>
                  </TabsContent>

                  {(activeTab === "gl-account" || activeTab === "asset") && (
                    <>
                      <Hidden
                        name="purchaseOrderLineType"
                        value={
                          activeTab === "asset" ? "Fixed Asset" : "G/L Account"
                        }
                      />
                      <Hidden
                        name="description"
                        value={indirectData.description}
                      />
                      <VStack spacing={4}>
                        <FormSection title={t`Details`}>
                          {activeTab === "gl-account" ? (
                            <>
                              <Account
                                name="accountId"
                                label={t`GL Account`}
                                termId="purchase-indirect-gl-account"
                                classes={purchaseLineAccountClasses}
                                isOptional={false}
                              />
                              <CostCenter
                                name="costCenterId"
                                label={t`Cost Center`}
                                termId="cost-center"
                                isOptional
                              />
                              <ChargeNumber
                                label={t`Charge Number`}
                                isOptional
                              />
                            </>
                          ) : (
                            <>
                              <Combobox
                                name="assetId"
                                label={t`Fixed Asset`}
                                termId="purchase-order-line-fixed-asset"
                                isOptional={false}
                                isReadOnly={isReceived}
                                options={assetOptions}
                                value={indirectData.assetId}
                                onChange={(selected) => {
                                  setIndirectData((d) => ({
                                    ...d,
                                    assetId: (selected?.value as string) ?? ""
                                  }));
                                  const asset = assetOptions.find(
                                    (o) => o.value === selected?.value
                                  );
                                  if (asset?.locationId && !locationId) {
                                    setLocationId(asset.locationId);
                                  }
                                }}
                              />
                              <Location
                                name="locationId"
                                label={t`Location`}
                                value={locationId}
                                onChange={(newLocation) => {
                                  setLocationId(newLocation?.value ?? "");
                                }}
                              />
                              <ChargeNumber
                                label={t`Charge Number`}
                                isOptional
                              />
                            </>
                          )}
                          <FormControl
                            className={
                              activeTab === "asset"
                                ? "col-span-1"
                                : "col-span-3 max-md:col-span-full"
                            }
                          >
                            <FormLabel>
                              <Trans>Description</Trans>
                            </FormLabel>
                            <Textarea
                              value={indirectData.description}
                              onChange={(e) =>
                                setIndirectData((d) => ({
                                  ...d,
                                  description: e.target.value
                                }))
                              }
                            />
                          </FormControl>
                          <NumberControlled
                            name="purchaseQuantity"
                            label={t`Quantity`}
                            isOptional={false}
                            isDisabled={activeTab === "asset"}
                            value={
                              activeTab === "asset"
                                ? 1
                                : indirectData.purchaseQuantity
                            }
                            onChange={(value) =>
                              setIndirectData((d) => ({
                                ...d,
                                purchaseQuantity: value
                              }))
                            }
                          />
                          <NumberControlled
                            name="supplierUnitPrice"
                            label={t`Unit Price`}
                            isOptional={false}
                            value={indirectData.supplierUnitPrice}
                            formatOptions={INPUT_FORMAT.rate(
                              orderCurrency,
                              currencyDecimals
                            )}
                            onChange={(value) =>
                              setIndirectData((d) => ({
                                ...d,
                                supplierUnitPrice: value
                              }))
                            }
                          />
                          <CustomFormFields table="purchaseOrderLine" />
                        </FormSection>

                        {isEditing ? (
                          savedLineDates
                        ) : (
                          <NewLineDates
                            requiredDate={indirectData.requiredDate}
                            onRequiredDateChange={(date) =>
                              setIndirectData((d) => ({
                                ...d,
                                requiredDate: date
                              }))
                            }
                          />
                        )}

                        <div className="w-full border border-border rounded-md shadow-sm p-4 flex flex-col gap-4">
                          <HStack
                            className="w-full justify-between cursor-pointer"
                            onClick={indirectCostsDisclosure.onToggle}
                          >
                            <Label>
                              <Trans>Tax &amp; Shipping</Trans>
                            </Label>
                            <HStack>
                              {indirectData.taxPercent > 0 && (
                                <Badge variant="red">
                                  {percentFormatter.format(
                                    indirectData.taxPercent
                                  )}{" "}
                                  <Trans>Tax</Trans>
                                </Badge>
                              )}
                              {indirectData.supplierShippingCost > 0 && (
                                <Badge variant="secondary">
                                  <Money
                                    value={indirectData.supplierShippingCost}
                                    currency={orderCurrency}
                                    decimalPlaces={currencyDecimals}
                                  />
                                </Badge>
                              )}
                              <IconButton
                                aria-expanded={indirectCostsDisclosure.isOpen}
                                icon={<LuChevronRight />}
                                aria-label={
                                  indirectCostsDisclosure.isOpen
                                    ? t`Collapse Costs`
                                    : t`Expand Costs`
                                }
                                variant="ghost"
                                size="md"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  indirectCostsDisclosure.onToggle();
                                }}
                                className={`transition-transform ${indirectCostsDisclosure.isOpen ? "rotate-90" : ""}`}
                              />
                            </HStack>
                          </HStack>
                          <div
                            className={`grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-3 pb-4 ${
                              indirectCostsDisclosure.isOpen ? "" : "hidden"
                            }`}
                          >
                            <NumberControlled
                              name="supplierShippingCost"
                              label={t`Shipping`}
                              termId="purchase-order-line-shipping"
                              minValue={0}
                              value={indirectData.supplierShippingCost}
                              formatOptions={INPUT_FORMAT.money(
                                orderCurrency,
                                currencyDecimals
                              )}
                              onChange={(value) =>
                                setIndirectData((d) => ({
                                  ...d,
                                  supplierShippingCost: value
                                }))
                              }
                            />
                            <TaxCode
                              name="taxCodeId"
                              label={t`Tax Code`}
                              isOptional
                              value={indirectData.taxCodeId}
                              onChange={onIndirectTaxCodeChange}
                            />
                            <TaxFields
                              {...indirectTax}
                              amountName="supplierTaxAmount"
                              percentName="taxPercent"
                              isReadOnly={isReverseCharge(
                                indirectData.taxCodeId
                              )}
                            />
                            <RecoverableTax
                              taxCodeId={indirectData.taxCodeId}
                              subtotal={indirectTax.subtotal}
                              taxAmount={indirectTax.amount}
                              date={taxDate}
                              currency={orderCurrency}
                              currencyDecimals={currencyDecimals}
                            />
                          </div>
                        </div>
                      </VStack>
                    </>
                  )}
                </ModalCardBody>
                <ModalCardFooter>
                  <HStack className="justify-end gap-2">
                    {onClose && (
                      <Button variant="ghost" onClick={onClose}>
                        <Trans>Cancel</Trans>
                      </Button>
                    )}
                    <Submit isDisabled={isDisabled} withBlocker={false}>
                      <Trans>Save</Trans>
                    </Submit>
                  </HStack>
                </ModalCardFooter>
              </ValidatedForm>
            </ModalCardContent>
          </ModalCard>
        </ModalCardProvider>
      </Tabs>
      {isEditing && (
        <DeletePurchaseOrderLine
          line={initialValues as PurchaseOrderLine}
          isOpen={deleteDisclosure.isOpen}
          onCancel={deleteDisclosure.onClose}
        />
      )}
    </>
  );
};

export default PurchaseOrderLineForm;

type PurchaseLineDefaults = {
  itemType: ItemType | null;
  pricingError: string | null;
  values: {
    description: string;
    purchaseQuantity: number;
    supplierUnitPrice: number;
    supplierShippingCost: number;
    purchaseUom: string;
    inventoryUom: string;
    conversionFactor: number;
    requiredDate: string | null;
    supplierPartId: string;
    supplierTaxAmount: number;
    taxCodeId: string;
    taxPercent: number;
    pricing: SupplierPartPricing | null;
    fallbackUnitPrice: number;
  };
};

/** What picking an item puts on a purchase order line: from the item, its supplier part and that part's prices. */
async function getPurchaseLineDefaults(
  carbon: SupabaseClient<Database>,
  {
    itemId,
    supplierId,
    companyId,
    baseCurrencyCode,
    orderCurrencyRate,
    receiptRequestedDate,
    defaultTax
  }: {
    itemId: string;
    supplierId: string | null | undefined;
    companyId: string;
    baseCurrencyCode: string;
    orderCurrencyRate: { currencyCode: string; exchangeRate: number };
    receiptRequestedDate: string | null;
    defaultTax: { taxCodeId: string; taxPercent: number };
  }
): Promise<PurchaseLineDefaults> {
  const [item, supplierPart] = await Promise.all([
    carbon
      .from("item")
      .select(
        "name, readableIdWithRevision, type, unitOfMeasureCode, taxable, itemCost(unitCost), itemReplenishment(purchasingUnitOfMeasureCode, conversionFactor, leadTime)"
      )
      .eq("id", itemId)
      .eq("companyId", companyId)
      .single(),
    carbon
      .from("supplierPart")
      .select("*")
      .eq("itemId", itemId)
      .eq("companyId", companyId)
      .eq("supplierId", supplierId ?? "")
      .maybeSingle()
  ]);
  if (item.error) throw item.error;

  const itemCost = item?.data?.itemCost?.[0];
  const itemReplenishment = item?.data?.itemReplenishment;
  const initialQty = supplierPart?.data?.minimumOrderQuantity ?? 1;
  const leadTime = item?.data?.itemReplenishment?.leadTime ?? 0;
  // The item's cost is in BASE currency; the line wants the order's.
  const fallbackUnitPrice = convertUnitPrice(
    itemCost?.unitCost ?? 0,
    { currencyCode: baseCurrencyCode, exchangeRate: 1 },
    orderCurrencyRate
  );

  // The supplier's price is in the supplier part's currency, converted
  // into the order's at the current rate.
  const pricing = supplierPart?.data
    ? await getSupplierPartPricing(
        carbon,
        supplierPart.data,
        baseCurrencyCode,
        orderCurrencyRate.currencyCode
      )
    : null;
  const resolvedPrice = resolveSupplierPrice(
    pricing?.data ?? null,
    initialQty,
    orderCurrencyRate,
    fallbackUnitPrice
  );

  // A service is always bought and "stocked" in EA, 1:1.
  const isServiceItem = item.data?.type === "Service";
  return {
    itemType: (item.data?.type as ItemType | undefined) ?? null,
    pricingError: pricing?.error?.message ?? null,
    values: {
      description: item.data?.name ?? "",
      purchaseQuantity: initialQty,
      supplierUnitPrice: resolvedPrice,
      supplierShippingCost: 0,
      purchaseUom: isServiceItem
        ? EACH_UNIT_OF_MEASURE_CODE
        : (supplierPart?.data?.supplierUnitOfMeasureCode ??
          itemReplenishment?.purchasingUnitOfMeasureCode ??
          item.data?.unitOfMeasureCode ??
          "EA"),
      inventoryUom: isServiceItem
        ? EACH_UNIT_OF_MEASURE_CODE
        : (item.data?.unitOfMeasureCode ?? "EA"),
      conversionFactor: isServiceItem
        ? 1
        : (supplierPart?.data?.conversionFactor ??
          itemReplenishment?.conversionFactor ??
          1),
      requiredDate:
        receiptRequestedDate ??
        (leadTime === 0
          ? null
          : today(getLocalTimeZone()).add({ days: leadTime }).toString()),
      supplierPartId: supplierPart?.data?.supplierPartId ?? "",
      supplierTaxAmount: 0,
      // A non-taxable item takes no tax; any other the supplier's.
      ...(item.data?.taxable === false
        ? { taxCodeId: "", taxPercent: 0 }
        : defaultTax),
      pricing: pricing?.data ?? null,
      fallbackUnitPrice
    }
  };
}

function JobOperationSelect(initialValues: { jobId?: string }) {
  const { t } = useLingui();
  const [jobId, setJobId] = useState<string | null>(
    initialValues.jobId ?? null
  );

  const jobsFetcher = useLoaderQuery<
    PostgrestResponse<{ id: string; jobId: string }>
  >(path.to.api.jobs);
  const jobOptions = useMemo(
    () =>
      jobsFetcher.data?.data
        ? jobsFetcher.data?.data.map((c) => ({
            value: c.id,
            label: c.jobId
          }))
        : [],
    [jobsFetcher.data]
  );

  const jobOperationFetcher = useLoaderQuery<
    PostgrestResponse<{ id: string; description: string }>
  >(jobId ? path.to.api.outsideOperations(jobId) : null);
  const jobOperationOptions = useMemo(() => {
    return (
      jobOperationFetcher.data?.data?.map((c) => ({
        value: c.id,
        label: c.description
      })) ?? []
    );
  }, [jobOperationFetcher.data]);

  return (
    <>
      <Combobox
        name="jobId"
        label={t`Job`}
        termId="purchase-order-line-outside-processing-job"
        options={jobOptions}
        onChange={(value) => {
          if (value) {
            setJobId(value.value as string);
          }
        }}
      />
      <Combobox
        name="jobOperationId"
        label={t`Operation`}
        termId="purchase-order-line-outside-processing-operation"
        options={jobOperationOptions}
      />
    </>
  );
}

/**
 * A new line's dates, sent with the form. A saved line's dates save on their
 * own (PurchaseOrderLineDateFields).
 */
function NewLineDates({
  requiredDate,
  onRequiredDateChange
}: {
  requiredDate: string | null;
  onRequiredDateChange: (date: string | null) => void;
}) {
  const { t } = useLingui();
  return (
    <FormSection title={t`Dates`}>
      <DatePicker
        name="requiredDate"
        label={t`Required Date`}
        termId="purchase-order-line-required-date"
        value={requiredDate ?? undefined}
        onChange={onRequiredDateChange}
      />
      <DatePicker name="promisedDate" label={t`Promised Date`} />
    </FormSection>
  );
}
