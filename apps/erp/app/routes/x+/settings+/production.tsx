// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import {
  Hidden,
  Submit,
  useControlField,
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
  ChoiceSelect,
  HStack,
  Label,
  LabelWithHelp,
  ScrollArea,
  Separator,
  Switch,
  toast,
  VStack
} from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback } from "react";
import { LuFactory, LuMapPin, LuSend, LuTicket } from "react-icons/lu";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { z } from "zod";
import { Users } from "~/components/Form";
import { SettingsPage, SettingsPageHeading } from "~/components/SettingsPage";
import { SettingToggle } from "~/components/SettingToggle";
import {
  asStepOrderPolicy,
  jobCompletedValidator,
  type SerialNumberTiming,
  serialNumberTimingValidator,
  settingsToggle,
  stepOrderPolicyValidator
} from "~/modules/settings/settings.models";
import type { updateProductionSettings } from "~/modules/settings/settings.server";
import { useSerialNumberTimingLabels } from "~/modules/settings/ui/SerialNumbers/useSerialNumberTimingLabels";
import { ShopFloorSettings } from "~/modules/settings/ui/ShopFloor/ShopFloorSettings";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";

export const handle: Handle = {
  breadcrumb: msg`Production`,
  to: path.to.productionSettings
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId, api } = await authorize(
    request,
    Permissions.Settings.Production.View
  );

  const [companySettings, locations, pauseReasons] = await Promise.all([
    api.settings.getCompanySettings({}),
    client
      .from("location")
      .select("id, name, requiresStaffing")
      .eq("companyId", companyId)
      .order("name"),
    client.from("pauseReason").select("id").eq("companyId", companyId).limit(1)
  ]);

  if (!companySettings.data)
    throw redirect(
      path.to.settings,
      await flash(
        request,
        error(companySettings.error, "Failed to get company settings")
      )
    );
  return {
    companySettings: companySettings.data,
    locations: locations.data ?? [],
    hasPauseReasons: (pauseReasons.data?.length ?? 0) > 0
  };
}

const idleTimeoutChoices = ["off", "5", "10", "15", "30", "60"] as const;
type IdleTimeoutChoice = (typeof idleTimeoutChoices)[number];

// One form per card, told apart by its intent: each becomes the fields of
// `settings.production.update` it saves.
const productionSettingsForm = z.discriminatedUnion("intent", [
  jobCompletedValidator
    .extend({ intent: z.literal("jobCompleted") })
    .transform((form) => ({
      inventoryJobCompletedNotificationGroup:
        form.inventoryJobCompletedNotificationGroup ?? [],
      salesJobCompletedNotificationGroup:
        form.salesJobCompletedNotificationGroup ?? []
    })),
  settingsToggle("operationTimer", "autoStartOperationTimer"),
  z
    .object({
      intent: z.literal("operationIdleTimeout"),
      minutes: z.enum(idleTimeoutChoices)
    })
    .transform(({ minutes }) => ({
      operationIdleTimeoutMinutes: minutes === "off" ? null : Number(minutes)
    })),
  settingsToggle("jobTravelerMaterials", "includeMaterialsOnTraveler"),
  settingsToggle("jobTravelerOperations", "includeOperationsOnTraveler"),
  settingsToggle(
    "autoSelectMaterialWithoutPickingListToggle",
    "autoSelectMaterialWithoutPickingList"
  ),
  settingsToggle("travelerLabelsToggle", "travelerLabels"),
  settingsToggle(
    "requireTrackedMaterialsIssuedToggle",
    "requireTrackedMaterialsIssued"
  ),
  settingsToggle(
    "proportionalJobReceiptCostToggle",
    "proportionalJobReceiptCost"
  ),
  settingsToggle("requireNextJobToggle", "requireNextJob"),
  stepOrderPolicyValidator.extend({ intent: z.literal("stepOrderPolicy") }),
  settingsToggle("requirePauseReasonToggle", "requirePauseReason"),
  settingsToggle("autoPickingListOnReleaseToggle", "autoPickingListOnRelease"),
  settingsToggle("pickMadePartsOnReleaseToggle", "pickMadePartsOnRelease"),
  serialNumberTimingValidator.extend({
    intent: z.literal("serialNumberTiming")
  }),
  z
    .object({
      intent: z.literal("locationRequiresStaffing"),
      locationId: z.string().min(1, { message: "Missing location" }),
      enabled: z.string().optional()
    })
    .transform(({ locationId, enabled }) => ({
      locationStaffing: { locationId, requiresStaffing: enabled === "true" }
    }))
]);

