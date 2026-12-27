// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { Permissions } from "@carbon/database/access";
import { ValidatedForm } from "@carbon/form";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  toastError,
  VStack
} from "@carbon/react";
import { getTestId } from "@carbon/testing";
import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback, useEffect, useState } from "react";
import {
  CustomFormFields,
  DatePicker,
  Hidden,
  Item,
  Location,
  NumberControlled,
  Select,
  SequenceOrCustomId,
  Submit
} from "~/components/Form";
import { itemTypeLabel } from "~/components/Form/itemTypeLabel";
import { usePermissions, useUser } from "~/hooks";
import {
  deadlineRequiresDueDate,
  deadlineTypes,
  reworkJobValidator
} from "~/modules/production/production.models";
import type { MethodItemType } from "~/modules/shared/types";
import { path } from "~/utils/path";
import { getDeadlineIcon } from "./Deadline";
import type { ItemTrackingType, PrefilledReworkUnit } from "./ReworkUnitsInput";
import ReworkUnitsInput from "./ReworkUnitsInput";

export type ReworkJobFormValues = {
  itemId: string;
  locationId: string;
  /** Units the page opens with: from a serial, an NCR line or a return. */
  units: PrefilledReworkUnit[];
};

type ReworkJobFormProps = {
  initialValues: ReworkJobFormValues;
};

/**
 * A job that reworks units already in stock. It takes its units from stock
 * when it is released and returns them when it completes, so it has no
 * completion target, scrap allowance or charge number.
 */
const ReworkJobForm = ({ initialValues }: ReworkJobFormProps) => {
  const { t, i18n } = useLingui();
  const { carbon } = useCarbon();
  const { company } = useUser();
  const permissions = usePermissions();

  const [type, setType] = useState<MethodItemType>("Item" as MethodItemType);
  const [itemId, setItemId] = useState(initialValues.itemId);
  const [locationId, setLocationId] = useState(initialValues.locationId);
  const [item, setItem] = useState<{
    unitOfMeasureCode: string;
    trackingType: ItemTrackingType | null;
  }>({ unitOfMeasureCode: "EA", trackingType: null });
  const [corrections, setCorrections] = useState<
    { id: string; name: string }[]
  >([]);
  const [quantity, setQuantity] = useState(0);
  const [deadlineType, setDeadlineType] = useState<string>("No Deadline");

  // The item's unit and tracking decide the picker; its active method's
  // corrections are the routings the job may take.
  useEffect(() => {
    if (!carbon || !itemId) {
      setItem({ unitOfMeasureCode: "EA", trackingType: null });
      setCorrections([]);
      return;
    }
    let cancelled = false;
    const load = async () => {
      const [itemResult, correctionResult] = await Promise.all([
        carbon
          .from("item")
          .select("type, unitOfMeasureCode, itemTrackingType")
          .eq("id", itemId)
          .eq("companyId", company.id)
          .single(),
        carbon
          .from("methodCorrection")
          .select("id, name, order, makeMethod!inner(itemId, status)")
          .eq("makeMethod.itemId", itemId)
          .eq("makeMethod.status", "Active")
          .eq("companyId", company.id)
          .order("order")
      ]);
      if (cancelled) return;
      if (itemResult.error) {
        toastError(t`Failed to load the item`, itemResult.error);
        return;
      }
      setType(itemResult.data.type as MethodItemType);
      setItem({
        unitOfMeasureCode: itemResult.data.unitOfMeasureCode ?? "EA",
        trackingType: itemResult.data.itemTrackingType
      });
      setCorrections(
        (correctionResult.data ?? []).map((correction) => ({
          id: correction.id,
          name: correction.name
        }))
      );
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [carbon, company.id, itemId, t]);

  const onTotalChange = useCallback((total: number) => setQuantity(total), []);
  // Another item or location starts the units again (`unitsKey`), with no
  // total until one is picked.
  const pickPlace = (nextItemId: string, nextLocationId: string) => {
    if (nextItemId !== itemId || nextLocationId !== locationId) setQuantity(0);
    setItemId(nextItemId);
    setLocationId(nextLocationId);
  };

  const defaultValues = {
    itemId: initialValues.itemId,
    locationId: initialValues.locationId,
    deadlineType: "No Deadline" as const,
    dueDate: "",
    quantity: 0,
    scrapQuantity: 0,
    unitOfMeasureCode: "EA",
    methodCorrectionId: ""
  };

  // The units picked for one item and location belong to them alone.
  const unitsKey = `${itemId}:${locationId}`;
  const isInitial =
    itemId === initialValues.itemId && locationId === initialValues.locationId;

  return (
    <Card>
      <ValidatedForm
        data-testid={getTestId("form", "job.rework")}
        method="post"
        action={path.to.newReworkJob}
        validator={reworkJobValidator}
        defaultValues={defaultValues}
      >
        <CardHeader>
          <CardTitle aria-level={1}>
            <Trans>Rework Job</Trans>
          </CardTitle>
          <CardDescription>
            <Trans>Rework units already in stock</Trans>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Hidden name="unitOfMeasureCode" value={item.unitOfMeasureCode} />
          <Hidden name="scrapQuantity" value="0" />
          <VStack>
            <div className="grid w-full grid-cols-1 gap-x-8 gap-y-4 md:grid-cols-2">
              <SequenceOrCustomId name="jobId" label={t`Job ID`} table="job" />
              <Item
                autoFocus
                name="itemId"
                label={i18n._(itemTypeLabel(type))}
                type={type}
                value={itemId}
                validItemTypes={["Part", "Tool"]}
                onChange={(value) =>
                  pickPlace((value?.value as string) ?? "", locationId)
                }
                onTypeChange={(next) => {
                  setType(next as MethodItemType);
                  pickPlace("", locationId);
                }}
              />
              <Location
                name="locationId"
                label={t`Location`}
                onChange={(value) => pickPlace(itemId, value?.value ?? "")}
              />
              <NumberControlled
                name="quantity"
                label={t`Quantity (${item.unitOfMeasureCode})`}
                helperText={t`The total of the units below`}
                value={quantity}
                isReadOnly
              />
              <Select
                name="methodCorrectionId"
                label={t`Correction`}
                isOptional
                placeholder={
                  corrections.length === 0
                    ? t`The item's method has no corrections`
                    : t`Plan the routing yourself`
                }
                isReadOnly={corrections.length === 0}
                options={corrections.map((correction) => ({
                  value: correction.id,
                  label: correction.name
                }))}
              />
              <Select
                name="deadlineType"
                label={t`Deadline Type`}
                termId="job-deadline-type"
                onChange={(option) => setDeadlineType(option?.value ?? "")}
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
              {deadlineRequiresDueDate(deadlineType) && (
                <DatePicker name="dueDate" label={t`Due Date`} />
              )}
              <ReworkUnitsInput
                key={unitsKey}
                itemId={itemId}
                locationId={locationId}
                trackingType={item.trackingType}
                prefilled={isInitial ? initialValues.units : []}
                onTotalChange={onTotalChange}
              />
              <CustomFormFields table="job" />
            </div>
          </VStack>
        </CardContent>
        <CardFooter>
          <Submit
            isDisabled={!permissions.has(Permissions.Production.Jobs.Create)}
          >
            <Trans>Save</Trans>
          </Submit>
        </CardFooter>
      </ValidatedForm>
    </Card>
  );
};

export default ReworkJobForm;
