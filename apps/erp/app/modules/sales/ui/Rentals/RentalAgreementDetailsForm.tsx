// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { Permissions } from "@carbon/database/access";
import { useAutofillQuery, ValidatedForm } from "@carbon/form";
import { ChoiceCardGroup } from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { parseDate } from "@internationalized/date";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { LuCalendarRange, LuInfinity } from "react-icons/lu";
import type { z } from "zod";
import {
  Currency,
  Customer,
  CustomerLocation,
  CustomFormFields,
  DatePicker,
  Employee,
  Hidden,
  Input,
  Location,
  Submit,
  TextArea
} from "~/components/Form";
import { SetupBody, SetupFooter, SetupSection } from "~/components/Setup";
import { usePermissions } from "~/hooks";
import { rentalAgreementValidator } from "~/modules/sales/sales.models";
import RentalContactsEditor, {
  type RentalContactsValue
} from "./RentalContactsEditor";

type RentalAgreementDetailsValues = z.infer<typeof rentalAgreementValidator>;

type TermType = "fixed" | "open";

/** The terms a later setup step owns. Posted as they are, so saving the
 *  details never resets them (an edited Draft) — and on create they carry the
 *  defaults a new agreement starts with. The three switches post only when
 *  on: an unchecked checkbox posts nothing. */
const CARRIED_TERMS = [
  "billingCycle",
  "billingTiming",
  "paymentTermId",
  "depositAmount",
  "taxPercent",
  "discountRate",
  "purchaseOptionAmount"
] as const;

const CARRIED_SWITCHES = [
  "ownershipTransfers",
  "specializedAsset",
  "purchaseOptionReasonablyCertain"
] as const;

type RentalAgreementDetailsFormProps = {
  initialValues: RentalAgreementDetailsValues;
  /** Where the form posts: the new agreement route, or the setup Details
   *  step of a Draft. */
  action: string;
  /** `?fixedAssetId=` from the fleet register's Rent action — the new route
   *  adds that unit as the first line. */
  fixedAssetId?: string;
};

/** Step 1 of setting up a rental agreement: who it is with, where the units
 *  go, and when it runs. Billing and the accounting treatment are later
 *  steps; the people and the notes are under More Details. */
