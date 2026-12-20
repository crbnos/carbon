// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import type { Json } from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import { validationError, validator } from "@carbon/form";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { useParams } from "react-router";
import { useRouteData } from "~/hooks";
import { getExchangeRate } from "~/modules/accounting/accounting.service";
import { rentalAgreementValidator } from "~/modules/sales/sales.models";
import {
  getRentalAgreement,
  saveRentalAgreementContacts,
  updateRentalAgreement
} from "~/modules/sales/sales.service";
import type { RentalAgreementRouteData } from "~/modules/sales/ui/Rentals";
import { RentalAgreementDetailsForm } from "~/modules/sales/ui/Rentals";
import { getDatabaseClient } from "~/services/database.server";
import { getCustomFields, setCustomFields } from "~/utils/form";
import { path } from "~/utils/path";

/** Saves a Draft's details from setup step 1 and moves on to Units. */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId, userId } = await authorize(
    request,
    Permissions.Sales.RentalAgreements.Edit
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const current = await getRentalAgreement(client, id, companyId);
  if (current.error || current.data?.companyId !== companyId) {
    throw redirect(
      path.to.rentalAgreements,
      await flash(request, error(current.error, "Rental agreement not found"))
    );
  }

  const formData = await request.formData();
  const validation = await validator(rentalAgreementValidator).validate(
    formData
  );
  if (validation.error) {
    return validationError(validation.error);
  }

  const {
    id: _id,
    rentalAgreementId: _rentalAgreementId,
    contacts,
    ...data
  } = validation.data;

  // A missing rate is an error, never 1 — as the properties panel.
  let exchangeRate: number | undefined;
  if (data.currencyCode !== current.data.currencyCode) {
    const rate = await getExchangeRate(client, companyId, data.currencyCode);
    if (rate.error || !rate.data) {
      throw redirect(
        path.to.rentalAgreementSetup(id, "details"),
        await flash(
          request,
          error(rate.error, "Failed to get the exchange rate")
        )
      );
    }
    exchangeRate = Number(rate.data);
  }

  // Refuses an agreement that is no longer a Draft.
  const update = await updateRentalAgreement(client, {
    ...data,
    // The primary contact is saved with the list below, which checks it.
    customerContactId: current.data.customerContactId ?? undefined,
    ...(exchangeRate !== undefined ? { exchangeRate } : {}),
    id,
    companyId,
    updatedBy: userId,
    // Merged, so a field the form did not render is kept.
    customFields: {
      ...((current.data.customFields ?? {}) as Record<string, unknown>),
      ...setCustomFields(formData)
    } as NonNullable<Json>
  });
  if (update.error) {
    throw redirect(
      path.to.rentalAgreementSetup(id, "details"),
      await flash(
        request,
        error(update.error, "Failed to update rental agreement")
      )
    );
  }

  // After the update: a new customer has just cleared the old list.
  if (contacts) {
    const saved = await saveRentalAgreementContacts(getDatabaseClient(), {
      rentalAgreementId: id,
      primaryId: data.customerContactId ?? null,
      contacts,
      companyId,
      userId
    }).catch((err: unknown) => ({ data: null, error: err }));
    if (saved.error) {
      throw redirect(
        path.to.rentalAgreementSetup(id, "details"),
        await flash(request, error(saved.error, "Failed to save the contacts"))
      );
    }
  }

  throw redirect(path.to.rentalAgreementSetup(id, "units"));
}

export default function RentalAgreementSetupDetailsRoute() {
  const { id } = useParams();
  if (!id) throw new Error("Could not find id");

  const routeData = useRouteData<RentalAgreementRouteData>(
    path.to.rentalAgreement(id)
  );
  if (!routeData) return null;
  const { rentalAgreement: agreement, contacts } = routeData;

  return (
    <RentalAgreementDetailsForm
      key={agreement.updatedAt ?? id}
      action={path.to.rentalAgreementSetup(id, "details")}
      initialValues={{
        id,
        rentalAgreementId: agreement.rentalAgreementId ?? undefined,
        customerId: agreement.customerId ?? "",
        customerReference: agreement.customerReference ?? undefined,
        customerLocationId: agreement.customerLocationId ?? undefined,
        customerContactId: agreement.customerContactId ?? undefined,
        // Only a Draft reaches setup, and its contacts always load.
        contacts: (contacts ?? []).map((row) => ({
          customerContactId: row.customerContactId,
          role: row.role
        })),
        salesPersonId: agreement.salesPersonId ?? undefined,
        locationId: agreement.locationId ?? "",
        startDate: agreement.startDate ?? "",
        endDate: agreement.endDate ?? undefined,
        billingCycle: agreement.billingCycle ?? "Calendar Month",
        billingTiming: agreement.billingTiming ?? "Advance",
        paymentTermId: agreement.paymentTermId ?? undefined,
        currencyCode: agreement.currencyCode ?? "",
        depositAmount: Number(agreement.depositAmount ?? 0),
        taxPercent: Number(agreement.taxPercent ?? 0),
        discountRate: Number(agreement.discountRate ?? 0),
        ownershipTransfers: agreement.ownershipTransfers ?? false,
        specializedAsset: agreement.specializedAsset ?? false,
        purchaseOptionAmount: agreement.purchaseOptionAmount ?? undefined,
        purchaseOptionReasonablyCertain:
          agreement.purchaseOptionReasonablyCertain ?? false,
        notes: agreement.notes ?? undefined,
        ...getCustomFields(agreement.customFields)
      }}
    />
  );
}
