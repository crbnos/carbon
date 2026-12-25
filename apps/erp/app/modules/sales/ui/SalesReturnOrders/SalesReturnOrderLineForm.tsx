// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { Permissions } from "@carbon/database/access";
import { Combobox, useAutofillQuery, ValidatedForm } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import { useAction } from "@carbon/query";
import {
  Button,
  Select as CarbonSelect,
  FormControl,
  FormLabel,
  HStack,
  ModalCard,
  ModalCardBody,
  ModalCardContent,
  ModalCardFooter,
  ModalCardHeader,
  ModalCardProvider,
  ModalCardTitle,
  PrefetchLink,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toastError,
  useMount
} from "@carbon/react";
import { INPUT_FORMAT, INPUT_STEP } from "@carbon/utils/format";
import { suggestCoverage } from "@carbon/utils/service-job";
import { Trans, useLingui } from "@lingui/react/macro";
import { Fragment, useState } from "react";
import { LuCircleStop, LuLoaderCircle } from "react-icons/lu";
import { useFetcher, useParams } from "react-router";
import type { z } from "zod";
import {
  CustomFormFields,
  Hidden,
  Item,
  Number,
  NumberControlled,
  SelectControlled,
  Submit,
  TextArea
} from "~/components/Form";
import {
  useCompanyToday,
  useCurrencyDecimals,
  usePermissions,
  useRouteData,
  useUser
} from "~/hooks";
import {
  isEscalatedDisposition,
  isSalesReturnOrderLocked,
  isServiceReturnLine,
  returnLineEscalateGate,
  salesReturnDispositionType,
  salesReturnOrderLineFormValidator,
  type salesReturnOrderLineValidator
} from "~/modules/sales/sales.models";
import {
  returnTypes,
  type SalesReturnType
} from "~/modules/service/service.models";
import { path } from "~/utils/path";
import type { SalesReturnOrder, SalesReturnOrderLine } from "./types";

type SalesReturnOrderLineFormProps = {
  initialValues: z.infer<typeof salesReturnOrderLineValidator>;
  type?: "card" | "modal";
  open?: boolean;
  onClose?: () => void;
  /** Full line row when editing (drives disposition, short close, tracking) */
  line?: SalesReturnOrderLine;
  /** Return reasons from the route loader; fetched on mount when absent */
  returnReasons?: { id: string; name: string }[];
  /** Ids + readable ids for the linked source documents */
  linkage?: {
    shipmentId?: string | null;
    shipmentReadableId?: string | null;
    salesOrderId?: string | null;
    salesOrderReadableId?: string | null;
    salesInvoiceId?: string | null;
    salesInvoiceReadableId?: string | null;
  };
};

/** One subtle reference to a source document in the line header — a navigable
 * link when its id is known, plain text when only the readable id is. */
function SourceReference({
  to,
  label,
  value
}: {
  to?: string;
  label: string;
  value: string;
}) {
  if (!to) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-medium tabular-nums text-foreground/70">
          {value}
        </span>
      </span>
    );
  }

  return (
    <PrefetchLink
      to={to}
      className="group inline-flex items-center gap-1.5 rounded-sm transition-colors hover:text-foreground"
    >
      <span className="text-muted-foreground group-hover:text-foreground">
        {label}
      </span>
      <span className="font-medium tabular-nums text-foreground/70 group-hover:text-foreground">
        {value}
      </span>
    </PrefetchLink>
  );
}

const logger = getLogger("erp", "sales", "return-order-line-form");

