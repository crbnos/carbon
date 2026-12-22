// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Json } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import {
  Boolean,
  DatePicker,
  InputControlled,
  NumberControlled,
  Select,
  ValidatedForm
} from "@carbon/form";
import { toastServiceError } from "@carbon/query";
import {
  Button,
  HStack,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  VStack
} from "@carbon/react";
import { INPUT_FORMAT, INPUT_STEP } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useCallback, useEffect } from "react";
import { LuCopy, LuLink } from "react-icons/lu";
import { useFetcher, useParams } from "react-router";
import { z } from "zod";
import { EmployeeAvatar } from "~/components";
import {
  Currency,
  Customer,
  CustomerContact,
  CustomerLocation,
  Employee,
  Location,
  PaymentTerm,
  TaxCode
} from "~/components/Form";
import CustomFormInlineFields from "~/components/Form/CustomFormInlineFields";
import {
  useCurrencyDecimals,
  usePermissions,
  useRouteData,
  useSettings
} from "~/hooks";
import {
  invoiceAutomations,
  rentalBillingCycles,
  rentalBillingTimings
} from "~/modules/sales/sales.models";
import { useInvoiceAutomationHint } from "~/modules/sales/ui/useInvoiceAutomationHint";
import { path } from "~/utils/path";
import { copyToClipboard } from "~/utils/string";
import type { RentalAgreement, RentalAgreementRouteData } from "./types";

type Term =
  | "customerId"
  | "customerReference"
  | "customerLocationId"
  | "salesPersonId"
  | "locationId"
  | "startDate"
  | "endDate"
  | "billingCycle"
  | "billingTiming"
  | "paymentTermId"
  | "currencyCode"
  | "depositAmount"
  | "taxPercent"
  | "taxCodeId"
  | "discountRate"
  | "ownershipTransfers"
  | "specializedAsset"
  | "purchaseOptionAmount"
  | "purchaseOptionReasonablyCertain"
  | "notes";

/** Each property is its own form so a field validates on its own; the save
 *  goes through the update route, which validates the terms as a whole. */
const PropertyForm = ({
  name,
  value,
  children
}: {
  name: Term | "invoiceAutomation" | "customerContactId";
  value: unknown;
  children: ReactNode;
}) => (
  <ValidatedForm
    defaultValues={{ [name]: value ?? "" }}
    validator={z.object({ [name]: z.any() })}
    className="w-full"
  >
    {children}
  </ValidatedForm>
);

/** The Select's value for "no override": Radix refuses an empty item value. */
const COMPANY_DEFAULT = "default";

/** The agreement's terms, in the properties panel every document with an
 *  explorer has. Editable while Draft; after activation they are fixed (the
 *  billing periods and the lease classification were cut from them) and read
 *  only. */