type ProductionSettingsSaved = z.output<typeof updateProductionSettings.input>;

export async function action(args: ActionFunctionArgs) {
  const input = await validator(productionSettingsForm).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  return api.settings.updateProductionSettings(input.data);
}

export default function ProductionSettingsRoute() {
  const { t } = useLingui();
  const { companySettings, locations, hasPauseReasons } =
    useLoaderData<typeof loader>();
  const fetcher = useAction<typeof action>({
    onSuccess: ({ data }) => {
      if (data) toast.success(productionSettingsMessage(data));
    }
  });
  const notificationsFetcher = useAction<typeof action>({
    onSuccess: () => toast.success(t`Job notification settings updated`)
  });
  const staffingFetcher = useAction<typeof action>({
    onSuccess: ({ data }) => {
      if (data) toast.success(productionSettingsMessage(data));
    }
  });

  function productionSettingsMessage(data: ProductionSettingsSaved) {
    if (data.autoStartOperationTimer !== undefined) {
      return data.autoStartOperationTimer
        ? t`Operation timer auto-start enabled`
        : t`Operation timer auto-start disabled`;
    }
    if (data.operationIdleTimeoutMinutes !== undefined) {
      return data.operationIdleTimeoutMinutes
        ? t`Idle check enabled`
        : t`Idle check disabled`;
    }
    if (data.includeMaterialsOnTraveler !== undefined) {
      return data.includeMaterialsOnTraveler
        ? t`Traveler materials enabled`
        : t`Traveler materials disabled`;
    }
    if (data.includeOperationsOnTraveler !== undefined) {
      return data.includeOperationsOnTraveler
        ? t`Traveler operations enabled`
        : t`Traveler operations disabled`;
    }
    if (data.autoSelectMaterialWithoutPickingList !== undefined) {
      return data.autoSelectMaterialWithoutPickingList
        ? t`Material pre-selection enabled`
        : t`Material pre-selection disabled`;
    }
    if (data.autoPickingListOnRelease !== undefined) {
      return data.autoPickingListOnRelease
        ? t`Picking lists on release enabled`
        : t`Picking lists on release disabled`;
    }
    if (data.pickMadePartsOnRelease !== undefined) {
      return data.pickMadePartsOnRelease
        ? t`Made parts are picked from stock`
        : t`Made parts are left off picking lists`;
    }
    if (data.travelerLabels !== undefined) {
      return data.travelerLabels
        ? t`Traveler labels enabled`
        : t`Traveler labels disabled`;
    }
    if (data.requireTrackedMaterialsIssued !== undefined) {
      return data.requireTrackedMaterialsIssued
        ? t`Required tracked parts enabled`
        : t`Required tracked parts disabled`;
    }
    if (data.serialNumberTiming !== undefined) {
      if (data.serialNumberTiming === "production") {
        return t`Serial numbers are drawn when a unit is produced`;
      }
      return data.serialNumberTiming === "jobRelease"
        ? t`Serial numbers are drawn when the job is released`
        : t`Serial numbers are drawn when the job is created`;
    }
    if (data.locationStaffing) {
      return data.locationStaffing.requiresStaffing
        ? t`Staffing requirement enabled`
        : t`Staffing requirement disabled`;
    }
    if (data.requireNextJob !== undefined) {
      return data.requireNextJob
        ? t`Workers must take the next job`
        : t`Workers may pick any job`;
    }
    if (data.stepOrderPolicy !== undefined) {
      if (data.stepOrderPolicy === "Block") return t`Steps must start in order`;
      return data.stepOrderPolicy === "Warn"
        ? t`Starting out of order asks for a confirmation`
        : t`Steps can start in any order`;
    }
    if (data.requirePauseReason !== undefined) {
      return data.requirePauseReason
        ? t`Pausing asks for a reason`
        : t`Pausing needs no reason`;
    }
    return t`Production settings updated`;
  }

  const isToggling = fetcher.state !== "idle";

  const includeMaterialsOnTraveler =
    (companySettings as { includeMaterialsOnTraveler?: boolean | null })
      .includeMaterialsOnTraveler ?? false;
  const includeOperationsOnTraveler =
    (companySettings as { includeOperationsOnTraveler?: boolean | null })
      .includeOperationsOnTraveler ?? true;
  const autoStartOperationTimer =
    companySettings.autoStartOperationTimer ?? false;
  const idleTimeout: IdleTimeoutChoice =
    idleTimeoutChoices.find(
      (c) => c === String(companySettings.operationIdleTimeoutMinutes)
    ) ?? "off";
  const autoSelectMaterialWithoutPickingList =
    companySettings.autoSelectMaterialWithoutPickingList ?? false;
  const travelerLabels = companySettings.travelerLabels ?? false;
  const requireTrackedMaterialsIssued =
    companySettings.requireTrackedMaterialsIssued ?? false;
  const autoPickingListOnRelease =
    companySettings.autoPickingListOnRelease ?? false;
  const pickMadePartsOnRelease =
    companySettings.pickMadePartsOnRelease ?? false;
  const requireNextJob = companySettings.requireNextJob ?? false;
  const stepOrderPolicy = asStepOrderPolicy(companySettings.stepOrderPolicy);
  const requirePauseReason = companySettings.requirePauseReason ?? false;

  const handleTravelerMaterialsToggle = useCallback(
    (checked: boolean) => {
      fetcher.submit(
        { intent: "jobTravelerMaterials", enabled: String(checked) },
        { method: "POST" }
      );
    },
    [fetcher]
  );

  const handleTravelerOperationsToggle = useCallback(
    (checked: boolean) => {
      fetcher.submit(
        { intent: "jobTravelerOperations", enabled: String(checked) },
        { method: "POST" }
      );
    },
    [fetcher]
  );

  const handleOperationTimerToggle = useCallback(
    (checked: boolean) => {
      fetcher.submit(
        { intent: "operationTimer", enabled: String(checked) },
        { method: "POST" }
      );
    },
    [fetcher]
  );

  const handleIdleTimeoutChange = useCallback(
    (minutes: IdleTimeoutChoice) => {
      fetcher.submit(
        { intent: "operationIdleTimeout", minutes },
        { method: "POST" }
      );
    },
    [fetcher]
  );

  const handleAutoSelectMaterialToggle = useCallback(
    (checked: boolean) => {
      fetcher.submit(
        {
          intent: "autoSelectMaterialWithoutPickingListToggle",
          enabled: String(checked)
        },
        { method: "POST" }
      );
    },
    [fetcher]
  );

  const handleTravelerLabelsToggle = useCallback(
    (checked: boolean) => {
      fetcher.submit(
        { intent: "travelerLabelsToggle", enabled: String(checked) },
        { method: "POST" }
      );
    },
    [fetcher]
  );

  const handleRequireTrackedMaterialsIssuedToggle = useCallback(
    (checked: boolean) => {
      fetcher.submit(
        {
          intent: "requireTrackedMaterialsIssuedToggle",
          enabled: String(checked)
        },
        { method: "POST" }
      );
    },
    [fetcher]
  );

  const handleProportionalJobReceiptCostToggle = useCallback(
    (checked: boolean) => {
      fetcher.submit(
        {
          intent: "proportionalJobReceiptCostToggle",
          enabled: String(checked)
        },
        { method: "POST" }
      );
    },
    [fetcher]
  );

  const handleAutoPickingListOnReleaseToggle = useCallback(
    (checked: boolean) => {
      fetcher.submit(
        { intent: "autoPickingListOnReleaseToggle", enabled: String(checked) },
        { method: "POST" }
      );
    },
    [fetcher]
  );

  const handlePickMadePartsOnReleaseToggle = useCallback(
    (checked: boolean) => {
      fetcher.submit(
        { intent: "pickMadePartsOnReleaseToggle", enabled: String(checked) },
        { method: "POST" }
      );
    },
    [fetcher]
  );

  const handleStaffingToggle = useCallback(
    (locationId: string, checked: boolean) => {
      staffingFetcher.submit(
        {
          intent: "locationRequiresStaffing",
          locationId,
          enabled: String(checked)
        },
        { method: "POST" }
      );
    },
    [staffingFetcher]
  );

  return (
    <ScrollArea className="w-full h-[calc(100dvh-var(--topbar-height)-var(--content-inset))]">
      <SettingsPage className="gap-4">
        <SettingsPageHeading>
          <Trans>Production</Trans>
        </SettingsPageHeading>

        <Card>
          <CardHeader>
            <CardTitle>
              <Trans>Job Traveler</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>Choose what appears on the printed job traveler.</Trans>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <VStack spacing={4}>
              <SettingToggle
                label={t`Include operations`}
                help={t`When on, the traveler lists each operation with its expected times and scan barcodes.`}
                checked={includeOperationsOnTraveler}
                onCheckedChange={handleTravelerOperationsToggle}
                disabled={isToggling}
              />

              <Separator />

              <SettingToggle
                label={t`Include materials`}
                help={t`When on, the traveler lists each material from the bill of materials with its quantity.`}
                checked={includeMaterialsOnTraveler}
                onCheckedChange={handleTravelerMaterialsToggle}
                disabled={isToggling}
              />
            </VStack>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <Trans>Shop Floor</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>
                Control how operators pick material and track time on the shop
                floor.
              </Trans>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <VStack spacing={4}>
              <SettingToggle
                label={t`Start the timer automatically`}
                help={t`When on, an operation's timer starts the first time an operator opens it on a console terminal. When off, operators start it themselves.`}
                checked={autoStartOperationTimer}
                onCheckedChange={handleOperationTimerToggle}
                disabled={isToggling}
              />

              <Separator />

              <HStack className="justify-between items-center w-full gap-4">
                <span className="font-medium">
                  <LabelWithHelp
                    termId={undefined}
                    text={t`If the shop floor app sits unused while a timer runs, it asks if the operator is still working. With no answer in a minute, the time stops at their last input.`}
                    variant="inline"
                  >
                    <Trans>Stop idle timers</Trans>
                  </LabelWithHelp>
                </span>
                <IdleTimeoutSelect
                  value={idleTimeout}
                  onChange={handleIdleTimeoutChange}
                  disabled={isToggling}
                />
              </HStack>

              <Separator />

              <SettingToggle
                label={t`Pre-select material`}
                help={t`When on, tracked material is chosen for the operator in pick order, even without a picking list. When off, operators pick it from the Scan tab.`}
                checked={autoSelectMaterialWithoutPickingList}
                onCheckedChange={handleAutoSelectMaterialToggle}
                disabled={isToggling}
              />

              <ShopFloorSettings
                requireNextJob={requireNextJob}
                stepOrderPolicy={stepOrderPolicy}
                requirePauseReason={requirePauseReason}
                hasPauseReasons={hasPauseReasons}
                disabled={isToggling}
                submit={fetcher.submit}
              />
            </VStack>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <Trans>Line Flow</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>
                Control how parts and labels move from the pick to the finished
                unit.
              </Trans>
            </CardDescription>
          </CardHeader>
          <CardContent>
            <VStack spacing={4}>
              <SettingToggle
                label={t`Create a picking list on release`}
                help={t`When on, each released job gets one picking list. Its parts go to the lineside storage of each work center that uses them.`}
                checked={autoPickingListOnRelease}
                onCheckedChange={handleAutoPickingListOnReleaseToggle}
                disabled={isToggling}
              />

              <Separator />

              <SettingToggle
                label={t`Pick made parts from stock`}
                help={t`When on, sub-assemblies and other made parts are added to the picking list. Turn this on if you keep them on the shelf.`}
                checked={pickMadePartsOnRelease}
                onCheckedChange={handlePickMadePartsOnReleaseToggle}
                disabled={isToggling}
              />

              <Separator />

              <SettingToggle
                label={t`Print travelers at the pick`}
                help={t`When on, starting a picking list prints one traveler per unit. When off, labels print when the job's first operation is completed.`}
                checked={travelerLabels}
                onCheckedChange={handleTravelerLabelsToggle}
                disabled={isToggling}
              />

              <Separator />

              <SettingToggle
                label={t`Require tracked parts before completion`}
                help={t`When on, an operation can't be completed until every serial and batch part on it is issued. When off, operators see a warning but can still complete.`}
                checked={requireTrackedMaterialsIssued}
                onCheckedChange={handleRequireTrackedMaterialsIssuedToggle}
                disabled={isToggling}
              />

              <Separator />

              <SettingToggle
                label={t`Allocate job costs proportionally`}
                help={t`On an open job, Receive finished units moves a share of current WIP to inventory. For example, receiving 3 of 4 remaining units moves 75%. When off, each receipt moves all current WIP.`}
                checked={companySettings.proportionalJobReceiptCost}
                onCheckedChange={handleProportionalJobReceiptCostToggle}
                disabled={isToggling}
              />
            </VStack>
          </CardContent>
        </Card>

        <Card>
          <ValidatedForm
            method="post"
            validator={serialNumberTimingValidator}
            defaultValues={{
              serialNumberTiming:
                (companySettings.serialNumberTiming as
                  | SerialNumberTiming
                  | null
                  | undefined) ?? "jobCreation"
            }}
            fetcher={fetcher}
          >
            <CardHeader>
              <CardTitle>
                <Trans>Serial Numbers</Trans>
              </CardTitle>
              <CardDescription>
                <Trans>
                  Decide when a produced unit draws its number from the item's
                  serial sequence. Items without a sequence are unaffected.
                </Trans>{" "}
                <Trans>
                  An item's serial number sequence can override this choice.
                </Trans>
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Hidden name="intent" value="serialNumberTiming" />
              <div className="flex flex-col gap-3 max-w-[640px]">
                <SerialNumberTimingChoice />
              </div>
            </CardContent>
            <CardFooter>
              <Submit>
                <Trans>Save</Trans>
              </Submit>
            </CardFooter>
          </ValidatedForm>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <Trans>Scheduling</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>
                Require an assigned operator before the scheduler places work at
                a location. When on, unstaffed work centers get no work and an
                operation with no manned coverage shows as unschedulable.
                Lights-out (24×7) work centers are exempt.
              </Trans>
            </CardDescription>
          </CardHeader>
          <CardContent>
            {locations.length > 0 ? (
              <div className="flex flex-col">
                {locations.map((location) => (
                  <HStack
                    key={location.id}
                    className="justify-between items-center w-full py-2.5 border-t border-border/50 first:border-t-0"
                  >
                    <HStack spacing={2}>
                      <div className="size-7 bg-muted rounded-lg flex items-center justify-center shrink-0">
                        <LuMapPin className="size-4 text-muted-foreground" />
                      </div>
                      <span className="text-sm font-medium">
                        {location.name}
                      </span>
                    </HStack>
                    <Switch
                      checked={location.requiresStaffing ?? false}
                      aria-label={t`Require staffing at ${location.name}`}
                      onCheckedChange={(checked) =>
                        handleStaffingToggle(location.id, checked)
                      }
                      disabled={staffingFetcher.state !== "idle"}
                    />
                  </HStack>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                <Trans>No locations found.</Trans>
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <ValidatedForm
            method="post"
            validator={jobCompletedValidator}
            defaultValues={{
              inventoryJobCompletedNotificationGroup:
                companySettings.inventoryJobCompletedNotificationGroup ?? [],
              salesJobCompletedNotificationGroup:
                companySettings.salesJobCompletedNotificationGroup ?? []
            }}
            fetcher={notificationsFetcher}
          >
            <input type="hidden" name="intent" value="jobCompleted" />
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Trans>Notifications</Trans>
              </CardTitle>
              <CardDescription>
                <Trans>
                  Configure notifications for when jobs are completed.
                </Trans>
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex flex-col gap-8 max-w-[400px]">
                <div className="flex flex-col gap-2">
                  <Label>
                    <Trans>Inventory Job Notifications</Trans>
                  </Label>
                  <Users
                    name="inventoryJobCompletedNotificationGroup"
                    label={t`Who should receive notifications when an inventory job is completed?`}
                    type="employee"
                  />
                </div>
                <div className="flex flex-col gap-2">
                  <Label>
                    <Trans>Sales Job Notifications</Trans>
                  </Label>
                  <Users
                    name="salesJobCompletedNotificationGroup"
                    label={t`Who should receive notifications when a sales job is completed?`}
                    type="employee"
                  />
                </div>
              </div>
            </CardContent>
            <CardFooter>
              <Submit
                isDisabled={notificationsFetcher.state !== "idle"}
                isLoading={notificationsFetcher.state !== "idle"}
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

function IdleTimeoutSelect({
  value,
  onChange,
  disabled
}: {
  value: IdleTimeoutChoice;
  onChange: (value: IdleTimeoutChoice) => void;
  disabled: boolean;
}) {
  const { t } = useLingui();
  return (
    <ChoiceSelect<IdleTimeoutChoice>
      aria-label={t`Ask whether the operator is still working after`}
      value={value}
      onChange={onChange}
      disabled={disabled}
      options={[
        { value: "off", title: t`Off` },
        { value: "5", title: t`After 5 minutes` },
        { value: "10", title: t`After 10 minutes` },
        { value: "15", title: t`After 15 minutes` },
        { value: "30", title: t`After 30 minutes` },
        { value: "60", title: t`After 1 hour` }
      ]}
    />
  );
}

// ChoiceSelect for when a produced unit draws its serial number. Mirrors the
// timing choices in Settings → Inventory: a compact trigger plus a hidden input
// so the value posts with the surrounding ValidatedForm.
function SerialNumberTimingChoice() {
  const { t } = useLingui();
  const labels = useSerialNumberTimingLabels();
  const [value, setValue] =
    useControlField<SerialNumberTiming>("serialNumberTiming");
  const current: SerialNumberTiming = value ?? "jobCreation";
  return (
    <>
      <ChoiceSelect<SerialNumberTiming>
        aria-label={t`When serial numbers are assigned`}
        value={current}
        onChange={setValue}
        options={[
          {
            value: "jobCreation",
            title: labels.jobCreation,
            description: t`The job's own units are numbered when it is created, so serials can be printed before work starts. A Make to Order subassembly's units are numbered the first time they are worked on.`,
            icon: <LuTicket />
          },
          {
            value: "jobRelease",
            title: labels.jobRelease,
            description: t`The job's own units are numbered when it goes to the shop floor, so travelers can still be printed and jobs cancelled before release burn none. A Make to Order subassembly's units are numbered the first time they are worked on.`,
            icon: <LuSend />
          },
          {
            value: "production",
            title: labels.production,
            description: t`A unit draws its number the first time it is worked on, scrapped or received, so cancelled jobs burn none.`,
            icon: <LuFactory />
          }
        ]}
      />
      <input type="hidden" name="serialNumberTiming" value={current} />
    </>
  );
}
