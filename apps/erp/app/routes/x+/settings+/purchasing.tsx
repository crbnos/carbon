// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { storage } from "@carbon/files";
import {
  Input,
  PhoneInput,
  Select,
  Submit,
  ValidatedForm,
  validator
} from "@carbon/form";
import { useAction } from "@carbon/query";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Label,
  ScrollArea,
  toast
} from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { z } from "zod";
import CompanyDefaultAttachmentsCard from "~/components/CompanyDefaultAttachmentsCard";
import { EmailRecipients, Users } from "~/components/Form";
import Country from "~/components/Form/Country";
import { SettingsPage, SettingsPageHeading } from "~/components/SettingsPage";
import SettingsSectionHeader from "~/components/SettingsSectionHeader";
import { SettingToggle } from "~/components/SettingToggle";
import { useSavedToggle } from "~/hooks/useSavedToggle";
import {
  accountsPayableBillingAddressValidator,
  billingAddressFields,
  defaultSupplierCcValidator,
  purchasePriceUpdateTimingTypes,
  purchasePriceUpdateTimingValidator,
  settingsToggle,
  supplierPartNumberDisplaySettingsValidator,
  supplierQuoteNotificationValidator
} from "~/modules/settings/settings.models";
import { PartNumbersCard } from "~/modules/settings/ui/PartNumbers/PartNumbersCard";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Purchasing`,
  to: path.to.purchasingSettings
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(request, {
    "settings.purchasing": "View"
  });

  const [companySettings, apBillingAddress, defaultAttachmentsResult] =
    await Promise.all([
      api.settings.getCompanySettings({}),
      api.settings.getAccountsPayableBillingAddress({}),
      storage(client)
        .company(companyId)
        .list(`${companyId}/default-attachments/company`)
    ]);

  if (companySettings.error) {
    throw redirect(
      path.to.settings,
      await flash(
        request,
        error(companySettings.error, "Failed to get company settings")
      )
    );
  }

  return {
    companySettings: companySettings.data,
    apBillingAddress: apBillingAddress.data,
    defaultAttachments: defaultAttachmentsResult.data ?? []
  };
}

// One form per card, told apart by its intent: each becomes the fields of
// `settings.purchasing.update` it saves (the operation drops `intent`).
const purchasingSettingsForm = z.discriminatedUnion("intent", [
  settingsToggle("accountsPayableAddressToggle", "accountsPayableAddress"),
  settingsToggle(
    "requireSupplierContactAndLocationToggle",
    "requireSupplierContactAndLocation"
  ),
  settingsToggle(
    "requireSupplierContactEmailToggle",
    "requireSupplierContactEmail"
  ),
  settingsToggle("includeSupplierPartFilesToggle", "includeSupplierPartFiles"),
  settingsToggle(
    "requirePromisedDateToFinalizePurchaseOrderToggle",
    "requirePromisedDateToFinalizePurchaseOrder"
  ),
  settingsToggle(
    "requirePurchaseOrderApprovalSignatureToggle",
    "requirePurchaseOrderApprovalSignature"
  ),
  purchasePriceUpdateTimingValidator.extend({
    intent: z.literal("purchasePriceUpdateTiming")
  }),
  settingsToggle("updateLeadTimesOnReceipt", "updateLeadTimesOnReceipt"),
  settingsToggle("showSupplierReadableIdToggle", "showSupplierReadableId"),
  supplierQuoteNotificationValidator
    .extend({ intent: z.literal("supplierQuoteNotification") })
    .transform(({ supplierQuoteNotificationGroup }) => ({
      supplierQuoteNotificationGroup: supplierQuoteNotificationGroup ?? []
    })),
  accountsPayableBillingAddressValidator
    .extend({ intent: z.literal("accountsPayableBillingAddress") })
    .transform((form) => ({
      accountsPayableBillingAddress: billingAddressFields(form)
    })),
  defaultSupplierCcValidator
    .extend({ intent: z.literal("emails") })
    .transform(({ defaultSupplierCc }) => ({
      defaultSupplierCc: defaultSupplierCc ?? []
    })),
  supplierPartNumberDisplaySettingsValidator
    .extend({ intent: z.literal("supplierPartNumberDisplay") })
    .transform(({ supplierPartNumberDisplay }) => ({
      supplierPartNumberDisplay
    }))
]);

export async function action(args: ActionFunctionArgs) {
  const input = await validator(purchasingSettingsForm).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  return api.settings.updatePurchasingSettings(input.data);
}

export default function PurchasingSettingsRoute() {
  const { t } = useLingui();
  const { companySettings, apBillingAddress, defaultAttachments } =
    useLoaderData<typeof loader>();
  const fetcher = useAction<typeof action>({
    onSuccess: ({ data }) => {
      if (!data) return;
      if (data.purchasePriceUpdateTiming)
        toast.success(t`Purchase price update timing updated`);
      else if (data.supplierQuoteNotificationGroup)
        toast.success(t`Supplier quote notification setting updated`);
      else if (data.accountsPayableBillingAddress)
        toast.success(t`Accounts payable billing address updated`);
      else toast.success(t`Supplier email settings updated`);
    }
  });

  const toggleFetcher = useAction<typeof action>({
    onSuccess: ({ data }) => {
      if (!data) return;
      if (data.accountsPayableAddress !== undefined) {
        toast.success(
          data.accountsPayableAddress
            ? t`Accounts payable billing address enabled`
            : t`Accounts payable billing address disabled`
        );
      } else if (data.requireSupplierContactAndLocation !== undefined) {
        toast.success(
          data.requireSupplierContactAndLocation
            ? t`Supplier contact requirement enabled`
            : t`Supplier contact requirement disabled`
        );
      } else if (data.includeSupplierPartFiles !== undefined) {
        toast.success(
          data.includeSupplierPartFiles
            ? t`Part files attached automatically`
            : t`Part files attached only when picked`
        );
      } else if (data.requireSupplierContactEmail !== undefined) {
        toast.success(
          data.requireSupplierContactEmail
            ? t`Supplier contact email required`
            : t`Supplier contact email optional`
        );
      } else if (
        data.requirePromisedDateToFinalizePurchaseOrder !== undefined
      ) {
        toast.success(
          data.requirePromisedDateToFinalizePurchaseOrder
            ? t`Promised date required to finalize purchase orders`
            : t`Promised date optional to finalize purchase orders`
        );
      } else if (data.requirePurchaseOrderApprovalSignature !== undefined) {
        toast.success(
          data.requirePurchaseOrderApprovalSignature
            ? t`Approval signature requirement enabled`
            : t`Approval signature requirement disabled`
        );
      } else if (data.updateLeadTimesOnReceipt !== undefined) {
        toast.success(
          data.updateLeadTimesOnReceipt
            ? t`Lead time updates on receipt enabled`
            : t`Lead time updates on receipt disabled`
        );
      } else if (data.showSupplierReadableId !== undefined) {
        toast.success(
          data.showSupplierReadableId
            ? t`Supplier IDs shown`
            : t`Supplier IDs hidden`
        );
      }
    }
  });

  const apAddressEnabled = useSavedToggle(
    toggleFetcher,
    "accountsPayableAddressToggle",
    companySettings.accountsPayableAddress ?? false
  );

  const requireSupplierContactAndLocation = useSavedToggle(
    toggleFetcher,
    "requireSupplierContactAndLocationToggle",
    (companySettings as { requireSupplierContactAndLocation?: boolean })
      .requireSupplierContactAndLocation ?? false
  );

  const requireApprovalSignature = useSavedToggle(
    toggleFetcher,
    "requirePurchaseOrderApprovalSignatureToggle",
    companySettings.requirePurchaseOrderApprovalSignature ?? false
  );

  const handleRequireApprovalSignatureToggle = useCallback(
    (checked: boolean) => {
      toggleFetcher.submit(
        {
          intent: "requirePurchaseOrderApprovalSignatureToggle",
          enabled: checked.toString()
        },
        { method: "POST" }
      );
    },
    [toggleFetcher]
  );

  const leadTimesOnReceiptEnabled = useSavedToggle(
    toggleFetcher,
    "updateLeadTimesOnReceipt",
    (companySettings as { updateLeadTimesOnReceipt?: boolean })
      .updateLeadTimesOnReceipt ?? false
  );

  const showSupplierReadableIdEnabled = useSavedToggle(
    toggleFetcher,
    "showSupplierReadableIdToggle",
    companySettings.showSupplierReadableId ?? false
  );

  const handleShowSupplierReadableIdToggle = useCallback(
    (checked: boolean) => {
      toggleFetcher.submit(
        { intent: "showSupplierReadableIdToggle", enabled: checked.toString() },
        { method: "POST" }
      );
    },
    [toggleFetcher]
  );

  const requireSupplierContactEmail = useSavedToggle(
    toggleFetcher,
    "requireSupplierContactEmailToggle",
    companySettings.requireSupplierContactEmail ?? false
  );

  const handleRequireSupplierContactEmailToggle = useCallback(
    (checked: boolean) => {
      toggleFetcher.submit(
        {
          intent: "requireSupplierContactEmailToggle",
          enabled: checked.toString()
        },
        { method: "POST" }
      );
    },
    [toggleFetcher]
  );

  const includeSupplierPartFiles = useSavedToggle(
    toggleFetcher,
    "includeSupplierPartFilesToggle",
    companySettings.includeSupplierPartFiles ?? true
  );

  const handleIncludeSupplierPartFilesToggle = useCallback(
    (checked: boolean) => {
      toggleFetcher.submit(
        {
          intent: "includeSupplierPartFilesToggle",
          enabled: checked.toString()
        },
        { method: "POST" }
      );
    },
    [toggleFetcher]
  );

  const requirePromisedDate = useSavedToggle(
    toggleFetcher,
    "requirePromisedDateToFinalizePurchaseOrderToggle",
    companySettings.requirePromisedDateToFinalizePurchaseOrder ?? false
  );

  const handleRequirePromisedDateToggle = useCallback(
    (checked: boolean) => {
      toggleFetcher.submit(
        {
          intent: "requirePromisedDateToFinalizePurchaseOrderToggle",
          enabled: checked.toString()
        },
        { method: "POST" }
      );
    },
    [toggleFetcher]
  );

  const handleRequireSupplierContactToggle = useCallback(
    (checked: boolean) => {
      toggleFetcher.submit(
        {
          intent: "requireSupplierContactAndLocationToggle",
          enabled: checked.toString()
        },
        { method: "POST" }
      );
    },
    [toggleFetcher]
  );

  const handleApAddressToggle = useCallback(
    (checked: boolean) => {
      toggleFetcher.submit(
        { intent: "accountsPayableAddressToggle", enabled: checked.toString() },
        { method: "POST" }
      );
    },
    [toggleFetcher]
  );

  const handleLeadTimesOnReceiptToggle = useCallback(
    (checked: boolean) => {
      toggleFetcher.submit(
        {
          intent: "updateLeadTimesOnReceipt",
          enabled: checked.toString()
        },
        { method: "POST" }
      );
    },
    [toggleFetcher]
  );

  return (
    <ScrollArea className="w-full h-[calc(100dvh-var(--topbar-height)-var(--content-inset))]">
      <SettingsPage className="gap-4">
        <SettingsPageHeading>
          <Trans>Purchasing</Trans>
        </SettingsPageHeading>

        <SettingsSectionHeader>
          <Trans>Documents</Trans>
        </SettingsSectionHeader>

        <CompanyDefaultAttachmentsCard
          files={(defaultAttachments ?? []) as any}
        />
        <Card>
          <ValidatedForm
            method="post"
            validator={defaultSupplierCcValidator}
            defaultValues={{
              defaultSupplierCc: companySettings.defaultSupplierCc ?? []
            }}
            fetcher={fetcher}
          >
            <input type="hidden" name="intent" value="emails" />
            <CardHeader>
              <CardTitle>
                <Trans>Emails</Trans>
              </CardTitle>
              <CardDescription>
                <Trans>
                  These email addresses will be automatically CC'd on all emails
                  sent to suppliers (quotes, purchase orders, etc.).
                </Trans>
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex flex-col gap-8 max-w-[400px]">
                <EmailRecipients
                  name="defaultSupplierCc"
                  label={t`Default CC Recipients`}
                />
              </div>
            </CardContent>
            <CardFooter>
              <Submit
                isDisabled={fetcher.state !== "idle"}
                isLoading={
                  fetcher.state !== "idle" &&
                  fetcher.formData?.get("intent") === "defaultSupplierCc"
                }
              >
                <Trans>Save</Trans>
              </Submit>
            </CardFooter>
          </ValidatedForm>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <Trans>Attach Part Files Automatically</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>
                Sending an RFQ or a supplier quote lists each line item's model
                and the files on its Files tab, such as drawings. Only the files
                ticked there are attached to the email and shown on the
                supplier's quote page.
              </Trans>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <SettingToggle
              label={t`Attach part files automatically`}
              help={t`When on, every part file starts ticked when you send an RFQ or quote, and you untick the ones you don't want. When off, they start unticked.`}
              checked={includeSupplierPartFiles}
              onCheckedChange={handleIncludeSupplierPartFilesToggle}
              disabled={toggleFetcher.state !== "idle"}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <Trans>Require a Supplier Contact and Location</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>
                A supplier must have at least one contact with an email address
                and at least one location with a country — plus a state, for US
                addresses — before its quotes, orders and invoices can be issued
                or posted. Spend platforms cannot create a vendor without all of
                them, so a supplier missing any has its bills rejected after the
                fact.
              </Trans>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <SettingToggle
              label={t`Require a contact and location`}
              help={t`When on, quotes, orders and invoices can't be sent or posted until the supplier has a contact with an email and a location with a country.`}
              checked={requireSupplierContactAndLocation}
              onCheckedChange={handleRequireSupplierContactToggle}
              disabled={toggleFetcher.state !== "idle"}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <Trans>Require an Email on Supplier Contacts</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>
                Every supplier contact must have an email address. A contact
                with no email cannot be saved or imported. Existing contacts are
                not changed until they are next edited.
              </Trans>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <SettingToggle
              label={t`Require an email on contacts`}
              help={t`When on, a supplier contact can't be saved without an email.`}
              checked={requireSupplierContactEmail}
              onCheckedChange={handleRequireSupplierContactEmailToggle}
              disabled={toggleFetcher.state !== "idle"}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <Trans>Require a Promised Date to Finalize Purchase Orders</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>
                A purchase order cannot be finalized until it has a supplier
                promised date. A date on the order covers every line. Keep this
                off if suppliers give you a date after they receive the order.
              </Trans>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <SettingToggle
              label={t`Require a promised date`}
              help={t`When on, a purchase order can't be finalized until it has a promised date.`}
              checked={requirePromisedDate}
              onCheckedChange={handleRequirePromisedDateToggle}
              disabled={toggleFetcher.state !== "idle"}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <Trans>Require a Signature to Approve Purchase Orders</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>
                An approver must have a signature in Account → Profile before
                they can approve a purchase order. The purchase order PDF prints
                the signature of the person who approved it.
              </Trans>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <SettingToggle
              label={t`Require a signature to approve`}
              help={t`When on, approvers must add a signature to their profile before they can approve a purchase order.`}
              checked={requireApprovalSignature}
              onCheckedChange={handleRequireApprovalSignatureToggle}
              disabled={toggleFetcher.state !== "idle"}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <Trans>Centralized Billing Address</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>
                Route all AP invoices to one address (e.g. corporate
                headquarters) instead of individual purchasers.
              </Trans>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <SettingToggle
              label={t`Use one billing address`}
              help={t`When on, all supplier invoices go to the single billing address you set below.`}
              checked={apAddressEnabled}
              onCheckedChange={handleApAddressToggle}
              disabled={toggleFetcher.state !== "idle"}
            />
          </CardContent>
        </Card>
        {apAddressEnabled && (
          <Card>
            <ValidatedForm
              method="post"
              validator={accountsPayableBillingAddressValidator}
              defaultValues={{
                name: apBillingAddress?.name ?? "",
                addressLine1: apBillingAddress?.addressLine1 ?? "",
                addressLine2: apBillingAddress?.addressLine2 ?? "",
                city: apBillingAddress?.city ?? "",
                state: apBillingAddress?.state ?? "",
                postalCode: apBillingAddress?.postalCode ?? "",
                countryCode: apBillingAddress?.countryCode ?? "",
                phone: apBillingAddress?.phone ?? "",
                fax: apBillingAddress?.fax ?? "",
                email: apBillingAddress?.email ?? ""
              }}
              fetcher={fetcher}
            >
              <input
                type="hidden"
                name="intent"
                value="accountsPayableBillingAddress"
              />
              <CardHeader>
                <CardTitle>
                  <Trans>Billing Address</Trans>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 gap-4 w-full">
                  <Input name="name" label={t`Name`} />
                  <Input name="email" label={t`Email`} />
                  <Input name="addressLine1" label={t`Address Line 1`} />
                  <Input name="addressLine2" label={t`Address Line 2`} />
                  <Input name="city" label={t`City`} />
                  <Input name="state" label={t`State / Province`} />
                  <Input name="postalCode" label={t`Postal Code`} />
                  <Country name="countryCode" />
                  <PhoneInput name="phone" label={t`Phone`} />
                  <PhoneInput name="fax" label={t`Fax`} />
                </div>
              </CardContent>
              <CardFooter>
                <Submit
                  isDisabled={fetcher.state !== "idle"}
                  isLoading={
                    fetcher.state !== "idle" &&
                    fetcher.formData?.get("intent") ===
                      "accountsPayableBillingAddress"
                  }
                >
                  <Trans>Save</Trans>
                </Submit>
              </CardFooter>
            </ValidatedForm>
          </Card>
        )}

        <PartNumbersCard
          party="supplier"
          value={companySettings.supplierPartNumberDisplay}
        />

        <SettingsSectionHeader>
          <Trans>Automatic Updates</Trans>
        </SettingsSectionHeader>

        <Card>
          <ValidatedForm
            method="post"
            validator={purchasePriceUpdateTimingValidator}
            defaultValues={{
              purchasePriceUpdateTiming:
                companySettings.purchasePriceUpdateTiming ??
                "Purchase Invoice Post"
            }}
            fetcher={fetcher}
          >
            <input
              type="hidden"
              name="intent"
              value="purchasePriceUpdateTiming"
            />
            <CardHeader>
              <CardTitle>
                <Trans>Automatic Cost Updates</Trans>
              </CardTitle>
              <CardDescription>
                <Trans>
                  Configure when purchased item costs should be updated from
                  supplier transactions.
                </Trans>
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex flex-col gap-8 max-w-[400px]">
                <Select
                  name="purchasePriceUpdateTiming"
                  label={t`Update costs on`}
                  options={purchasePriceUpdateTimingTypes.map((type) => ({
                    label: type,
                    value: type
                  }))}
                />
              </div>
            </CardContent>
            <CardFooter>
              <Submit
                isDisabled={fetcher.state !== "idle"}
                isLoading={
                  fetcher.state !== "idle" &&
                  fetcher.formData?.get("intent") ===
                    "purchasePriceUpdateTiming"
                }
              >
                <Trans>Save</Trans>
              </Submit>
            </CardFooter>
          </ValidatedForm>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>
              <Trans>Automatic Lead Time Updates</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>
                Update part lead times from posted purchase receipts.
              </Trans>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <SettingToggle
              label={t`Update lead times from receipts`}
              help={t`When on, a part's lead time is updated each time a purchase receipt is posted.`}
              checked={leadTimesOnReceiptEnabled}
              onCheckedChange={handleLeadTimesOnReceiptToggle}
              disabled={toggleFetcher.state !== "idle"}
            />
          </CardContent>
        </Card>
        <SettingsSectionHeader>
          <Trans>Suppliers</Trans>
        </SettingsSectionHeader>

        <Card>
          <CardHeader>
            <CardTitle>
              <Trans>Show Supplier IDs</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>
                Show a readable Supplier ID column on the supplier list,
                supplier forms, and dropdowns. Suppliers are still identified
                internally either way.
              </Trans>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <SettingToggle
              label={t`Show supplier IDs`}
              help={t`When on, each supplier's readable ID shows on lists, forms and dropdowns.`}
              checked={showSupplierReadableIdEnabled}
              onCheckedChange={handleShowSupplierReadableIdToggle}
              disabled={toggleFetcher.state !== "idle"}
            />
          </CardContent>
        </Card>

        <SettingsSectionHeader>
          <Trans>Notifications</Trans>
        </SettingsSectionHeader>

        <Card>
          <ValidatedForm
            method="post"
            validator={supplierQuoteNotificationValidator}
            defaultValues={{
              supplierQuoteNotificationGroup:
                companySettings.supplierQuoteNotificationGroup ?? []
            }}
            fetcher={fetcher}
          >
            <input
              type="hidden"
              name="intent"
              value="supplierQuoteNotification"
            />
            <CardHeader>
              <CardTitle>
                <Trans>Supplier Quote Notifications</Trans>
              </CardTitle>
              <CardDescription>
                <Trans>
                  Configure who should receive notifications when a supplier
                  submits a quote.
                </Trans>
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex flex-col gap-8 max-w-[400px]">
                <div className="flex flex-col gap-2">
                  <Label>
                    <Trans>Notifications</Trans>
                  </Label>
                  <Users
                    name="supplierQuoteNotificationGroup"
                    label={t`Who should receive notifications when a supplier quote is submitted?`}
                    type="employee"
                  />
                </div>
              </div>
            </CardContent>
            <CardFooter>
              <Submit
                isDisabled={fetcher.state !== "idle"}
                isLoading={
                  fetcher.state !== "idle" &&
                  fetcher.formData?.get("intent") ===
                    "supplierQuoteNotification"
                }
              >
                <Trans>Save</Trans>
              </Submit>
            </CardFooter>
          </ValidatedForm>
        </Card>
      </SettingsPage>
    </ScrollArea>
  );
}
