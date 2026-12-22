// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { Permissions } from "@carbon/database/access";
import { scrapAllowance } from "@carbon/database/precision";
import { InputControlled, useAutofillQuery, ValidatedForm } from "@carbon/form";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  cn,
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
  toastError,
  useDisclosure,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { LuDiamond, LuLayers } from "react-icons/lu";
import { useFetcher } from "react-router";
import type { z } from "zod";
import { ConfiguratorModal } from "~/components/Configurator/ConfiguratorForm";
import {
  Boolean,
  ChargeNumber,
  Combobox,
  Customer,
  CustomFormFields,
  DatePicker,
  Hidden,
  Input,
  Item,
  Location,
  NumberControlled,
  Select,
  SelectControlled,
  SequenceOrCustomId,
  Submit,
  useChargeNumbers
} from "~/components/Form";
import { itemTypeLabel } from "~/components/Form/itemTypeLabel";
import { usePermissions, useUser } from "~/hooks";
import { CONSTRUCTION_IN_PROGRESS_ENABLED } from "~/modules/accounting/accounting.models";
import type {
  ConfigurationParameter,
  ConfigurationParameterGroup
} from "~/modules/items/types";
import type { jobStatus } from "~/modules/production/production.models";
import {
  bulkJobValidator,
  deadlineRequiresDueDate,
  deadlineTypes,
  isJobLocked,
  jobValidator
} from "~/modules/production/production.models";
import type { ItemType, MethodItemType } from "~/modules/shared/types";
import { path } from "~/utils/path";
import { getDeadlineIcon } from "./Deadline";

type JobFormValues = z.infer<typeof jobValidator> & {
  description: string;
  status: (typeof jobStatus)[number];
  itemType: MethodItemType;
};

// Where the finished job goes. Only "inventory" is the default; the other two
// are Make to Asset and write fixedAssetClassId / fixedAssetId respectively.
type CompleteTo = "inventory" | "class" | "asset";

type JobFormProps = {
  initialValues: JobFormValues;
  /** Classes a job may complete to — a CIP class is never a target. */
  fixedAssetClasses?: { id: string; name: string }[];
  /** Assets still under construction that a job may sweep its cost onto. */
  underConstructionAssets?: {
    id: string;
    fixedAssetId: string;
    name: string;
  }[];
  /** "modal": one job (no Many Jobs tab) in a dialog, created through the
   *  New Job route, which opens the job; a refusal shows on its field. */
  type?: "card" | "modal";
  open?: boolean;
  onClose?: () => void;
  /** The item types the job may make; Part and Tool by default. */
  validItemTypes?: ItemType[];
  /** A draft or trial version of the item's method to build from: a trial job. */
  methodVersionId?: string;
};

