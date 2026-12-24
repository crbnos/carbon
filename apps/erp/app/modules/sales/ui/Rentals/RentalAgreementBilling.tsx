// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { Checkbox, ChoiceCardGroup } from "@carbon/react";
import { INPUT_FORMAT, INPUT_STEP } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import {
  LuCalendarCheck,
  LuCalendarClock,
  LuCalendarDays,
  LuRepeat
} from "react-icons/lu";
import {
  NumberControlled,
  PaymentTerm,
  Select,
  TaxCode
} from "~/components/Form";
import { SetupSection, TermForm } from "~/components/Setup";
import { useCurrencyDecimals, usePermissions, useSettings } from "~/hooks";
import {
  invoiceAutomations,
  type rentalBillingCycles,
  type rentalBillingTimings
} from "~/modules/sales/sales.models";
import { useInvoiceAutomationHint } from "~/modules/sales/ui/useInvoiceAutomationHint";
import { useRentalTermSave } from "./RentalSetupSteps";
import type { RentalAgreement } from "./types";

type BillingCycle = (typeof rentalBillingCycles)[number];
/** The cycle card: Monthly covers both Calendar Month and Monthly, which the
 *  "Align to calendar periods" box tells apart (as on a contract). */
type CycleCard = Extract<BillingCycle, "Monthly" | "28 Days">;
type BillingTiming = (typeof rentalBillingTimings)[number];

/** The Select's value for "no override": Radix refuses an empty item value. */
const COMPANY_DEFAULT = "default";

type RentalAgreementBillingProps = {
  rentalAgreement: RentalAgreement;
  /** The customer contact's email; null when there is none to send to. */
  contactEmail: string | null;
};

/** How the agreement bills: the period, when in it the invoice goes out,
 *  payment terms, deposit, tax and what happens to each invoice. Every
 *  field saves on its own as it changes. */
