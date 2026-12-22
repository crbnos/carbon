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
  useAutofillQuery,
  ValidatedForm
} from "@carbon/form";
import {
  Badge,
  Button,
  CardAction,
  cn,
  FormControl,
  FormLabel,
  HStack,
  IconButton,
  Input,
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
  toast,
  useDisclosure,
  useMount,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { INPUT_FORMAT } from "@carbon/utils/format";
import { distinctItemText, getItemReadableId } from "@carbon/utils/items";
import { taxPairFromPercent } from "@carbon/utils/tax";
import { Trans, useLingui } from "@lingui/react/macro";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useState } from "react";
import {
  LuBox,
  LuChevronRight,
  LuKeyRound,
  LuLandmark,
  LuReceipt
} from "react-icons/lu";
import { useParams } from "react-router";
import type { z } from "zod";
import {
  Account,
  ChargeNumber,
  ConversionFactor,
  CostCenter,
  CustomFormFields,
  Hidden,
  Item,
  Location,
  NumberControlled,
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
import {
  purchaseInvoiceLineValidator,
  purchaseLineAccountClasses
} from "~/modules/invoicing/invoicing.models";
import type { PurchaseInvoice } from "~/modules/invoicing/types";
import { ChangeInvoiceLineAccount } from "~/modules/invoicing/ui/InvoiceLineAccount/ChangeInvoiceLineAccount";
import { EACH_UNIT_OF_MEASURE_CODE } from "~/modules/items/items.models";
import { getSupplierPartPricing } from "~/modules/items/items.utils";
import {
  itemType,
  type SupplierPartPricing
} from "~/modules/shared/shared.models";
import { resolveSupplierPrice } from "~/modules/shared/shared.utils";
import type { ItemType } from "~/modules/shared/types";
import { useItems } from "~/stores";
import { path } from "~/utils/path";

type PurchaseInvoiceLineFormProps = {
  initialValues: z.infer<typeof purchaseInvoiceLineValidator> & {
    taxPercent?: number;
    assetReadableId?: string;
    assetName?: string;
    leaseReadableId?: string;
  };
  type?: "card" | "modal";
  open?: boolean;
  onClose?: () => void;
};

const PurchaseInvoiceLineForm = ({
  initialValues,
  type,
  open = true,
  onClose
}: PurchaseInvoiceLineFormProps) => {
  const { t, i18n } = useLingui();
  const permissions = usePermissions();
  const { carbon } = useCarbon();

  const [items] = useItems();
  const { company, defaults } = useUser();
  const { invoiceId } = useParams();

  if (!invoiceId) throw new Error("invoiceId not found");

  const routeData = useRouteData<{
    purchaseInvoice: PurchaseInvoice;
    currency: { decimalPlaces: number } | null;
    resolvedTax: LineTaxDecision | null;
    taxDate: string;
  }>(path.to.purchaseInvoice(invoiceId));

  // A tax code's rate is the one in force on the invoice's date.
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

  const isEditable = ["Draft"].includes(
    routeData?.purchaseInvoice?.status ?? ""
  );
  const canChangeAccount =
    !!routeData?.purchaseInvoice?.postingDate &&
    !["Draft", "Pending", "Voided"].includes(
      routeData?.purchaseInvoice?.status ?? ""
    ) &&
    permissions.has(
      Permissions.all(
        Permissions.Invoicing.PurchaseInvoices.Edit,
        Permissions.Accounting.JournalEntries.Edit
      )
    );
  // Settlement decimals come from the document currency's row (loader data);
  // 2 is only the last resort for a currency-less document
  // The loader's currency row is the primary source — it is correct on first
  // paint, which matters because these formatters take part in the blur commit.
  // The hook covers documents whose loader doesn't carry the row; the single
  // documented last-resort lives inside it rather than as a literal here.
  const invoiceCurrency =
    routeData?.purchaseInvoice?.currencyCode ?? company.baseCurrencyCode;
  const configuredDecimals = useCurrencyDecimals(invoiceCurrency);
  const currencyDecimals =
    routeData?.currency?.decimalPlaces ?? configuredDecimals;

  const [lineType, setLineType] = useState<ItemType>(
    initialValues.invoiceLineType as ItemType
  );
  // The picker's type filter. It starts on every item type; the line's own
  // type (above) is a real enum value — "Item" is not one — and follows the
  // selected item.
  const [itemFilter, setItemFilter] = useState<ItemType | "Item">("Item");
  const isService = lineType === "Service";
  const [locationId, setLocationId] = useState(defaults.locationId ?? "");
  const [itemData, setItemData] = useState<{
    itemId: string;
    description: string;
    quantity: number;
    supplierUnitPrice: number;
    supplierShippingCost: number;
    purchaseUom: string;
    inventoryUom: string;
    conversionFactor: number;
    storageUnitId: string | null;
    minimumOrderQuantity?: number;
    taxAmount: number;
    taxCodeId: string;
    taxPercent: number;
    pricing: SupplierPartPricing | null;
    // In the INVOICE's currency: the price used when the supplier part has
    // none for the quantity.
    fallbackUnitPrice: number;
  }>({
    itemId: initialValues.itemId ?? "",
    description: initialValues.description ?? "",
    quantity: initialValues.quantity ?? 1,
    supplierUnitPrice: initialValues.supplierUnitPrice ?? 0,
    supplierShippingCost: initialValues.supplierShippingCost ?? 0,
    purchaseUom: initialValues.purchaseUnitOfMeasureCode ?? "",
    inventoryUom: initialValues.inventoryUnitOfMeasureCode ?? "",
    conversionFactor: initialValues.conversionFactor ?? 1,
    storageUnitId: initialValues.storageUnitId ?? "",
    minimumOrderQuantity: undefined,
    taxAmount: initialValues.supplierTaxAmount ?? 0,
    taxCodeId: initialValues.taxCodeId ?? "",
    taxPercent: initialValues.taxPercent ?? 0,
    pricing: null,
    fallbackUnitPrice: initialValues.supplierUnitPrice ?? 0
  });

  // The invoice's currency and rate: what a supplier part's price converts into.
  const invoiceCurrencyRate = {
    currencyCode: invoiceCurrency,
    exchangeRate: routeData?.purchaseInvoice?.exchangeRate ?? 1
  };

  // Re-derive the tax amount when the line's base changes — never on mount, so
  // a saved manual override survives being reopened.
  const itemTax = useTaxPair({
    unitPrice: itemData.supplierUnitPrice,
    quantity: itemData.quantity,
    shippingCost: itemData.supplierShippingCost,
    percent: itemData.taxPercent,
    amount: itemData.taxAmount,
    currency: invoiceCurrency,
    currencyDecimals,
    onChange: ({ percent, amount }) =>
      setItemData((d) => ({ ...d, taxPercent: percent, taxAmount: amount }))
  });

  const isEditing = initialValues.id !== undefined;
  const isGLAccount = initialValues.invoiceLineType === "G/L Account";
  const isFixedAsset = initialValues.invoiceLineType === "Fixed Asset";
  const isLease = initialValues.invoiceLineType === "Lease";
  // A lease payment the daily job drafted: its lease and amount come from the
  // lease's payment row (they debit the lease liability), so they are locked.
  const isLeasePayment = isLease && !!initialValues.leasePaymentId;
  const [activeTab, setActiveTab] = useState<
    "item" | "gl-account" | "asset" | "lease"
  >(
    isLease
      ? "lease"
      : isFixedAsset
        ? "asset"
        : isGLAccount
          ? "gl-account"
          : "item"
  );

  // The supplier's leases a Lease line can bill: any lease that is or was
  // in force (a final penalty or purchase price is billed after it ends).
  const [leaseOptions, setLeaseOptions] = useState<
    { value: string; label: string }[]
  >([]);
  useMount(() => {
    const supplierId = routeData?.purchaseInvoice?.supplierId;
    if (!supplierId) return;
    (async () => {
      const leases = await carbon
        .from("lease")
        .select("id, leaseId, name")
        .eq("companyId", company.id)
        .eq("supplierId", supplierId)
        .in("status", ["Active", "Expired", "Terminated", "Purchased"])
        .order("leaseId");
      setLeaseOptions(
        (leases.data ?? []).map((lease) => ({
          value: lease.id,
          label: `${lease.leaseId} — ${lease.name}`
        }))
      );
    })();
  });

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

  const costsDisclosure = useDisclosure();
  const indirectCostsDisclosure = useDisclosure();

  const [indirectData, setIndirectData] = useState<{
    accountId: string;
    assetId: string;
    leaseId: string;
    costCenterId: string;
    description: string;
    quantity: number;
    requiredDate: string | null;
    supplierUnitPrice: number;
    supplierShippingCost: number;
    taxAmount: number;
    taxCodeId: string;
    taxPercent: number;
  }>({
    accountId: initialValues.accountId ?? "",
    assetId: initialValues.assetId ?? "",
    leaseId: initialValues.leaseId ?? "",
    costCenterId: initialValues.costCenterId ?? "",
    description: initialValues.description ?? "",
    quantity: initialValues.quantity ?? 1,
    requiredDate: initialValues.requiredDate ?? null,
    supplierUnitPrice: initialValues.supplierUnitPrice ?? 0,
    supplierShippingCost: initialValues.supplierShippingCost ?? 0,
    taxAmount: initialValues.supplierTaxAmount ?? 0,
    taxCodeId: initialValues.taxCodeId ?? "",
    taxPercent: initialValues.taxPercent ?? 0
  });

  const indirectTax = useTaxPair({
    unitPrice: indirectData.supplierUnitPrice,
    quantity: indirectData.quantity,
    shippingCost: indirectData.supplierShippingCost,
    percent: indirectData.taxPercent,
    amount: indirectData.taxAmount,
    currency: invoiceCurrency,
    currencyDecimals,
    onChange: ({ percent, amount }) =>
      setIndirectData((d) => ({ ...d, taxPercent: percent, taxAmount: amount }))
  });

  // Picking a code sets the rate, and the pair derives the amount; the
  // supplier's invoice can still override the amount. Clearing it keeps the
  // rate, which the user can then type.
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

  // Load price breaks. The part's own price is left out: below every break
  // the line keeps the price it already has.
  useMount(() => {
    if (!isEditing || !initialValues.itemId) return;
    const supplierId = routeData?.purchaseInvoice?.supplierId;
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
          invoiceCurrency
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
    ? !permissions.has(Permissions.Invoicing.PurchaseInvoices.Edit)
    : !permissions.has(Permissions.Invoicing.PurchaseInvoices.Create);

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
      description: "",
      quantity: 1,
      supplierUnitPrice: 0,
      supplierShippingCost: 0,
      inventoryUom: "",
      purchaseUom: "",
      conversionFactor: 1,
      storageUnitId: "",
      minimumOrderQuantity: undefined,
      taxAmount: 0,
      ...defaultTax,
      pricing: null,
      fallbackUnitPrice: 0
    });
  };

  const supplierId = routeData?.purchaseInvoice?.supplierId;

  // Picking an item fills its description, price, units and tax. A field the
  // person changed since the pick keeps their value.
  const itemAutofill = useAutofillQuery({
    key: ["purchase-invoice-line", itemData.itemId],
    enabled: Boolean(itemData.itemId),
    query: () => {
      if (![...itemType, "Fixture"].includes(lineType)) {
        throw new Error(
          `Invalid invoice line type: ${lineType} is not implemented`
        );
      }
      return getPurchaseInvoiceLineDefaults(carbon, {
        itemId: itemData.itemId,
        supplierId,
        companyId: company.id,
        baseCurrencyCode: company.baseCurrencyCode,
        invoiceCurrencyRate,
        defaultTax
      });
    },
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
        storageUnitId: null
      },
      onFill: (patch) => setItemData((d) => ({ ...d, ...patch }))
    }
  });

  // The storage unit is the item's default at the delivery location.
  const storageUnitAutofill = useAutofillQuery({
    key: ["purchase-invoice-line-storage-unit", itemData.itemId, locationId],
    enabled: Boolean(itemData.itemId && locationId),
    query: async () => {
      const { data, error } = await carbon
        .from("pickMethod")
        .select("defaultStorageUnitId")
        .eq("itemId", itemData.itemId)
        .eq("companyId", company.id)
        .eq("locationId", locationId)
        .maybeSingle();
      if (error) throw error;
      return { storageUnitId: data?.defaultStorageUnitId ?? "" };
    },
    values: itemData,
    fields: (answer) => answer,
    onFill: (patch) => setItemData((d) => ({ ...d, ...patch }))
  });

  const lineSubtitle = isLease
    ? indirectData.description
    : isFixedAsset
      ? initialValues.assetName || indirectData.description
      : isGLAccount
        ? "G/L Account"
        : distinctItemText(
            getItemReadableId(items, itemData?.itemId),
            itemData?.description
          );

  return (
    <Tabs
      value={activeTab}
      onValueChange={(v) =>
        setActiveTab(v as "item" | "gl-account" | "asset" | "lease")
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
              data-testid={getTestId("form", "purchaseInvoice.line")}
              defaultValues={initialValues}
              validator={purchaseInvoiceLineValidator}
              method="post"
              action={
                isEditing
                  ? path.to.purchaseInvoiceLine(invoiceId, initialValues.id!)
                  : path.to.newPurchaseInvoiceLine(invoiceId)
              }
              className="w-full"
              isDisabled={!isEditable}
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
                        !isLease &&
                        !itemData?.itemId &&
                        "text-muted-foreground"
                    )}
                  >
                    {isEditing
                      ? isLease
                        ? initialValues.leaseReadableId || "Lease"
                        : isFixedAsset
                          ? initialValues.assetReadableId || "Fixed Asset"
                          : isGLAccount
                            ? indirectData.description || "G/L Account"
                            : (getItemReadableId(items, itemData?.itemId) ??
                              "...")
                      : "New Purchase Invoice Line"}
                  </ModalCardTitle>
                  <ModalCardDescription>
                    {isEditing ? (
                      <div className="flex flex-col items-start gap-1">
                        {lineSubtitle && <span>{lineSubtitle}</span>}
                        <div className="flex items-center gap-2">
                          <Badge variant="outline">
                            {initialValues?.quantity}
                          </Badge>
                          <Badge variant="green">
                            <span>
                              <Money
                                value={
                                  (initialValues?.supplierUnitPrice ?? 0) +
                                  (initialValues?.supplierShippingCost ?? 0)
                                }
                                currency={invoiceCurrency}
                                rate
                                decimalPlaces={currencyDecimals}
                              />{" "}
                              {initialValues?.purchaseUnitOfMeasureCode}
                            </span>
                          </Badge>
                          {(initialValues?.taxPercent ?? 0) > 0 ? (
                            <Badge variant="red">
                              {percentFormatter.format(
                                initialValues?.taxPercent ?? 0
                              )}{" "}
                              Tax
                            </Badge>
                          ) : null}
                        </div>
                      </div>
                    ) : (
                      "A purchase invoice line contains invoice details for a particular item"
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
                      <TabsTrigger value="lease">
                        <LuKeyRound className="mr-1" />
                        <Trans>Lease</Trans>
                      </TabsTrigger>
                    </TabsList>
                  )}
                </div>
                {isEditing && isGLAccount && canChangeAccount && (
                  // pr-12 keeps it clear of the card's collapse chevron.
                  <CardAction className="pr-12">
                    <ChangeInvoiceLineAccount
                      action={path.to.purchaseInvoiceLineAccount(
                        invoiceId,
                        initialValues.id!
                      )}
                      currentAccountPath={path.to.api.purchaseInvoiceLineAccount(
                        invoiceId,
                        initialValues.id!
                      )}
                      accountClasses={purchaseLineAccountClasses}
                    />
                  </CardAction>
                )}
              </HStack>
              <ModalCardBody>
                <Hidden name="id" />
                <Hidden name="invoiceId" />
                <Hidden
                  name="exchangeRate"
                  value={routeData?.purchaseInvoice?.exchangeRate ?? 1}
                />

                <TabsContent value="item">
                  <Hidden name="invoiceLineType" value={lineType} />
                  {activeTab === "item" && (
                    <Hidden name="description" value={itemData.description} />
                  )}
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
                      <Item
                        autoFocus={!isEditing}
                        name="itemId"
                        label={i18n._(itemTypeLabel(itemFilter))}
                        type={itemFilter}
                        validItemTypes={[...itemType]}
                        locationId={locationId}
                        replenishmentSystem="Buy"
                        // Required by a refine rather than the schema object,
                        // so the field can't infer this for itself.
                        isOptional={false}
                        isLoading={itemAutofill.isFetching}
                        onChange={(value) => {
                          setItemData((d) => ({
                            ...d,
                            itemId: (value?.value as string) ?? ""
                          }));
                        }}
                        onTypeChange={onTypeChange}
                      />

                      <FormControl className="col-span-2 max-md:col-span-full">
                        <FormLabel isOptional>
                          <Trans>Description</Trans>
                        </FormLabel>
                        <Input
                          value={itemData.description}
                          onChange={(e) =>
                            setItemData((d) => ({
                              ...d,
                              description: e.target.value
                            }))
                          }
                        />
                      </FormControl>

                      {[
                        "Item",
                        "Part",
                        "Material",
                        "Tool",
                        "Consumable",
                        "Service",
                        "Fixture"
                      ].includes(lineType) && (
                        <>
                          <NumberControlled
                            minValue={itemData.minimumOrderQuantity}
                            name="quantity"
                            label={t`Quantity`}
                            value={itemData.quantity}
                            onChange={(value) => {
                              setItemData((d) => ({
                                ...d,
                                quantity: value,
                                supplierUnitPrice: resolveSupplierPrice(
                                  d.pricing,
                                  value,
                                  invoiceCurrencyRate,
                                  d.fallbackUnitPrice
                                )
                              }));
                            }}
                          />

                          {!isService && (
                            <>
                              <UnitOfMeasure
                                name="purchaseUnitOfMeasureCode"
                                label={t`Unit of Measure`}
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

                          <NumberControlled
                            name="supplierUnitPrice"
                            label={t`Supplier Unit Price`}
                            value={itemData.supplierUnitPrice}
                            formatOptions={INPUT_FORMAT.rate(
                              invoiceCurrency,
                              currencyDecimals
                            )}
                            onChange={(value) =>
                              setItemData((d) => ({
                                ...d,
                                supplierUnitPrice: value
                              }))
                            }
                          />

                          <Location
                            name="locationId"
                            label={t`Delivery Location`}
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
                        </>
                      )}
                      <ChargeNumber label={t`Charge Number`} isOptional />
                      <CustomFormFields table="purchaseInvoiceLine" />
                    </div>

                    <div className="w-full border border-border rounded-md shadow-sm p-4 flex flex-col gap-4 mt-4">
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
                                currency={invoiceCurrency}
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
                          value={itemData.supplierShippingCost}
                          minValue={0}
                          formatOptions={INPUT_FORMAT.money(
                            invoiceCurrency,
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
                          currency={invoiceCurrency}
                          currencyDecimals={currencyDecimals}
                        />
                      </div>
                    </div>
                  </VStack>
                </TabsContent>

                {(activeTab === "gl-account" ||
                  activeTab === "asset" ||
                  activeTab === "lease") && (
                  <>
                    <Hidden
                      name="invoiceLineType"
                      value={
                        activeTab === "asset"
                          ? "Fixed Asset"
                          : activeTab === "lease"
                            ? "Lease"
                            : "G/L Account"
                      }
                    />
                    {isLeasePayment && (
                      <>
                        <Hidden name="leaseId" value={indirectData.leaseId} />
                        <Hidden
                          name="leasePaymentId"
                          value={initialValues.leasePaymentId}
                        />
                      </>
                    )}

                    <VStack>
                      <div className="grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-3">
                        {activeTab === "lease" ? (
                          // A lease line never carries a project or cost
                          // center: it settles the lease, not a cost.
                          <Combobox
                            name={isLeasePayment ? "leasePicker" : "leaseId"}
                            label={t`Lease`}
                            isOptional={false}
                            isReadOnly={isLeasePayment}
                            options={leaseOptions}
                            value={indirectData.leaseId}
                            onChange={(selected) =>
                              setIndirectData((d) => ({
                                ...d,
                                leaseId: (selected?.value as string) ?? ""
                              }))
                            }
                          />
                        ) : activeTab === "gl-account" ? (
                          <>
                            <Account
                              name="accountId"
                              label={t`GL Account`}
                              classes={purchaseLineAccountClasses}
                              isOptional={false}
                            />
                            <CostCenter
                              name="costCenterId"
                              label={t`Cost Center`}
                              termId="cost-center"
                              isOptional
                            />
                            <ChargeNumber label={t`Charge Number`} isOptional />
                          </>
                        ) : (
                          <>
                            <Combobox
                              name="assetId"
                              label={t`Fixed Asset`}
                              termId="fixed-asset"
                              isOptional={false}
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
                          </>
                        )}
                        <InputControlled
                          className={
                            activeTab === "asset" || activeTab === "lease"
                              ? "col-span-1"
                              : "col-span-3 max-md:col-span-full"
                          }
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
                        <NumberControlled
                          name="quantity"
                          label={t`Quantity`}
                          isOptional={false}
                          isDisabled={
                            activeTab === "asset" || activeTab === "lease"
                          }
                          value={
                            activeTab === "asset" || activeTab === "lease"
                              ? 1
                              : indirectData.quantity
                          }
                          onChange={(value) =>
                            setIndirectData((d) => ({
                              ...d,
                              quantity: value
                            }))
                          }
                        />
                        <NumberControlled
                          name="supplierUnitPrice"
                          label={t`Unit Price`}
                          isOptional={false}
                          isDisabled={isLeasePayment}
                          value={indirectData.supplierUnitPrice}
                          formatOptions={INPUT_FORMAT.rate(
                            invoiceCurrency,
                            currencyDecimals
                          )}
                          onChange={(value) =>
                            setIndirectData((d) => ({
                              ...d,
                              supplierUnitPrice: value
                            }))
                          }
                        />
                        <CustomFormFields table="purchaseInvoiceLine" />
                      </div>

                      <div className="h-4" />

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
                                  currency={invoiceCurrency}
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
                            minValue={0}
                            value={indirectData.supplierShippingCost}
                            formatOptions={INPUT_FORMAT.money(
                              invoiceCurrency,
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
                            isReadOnly={isReverseCharge(indirectData.taxCodeId)}
                          />
                          <RecoverableTax
                            taxCodeId={indirectData.taxCodeId}
                            subtotal={indirectTax.subtotal}
                            taxAmount={indirectTax.amount}
                            date={taxDate}
                            currency={invoiceCurrency}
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
  );
};

type PurchaseInvoiceLineDefaults = {
  itemType: ItemType | null;
  pricingError: string | null;
  values: {
    description: string;
    quantity: number;
    supplierUnitPrice: number;
    supplierShippingCost: number;
    purchaseUom: string;
    inventoryUom: string;
    conversionFactor: number;
    taxAmount: number;
    taxCodeId: string;
    taxPercent: number;
    pricing: SupplierPartPricing | null;
    fallbackUnitPrice: number;
  };
};

/** What picking an item puts on a purchase invoice line: from the item, its supplier part and that part's prices. */
async function getPurchaseInvoiceLineDefaults(
  carbon: SupabaseClient<Database>,
  {
    itemId,
    supplierId,
    companyId,
    baseCurrencyCode,
    invoiceCurrencyRate,
    defaultTax
  }: {
    itemId: string;
    supplierId: string | null | undefined;
    companyId: string;
    baseCurrencyCode: string;
    invoiceCurrencyRate: { currencyCode: string; exchangeRate: number };
    defaultTax: { taxCodeId: string; taxPercent: number };
  }
): Promise<PurchaseInvoiceLineDefaults> {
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

  const itemCost = item.data.itemCost?.[0];
  const itemReplenishment = item.data.itemReplenishment;
  const initialQty = supplierPart?.data?.minimumOrderQuantity ?? 1;
  // The item's cost is in BASE currency; the line wants the invoice's.
  const fallbackUnitPrice = convertUnitPrice(
    itemCost?.unitCost ?? 0,
    { currencyCode: baseCurrencyCode, exchangeRate: 1 },
    invoiceCurrencyRate
  );

  // The supplier's price is in the supplier part's currency, converted
  // into the invoice's at the current rate.
  const pricing = supplierPart?.data
    ? await getSupplierPartPricing(
        carbon,
        supplierPart.data,
        baseCurrencyCode,
        invoiceCurrencyRate.currencyCode
      )
    : null;
  const resolvedPrice = resolveSupplierPrice(
    pricing?.data ?? null,
    initialQty,
    invoiceCurrencyRate,
    fallbackUnitPrice
  );

  // A service is always bought and "stocked" in EA, 1:1.
  const isServiceItem = item.data.type === "Service";
  return {
    itemType: (item.data.type as ItemType | undefined) ?? null,
    pricingError: pricing?.error?.message ?? null,
    values: {
      description: item.data.name ?? "",
      quantity: initialQty,
      supplierUnitPrice: resolvedPrice,
      supplierShippingCost: 0,
      purchaseUom: isServiceItem
        ? EACH_UNIT_OF_MEASURE_CODE
        : (supplierPart?.data?.supplierUnitOfMeasureCode ??
          itemReplenishment?.purchasingUnitOfMeasureCode ??
          item.data.unitOfMeasureCode ??
          "EA"),
      inventoryUom: isServiceItem
        ? EACH_UNIT_OF_MEASURE_CODE
        : (item.data.unitOfMeasureCode ?? "EA"),
      conversionFactor: isServiceItem
        ? 1
        : (supplierPart?.data?.conversionFactor ??
          itemReplenishment?.conversionFactor ??
          1),
      taxAmount: 0,
      // A non-taxable item takes no tax; any other the supplier's.
      ...(item.data.taxable === false
        ? { taxCodeId: "", taxPercent: 0 }
        : defaultTax),
      pricing: pricing?.data ?? null,
      fallbackUnitPrice
    }
  };
}

export default PurchaseInvoiceLineForm;
