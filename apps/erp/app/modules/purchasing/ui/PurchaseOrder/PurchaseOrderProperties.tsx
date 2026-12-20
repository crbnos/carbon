// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Json } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { getPurchaseOrderDisplayId } from "@carbon/documents/utils";
import { DatePicker, InputControlled, ValidatedForm } from "@carbon/form";
import { toastServiceError, useAction } from "@carbon/query";
import {
  Badge,
  Button,
  Copy,
  HStack,
  IconButton,
  Subheading,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  VStack
} from "@carbon/react";
import { formatDate } from "@carbon/utils/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback } from "react";
import {
  LuCirclePlay,
  LuCopy,
  LuExternalLink,
  LuKeySquare,
  LuLink,
  LuRefreshCcw
} from "react-icons/lu";
import { Link, useFetcher, useParams } from "react-router";
import { z } from "zod";
import { zfd } from "zod-form-data";
import {
  Assignee,
  EmployeeAvatar,
  ExchangeRateUpdatedAt,
  Hyperlink,
  useOptimisticAssignment
} from "~/components";
import {
  Currency,
  Location,
  Supplier,
  SupplierContact,
  SupplierLocation
} from "~/components/Form";
import CustomFormInlineFields from "~/components/Form/CustomFormInlineFields";
import {
  usePermissions,
  useRouteData,
  useSupplierApprovalRequired,
  useUser
} from "~/hooks";
import {
  isPurchaseOrderAmendable,
  isPurchaseOrderEditLocked,
  isPurchaseOrderPromisedDateEditable
} from "~/modules/purchasing/purchasing.models";
import type { PurchaseOrder, SupplierQuote } from "~/modules/purchasing/types";
import type { action } from "~/routes/x+/items+/update";
import type { action as exchangeRateAction } from "~/routes/x+/purchase-order+/$orderId.exchange-rate";
import { path } from "~/utils/path";
import { copyToClipboard } from "~/utils/string";

