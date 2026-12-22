// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ITEM_TYPE_PAGES } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import {
  Card,
  CardAction,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
  Combobox,
  HStack,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { z } from "zod";
import {
  Boolean,
  CustomFormFields,
  DeliveryDateControl,
  Employee,
  FormSection,
  Hidden,
  Number,
  Select as SelectForm,
  Submit
} from "~/components/Form";
import { usePermissions } from "~/hooks";
import {
  itemPlanningValidator,
  itemReorderingPolicies
} from "~/modules/items/items.models";
import type { ListItem } from "~/types";
import { path } from "~/utils/path";
import { ItemReorderPolicy } from "./ItemReorderPolicy";

type ItemPlanningFormProps = {
  // the DB row carries responsibleEmployee / planningHorizonDays /
  // planningTimeFenceDays / deliveryDateControl as nullable; the validator
  // treats them as optional — accept both
  initialValues: Omit<
    z.infer<typeof itemPlanningValidator>,
    | "responsibleEmployee"
    | "planningHorizonDays"
    | "planningTimeFenceDays"
    | "deliveryDateControl"
  > & {
    responsibleEmployee?: string | null;
    planningHorizonDays?: number | null;
    planningTimeFenceDays?: number | null;
    deliveryDateControl?:
      | z.infer<typeof itemPlanningValidator>["deliveryDateControl"]
      | null;
  };
  // the location's planning time fence, which an empty item value inherits;
  // undefined when it could not be read
  locationTimeFenceDays?: number;
  locations: ListItem[];
  type: "Part" | "Material" | "Tool" | "Consumable";
};