const RentalAgreementDetailsForm = ({
  initialValues,
  action,
  fixedAssetId
}: RentalAgreementDetailsFormProps) => {
  const { t } = useLingui();
  const permissions = usePermissions();
  const { carbon } = useCarbon();

  const isEditing = !!initialValues.id;

  const [customerId, setCustomerId] = useState(initialValues.customerId);
  const [customerLocationId, setCustomerLocationId] = useState(
    initialValues.customerLocationId
  );
  const [contacts, setContacts] = useState<RentalContactsValue>({
    primaryId: initialValues.customerContactId,
    contacts: initialValues.contacts ?? []
  });
  const [currencyCode, setCurrencyCode] = useState(initialValues.currencyCode);
  const [startDate, setStartDate] = useState(initialValues.startDate);
  const [endDate, setEndDate] = useState(initialValues.endDate);
  const [termType, setTermType] = useState<TermType>(
    initialValues.endDate ? "fixed" : "open"
  );
  // A fixed term needs its end date; without one it would save open-ended.
  const isMissingEndDate = termType === "fixed" && !endDate;

  // A new customer brings its own currency, sales contact and shipping
  // site; the old customer's would be wrong.
  const onCustomerChange = (option: { value: string | undefined } | null) => {
    setCustomerId(option?.value ?? "");
    setCustomerLocationId(undefined);
    // Contacts belong to one customer.
    setContacts({ primaryId: undefined, contacts: [] });
  };
  const customerAutofill = useAutofillQuery({
    key: ["rental-agreement-customer", customerId],
    enabled: Boolean(customerId),
    query: async () => {
      const { data, error } = await carbon
        .from("customer")
        .select(
          "currencyCode, salesContactId, customerShipping!customerShipping_customerId_fkey(shippingCustomerLocationId)"
        )
        .eq("id", customerId)
        .single();
      if (error) throw error;
      return data;
    },
    values: { currencyCode, contacts, customerLocationId },
    fields: (customer) => ({
      currencyCode: customer.currencyCode || undefined,
      contacts: {
        primaryId: customer.salesContactId ?? undefined,
        contacts: []
      },
      customerLocationId:
        customer.customerShipping?.[0]?.shippingCustomerLocationId ?? undefined
    }),
    onFill: (patch) => {
      if (patch.currencyCode) setCurrencyCode(patch.currencyCode);
      if (patch.contacts) setContacts(patch.contacts);
      if (patch.customerLocationId) {
        setCustomerLocationId(patch.customerLocationId);
      }
    }
  });

  return (
    <ValidatedForm
      data-testid={getTestId("form", "rentalAgreement")}
      method="post"
      action={action}
      validator={rentalAgreementValidator}
      defaultValues={initialValues}
      className="flex w-full flex-1 flex-col"
    >
      <Hidden name="id" />
      {fixedAssetId && <Hidden name="fixedAssetId" value={fixedAssetId} />}
      {CARRIED_TERMS.map((term) => (
        <Hidden key={term} name={term} />
      ))}
      {CARRIED_SWITCHES.map((term) =>
        initialValues[term] ? (
          <Hidden key={term} name={term} value="on" />
        ) : null
      )}

      <SetupBody>
        <SetupSection
          title={<Trans>Customer</Trans>}
          description={
            <Trans>Who rents the units, where they go, and who to call.</Trans>
          }
        >
          <div className="grid w-full grid-cols-1 gap-x-8 gap-y-6 md:grid-cols-2">
            <Customer
              autoFocus={!isEditing}
              name="customerId"
              label={t`Customer`}
              isLoading={customerAutofill.isFetching}
              onChange={onCustomerChange}
            />
            <CustomerLocation
              name="customerLocationId"
              label={t`Rental Site`}
              helperText={t`Where the units are delivered`}
              customer={customerId}
              value={customerLocationId}
              onChange={(location) => setCustomerLocationId(location?.id)}
            />
            <Location
              name="locationId"
              label={t`Shipping Location`}
              helperText={t`Where the units ship from`}
            />
            <Input
              name="customerReference"
              label={t`Customer PO`}
              helperText={t`Printed on every invoice`}
            />
          </div>
          <input
            type="hidden"
            name="customerContactId"
            value={contacts.primaryId ?? ""}
          />
          <input
            type="hidden"
            name="contacts"
            value={JSON.stringify(contacts.contacts)}
          />
          <RentalContactsEditor
            customerId={customerId}
            value={contacts}
            onChange={setContacts}
          />
        </SetupSection>

        <SetupSection
          title={<Trans>Term</Trans>}
          description={
            <Trans>When the rental starts, and whether it has an end.</Trans>
          }
        >
          <div className="grid w-full grid-cols-1 gap-x-8 gap-y-6 md:grid-cols-2">
            <ChoiceCardGroup<TermType>
              className="md:col-span-2"
              direction="row"
              label={t`Term`}
              value={termType}
              onChange={setTermType}
              options={[
                {
                  value: "open",
                  title: t`Open-ended`,
                  description: t`Bills each period until every unit is returned.`,
                  icon: <LuInfinity />
                },
                {
                  value: "fixed",
                  title: t`Fixed Term`,
                  description: t`Runs to an end date. A unit still out after it keeps billing.`,
                  icon: <LuCalendarRange />
                }
              ]}
            />
            <DatePicker
              name="startDate"
              label={t`Start Date`}
              helperText={t`Billing periods are cut from this date`}
              onChange={(date) => setStartDate(date ?? "")}
            />
            {termType === "fixed" && (
              <DatePicker
                name="endDate"
                label={t`End Date`}
                onChange={(date) => setEndDate(date ?? undefined)}
                minValue={
                  startDate
                    ? safeParseDate(startDate)?.add({ days: 1 })
                    : undefined
                }
              />
            )}
          </div>
        </SetupSection>

        <SetupSection
          title={<Trans>More Details</Trans>}
          description={
            <Trans>Who sold it, the currency it bills in, and any notes.</Trans>
          }
        >
          <div className="grid w-full grid-cols-1 gap-x-8 gap-y-6 md:grid-cols-2">
            <Employee name="salesPersonId" label={t`Sales Person`} />
            <Currency
              name="currencyCode"
              label={t`Currency`}
              value={currencyCode}
              onChange={(option) => {
                if (option?.value) setCurrencyCode(option.value);
              }}
            />
            <div className="md:col-span-2">
              <TextArea name="notes" label={t`Notes`} />
            </div>
            <CustomFormFields table="rentalAgreement" />
          </div>
        </SetupSection>
      </SetupBody>

      <SetupFooter
        actions={
          <Submit
            isDisabled={
              isMissingEndDate ||
              (isEditing
                ? !permissions.has(Permissions.Sales.RentalAgreements.Edit)
                : !permissions.has(Permissions.Sales.RentalAgreements.Create))
            }
          >
            <Trans>Next</Trans>
          </Submit>
        }
      />
    </ValidatedForm>
  );
};

/** A typed date as a picker bound; a half-typed one bounds nothing. */
function safeParseDate(date: string) {
  try {
    return parseDate(date);
  } catch {
    return undefined;
  }
}

export default RentalAgreementDetailsForm;