const PurchaseOrderProperties = () => {
  const { orderId } = useParams();
  if (!orderId) throw new Error("orderId not found");

  const routeData = useRouteData<{
    purchaseOrder: PurchaseOrder;
    supplierQuote: SupplierQuote;
    approval: {
      approvedById: string | null;
      approvedDate: string;
    } | null;
  }>(path.to.purchaseOrder(orderId));

  const fetcher = useAction<typeof action>({
    onError: (data) => {
      toastServiceError(data);
    }
  });
  const { company } = useUser();
  const exchangeRateFetcher = useFetcher<typeof exchangeRateAction>();
  const { t } = useLingui();

  const onUpdate = useCallback(
    (field: keyof PurchaseOrder, value: string | null) => {
      if (value === routeData?.purchaseOrder[field]) {
        return;
      }
      const formData = new FormData();

      formData.append("ids", orderId);
      formData.append("field", field);
      formData.append("value", value ?? "");
      fetcher.submit(formData, {
        method: "post",
        action: path.to.bulkUpdatePurchaseOrder
      });
    },

    // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
    [orderId, routeData?.purchaseOrder]
  );

  const onUpdateCustomFields = useCallback(
    (value: string) => {
      const formData = new FormData();

      formData.append("ids", orderId);
      formData.append("table", "purchaseOrder");
      formData.append("value", value);

      fetcher.submit(formData, {
        method: "post",
        action: path.to.customFields
      });
    },

    // oxlint-disable-next-line react/exhaustive-deps -- suppressed due to migration
    [orderId]
  );

  const permissions = usePermissions();
  const supplierApprovalRequired = useSupplierApprovalRequired();
  const optimisticAssignment = useOptimisticAssignment({
    id: orderId,
    table: "purchaseOrder"
  });
  const assignee =
    optimisticAssignment !== undefined
      ? optimisticAssignment
      : routeData?.purchaseOrder?.assignee;

  const canUpdate = permissions.has(Permissions.Purchasing.PurchaseOrders.Edit);
  const isLocked = isPurchaseOrderEditLocked(routeData?.purchaseOrder?.status);
  const isDisabled = !canUpdate || isLocked;
  // A released order never changes who it buys from or in what currency.
  const isPartyDisabled =
    isDisabled || isPurchaseOrderAmendable(routeData?.purchaseOrder?.status);
  // The promise moves with the supplier until everything is received.
  const isPromisedDateDisabled =
    !canUpdate ||
    !isPurchaseOrderPromisedDateEditable(routeData?.purchaseOrder?.status);

  return (
    <VStack
      role="region"
      aria-label={t`Properties`}
      spacing={4}
      className="w-96 bg-background/30 h-full overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent border-l border-border px-4 py-2 text-sm"
    >
      <VStack spacing={4}>
        <HStack className="w-full justify-between">
          <Subheading as="h3" variant="light">
            <Trans>Properties</Trans>
          </Subheading>
          <HStack spacing={1}>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  aria-label={t`Link`}
                  size="sm"
                  className="p-1"
                  onClick={() =>
                    copyToClipboard(
                      window.location.origin +
                        path.to.purchaseOrderDetails(orderId)
                    )
                  }
                >
                  <LuLink className="w-3 h-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <span>Copy link to Purchase Order</span>
              </TooltipContent>
            </Tooltip>
            <Copy
              text={orderId}
              label={t`Copy purchase order unique identifier`}
              icon={<LuKeySquare className="size-3" />}
              variant="ghost"
              className="w-auto"
            />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  aria-label={t`Copy`}
                  size="sm"
                  className="p-1"
                  onClick={() =>
                    copyToClipboard(
                      getPurchaseOrderDisplayId(routeData?.purchaseOrder)
                    )
                  }
                >
                  <LuCopy className="w-3 h-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <span>Copy Purchase Order number</span>
              </TooltipContent>
            </Tooltip>
          </HStack>
        </HStack>
        <span className="text-sm">
          {getPurchaseOrderDisplayId(routeData?.purchaseOrder)}
        </span>
      </VStack>

      {routeData?.purchaseOrder?.jobId && (
        <VStack spacing={2}>
          <span className="text-xs text-muted-foreground">Job</span>

          <Hyperlink to={path.to.jobDetails(routeData?.purchaseOrder?.jobId)}>
            <Badge variant="secondary">
              <LuCirclePlay className="w-3 h-3 mr-1" />
              {routeData?.purchaseOrder?.jobReadableId ?? "Job"}
            </Badge>
          </Hyperlink>
        </VStack>
      )}

      <Assignee
        id={orderId}
        table="purchaseOrder"
        value={assignee ?? ""}
        variant="inline"
        isReadOnly={!canUpdate}
      />

      <ValidatedForm
        defaultValues={{ supplierId: routeData?.purchaseOrder?.supplierId }}
        validator={z.object({
          supplierId: z.string().min(1, { message: "Supplier is required" })
        })}
        className="w-full"
      >
        <Supplier
          name="supplierId"
          inline
          isReadOnly={isPartyDisabled}
          onlyApproved={supplierApprovalRequired}
          onChange={(value) => {
            if (value?.value) {
              onUpdate("supplierId", value.value);
            }
          }}
        />
      </ValidatedForm>

      {routeData?.supplierQuote && (
        <VStack spacing={2}>
          <span className="text-xs text-muted-foreground">
            <Trans>Supplier Quote</Trans>
          </span>

          <Link
            className="flex items-center justify-start gap-2"
            to={path.to.supplierQuote(routeData?.supplierQuote.id!)}
            target="_blank"
          >
            {routeData?.supplierQuote.supplierQuoteId}
            <LuExternalLink />
          </Link>
        </VStack>
      )}

      <ValidatedForm
        defaultValues={{
          supplierReference:
            routeData?.purchaseOrder?.supplierReference ?? undefined
        }}
        validator={z.object({
          supplierReference: zfd.text(z.string().optional())
        })}
        className="w-full"
      >
        <InputControlled
          name="supplierReference"
          label={t`Supplier Ref. Number`}
          value={routeData?.purchaseOrder?.supplierReference ?? ""}
          size="sm"
          inline
          isReadOnly={isDisabled}
          onBlur={(e) => {
            onUpdate("supplierReference", e.target.value);
          }}
        />
      </ValidatedForm>

      <ValidatedForm
        defaultValues={{
          supplierLocationId: routeData?.purchaseOrder?.supplierLocationId ?? ""
        }}
        validator={z.object({
          supplierLocationId: zfd.text(z.string().optional())
        })}
        className="w-full"
      >
        <SupplierLocation
          name="supplierLocationId"
          supplier={routeData?.purchaseOrder?.supplierId ?? ""}
          inline
          isReadOnly={isDisabled}
          onChange={(supplierLocation) => {
            if (supplierLocation?.id) {
              onUpdate("supplierLocationId", supplierLocation.id);
            }
          }}
        />
      </ValidatedForm>

      <ValidatedForm
        defaultValues={{
          supplierContactId: routeData?.purchaseOrder?.supplierContactId ?? ""
        }}
        validator={z.object({
          supplierContactId: zfd.text(z.string().optional())
        })}
        className="w-full"
      >
        <SupplierContact
          name="supplierContactId"
          supplier={routeData?.purchaseOrder?.supplierId ?? ""}
          inline
          isReadOnly={isDisabled}
          onChange={(supplierContact) => {
            if (supplierContact?.id) {
              onUpdate("supplierContactId", supplierContact.id);
            }
          }}
        />
      </ValidatedForm>

      <ValidatedForm
        defaultValues={{
          orderDate: routeData?.purchaseOrder?.orderDate ?? ""
        }}
        validator={z.object({
          orderDate: z.string().min(1, { message: "Order date is required" })
        })}
        className="w-full"
      >
        <DatePicker
          name="orderDate"
          label={t`Order Date`}
          inline
          isDisabled={isDisabled}
          onChange={(date) => {
            onUpdate("orderDate", date);
          }}
        />
      </ValidatedForm>

      <ValidatedForm
        defaultValues={{
          receiptRequestedDate:
            routeData?.purchaseOrder?.receiptRequestedDate ?? ""
        }}
        validator={z.object({
          receiptRequestedDate: zfd.text(z.string().optional())
        })}
        className="w-full"
      >
        <DatePicker
          name="receiptRequestedDate"
          label={t`Receipt Requested Date`}
          inline
          isDisabled={isDisabled}
          onChange={(date) => {
            onUpdate("receiptRequestedDate", date);
          }}
        />
      </ValidatedForm>

      <ValidatedForm
        defaultValues={{
          receiptPromisedDate:
            routeData?.purchaseOrder?.receiptPromisedDate ?? ""
        }}
        validator={z.object({
          receiptPromisedDate: zfd.text(z.string().optional())
        })}
        className="w-full"
      >
        <DatePicker
          name="receiptPromisedDate"
          label={t`Receipt Promised Date`}
          inline
          isDisabled={isPromisedDateDisabled}
          onChange={(date) => {
            onUpdate("receiptPromisedDate", date);
          }}
        />
      </ValidatedForm>

      <ValidatedForm
        defaultValues={{
          deliveryDate: routeData?.purchaseOrder?.deliveryDate ?? ""
        }}
        validator={z.object({
          deliveryDate: zfd.text(z.string().optional())
        })}
        className="w-full"
      >
        <DatePicker
          name="deliveryDate"
          label={t`Delivery Date`}
          inline
          isDisabled={!canUpdate}
          onChange={(date) => {
            onUpdate("deliveryDate", date);
          }}
        />
      </ValidatedForm>

      <ValidatedForm
        defaultValues={{ locationId: routeData?.purchaseOrder?.locationId }}
        validator={z.object({
          locationId: z.string().min(1, { message: "Location is required" })
        })}
        className="w-full"
      >
        <Location
          label={t`Purchase Order Location`}
          name="locationId"
          inline
          isReadOnly={isDisabled}
          onChange={(value) => {
            if (value?.value) {
              onUpdate("locationId", value.value);
            }
          }}
        />
      </ValidatedForm>

      <ValidatedForm
        defaultValues={{
          currencyCode: routeData?.purchaseOrder?.currencyCode ?? undefined
        }}
        validator={z.object({
          currencyCode: zfd.text(z.string().optional())
        })}
        className="w-full"
      >
        <Currency
          name="currencyCode"
          label={t`Currency`}
          inline
          value={routeData?.purchaseOrder?.currencyCode ?? ""}
          isReadOnly={isPartyDisabled}
          onChange={(value) => {
            if (value?.value) {
              onUpdate("currencyCode", value.value);
            }
          }}
        />
      </ValidatedForm>

      {routeData?.purchaseOrder?.currencyCode &&
        routeData?.purchaseOrder?.currencyCode !== company.baseCurrencyCode && (
          <VStack spacing={2}>
            <HStack spacing={1}>
              <span className="text-xs text-muted-foreground">
                Exchange Rate
              </span>
              {routeData?.purchaseOrder?.exchangeRateUpdatedAt && (
                <ExchangeRateUpdatedAt
                  value={routeData?.purchaseOrder?.exchangeRateUpdatedAt}
                />
              )}
            </HStack>
            <HStack className="w-full justify-between">
              <span>{routeData?.purchaseOrder?.exchangeRate}</span>
              <IconButton
                size="sm"
                variant="secondary"
                aria-label={t`Refresh`}
                icon={<LuRefreshCcw />}
                isDisabled={isDisabled}
                onClick={() => {
                  exchangeRateFetcher.submit(null, {
                    method: "post",
                    action: path.to.purchaseOrderExchangeRate(orderId)
                  });
                }}
              />
            </HStack>
          </VStack>
        )}

      <VStack spacing={2}>
        <span className="text-xs font-medium text-muted-foreground">
          Created By
        </span>
        <EmployeeAvatar
          employeeId={routeData?.purchaseOrder?.createdBy ?? null}
        />
      </VStack>

      {routeData?.approval && (
        <VStack spacing={2}>
          <span className="text-xs font-medium text-muted-foreground">
            <Trans>Approved By</Trans>
          </span>
          <EmployeeAvatar employeeId={routeData.approval.approvedById} />
          <span className="text-xs text-muted-foreground">
            {formatDate(routeData.approval.approvedDate)}
          </span>
        </VStack>
      )}

      <CustomFormInlineFields
        customFields={
          (routeData?.purchaseOrder?.customFields ?? {}) as Record<string, Json>
        }
        table="purchaseOrder"
        tags={[]}
        onUpdate={onUpdateCustomFields}
      />
    </VStack>
  );
};

export default PurchaseOrderProperties;