const SalesReturnOrderLineForm = ({
  initialValues,
  type,
  open = true,
  onClose,
  line,
  returnReasons,
  linkage
}: SalesReturnOrderLineFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const { carbon } = useCarbon();
  const { company } = useUser();
  const { id: orderId } = useParams();

  if (!orderId) throw new Error("orderId not found");

  const routeData = useRouteData<{
    salesReturnOrder: SalesReturnOrder;
  }>(path.to.salesReturnOrder(orderId));

  const isLocked = isSalesReturnOrderLocked(
    routeData?.salesReturnOrder?.status
  );
  const status = routeData?.salesReturnOrder?.status;
  const isEditing = initialValues.id !== undefined;

  const currencyCode =
    routeData?.salesReturnOrder?.currencyCode ??
    company?.baseCurrencyCode ??
    "USD";
  const currencyDecimals = useCurrencyDecimals(currencyCode);

  const [itemData, setItemData] = useState<{
    itemId: string;
    uom: string;
    trackingType: string;
    unitPrice: number;
  }>({
    itemId: initialValues.itemId ?? "",
    uom: initialValues.unitOfMeasureCode ?? "",
    trackingType: line?.item?.itemTrackingType ?? "Inventory",
    unitPrice: initialValues.unitPrice ?? 0
  });

  const today = useCompanyToday();
  const quantityReceived = line?.quantityReceived ?? 0;
  const [returnType, setReturnType] = useState<SalesReturnType>(
    initialValues.returnType ?? "Return to Stock"
  );
  const [quantity, setQuantity] = useState<number>(initialValues.quantity ?? 1);
  // Starts at the form default: a different value marks the field touched,
  // and the line then prompts Unsaved changes with nothing changed.
  const [customerAssetId, setCustomerAssetId] = useState(
    initialValues.customerAssetId
  );
  const isServiceLine = isServiceReturnLine(returnType);

  const returnTypeLabels: Record<SalesReturnType, string> = {
    "Return to Stock": t`Return to Stock`,
    "Return for Service": t`Return for Service`,
    "Return for Warranty": t`Return for Warranty`
  };

  const onReturnTypeChange = (value: string) => {
    if (!returnTypes.includes(value as SalesReturnType)) return;
    setReturnType(value as SalesReturnType);
    // A serviced unit is one unit: one line, one job.
    if (isServiceReturnLine(value)) setQuantity(1);
  };

  // The RMA customer's assets: a line may name the unit it returns.
  const [assets, setAssets] = useState<
    {
      id: string;
      itemId: string;
      laborWarrantyEndDate: string | null;
      partsWarrantyEndDate: string | null;
      serial: string | null;
      itemReadableId: string | null;
    }[]
  >([]);
  const customerId = routeData?.salesReturnOrder?.customerId;
  useMount(() => {
    if (!carbon || !company.id || !customerId) return;
    carbon
      .from("customerAsset")
      .select(
        "id, itemId, laborWarrantyEndDate, partsWarrantyEndDate, trackedEntity:trackedEntity!customerAsset_trackedEntityId_fkey(readableId), item:item!customerAsset_itemId_fkey(readableIdWithRevision)"
      )
      .eq("customerId", customerId)
      .eq("companyId", company.id)
      .order("createdAt", { ascending: false })
      .limit(500)
      .then(({ data, error }) => {
        if (error) {
          toastError(t`Failed to load customer assets`, error);
          return;
        }
        setAssets(
          (data ?? []).map((asset) => ({
            id: asset.id,
            itemId: asset.itemId,
            laborWarrantyEndDate: asset.laborWarrantyEndDate,
            partsWarrantyEndDate: asset.partsWarrantyEndDate,
            serial: asset.trackedEntity?.readableId ?? null,
            itemReadableId: asset.item?.readableIdWithRevision ?? null
          }))
        );
      });
  });

  // Picking an asset fills its item, and a unit still under warranty is
  // suggested as a Return for Warranty.
  const onAssetChange = (assetId: string) => {
    setCustomerAssetId(assetId);
    const asset = assets.find((candidate) => candidate.id === assetId);
    if (!asset) return;
    if (asset.itemId !== itemData.itemId) {
      setItemData((d) => ({ ...d, itemId: asset.itemId }));
    }
    if (!isReturnTypeLocked && suggestCoverage(asset, today) === "Warranty") {
      onReturnTypeChange("Return for Warranty");
    }
  };

  const [reasons, setReasons] = useState(returnReasons ?? []);
  useMount(() => {
    if (returnReasons || !carbon || !company.id) return;
    carbon
      .from("returnReason")
      .select("id, name")
      .eq("companyId", company.id)
      .order("name")
      .then(({ data, error }) => {
        if (error) {
          toastError(t`Failed to load return reasons`, error);
          return;
        }
        setReasons(data ?? []);
      });
  });

  // Picking an item fills its unit, tracking type and credit-basis price.
  const itemAutofill = useAutofillQuery({
    key: ["sales-return-order-line", itemData.itemId],
    enabled: Boolean(itemData.itemId),
    query: async () => {
      const itemId = itemData.itemId;
      // Manually added (blind) lines resolve their credit-basis price through
      // the pricing engine — customer overrides, quantity breaks, and price
      // rules included — matching the sales-order line form. Linked lines keep
      // the source document's price and never pass through here.
      const resolvedPrice = customerId
        ? await (async () => {
            try {
              const response = await fetch(path.to.api.salesResolvePrice, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  customerId,
                  itemId,
                  quantity: globalThis.Number(initialValues.quantity) || 1
                })
              });
              if (response.ok) {
                const result = await response.json();
                // the Number FORM COMPONENT import shadows the global here
                return globalThis.Number(result.finalPrice);
              }
            } catch (error) {
              // fall through to the base price below
              logger.warning("Failed to resolve the return line price", {
                customerId,
                itemId,
                error
              });
            }
            return null;
          })()
        : null;

      const [item, price] = await Promise.all([
        carbon
          .from("item")
          .select(
            "name, readableIdWithRevision, unitOfMeasureCode, itemTrackingType"
          )
          .eq("id", itemId)
          .eq("companyId", company.id)
          .single(),
        resolvedPrice === null
          ? carbon
              .from("itemUnitSalePrice")
              .select("unitSalePrice")
              .eq("itemId", itemId)
              .eq("companyId", company.id)
              .maybeSingle()
          : Promise.resolve({ data: null, error: null })
      ]);
      if (item.error) throw item.error;

      return {
        uom: item.data?.unitOfMeasureCode ?? "EA",
        trackingType: item.data?.itemTrackingType ?? "Inventory",
        unitPrice: resolvedPrice ?? price.data?.unitSalePrice ?? 0
      };
    },
    values: itemData,
    fields: (answer) => answer,
    onFill: (patch) => setItemData((d) => ({ ...d, ...patch }))
  });

  // Disposition submits through its own fetcher, not the line form. Scrap and
  // Rework escalate to an Issue instead of writing the disposition directly.
  const dispositionFetcher = useAction<{ success: boolean }>({
    onSettled: () => {
      if (line?.disposition) {
        setDisposition(line.disposition as string);
      }
    }
  });
  const [disposition, setDisposition] = useState(
    (line?.disposition as string | undefined) ?? "Pending"
  );

  const onDispositionChange = (value: string) => {
    if (!line?.id) return;
    setDisposition(value);
    const formData = new FormData();
    formData.append("disposition", value);
    dispositionFetcher.submit(formData, {
      method: "post",
      action: isEscalatedDisposition(value)
        ? path.to.salesReturnOrderLineIssue(orderId, line.id)
        : path.to.salesReturnOrderLineDisposition(orderId, line.id)
    });
  };

  // Short close ("stop expecting") toggles closedComplete on the line
  const receivingFetcher = useFetcher<{ success: boolean }>();
  const canShortClose =
    isEditing &&
    !!line &&
    status !== "Draft" &&
    !isLocked &&
    (line.quantityReceived ?? 0) < (line.quantity ?? 0);

  const onToggleReceiving = () => {
    if (!line?.id) return;
    const formData = new FormData();
    formData.append("intent", line.closedComplete ? "reopen" : "close");
    receivingFetcher.submit(formData, {
      method: "post",
      action: path.to.salesReturnOrderLineReceiving(orderId, line.id)
    });
  };

  const isDisabled = isEditing
    ? !permissions.has(Permissions.Sales.Returns.Edit)
    : !permissions.has(Permissions.Sales.Returns.Create);

  // Once the return is confirmed, the line's item, quantity, price, and
  // restocking fee are locked on the server (they set the credit basis and are
  // validated against source-line caps at Confirm). Reflect that in the UI so
  // the fields don't look editable while silently refusing to save. Return
  // reason and disposition stay editable — Reopen the return to Draft to change
  // anything locked.
  const areLineFieldsLocked = isEditing && status !== "Draft";
  // The receipt made the line's service job from its type and asset.
  const isReturnTypeLocked = isEditing && quantityReceived > 0;

  // Source-document references shown under the line title — one subtle link
  // each, in place of the old badges.
  const sources = (
    [
      linkage?.shipmentReadableId
        ? {
            to: linkage.shipmentId
              ? path.to.shipmentDetails(linkage.shipmentId)
              : undefined,
            label: t`Shipment`,
            value: linkage.shipmentReadableId
          }
        : null,
      linkage?.salesOrderReadableId
        ? {
            to: linkage.salesOrderId
              ? path.to.salesOrderDetails(linkage.salesOrderId)
              : undefined,
            label: t`Sales Order`,
            value: linkage.salesOrderReadableId
          }
        : null,
      linkage?.salesInvoiceReadableId
        ? {
            to: linkage.salesInvoiceId
              ? path.to.salesInvoiceDetails(linkage.salesInvoiceId)
              : undefined,
            label: t`Invoice`,
            value: linkage.salesInvoiceReadableId
          }
        : null
    ] as ({ to?: string; label: string; value: string } | null)[]
  ).filter((source): source is { to?: string; label: string; value: string } =>
    Boolean(source)
  );

  const unit = isServiceLine ? "" : itemData.uom;
  const quantityLabel = unit
    ? t`Return Quantity (${unit})`
    : t`Return Quantity`;

  return (
    <ModalCardProvider type={type}>
      <ModalCard open={open} onClose={onClose} isCollapsible={isEditing}>
        <ModalCardContent size="xxlarge">
          <ValidatedForm
            defaultValues={initialValues}
            validator={salesReturnOrderLineFormValidator}
            method="post"
            action={
              isEditing
                ? path.to.salesReturnOrderLine(orderId, initialValues.id!)
                : path.to.newSalesReturnOrderLine(orderId)
            }
            className="w-full"
            isDisabled={isEditing && isLocked}
            onSubmit={() => {
              if (type === "modal") onClose?.();
            }}
          >
            <ModalCardHeader>
              <ModalCardTitle>
                {isEditing ? (
                  (line?.item?.readableIdWithRevision ?? <Trans>Line</Trans>)
                ) : (
                  <Trans>New Line</Trans>
                )}
              </ModalCardTitle>
              {sources.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-1 text-sm">
                  {sources.map((source, index) => (
                    <Fragment key={source.label}>
                      {index > 0 && (
                        <span className="text-muted-foreground/50">·</span>
                      )}
                      <SourceReference
                        to={source.to}
                        label={source.label}
                        value={source.value}
                      />
                    </Fragment>
                  ))}
                </div>
              )}
            </ModalCardHeader>
            <ModalCardBody>
              <Hidden name="id" />
              <Hidden name="salesReturnOrderId" />
              <Hidden name="unitOfMeasureCode" value={itemData.uom} />
              {initialValues.salesOrderLineId && (
                <Hidden name="salesOrderLineId" />
              )}
              {initialValues.shipmentLineId && <Hidden name="shipmentLineId" />}
              {initialValues.salesInvoiceLineId && (
                <Hidden name="salesInvoiceLineId" />
              )}
              <div className="grid w-full gap-x-8 gap-y-4 grid-cols-1 lg:grid-cols-3">
                <Item
                  name="itemId"
                  label={t`Item`}
                  type="Item"
                  value={itemData.itemId}
                  isReadOnly={areLineFieldsLocked}
                  isLoading={itemAutofill.isFetching}
                  onChange={(value) => {
                    const itemId = value?.value as string;
                    if (!itemId) return;
                    setItemData((d) => ({ ...d, itemId }));
                  }}
                />
                <NumberControlled
                  name="quantity"
                  label={quantityLabel}
                  value={quantity}
                  minValue={0}
                  step={INPUT_STEP.quantity}
                  isReadOnly={areLineFieldsLocked || isServiceLine}
                  onChange={setQuantity}
                />
                <NumberControlled
                  name="unitPrice"
                  label={t`Unit Price`}
                  value={itemData.unitPrice}
                  formatOptions={INPUT_FORMAT.rate(
                    currencyCode,
                    currencyDecimals
                  )}
                  isReadOnly={areLineFieldsLocked}
                  onChange={(value) =>
                    setItemData((d) => ({
                      ...d,
                      unitPrice: value
                    }))
                  }
                />
                <Number
                  name="restockFeePercent"
                  label={t`Restock Fee Percent`}
                  minValue={0}
                  maxValue={1}
                  step={INPUT_STEP.percent}
                  formatOptions={INPUT_FORMAT.percent}
                  isReadOnly={areLineFieldsLocked}
                />
                <SelectControlled
                  name="returnType"
                  label={t`Return Type`}
                  value={returnType}
                  options={returnTypes.map((option) => ({
                    value: option,
                    label: returnTypeLabels[option]
                  }))}
                  isReadOnly={isReturnTypeLocked}
                  onChange={(option) => {
                    if (option) onReturnTypeChange(option.value);
                  }}
                />
                <Combobox
                  name="customerAssetId"
                  label={t`Customer Asset`}
                  value={customerAssetId}
                  options={assets.map((asset) => ({
                    value: asset.id,
                    label: asset.serial ?? asset.id,
                    helper: asset.itemReadableId ?? undefined
                  }))}
                  isReadOnly={areLineFieldsLocked}
                  onChange={(option) => onAssetChange(option?.value ?? "")}
                />
                <Combobox
                  name="returnReasonId"
                  label={t`Return Reason`}
                  options={reasons.map((reason) => ({
                    value: reason.id,
                    label: reason.name
                  }))}
                />
                {isEditing && line && !isServiceReturnLine(line.returnType) && (
                  <FormControl>
                    <FormLabel>
                      <Trans>Disposition</Trans>
                    </FormLabel>
                    <CarbonSelect
                      value={disposition}
                      onValueChange={onDispositionChange}
                      disabled={
                        quantityReceived === 0 ||
                        // Not isLocked: full receipt auto-completes the RMA,
                        // and disposition happens after goods arrive.
                        status === "Cancelled" ||
                        !permissions.has(Permissions.Sales.Returns.Edit) ||
                        dispositionFetcher.state !== "idle"
                      }
                    >
                      <SelectTrigger>
                        <SelectValue placeholder={t`Select disposition`} />
                      </SelectTrigger>
                      <SelectContent>
                        {salesReturnDispositionType
                          // Scrap and Rework open a quality Issue: the escalate gate too.
                          .filter(
                            (option) =>
                              !isEscalatedDisposition(option) ||
                              permissions.has(returnLineEscalateGate)
                          )
                          .map((option) => (
                            <SelectItem key={option} value={option}>
                              {option}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </CarbonSelect>
                  </FormControl>
                )}
                <div className="lg:col-span-3">
                  <TextArea name="problem" label={t`Problem`} />
                </div>
                <CustomFormFields table="salesReturnOrderLine" />
              </div>
            </ModalCardBody>
            <ModalCardFooter>
              <HStack className="w-full justify-between">
                <HStack>
                  <Submit isDisabled={isDisabled || (isEditing && isLocked)}>
                    <Trans>Save</Trans>
                  </Submit>
                  {canShortClose && (
                    <Button
                      variant="secondary"
                      leftIcon={
                        line?.closedComplete ? (
                          <LuLoaderCircle />
                        ) : (
                          <LuCircleStop />
                        )
                      }
                      isLoading={receivingFetcher.state !== "idle"}
                      isDisabled={
                        receivingFetcher.state !== "idle" ||
                        !permissions.has(Permissions.Sales.Returns.Edit)
                      }
                      onClick={onToggleReceiving}
                    >
                      {line?.closedComplete ? (
                        <Trans>Resume Receiving</Trans>
                      ) : (
                        <Trans>Stop Receiving</Trans>
                      )}
                    </Button>
                  )}
                </HStack>
              </HStack>
            </ModalCardFooter>
          </ValidatedForm>
        </ModalCardContent>
      </ModalCard>
    </ModalCardProvider>
  );
};

export default SalesReturnOrderLineForm;