const RentalAgreementBilling = ({
  rentalAgreement,
  contactEmail
}: RentalAgreementBillingProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const companySettings = useSettings();

  const id = rentalAgreement.id!;
  const currencyCode = rentalAgreement.currencyCode ?? "";
  const currencyDecimals = useCurrencyDecimals(currencyCode);
  const { save, saveInvoiceAutomation } = useRentalTermSave(id);
  const isDisabled =
    rentalAgreement.status !== "Draft" ||
    !permissions.has(Permissions.Sales.RentalAgreements.Edit);
  const billingCycle: BillingCycle =
    rentalAgreement.billingCycle ?? "Calendar Month";
  // The Monthly alignment the user left behind by picking 28 Days, so picking
  // Monthly again restores it rather than re-ticking the box.
  const [monthlyCycle, setMonthlyCycle] =
    useState<Exclude<BillingCycle, "28 Days">>();

  const onChange = (
    field: Parameters<typeof save>[0],
    value: string | null
  ) => {
    const current = rentalAgreement[field];
    if ((current ?? null) === (value ?? null) || String(current) === value) {
      return;
    }
    save(field, value);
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
  const invoiceAutomationHint = useInvoiceAutomationHint();

  return (
    <>
      <SetupSection
        title={<Trans>Billing Periods</Trans>}
        description={
          <Trans>
            How each unit's rent is cut into periods, and when in a period it is
            invoiced.
          </Trans>
        }
      >
        <div className="grid w-full grid-cols-1 gap-x-8 gap-y-6 md:grid-cols-2">
          <ChoiceCardGroup<CycleCard>
            className="md:col-span-2"
            direction="row"
            label={t`Billing Cycle`}
            value={billingCycle === "28 Days" ? "28 Days" : "Monthly"}
            onChange={(value) => {
              if (value === "28 Days") {
                if (billingCycle !== "28 Days") setMonthlyCycle(billingCycle);
                onChange("billingCycle", value);
              } else {
                onChange("billingCycle", monthlyCycle ?? "Calendar Month");
              }
            }}
            options={[
              {
                value: "Monthly",
                title: t`Monthly`,
                description: t`Each period is one month, for the month rate.`,
                icon: <LuCalendarDays />,
                disabled: isDisabled
              },
              {
                value: "28 Days",
                title: t`28 Days`,
                description: t`Each period is 28 days from the start date.`,
                icon: <LuRepeat />,
                disabled: isDisabled
              }
            ]}
          />
          <div className="flex items-start gap-3">
            <Checkbox
              id="billingCycleAlignment"
              isChecked={billingCycle === "Calendar Month"}
              disabled={isDisabled || billingCycle === "28 Days"}
              onCheckedChange={(checked) =>
                onChange(
                  "billingCycle",
                  checked === true ? "Calendar Month" : "Monthly"
                )
              }
            />
            <label
              htmlFor="billingCycleAlignment"
              className="flex flex-col gap-1"
            >
              <span className="text-sm font-medium">
                <Trans>Align to calendar periods</Trans>
              </span>
              <span className="text-xs text-muted-foreground">
                <Trans>
                  Bill calendar months, with a part month first. Off, each
                  period starts on the start date's day of the month.
                </Trans>
              </span>
            </label>
          </div>
          <ChoiceCardGroup<BillingTiming>
            className="md:col-span-2"
            direction="row"
            label={t`Billing Timing`}
            value={rentalAgreement.billingTiming ?? "Advance"}
            onChange={(value) => onChange("billingTiming", value)}
            options={[
              {
                value: "Advance",
                title: t`Advance`,
                description: t`Each period is invoiced on its first day, before the units are used.`,
                icon: <LuCalendarClock />,
                disabled: isDisabled
              },
              {
                value: "Arrears",
                title: t`Arrears`,
                description: t`Each period is invoiced on its last day, after the units are used.`,
                icon: <LuCalendarCheck />,
                disabled: isDisabled
              }
            ]}
          />
        </div>
      </SetupSection>

      <SetupSection
        title={<Trans>Terms</Trans>}
        description={
          <Trans>
            What the customer pays up front, the tax on rent, and when invoices
            are due.
          </Trans>
        }
      >
        <div className="grid w-full grid-cols-1 gap-x-8 gap-y-6 md:grid-cols-2">
          <TermForm name="paymentTermId" value={rentalAgreement.paymentTermId}>
            <PaymentTerm
              name="paymentTermId"
              label={t`Payment Terms`}
              isReadOnly={isDisabled}
              onChange={(term) =>
                onChange("paymentTermId", term?.value ?? null)
              }
            />
          </TermForm>
          <TermForm name="depositAmount" value={rentalAgreement.depositAmount}>
            <NumberControlled
              name="depositAmount"
              label={t`Deposit`}
              helperText={t`Paid up front; record it as a payment once received`}
              isReadOnly={isDisabled}
              value={rentalAgreement.depositAmount ?? 0}
              minValue={0}
              step={INPUT_STEP.money(currencyDecimals)}
              formatOptions={INPUT_FORMAT.money(currencyCode, currencyDecimals)}
              onChange={(value) =>
                onChange(
                  "depositAmount",
                  String(Number.isNaN(value) ? 0 : value)
                )
              }
            />
          </TermForm>
          <TermForm name="taxCodeId" value={rentalAgreement.taxCodeId}>
            <TaxCode
              name="taxCodeId"
              label={t`Tax Code`}
              helperText={t`Sets the tax percent to the code's rate`}
              isReadOnly={isDisabled}
              onChange={(option) =>
                onChange("taxCodeId", option?.value ?? null)
              }
            />
          </TermForm>
          <TermForm name="taxPercent" value={rentalAgreement.taxPercent}>
            <NumberControlled
              name="taxPercent"
              label={t`Tax Percent`}
              helperText={t`Charged on each rent invoice line`}
              isReadOnly={isDisabled}
              value={rentalAgreement.taxPercent ?? 0}
              minValue={0}
              maxValue={1}
              step={INPUT_STEP.percent}
              formatOptions={INPUT_FORMAT.percent}
              onChange={(value) =>
                onChange("taxPercent", String(Number.isNaN(value) ? 0 : value))
              }
            />
          </TermForm>
        </div>
      </SetupSection>

      <SetupSection
        title={<Trans>Invoicing</Trans>}
        description={
          <Trans>
            Invoices are created every day for whatever is due. This decides
            what happens to each one next.
          </Trans>
        }
      >
        <div className="grid w-full grid-cols-1 gap-x-8 gap-y-6 md:grid-cols-2">
          <TermForm
            name="invoiceAutomation"
            value={rentalAgreement.invoiceAutomation ?? COMPANY_DEFAULT}
          >
            <Select
              name="invoiceAutomation"
              label={t`Invoicing`}
              helperText={
                contactEmail
                  ? invoiceAutomationHint(
                      rentalAgreement.invoiceAutomation ??
                        companySettings.invoiceAutomation
                    )
                  : t`Add a contact with an email to send invoices`
              }
              isReadOnly={
                !permissions.has(Permissions.Sales.RentalAgreements.Edit)
              }
              options={[
                {
                  value: COMPANY_DEFAULT,
                  label: t`Company default (${companyLabel})`
                },
                ...invoiceAutomations
                  // Sending needs an email to send to.
                  .filter((mode) => mode !== "Post and Email" || !!contactEmail)
                  .map((mode) => ({
                    value: mode,
                    label: invoiceAutomationLabels[mode]
                  }))
              ]}
              onChange={(option) => {
                const next =
                  !option?.value || option.value === COMPANY_DEFAULT
                    ? null
                    : option.value;
                if ((rentalAgreement.invoiceAutomation ?? null) === next) {
                  return;
                }
                saveInvoiceAutomation(next);
              }}
            />
          </TermForm>
        </div>
      </SetupSection>
    </>
  );
};

export default RentalAgreementBilling;