const JobForm = ({
  initialValues,
  fixedAssetClasses = [],
  underConstructionAssets = [],
  type: formType = "card",
  open = true,
  onClose,
  validItemTypes = ["Part", "Tool"],
  methodVersionId
}: JobFormProps) => {
  const fetcher = useFetcher<{}>();
  const isModal = formType === "modal";
  const permissions = usePermissions();
  const { t, i18n } = useLingui();
  const { company } = useUser();
  const { carbon } = useCarbon();
  const [type, setType] = useState<MethodItemType>(
    initialValues.itemType ?? "Item"
  );
  const [deadlineType, setDeadlineType] = useState<string>(
    initialValues.deadlineType ?? ""
  );
  const [bulkDeadlineType, setBulkDeadlineType] = useState<string>(
    initialValues.deadlineType ?? ""
  );
  const showDueDate = deadlineRequiresDueDate(deadlineType);
  const showBulkDueDate = deadlineRequiresDueDate(bulkDeadlineType);

  const isLocked = isJobLocked(initialValues.status);
  const isDisabled = isLocked;

  const bulkInitialValues = {
    ...initialValues,
    totalQuantity: initialValues.quantity ?? 0,
    quantityPerJob: initialValues.quantity ?? 1,
    scrapQuantityPerJob: initialValues.scrapQuantity ?? 0,
    dueDateOfFirstJob: initialValues.dueDate ?? "",
    dueDateOfLastJob: initialValues.dueDate ?? "",
    locationId: initialValues.locationId ?? "",
    customerId: initialValues.customerId ?? "",
    modelUploadId: initialValues.modelUploadId ?? "",
    configuration: initialValues.configuration ?? {}
  };

  const [itemData, setItemData] = useState<{
    itemId: string;
    description: string;
    uom: string;
    quantity: number;
    quantityPerJob: number;
    scrapQuantity: number;
    scrapPercentage: number;
    modelUploadId: string | null;
  }>({
    itemId: initialValues.itemId ?? "",
    description: initialValues.description ?? "",
    quantity: initialValues.quantity ?? 0,
    quantityPerJob: initialValues.quantity ?? 1,
    scrapQuantity: initialValues.scrapQuantity ?? 0,
    scrapPercentage:
      (initialValues.quantity ?? 0) === 0
        ? 0
        : (initialValues.scrapQuantity ?? 0) / initialValues.quantity,
    uom: initialValues.unitOfMeasureCode ?? "",
    modelUploadId: initialValues.modelUploadId ?? null
  });

  const configurationDisclosure = useDisclosure();
  const [requiresConfiguration, setRequiresConfiguration] = useState(false);
  const [isConfigured, setIsConfigured] = useState(false);
  const [configurationParameters, setConfigurationParameters] = useState<{
    parameters: ConfigurationParameter[];
    groups: ConfigurationParameterGroup[];
  } | null>(null);
  const [configurationValues, setConfigurationValues] = useState<
    Record<string, any> | ""
  >("");

  const isCustomer = permissions.is("customer");
  const isEditing = initialValues.id !== undefined;

  // The completion target is chosen up front and frozen once the job is
  // released: the release gate has already vetted it, and materials may have
  // been issued against it.
  const [completeTo, setCompleteTo] = useState<CompleteTo>(
    initialValues.fixedAssetId
      ? "asset"
      : initialValues.fixedAssetClassId
        ? "class"
        : "inventory"
  );
  const [fixedAssetClassId, setFixedAssetClassId] = useState<string>(
    initialValues.fixedAssetClassId ?? ""
  );
  const [fixedAssetId, setFixedAssetId] = useState<string>(
    initialValues.fixedAssetId ?? ""
  );
  // The two Complete To selects are form fields the validator does not know,
  // so they are seeded here. Unseeded, each mounts with no value, and the
  // select's switch to controlled emits an empty change that reset a
  // preselected target (Build for Fleet, or a saved job) to Inventory.
  const formDefaults = {
    ...initialValues,
    completeTo,
    fixedAssetClassSelect: fixedAssetClassId
  };
  const canEditCompleteTo =
    initialValues.status === "Draft" || initialValues.status === "Planned";

  // Consume to project: on by default when the picked project is Expense or
  // Contract; never for a Statistical project (it has no account), and never
  // with a Make to Asset target.
  const chargeNumbers = useChargeNumbers();
  // Undefined until the user picks: a charge number passed in by the page is
  // looked up in the list.
  const [pickedTreatment, setPickedTreatment] = useState<
    string | null | undefined
  >(undefined);
  const chargeTreatment =
    pickedTreatment !== undefined
      ? pickedTreatment
      : (chargeNumbers.find((row) => row.projectId === initialValues.projectId)
          ?.costTreatment ?? null);
  const [consumeToProject, setConsumeToProject] = useState<boolean>(
    initialValues.consumeToProject ?? false
  );
  // A Capitalize charge number builds its asset under construction: the job
  // sweeps its cost onto that asset (job.fixedAssetId) and never consumes to
  // the project.
  const isCapitalCharge = chargeTreatment === "Capitalize";
  // Undefined until the user picks, as for the treatment above.
  const [pickedAssetLabel, setPickedAssetLabel] = useState<
    string | null | undefined
  >(undefined);
  const capitalAssetLabel =
    pickedAssetLabel !== undefined
      ? pickedAssetLabel
      : fixedAssetId
        ? (chargeNumbers.find((row) => row.targetFixedAssetId === fixedAssetId)
            ?.targetFixedAssetLabel ?? null)
        : null;
  const canConsumeToProject =
    completeTo === "inventory" &&
    chargeTreatment !== null &&
    chargeTreatment !== "Statistical" &&
    !isCapitalCharge;
  // Receive to project stock: only when the charge number's project keeps
  // its own stock. Undefined until the user picks, as for the treatment.
  const [pickedProjectStock, setPickedProjectStock] = useState<
    boolean | undefined
  >(undefined);
  const chargeProjectStock =
    pickedProjectStock !== undefined
      ? pickedProjectStock
      : (chargeNumbers.find((row) => row.projectId === initialValues.projectId)
          ?.projectStock ?? false);
  const [receiveToProjectStock, setReceiveToProjectStock] = useState<boolean>(
    initialValues.receiveToProjectStock ?? false
  );
  const canReceiveToProjectStock =
    completeTo === "inventory" && chargeProjectStock && !isCapitalCharge;

  const onTypeChange = (t: MethodItemType | "Item") => {
    setType(t as MethodItemType);
    setItemData({
      itemId: "",
      description: "",
      uom: "EA",
      quantity: 1,
      quantityPerJob: 1,
      scrapPercentage: 0,
      scrapQuantity: 0,
      modelUploadId: null
    });
  };

  // Picking an item fills its description, unit, model, lot size and scrap,
  // and loads its configuration parameters when it needs configuring.
  const itemAutofill = useAutofillQuery({
    key: ["job", itemData.itemId],
    // `Boolean` here is the form's checkbox component, not the global.
    enabled: !!(itemData.itemId && company.id),
    query: async () => {
      const [item, manufacturing] = await Promise.all([
        carbon
          .from("item")
          .select(
            "name, readableIdWithRevision, defaultMethodType, type, unitOfMeasureCode, modelUploadId"
          )
          .eq("id", itemData.itemId)
          .eq("companyId", company.id)
          .single(),
        carbon
          .from("itemReplenishment")
          .select("lotSize, leadTime, scrapPercentage, requiresConfiguration")
          .eq("itemId", itemData.itemId)
          .single()
      ]);
      if (item.error) throw item.error;

      const requiresConfiguration =
        manufacturing.data?.requiresConfiguration === true;
      if (!requiresConfiguration) {
        return {
          item: item.data,
          manufacturing: manufacturing.data,
          requiresConfiguration,
          configuration: null,
          configurationError: null
        };
      }

      const [parameters, groups] = await Promise.all([
        carbon
          .from("configurationParameter")
          .select("*")
          .eq("itemId", itemData.itemId)
          .eq("companyId", company.id),
        carbon
          .from("configurationParameterGroup")
          .select("*")
          .eq("itemId", itemData.itemId)
          .eq("companyId", company.id)
      ]);
      const configurationError = parameters.error ?? groups.error;
      return {
        item: item.data,
        manufacturing: manufacturing.data,
        requiresConfiguration,
        configuration: configurationError
          ? null
          : { parameters: parameters.data ?? [], groups: groups.data ?? [] },
        configurationError
      };
    },
    values: itemData,
    fields: ({ item, manufacturing }): Partial<typeof itemData> => {
      const lotSize = manufacturing?.lotSize ?? 0;
      const scrapPercentage = manufacturing?.scrapPercentage ?? 0;
      return {
        description: item.name ?? "",
        uom: item.unitOfMeasureCode ?? "EA",
        // A lot size of 0 keeps the quantity the person has.
        quantity: lotSize === 0 ? undefined : lotSize,
        quantityPerJob: lotSize === 0 ? undefined : lotSize,
        modelUploadId: item.modelUploadId ?? null,
        scrapPercentage,
        scrapQuantity: scrapAllowance(lotSize, scrapPercentage)
      };
    },
    onFill: (patch, answer) => {
      setItemData((d) => {
        const next = { ...d, ...patch };
        // Scrap quantity is quantity × scrap percentage. A new percentage
        // derives it from the line's quantity, which may be one typed during
        // the lookup. A scrap quantity typed by hand also changed the
        // percentage, so the patch leaves both alone.
        if (patch.scrapPercentage !== undefined) {
          next.scrapQuantity = scrapAllowance(
            next.quantity,
            next.scrapPercentage
          );
        }
        return next;
      });
      if (answer.item.type) setType(answer.item.type as MethodItemType);
      setRequiresConfiguration(answer.requiresConfiguration);
      if (answer.configurationError) {
        toastError(
          t`Failed to load configuration parameters`,
          answer.configurationError
        );
      } else {
        setConfigurationParameters(answer.configuration);
      }
    },
    fallback: {
      values: {
        description: "",
        uom: "EA",
        modelUploadId: null,
        scrapPercentage: 0,
        scrapQuantity: 0
      },
      onFill: (patch) => {
        setItemData((d) => ({ ...d, ...patch }));
        setRequiresConfiguration(false);
        setConfigurationParameters(null);
      }
    }
  });

  const onItemChange = (itemId: string) => {
    if (itemId) setItemData((d) => ({ ...d, itemId }));
  };

  const unit = itemData.uom;

  return (
    <>
      <Tabs defaultValue="job">
        <VStack className="w-full items-center relative">
          {!isEditing && !isModal && (
            <TabsList className="absolute top-6 right-4 z-50 max-md:static max-md:self-start max-md:mb-3">
              <TabsTrigger value="job">
                <LuDiamond className="mr-1" />
                Single Job
              </TabsTrigger>
              <TabsTrigger value="bulk">
                <LuLayers className="mr-1" />
                Many Jobs
              </TabsTrigger>
            </TabsList>
          )}

          <TabsContent value="job" className="w-full">
            <ModalCardProvider type={formType}>
              <ModalCard open={open} onClose={onClose}>
                <ModalCardContent size="xlarge">
                  <ValidatedForm
                    method="post"
                    action={isModal ? path.to.newJob : undefined}
                    fetcher={isModal ? fetcher : undefined}
                    data-testid={getTestId("form", "job")}
                    validator={jobValidator}
                    defaultValues={formDefaults}
                    isDisabled={isEditing && isLocked}
                  >
                    <ModalCardHeader>
                      {/* The page's h1 when the form is the page. */}
                      <ModalCardTitle
                        aria-level={isEditing || isModal ? undefined : 1}
                      >
                        {isEditing ? "Job" : "New Job"}
                      </ModalCardTitle>
                      {!isEditing && (
                        <ModalCardDescription>
                          A job is a set of work to be done to fulfill an order
                          or increase inventory
                        </ModalCardDescription>
                      )}
                    </ModalCardHeader>
                    <ModalCardBody>
                      <Hidden name="id" />
                      <Hidden
                        name="modelUploadId"
                        value={itemData.modelUploadId ?? undefined}
                      />
                      <Hidden name="unitOfMeasureCode" value={itemData.uom} />
                      {!isEditing && methodVersionId && (
                        <>
                          {/* Not a field of the job: the action reads it. */}
                          <input
                            type="hidden"
                            name="methodVersionId"
                            value={methodVersionId}
                          />
                          <Alert variant="warning" className="mb-4">
                            <AlertTitle>
                              <Trans>Trial job</Trans>
                            </AlertTitle>
                            <AlertDescription>
                              <Trans>
                                This job is made from an unreleased version of
                                the method, not the one in use. It is marked as
                                a trial on the shop floor.
                              </Trans>
                            </AlertDescription>
                          </Alert>
                        </>
                      )}
                      {!isEditing && requiresConfiguration && (
                        <Hidden
                          name="configuration"
                          value={JSON.stringify(configurationValues)}
                        />
                      )}
                      {/* Only the chosen target is submitted; the other is cleared
                      so the two never both land on the row. */}
                      <Hidden
                        name="fixedAssetClassId"
                        value={completeTo === "class" ? fixedAssetClassId : ""}
                      />
                      <Hidden
                        name="fixedAssetId"
                        value={completeTo === "asset" ? fixedAssetId : ""}
                      />
                      <VStack>
                        <div
                          className={cn(
                            "grid w-full gap-x-8 gap-y-4",
                            isEditing
                              ? "grid-cols-1 lg:grid-cols-3"
                              : "grid-cols-1 md:grid-cols-2"
                          )}
                        >
                          {isEditing ? (
                            <Input name="jobId" label={t`Job ID`} isReadOnly />
                          ) : (
                            <SequenceOrCustomId
                              name="jobId"
                              label={t`Job ID`}
                              table="job"
                            />
                          )}

                          <Item
                            autoFocus={!isEditing}
                            name="itemId"
                            label={i18n._(itemTypeLabel(type))}
                            type={type}
                            value={itemData.itemId}
                            locationId={initialValues.locationId ?? undefined}
                            validItemTypes={validItemTypes}
                            replenishmentSystem="Make"
                            isLoading={itemAutofill.isFetching}
                            onChange={(value) => {
                              onItemChange(value?.value as string);
                            }}
                            onTypeChange={onTypeChange}
                          />

                          {isEditing && (
                            <InputControlled
                              name="description"
                              label={t`Short Description`}
                              value={itemData.description}
                              isReadOnly
                            />
                          )}

                          <NumberControlled
                            name="quantity"
                            label={unit ? t`Quantity (${unit})` : t`Quantity`}
                            value={itemData.quantity}
                            onChange={(value) =>
                              setItemData((prev) => ({
                                ...prev,
                                quantity: value,
                                scrapQuantity: scrapAllowance(
                                  value,
                                  prev.scrapPercentage
                                )
                              }))
                            }
                            minValue={0}
                          />
                          <NumberControlled
                            name="scrapQuantity"
                            label={t`Estimated Scrap Quantity`}
                            termId="job-estimated-scrap-quantity"
                            value={itemData.scrapQuantity}
                            onChange={(value) =>
                              setItemData((prev) => ({
                                ...prev,
                                scrapQuantity: value,
                                scrapPercentage:
                                  prev.quantity > 0 ? value / prev.quantity : 1
                              }))
                            }
                            minValue={0}
                          />

                          <Location name="locationId" label={t`Location`} />

                          <SelectControlled
                            name="completeTo"
                            label={t`Complete To`}
                            value={completeTo}
                            onChange={(option) => {
                              const next =
                                (option?.value as CompleteTo | undefined) ??
                                "inventory";
                              setCompleteTo(next);
                              if (next !== "inventory")
                                setConsumeToProject(false);
                            }}
                            options={[
                              { value: "inventory", label: t`Inventory` },
                              { value: "class", label: t`Fixed Asset Class` },
                              // Hidden while construction in progress is; a
                              // saved job that already targets an asset still
                              // shows it.
                              ...(CONSTRUCTION_IN_PROGRESS_ENABLED ||
                              completeTo === "asset"
                                ? [
                                    {
                                      value: "asset",
                                      label: t`Asset Under Construction`
                                    }
                                  ]
                                : [])
                            ]}
                            isDisabled={!canEditCompleteTo || isCapitalCharge}
                          />

                          {completeTo === "class" && (
                            <SelectControlled
                              name="fixedAssetClassSelect"
                              label={t`Fixed Asset Class`}
                              value={fixedAssetClassId}
                              onChange={(option) =>
                                setFixedAssetClassId(option?.value ?? "")
                              }
                              options={fixedAssetClasses.map((assetClass) => ({
                                value: assetClass.id,
                                label: assetClass.name
                              }))}
                              isDisabled={!canEditCompleteTo}
                            />
                          )}

                          {completeTo === "asset" && isCapitalCharge && (
                            <div className="flex flex-col gap-1 text-sm">
                              <span className="text-muted-foreground">
                                <Trans>Asset Under Construction</Trans>
                              </span>
                              <span>
                                {capitalAssetLabel ??
                                  t`The capital project has no asset under construction yet`}
                              </span>
                            </div>
                          )}

                          {completeTo === "asset" && !isCapitalCharge && (
                            <Combobox
                              name="fixedAssetSelect"
                              label={t`Asset Under Construction`}
                              value={fixedAssetId}
                              onChange={(option) =>
                                setFixedAssetId(option?.value ?? "")
                              }
                              options={underConstructionAssets.map((asset) => ({
                                value: asset.id,
                                label: `${asset.fixedAssetId} — ${asset.name}`
                              }))}
                              isReadOnly={!canEditCompleteTo}
                            />
                          )}

                          <ChargeNumber
                            label={t`Charge Number`}
                            isOptional
                            isReadOnly={!canEditCompleteTo}
                            onChange={(row) => {
                              const treatment = row?.costTreatment ?? null;
                              setPickedTreatment(treatment);
                              setPickedProjectStock(row?.projectStock ?? false);
                              if (!row?.projectStock) {
                                setReceiveToProjectStock(false);
                              }
                              if (treatment === "Capitalize") {
                                setConsumeToProject(false);
                                setCompleteTo("asset");
                                setFixedAssetId(row?.targetFixedAssetId ?? "");
                                setPickedAssetLabel(
                                  row?.targetFixedAssetLabel ?? null
                                );
                                return;
                              }
                              if (isCapitalCharge) {
                                // Leaving a capital charge number frees the
                                // job to complete to inventory again.
                                setCompleteTo("inventory");
                                setFixedAssetId("");
                                setPickedAssetLabel(null);
                              }
                              setConsumeToProject(
                                (isCapitalCharge ||
                                  completeTo === "inventory") &&
                                  (treatment === "Expense" ||
                                    treatment === "Contract")
                              );
                            }}
                          />
                          <Select
                            name="deadlineType"
                            label={t`Deadline Type`}
                            termId="job-deadline-type"
                            onChange={(option) =>
                              setDeadlineType(option?.value ?? "")
                            }
                            options={deadlineTypes.map((d) => ({
                              value: d,
                              label: (
                                <div className="flex gap-1 items-center">
                                  {getDeadlineIcon(d)}
                                  <span>{d}</span>
                                </div>
                              )
                            }))}
                          />
                          {showDueDate && (
                            <DatePicker
                              name="dueDate"
                              label={t`Due Date`}
                              isDisabled={isCustomer}
                            />
                          )}

                          {/* The two switches share one row, whatever precedes them. */}
                          <div className="col-span-full grid grid-cols-1 gap-x-8 gap-y-4 md:grid-cols-2">
                            <Boolean
                              bordered
                              name="consumeToProject"
                              label={t`Consume to project`}
                              description={t`The job's cost goes to the project when it completes, instead of into stock`}
                              value={consumeToProject && canConsumeToProject}
                              onChange={(value) => {
                                setConsumeToProject(value);
                                if (value) setReceiveToProjectStock(false);
                              }}
                              isDisabled={
                                !canConsumeToProject || !canEditCompleteTo
                              }
                            />
                            {canReceiveToProjectStock && (
                              <Boolean
                                bordered
                                name="receiveToProjectStock"
                                label={t`Receive to project stock`}
                                description={t`The job's output enters the project's stock instead of unassigned stock`}
                                value={
                                  receiveToProjectStock && !consumeToProject
                                }
                                onChange={(value) => {
                                  setReceiveToProjectStock(value);
                                  if (value) setConsumeToProject(false);
                                }}
                                isDisabled={!canEditCompleteTo}
                              />
                            )}
                          </div>

                          {isEditing && (
                            <Customer
                              name="customerId"
                              label={t`Customer`}
                              isOptional
                            />
                          )}

                          <CustomFormFields table="job" />
                        </div>
                      </VStack>
                    </ModalCardBody>
                    <ModalCardFooter>
                      {!isEditing && requiresConfiguration && (
                        <Button
                          type="button"
                          variant={isConfigured ? "secondary" : "primary"}
                          onClick={() => {
                            configurationDisclosure.onOpen();
                          }}
                        >
                          Configure
                        </Button>
                      )}
                      <Submit
                        isDisabled={
                          (requiresConfiguration && !isConfigured) ||
                          isDisabled ||
                          (isEditing
                            ? !permissions.has(Permissions.Production.Jobs.Edit)
                            : !permissions.has(
                                Permissions.Production.Jobs.Create
                              ))
                        }
                      >
                        Save
                      </Submit>
                    </ModalCardFooter>
                  </ValidatedForm>
                </ModalCardContent>
              </ModalCard>
            </ModalCardProvider>
          </TabsContent>
          {!isEditing && !isModal && (
            <TabsContent value="bulk" className="w-full">
              <Card>
                <ValidatedForm
                  data-testid={getTestId("form", "job.bulk")}
                  method="post"
                  action={path.to.newBulkJob}
                  validator={bulkJobValidator}
                  defaultValues={bulkInitialValues}
                >
                  <CardHeader>
                    <CardTitle aria-level={1}>
                      <Trans>Bulk Jobs</Trans>
                    </CardTitle>
                    <CardDescription>
                      The bulk jobs form creates multiple jobs for the same item
                      across multiple due dates.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <Hidden name="id" />
                    <Hidden
                      name="modelUploadId"
                      value={itemData.modelUploadId ?? undefined}
                    />
                    <Hidden name="unitOfMeasureCode" value={itemData.uom} />
                    {!isEditing && requiresConfiguration && (
                      <Hidden
                        name="configuration"
                        value={JSON.stringify(configurationValues)}
                      />
                    )}
                    <VStack>
                      <div
                        className={cn(
                          "grid w-full gap-x-8 gap-y-4",
                          "grid-cols-1 md:grid-cols-2"
                        )}
                      >
                        <Item
                          name="itemId"
                          label={i18n._(itemTypeLabel(type))}
                          type={type}
                          value={itemData.itemId}
                          locationId={initialValues.locationId ?? undefined}
                          validItemTypes={["Part", "Tool"]}
                          isLoading={itemAutofill.isFetching}
                          onChange={(value) => {
                            onItemChange(value?.value as string);
                          }}
                          onTypeChange={onTypeChange}
                        />

                        <NumberControlled
                          name="totalQuantity"
                          label={t`Total Quantity`}
                          termId="job-bulk-total-quantity"
                          value={itemData.quantity}
                          onChange={(value) =>
                            setItemData((prev) => ({
                              ...prev,
                              quantity: value
                            }))
                          }
                          minValue={0}
                        />

                        <NumberControlled
                          name="quantityPerJob"
                          label={
                            unit
                              ? t`Quantity Per Job (${unit})`
                              : t`Quantity Per Job`
                          }
                          termId="job-bulk-quantity-per-job"
                          value={itemData.quantityPerJob}
                          onChange={(value) =>
                            setItemData((prev) => ({
                              ...prev,
                              quantityPerJob: value
                            }))
                          }
                          minValue={0}
                        />

                        <NumberControlled
                          name="scrapQuantityPerJob"
                          label={t`Scrap Quantity Per Job`}
                          termId="job-bulk-scrap-quantity-per-job"
                          value={itemData.scrapQuantity}
                          onChange={(value) =>
                            setItemData((prev) => ({
                              ...prev,
                              scrapQuantity: value
                            }))
                          }
                          minValue={0}
                        />

                        {showBulkDueDate && (
                          <>
                            <DatePicker
                              name="dueDateOfFirstJob"
                              label={t`Due Date of First Job`}
                              termId="job-bulk-due-date-first"
                              isDisabled={isCustomer}
                            />

                            <DatePicker
                              name="dueDateOfLastJob"
                              label={t`Due Date of Last Job`}
                              termId="job-bulk-due-date-last"
                              isDisabled={isCustomer}
                            />
                          </>
                        )}

                        <Location name="locationId" label={t`Location`} />
                        <Select
                          name="deadlineType"
                          label={t`Deadline Type`}
                          termId="job-deadline-type"
                          onChange={(option) =>
                            setBulkDeadlineType(option?.value ?? "")
                          }
                          options={deadlineTypes.map((d) => ({
                            value: d,
                            label: (
                              <div className="flex gap-1 items-center">
                                {getDeadlineIcon(d)}
                                <span>{d}</span>
                              </div>
                            )
                          }))}
                        />

                        <CustomFormFields table="job" />
                      </div>
                    </VStack>
                  </CardContent>
                  <CardFooter>
                    {!isEditing && requiresConfiguration && (
                      <Button
                        type="button"
                        variant={isConfigured ? "secondary" : "primary"}
                        onClick={() => {
                          configurationDisclosure.onOpen();
                        }}
                      >
                        Configure
                      </Button>
                    )}
                    <Submit
                      isDisabled={
                        (requiresConfiguration && !isConfigured) ||
                        isDisabled ||
                        !permissions.has(Permissions.Production.Jobs.Create)
                      }
                      withBlocker={false}
                    >
                      Save
                    </Submit>
                  </CardFooter>
                </ValidatedForm>
              </Card>
            </TabsContent>
          )}
        </VStack>
      </Tabs>

      {requiresConfiguration && configurationParameters && (
        <ConfiguratorModal
          open={configurationDisclosure.isOpen}
          initialValues={configurationValues || {}}
          groups={configurationParameters.groups ?? []}
          parameters={configurationParameters.parameters ?? []}
          onClose={configurationDisclosure.onClose}
          onSubmit={(config: Record<string, any>) => {
            setConfigurationValues(config);
            setIsConfigured(true);
            configurationDisclosure.onClose();
          }}
        />
      )}
    </>
  );
};

export default JobForm;