const RentalAgreementProperties = () => {
  const { t } = useLingui();
  const { id } = useParams();
  if (!id) throw new Error("id not found");

  const routeData = useRouteData<RentalAgreementRouteData>(
    path.to.rentalAgreement(id)
  );
  const agreement = routeData?.rentalAgreement;
  const contactEmail = routeData?.contactEmail ?? null;
  const permissions = usePermissions();
  const invoiceAutomationHint = useInvoiceAutomationHint();
  const companySettings = useSettings();
  const currencyCode = agreement?.currencyCode ?? "";
  const currencyDecimals = useCurrencyDecimals(currencyCode);

  const fetcher = useFetcher<{ error: { message: string } | null }>();
  useEffect(() => {
    if (fetcher.data?.error) {
      toastServiceError(fetcher.data);
    }
  }, [fetcher.data]);

  const onUpdate = useCallback(
    (field: Term, value: string | null) => {
      const current = agreement?.[field as keyof RentalAgreement];
      if ((current ?? null) === (value ?? null) || String(current) === value) {
        return;
      }
      const formData = new FormData();
      formData.append("id", id);
      formData.append("field", field);
      formData.append("value", value ?? "");
      fetcher.submit(formData, {
        method: "post",
        action: path.to.rentalAgreementUpdate
      });
    },
    // oxlint-disable-next-line react/exhaustive-deps -- fetcher identity is stable
    [id, agreement]
  );

  const onUpdateCustomFields = useCallback(
    (value: string) => {
      const formData = new FormData();
      formData.append("ids", id);
      formData.append("table", "rentalAgreement");
      formData.append("value", value);
      fetcher.submit(formData, {
        method: "post",
        action: path.to.customFields
      });
    },
    // oxlint-disable-next-line react/exhaustive-deps -- fetcher identity is stable
    [id]
  );

  const onUpdateInvoiceAutomation = useCallback(
    (value: string | null) => {
      const next = !value || value === COMPANY_DEFAULT ? null : value;
      if ((agreement?.invoiceAutomation ?? null) === next) return;
      const formData = new FormData();
      formData.append("id", id);
      formData.append("intent", "invoiceAutomation");
      formData.append("value", next ?? "");
      fetcher.submit(formData, {
        method: "post",
        action: path.to.rentalAgreementUpdate
      });
    },
    // oxlint-disable-next-line react/exhaustive-deps -- fetcher identity is stable
    [id, agreement]
  );

  if (!agreement) return null;

  // As the Billing card reads: Monthly, with "Align to calendar periods"
  // telling Calendar Month apart.
  const billingCycleLabels: Record<
    (typeof rentalBillingCycles)[number],
    string
  > = {
    Monthly: t`Monthly`,
    "Calendar Month": t`Monthly (calendar)`,
    "28 Days": t`28 Days`
  };
  const invoiceAutomationLabels: Record<
    (typeof invoiceAutomations)[number],
    string
  > = {
    Manual: t`Manual`,
    "Draft Only": t`Draft only`,
    Post: t`Post`,
    "Post and Email": t`Post and email`,
    "Post and Send via Stripe": t`Post and send via Stripe`
  };
  const companyLabel =
    invoiceAutomationLabels[companySettings.invoiceAutomation];
  const invoiceAutomationOptions = [
    {
      value: COMPANY_DEFAULT,
      label: t`Company default (${companyLabel})`
    },
    ...invoiceAutomations
      // Sending needs an email to send to.
      .filter((mode) => mode !== "Post and Email" || !!contactEmail)
      .map((mode) => ({ value: mode, label: invoiceAutomationLabels[mode] }))
  ];
  const isInvoicingReadOnly =
    !["Draft", "Active"].includes(agreement.status ?? "") ||
    !permissions.has(Permissions.Sales.RentalAgreements.Edit);

  // Payment terms, the customer PO, tax and the Rental Site are read when
  // each invoice is drafted, so they stay editable while Active, like
  // Invoicing.
  const invoiceTermHelper =
    agreement.status === "Active" && !isInvoicingReadOnly
      ? t`Applies to invoices drafted from now on`
      : undefined;
  const rentalSiteHelper =
    agreement.status === "Active" && !isInvoicingReadOnly
      ? t`Bills and ships invoices drafted from now on`
      : undefined;

  const isDisabled =
    agreement.status !== "Draft" ||
    !permissions.has(Permissions.Sales.RentalAgreements.Edit);
  const moneyFormat = INPUT_FORMAT.money(currencyCode, currencyDecimals);
  const moneyStep = INPUT_STEP.money(currencyDecimals);
  // Only a fixed term can be a sales-type lease, so these inputs matter only
  // once there is an end date.
  const hasEndDate = !!agreement.endDate;

  return (
    <VStack
      spacing={4}
      className="w-96 bg-background/30 h-full overflow-y-auto scrollbar-thin scrollbar-track-transparent scrollbar-thumb-accent border-l border-border px-4 py-2 text-sm"
    >
      <VStack spacing={4}>
        <HStack className="w-full justify-between">
          <h3 className="text-xxs text-foreground/70 uppercase font-light tracking-wide">
            <Trans>Properties</Trans>
          </h3>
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
                        path.to.rentalAgreementDetails(id)
                    )
                  }
                >
                  <LuLink className="w-3 h-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <span>
                  <Trans>Copy link to agreement</Trans>
                </span>
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  aria-label={t`Copy`}
                  size="sm"
                  className="p-1"
                  onClick={() =>
                    copyToClipboard(agreement.rentalAgreementId ?? "")
                  }
                >
                  <LuCopy className="w-3 h-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <span>
                  <Trans>Copy agreement number</Trans>
                </span>
              </TooltipContent>
            </Tooltip>
          </HStack>
        </HStack>
        <span className="text-sm">{agreement.rentalAgreementId}</span>
      </VStack>

      <PropertyForm name="customerId" value={agreement.customerId}>
        <Customer
          name="customerId"
          inline
          isReadOnly={isDisabled}
          onChange={(value) => {
            if (value?.value) onUpdate("customerId", value.value);
          }}
        />
      </PropertyForm>
      <PropertyForm
        name="customerReference"
        value={agreement.customerReference}
      >
        <InputControlled
          name="customerReference"
          label={t`Customer PO`}
          size="sm"
          inline
          isReadOnly={isInvoicingReadOnly}
          helperText={invoiceTermHelper}
          value={agreement.customerReference ?? ""}
          onBlur={(e) => {
            onUpdate("customerReference", e.target.value.trim() || null);
          }}
        />
      </PropertyForm>
      <PropertyForm
        name="customerLocationId"
        value={agreement.customerLocationId}
      >
        <CustomerLocation
          name="customerLocationId"
          label={t`Rental Site`}
          customer={agreement.customerId ?? ""}
          inline
          isReadOnly={isInvoicingReadOnly}
          helperText={rentalSiteHelper}
          onChange={(location) => {
            if (location?.id) onUpdate("customerLocationId", location.id);
          }}
        />
      </PropertyForm>
      <PropertyForm
        name="customerContactId"
        value={agreement.customerContactId}
      >
        <CustomerContact
          name="customerContactId"
          label={t`Primary Contact`}
          customer={agreement.customerId ?? ""}
          inline
          // Changed in the Contacts table, which saves the whole list.
          isReadOnly
        />
      </PropertyForm>
      <PropertyForm name="salesPersonId" value={agreement.salesPersonId}>
        <Employee
          name="salesPersonId"
          label={t`Sales Person`}
          inline
          isReadOnly={isDisabled}
          onChange={(employee) => {
            onUpdate("salesPersonId", employee?.value ?? null);
          }}
        />
      </PropertyForm>
      <PropertyForm name="locationId" value={agreement.locationId}>
        <Location
          name="locationId"
          label={t`Shipping Location`}
          inline
          isReadOnly={isDisabled}
          onChange={(location) => {
            if (location?.value) onUpdate("locationId", location.value);
          }}
        />
      </PropertyForm>
      <PropertyForm name="startDate" value={agreement.startDate}>
        <DatePicker
          name="startDate"
          label={t`Start Date`}
          inline
          isDisabled={isDisabled}
          onChange={(date) => {
            if (date) onUpdate("startDate", date);
          }}
        />
      </PropertyForm>
      <PropertyForm name="endDate" value={agreement.endDate}>
        <DatePicker
          name="endDate"
          label={t`End Date`}
          inline
          isDisabled={isDisabled}
          onChange={(date) => {
            onUpdate("endDate", date || null);
          }}
        />
      </PropertyForm>
      <PropertyForm name="billingCycle" value={agreement.billingCycle}>
        <Select
          name="billingCycle"
          label={t`Billing Cycle`}
          termId="billing-cycle"
          inline={(value) => (
            <span>
              {billingCycleLabels[
                value as (typeof rentalBillingCycles)[number]
              ] ?? value}
            </span>
          )}
          isReadOnly={isDisabled}
          options={rentalBillingCycles.map((cycle) => ({
            value: cycle,
            label: billingCycleLabels[cycle]
          }))}
          onChange={(option) => {
            if (option?.value) onUpdate("billingCycle", option.value);
          }}
        />
      </PropertyForm>
      <PropertyForm name="billingTiming" value={agreement.billingTiming}>
        <Select
          name="billingTiming"
          label={t`Billing Timing`}
          termId="billing-timing"
          inline={(value) => <span>{value}</span>}
          isReadOnly={isDisabled}
          options={rentalBillingTimings.map((timing) => ({
            value: timing,
            label: timing
          }))}
          onChange={(option) => {
            if (option?.value) onUpdate("billingTiming", option.value);
          }}
        />
      </PropertyForm>
      <PropertyForm
        name="invoiceAutomation"
        value={agreement.invoiceAutomation ?? COMPANY_DEFAULT}
      >
        <Select
          name="invoiceAutomation"
          label={t`Invoicing`}
          inline={(value) => (
            <span>
              {value === COMPANY_DEFAULT
                ? t`Company default (${companyLabel})`
                : (invoiceAutomationLabels[
                    value as (typeof invoiceAutomations)[number]
                  ] ?? value)}
            </span>
          )}
          isReadOnly={isInvoicingReadOnly}
          labelHelp={
            agreement.effectiveInvoiceAutomation
              ? invoiceAutomationHint(agreement.effectiveInvoiceAutomation)
              : undefined
          }
          helperText={
            !contactEmail && !isInvoicingReadOnly
              ? t`Add a contact with an email to send invoices`
              : undefined
          }
          options={invoiceAutomationOptions}
          onChange={(option) => {
            onUpdateInvoiceAutomation(option?.value ?? null);
          }}
        />
      </PropertyForm>
      {agreement.effectiveInvoiceAutomation === "Post and Email" &&
        !contactEmail && (
          <p className="text-xs text-muted-foreground">
            <Trans>
              Invoices will be posted but not emailed — the contact has no email
            </Trans>
          </p>
        )}
      <PropertyForm name="paymentTermId" value={agreement.paymentTermId}>
        <PaymentTerm
          name="paymentTermId"
          label={t`Payment Terms`}
          inline
          isReadOnly={isInvoicingReadOnly}
          helperText={invoiceTermHelper}
          onChange={(term) => {
            onUpdate("paymentTermId", term?.value ?? null);
          }}
        />
      </PropertyForm>
      <PropertyForm name="currencyCode" value={agreement.currencyCode}>
        <Currency
          name="currencyCode"
          label={t`Currency`}
          inline
          isReadOnly={isDisabled}
          onChange={(currency) => {
            if (currency?.value) onUpdate("currencyCode", currency.value);
          }}
        />
      </PropertyForm>
      <PropertyForm name="depositAmount" value={agreement.depositAmount}>
        <NumberControlled
          name="depositAmount"
          label={t`Deposit`}
          inline
          isReadOnly={isDisabled}
          value={agreement.depositAmount ?? 0}
          minValue={0}
          step={moneyStep}
          formatOptions={moneyFormat}
          onChange={(value) => {
            onUpdate("depositAmount", String(Number.isNaN(value) ? 0 : value));
          }}
        />
      </PropertyForm>
      <PropertyForm name="taxCodeId" value={agreement.taxCodeId}>
        <TaxCode
          name="taxCodeId"
          label={t`Tax Code`}
          inline
          isReadOnly={isInvoicingReadOnly}
          helperText={invoiceTermHelper}
          onChange={(option) => {
            onUpdate("taxCodeId", option?.value ?? null);
          }}
        />
      </PropertyForm>
      <PropertyForm name="taxPercent" value={agreement.taxPercent}>
        <NumberControlled
          name="taxPercent"
          label={t`Tax Percent`}
          inline
          isReadOnly={isInvoicingReadOnly}
          helperText={invoiceTermHelper}
          value={agreement.taxPercent ?? 0}
          minValue={0}
          maxValue={1}
          step={INPUT_STEP.percent}
          formatOptions={INPUT_FORMAT.percent}
          onChange={(value) => {
            onUpdate("taxPercent", String(Number.isNaN(value) ? 0 : value));
          }}
        />
      </PropertyForm>

      <VStack spacing={4} className="w-full border-t border-border pt-4">
        <h3 className="text-xxs text-foreground/70 uppercase font-light tracking-wide">
          <Trans>Accounting Treatment</Trans>
        </h3>
        <PropertyForm name="discountRate" value={agreement.discountRate}>
          <NumberControlled
            name="discountRate"
            label={t`Discount Rate (%)`}
            inline
            isReadOnly={isDisabled}
            value={agreement.discountRate ?? 0}
            minValue={0}
            step={INPUT_STEP.percent}
            formatOptions={INPUT_FORMAT.percentPoints}
            onChange={(value) => {
              onUpdate("discountRate", String(Number.isNaN(value) ? 0 : value));
            }}
          />
        </PropertyForm>
        <PropertyForm
          name="purchaseOptionAmount"
          value={agreement.purchaseOptionAmount}
        >
          <NumberControlled
            name="purchaseOptionAmount"
            label={t`Purchase Option`}
            inline
            isReadOnly={isDisabled}
            value={agreement.purchaseOptionAmount ?? 0}
            minValue={0}
            step={moneyStep}
            formatOptions={moneyFormat}
            onChange={(value) => {
              // An emptied input commits NaN; no option is null, not 0.
              onUpdate(
                "purchaseOptionAmount",
                value > 0 ? String(value) : null
              );
            }}
          />
        </PropertyForm>
        <PropertyForm
          name="purchaseOptionReasonablyCertain"
          value={agreement.purchaseOptionReasonablyCertain}
        >
          <Boolean
            name="purchaseOptionReasonablyCertain"
            label={t`Purchase option reasonably certain`}
            variant="small"
            isDisabled={
              isDisabled || !hasEndDate || !agreement.purchaseOptionAmount
            }
            onChange={(value) => {
              onUpdate("purchaseOptionReasonablyCertain", value ? "on" : "off");
            }}
          />
        </PropertyForm>
        <PropertyForm
          name="ownershipTransfers"
          value={agreement.ownershipTransfers}
        >
          <Boolean
            name="ownershipTransfers"
            label={t`Ownership transfers`}
            variant="small"
            isDisabled={isDisabled || !hasEndDate}
            onChange={(value) => {
              onUpdate("ownershipTransfers", value ? "on" : "off");
            }}
          />
        </PropertyForm>
        <PropertyForm
          name="specializedAsset"
          value={agreement.specializedAsset}
        >
          <Boolean
            name="specializedAsset"
            label={t`Specialized asset`}
            variant="small"
            isDisabled={isDisabled || !hasEndDate}
            onChange={(value) => {
              onUpdate("specializedAsset", value ? "on" : "off");
            }}
          />
        </PropertyForm>
        {!hasEndDate && (
          <p className="text-xs text-muted-foreground">
            <Trans>
              An open-ended agreement is always a rental. Set an end date to use
              these.
            </Trans>
          </p>
        )}
      </VStack>

      <PropertyForm name="notes" value={agreement.notes}>
        <InputControlled
          name="notes"
          label={t`Notes`}
          size="sm"
          inline
          isReadOnly={isDisabled}
          value={agreement.notes ?? ""}
          onBlur={(e) => {
            onUpdate("notes", e.target.value || null);
          }}
        />
      </PropertyForm>

      <VStack spacing={2}>
        <span className="text-xs font-medium text-muted-foreground">
          <Trans>Created By</Trans>
        </span>
        <EmployeeAvatar employeeId={agreement.createdBy} />
      </VStack>

      <CustomFormInlineFields
        customFields={(agreement.customFields ?? {}) as Record<string, Json>}
        table="rentalAgreement"
        tags={[]}
        onUpdate={onUpdateCustomFields}
      />
    </VStack>
  );
};

export default RentalAgreementProperties;