const ItemPlanningForm = ({
  initialValues,
  locationTimeFenceDays,
  locations,
  type
}: ItemPlanningFormProps) => {
  const permissions = usePermissions();
  const { t } = useLingui();

  const locationOptions = locations.map((location) => ({
    label: location.name,
    value: location.id
  }));

  const [policy, setPolicy] = useState(initialValues.reorderingPolicy);
  // A Select shows its placeholder only for an empty value, not null. An
  // empty override means "inherit" (the location's fence, the company's
  // horizon); a null default renders as 0 in a number field and saves 0,
  // which overrides the default with "none".
  const defaultValues: ItemPlanningFormProps["initialValues"] = {
    ...initialValues,
    planningHorizonDays: initialValues.planningHorizonDays ?? undefined,
    planningTimeFenceDays: initialValues.planningTimeFenceDays ?? undefined,
    responsibleEmployee: initialValues.responsibleEmployee ?? undefined,
    deliveryDateControl: initialValues.deliveryDateControl ?? undefined
  };

  return (
    <Card>
      <ValidatedForm
        data-testid={getTestId("form", "part.planning")}
        method="post"
        validator={itemPlanningValidator}
        defaultValues={defaultValues}
      >
        <HStack className="w-full justify-between items-start max-md:items-center">
          <CardHeader>
            <CardTitle>
              <Trans>Planning</Trans>
            </CardTitle>
          </CardHeader>
          <CardAction>
            <Combobox
              aria-label={t`Location`}
              size="sm"
              value={initialValues.locationId}
              options={locationOptions}
              onChange={(selected) => {
                // hard refresh because initialValues update has no effect otherwise
                window.location.href = window.location.href = getLocationPath(
                  initialValues.itemId,
                  selected,
                  type
                );
              }}
            />
          </CardAction>
        </HStack>
        <CardContent>
          <Hidden name="itemId" />
          <Hidden name="locationId" />
          <VStack spacing={4}>
            <FormSection title={t`Reordering`}>
              <SelectForm
                name="reorderingPolicy"
                label={t`Reordering Policy`}
                termId="reordering-policy"
                options={itemReorderingPolicies.map((policy) => ({
                  label: <ItemReorderPolicy reorderingPolicy={policy} />,
                  value: policy
                }))}
                onChange={(selected) => {
                  // @ts-expect-error
                  setPolicy(selected?.value || "Manual Reorder");
                }}
              />
              {policy === "Maximum Quantity" && (
                <>
                  <Number
                    name="reorderPoint"
                    label={t`Reorder Point`}
                    termId="reorder-point"
                    minValue={0}
                  />
                  <Number
                    name="maximumInventoryQuantity"
                    label={t`Maximum Inventory Quantity`}
                    termId="item-max-inventory-quantity"
                    minValue={0}
                  />
                </>
              )}

              {policy === "Demand-Based Reorder" && (
                <>
                  <Number
                    name="demandAccumulationPeriod"
                    label={t`Accumulation Period (Weeks)`}
                    termId="item-accumulation-period-weeks"
                    minValue={0}
                  />
                  <Number
                    name="demandAccumulationSafetyStock"
                    label={t`Safety Stock`}
                    termId="item-safety-stock"
                    minValue={0}
                  />
                </>
              )}
              {policy === "Fixed Reorder Quantity" && (
                <>
                  <Number
                    name="reorderPoint"
                    label={t`Reorder Point`}
                    termId="reorder-point"
                    minValue={0}
                  />
                  <Number
                    name="reorderQuantity"
                    label={t`Reorder Quantity`}
                    termId="item-reorder-quantity"
                    minValue={0}
                  />
                </>
              )}
              {policy !== "Fixed Reorder Quantity" && (
                <>
                  <Number
                    name="orderMultiple"
                    label={t`Order Multiple`}
                    termId="item-planning-order-multiple"
                    minValue={0}
                  />
                  <Number
                    name="minimumOrderQuantity"
                    label={t`Minimum Order Quantity`}
                    termId="item-planning-moq"
                    minValue={0}
                  />
                  <Number
                    name="maximumOrderQuantity"
                    label={t`Maximum Order Quantity`}
                    termId="item-planning-max-order-quantity"
                    minValue={0}
                  />
                </>
              )}
              {/* <Boolean name="critical" label={t`Critical`} /> */}
            </FormSection>

            <FormSection title={t`Planning and Sales`}>
              <Number
                name="planningHorizonDays"
                label={t`Planning Horizon (Days)`}
                termId="item-planning-horizon"
                minValue={0}
              />

              <Number
                name="planningTimeFenceDays"
                label={t`Planning time fence (days)`}
                termId="item-planning-time-fence"
                minValue={0}
                placeholder={
                  locationTimeFenceDays === undefined
                    ? t`Location default`
                    : locationTimeFenceDays === 0
                      ? t`Location default: no fence`
                      : t`Location default: ${plural(locationTimeFenceDays, {
                          one: "# day",
                          other: "# days"
                        })}`
                }
              />

              <DeliveryDateControl
                name="deliveryDateControl"
                label={t`Delivery Date Check`}
                placeholder={t`Company default`}
                helperText={t`Leave empty to use the check in Settings → Sales.`}
              />

              <SelectForm
                name="autoCreateJobs"
                label={t`Auto-create jobs`}
                helperText={t`Jobs MRP makes for this item here from its suggestions. Create and release also releases them to the floor.`}
                options={[
                  { label: t`Off`, value: "Off" },
                  { label: t`Create`, value: "Create" },
                  { label: t`Create and release`, value: "Create and release" }
                ]}
              />

              <Employee
                name="responsibleEmployee"
                label={t`Responsible Employee`}
                type="assignee"
              />

              <div className="col-span-3 max-md:col-span-full">
                <Boolean
                  bordered
                  name="allowCommonSupplyForProjects"
                  label={t`Unassigned stock for projects`}
                  description={t`Let projects with project stock use spare unassigned stock of this item at this location`}
                />
              </div>

              <CustomFormFields table="itemPlanning" />
            </FormSection>
          </VStack>
        </CardContent>
        <CardFooter>
          <Submit
            isDisabled={!permissions.has({ [ITEM_TYPE_PAGES[type]]: "Edit" })}
          >
            <Trans>Save</Trans>
          </Submit>
        </CardFooter>
      </ValidatedForm>
    </Card>
  );
};

export default ItemPlanningForm;

function getLocationPath(
  itemId: string,
  locationId: string,
  type: "Part" | "Material" | "Tool" | "Consumable"
) {
  switch (type) {
    case "Part":
      return `${path.to.partPlanning(itemId)}?location=${locationId}`;
    case "Material":
      return `${path.to.materialPlanning(itemId)}?location=${locationId}`;

    case "Tool":
      return `${path.to.toolPlanning(itemId)}?location=${locationId}`;
    case "Consumable":
      return `${path.to.consumablePlanning(itemId)}?location=${locationId}`;
    default:
      throw new Error(`Invalid item type: ${type}`);
  }
}
